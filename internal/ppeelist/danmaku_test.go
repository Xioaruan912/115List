package ppeelist

import (
	"bytes"
	"compress/flate"
	"compress/zlib"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestParseBilibiliDeflateXML(t *testing.T) {
	xmlData := `<?xml version="1.0" encoding="UTF-8"?><i><d p="12.500,1,25,16777215,1700000000,0,abc,1">前方高能</d><d p="5.2,5,25,16711680,1700000000,0,def,2">空降成功</d></i>`
	var buf bytes.Buffer
	fw, err := flate.NewWriter(&buf, flate.DefaultCompression)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = fw.Write([]byte(xmlData))
	_ = fw.Close()

	store := NewDanmakuStore(t.TempDir(), nil)
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/x/frontend/finger/spi" {
			_, _ = w.Write([]byte(`{"data":{"b_3":"test-buvid3"}}`))
			return
		}
		if r.URL.Path == "/x/v1/dm/list.so" && r.URL.Query().Get("oid") == "998877" {
			_, _ = w.Write(buf.Bytes())
			return
		}
		http.NotFound(w, r)
	}))
	defer ts.Close()
	store.http = ts.Client()
	store.biliBase = ts.URL

	items, meta, err := store.CommentsByKey(context.Background(), "/影视库/某剧/ep01.mkv", "bili:998877|某剧|第1集", true)
	if err != nil {
		t.Fatalf("CommentsByKey failed: %v", err)
	}
	if len(items) != 2 || meta.Source != "bili" {
		t.Fatalf("unexpected items=%+v meta=%+v", items, meta)
	}
	if items[0].Text != "空降成功" || items[0].Mode != 5 || items[1].Text != "前方高能" {
		t.Fatalf("unexpected sort/fields: %+v", items)
	}
}

func TestDanDanV2SignatureAndMatch(t *testing.T) {
	var sawSig string
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v2/search/episodes":
			sawSig = r.Header.Get("X-Signature")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"animes": []map[string]any{{
					"animeTitle": "嗜血法医 第二季",
					"episodes": []map[string]any{
						{"episodeId": 1001, "episodeTitle": "第1集 活着"},
						{"episodeId": 1002, "episodeTitle": "第2集 等待发泄"},
					},
				}},
			})
		case "/api/v2/comment/1002":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"comments": []map[string]any{
					{"p": "33.5,1,12897372", "m": "经典名场面"},
				},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()

	store := NewDanmakuStore(t.TempDir(), ts.Client())
	store.dandanBase = ts.URL
	appID := "appid-1"
	appSecret := "secret-1"
	bilOff := false
	if _, err := store.UpdateConfig(DanmakuPatch{
		DandanAppID:     &appID,
		DandanAppSecret: &appSecret,
		BilibiliEnabled: &bilOff,
	}); err != nil {
		t.Fatal(err)
	}

	poster := &Poster{Kind: "tv", ID: 1405, Title: "嗜血法医"}
	meta, items, err := store.Match(context.Background(), "/影视库/嗜血法医/Season 2/Dexter.S02E02.mkv", poster)
	if err != nil {
		t.Fatalf("Match failed: %v", err)
	}
	if sawSig == "" {
		t.Fatal("expected X-Signature header")
	}
	if meta.Key != "dandan:1002" || len(items) != 1 || items[0].Text != "经典名场面" {
		t.Fatalf("unexpected match: meta=%+v items=%+v", meta, items)
	}

	// Verify deterministic signature calculation
	sum := sha256.Sum256([]byte("appid-1" + "1700000000" + "/api/v2/search/episodes" + "secret-1"))
	if got := dandanSignature("appid-1", "secret-1", "/api/v2/search/episodes", 1700000000); got != base64.StdEncoding.EncodeToString(sum[:]) {
		t.Fatalf("unexpected signature: %s", got)
	}
}

func TestRoomAppendAndCustomURLSSRF(t *testing.T) {
	store := NewDanmakuStore(t.TempDir(), nil)
	badURL := "http://127.0.0.1:8080"
	if _, err := store.UpdateConfig(DanmakuPatch{CustomAPIURL: &badURL}); err == nil {
		t.Fatal("expected SSRF validation error for localhost")
	}

	saved, err := store.AppendRoom("/影视库/星际穿越 (2014)/Interstellar.mkv", DanmakuItem{
		Time:   120.34,
		Mode:   1,
		Color:  0xC4EC5C,
		Text:   "  不要温和地走进那个良夜  ",
		Author: "admin",
	})
	if err != nil {
		t.Fatalf("AppendRoom failed: %v", err)
	}
	if saved.Source != "room" || saved.Text != "不要温和地走进那个良夜" || saved.Author != "admin" {
		t.Fatalf("unexpected saved item: %+v", saved)
	}
	loaded := store.LoadRoom("/影视库/星际穿越 (2014)/Interstellar.mkv")
	if len(loaded) != 1 || !strings.Contains(loaded[0].Text, "良夜") {
		t.Fatalf("unexpected loaded room items: %+v", loaded)
	}
}

func TestIdentityNormalizationAndEpisodeExtraction(t *testing.T) {
	id := ParseDanmakuIdentity(
		"/115/影视库/嗜血法医 (2006)/嗜血法医 第二季 (2007)/Dexter.S02E02.mkv",
		&Poster{Kind: "tv", ID: 1405, Title: "嗜血法医 第 2 季", Original: "Dexter", Season: 2},
	)
	if id.Title != "嗜血法医" || id.Season != 2 || id.Episode != 2 || id.IsMovie {
		t.Fatalf("unexpected TV identity: %+v", id)
	}

	movieID := ParseDanmakuIdentity(
		"/115/影视库/沙丘2 (2024)/沙丘2 (2024).mkv",
		&Poster{Kind: "movie", ID: 693134, Title: "沙丘2", Original: "Dune: Part Two"},
	)
	if movieID.Title != "沙丘2" || movieID.Season != 1 || movieID.Episode != 1 || !movieID.IsMovie {
		t.Fatalf("unexpected movie identity: %+v", movieID)
	}

	if got := extractEpisodeNum("沙丘2 正片", 1); got != 1 {
		t.Fatalf("expected movie title '沙丘2 正片' episode=1, got %d", got)
	}
	if got := extractEpisodeNum("【renren】 S02E05", 1); got != 5 {
		t.Fatalf("expected S02E05 episode=5, got %d", got)
	}
	if got := extractEpisodeNum("第十二集 终章", 1); got != 12 {
		t.Fatalf("expected 第十二集 episode=12, got %d", got)
	}
}

func TestMultiPlatformRenrenAnd360KanBiliAndIqiyiAndFallback(t *testing.T) {
	// Mock 360kan + Bilibili + Renren + iQiyi + Tencent + DanDanMirror
	var xmlBuf bytes.Buffer
	fw, _ := flate.NewWriter(&xmlBuf, flate.DefaultCompression)
	_, _ = fw.Write([]byte(`<i><d p="15.0,1,25,16777215,1700000000,0,a,1">沙丘2保罗觉醒</d></i>`))
	_ = fw.Close()

	var iqiyiZ bytes.Buffer
	zw := zlib.NewWriter(&iqiyiZ)
	_, _ = zw.Write([]byte(`<?xml version="1.0"?><danmu><data><entry><list><bulletInfo><content>爱奇艺沙丘2弹幕</content><showTime>20</showTime><color>ffffff</color><position>0</position></bulletInfo></list></entry></data></danmu>`))
	_ = zw.Close()

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/x/frontend/finger/spi":
			_, _ = w.Write([]byte(`{"data":{"b_3":"b3","b_4":"b4"}}`))
		case r.URL.Path == "/index" && r.URL.Query().Get("kw") == "沙丘2":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": map[string]any{"longData": map[string]any{"rows": []map[string]any{
					{"titleTxt": "沙丘2", "playlinks": map[string]string{"bilibili1": "https://www.bilibili.com/bangumi/play/ep830290"}},
				}}},
			})
		case r.URL.Path == "/pgc/view/web/season" && r.URL.Query().Get("ep_id") == "830290":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"result": map[string]any{
					"title": "沙丘2",
					"episodes": []map[string]any{
						{"id": 830290, "cid": 1619152764, "title": "正片"},
					},
				},
			})
		case r.URL.Path == "/x/v1/dm/list.so" && r.URL.Query().Get("oid") == "1619152764":
			_, _ = w.Write(xmlBuf.Bytes())
		case r.URL.Path == "/search/comprehensive/precise-mixed":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"code": "0000",
				"data": map[string]any{
					"seriesList": []map[string]any{{
						"name": "嗜血法医",
						"seasonList": []map[string]any{
							{"id": 64, "seasonNo": 1, "alias": "嗜血法医 第一季"},
							{"id": 76, "seasonNo": 2, "alias": "嗜血法医 第二季"},
						},
					}},
				},
			})
		case r.URL.Path == "/qwtv/drama/details" && r.URL.Query().Get("seriesId") == "76":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"code": "0000",
				"data": map[string]any{
					"dramaInfo": map[string]any{"title": "嗜血法医 第二季"},
					"episodeList": []map[string]any{
						{"sid": "111141", "episodeNo": 1, "title": ""},
						{"sid": "111142", "episodeNo": 2, "title": ""},
					},
				},
			})
		case r.URL.Path == "/v1/produce/danmu/EPISODE/111142":
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"p": "12.5,1,25,16777215", "d": "Dexter 第二季名场面"},
			})
		case r.URL.Path == "/ddp/v1":
			// Return unrelated anime titles to verify strict title gate rejects false positives!
			_ = json.NewEncoder(w).Encode(map[string]any{
				"animes": []map[string]any{
					{"animeTitle": "鲸鱼之子们在沙丘上歌唱", "episodes": []map[string]any{{"episodeId": 127120001, "episodeTitle": "第1集"}}},
					{"animeTitle": "恶食千金与狂血公爵", "episodes": []map[string]any{{"episodeId": 189410001, "episodeTitle": "第1集"}}},
				},
			})
		case r.URL.Path == "/portal/lw/search/homePageV3" && r.URL.Query().Get("key") == "测试回退电影":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": map[string]any{"templates": []map[string]any{{
					"albumInfo": map[string]any{"title": "测试回退电影", "qipuId": 1904040912269600, "siteId": "iqiyi"},
				}}},
			})
		case r.URL.Path == "/bullet/96/00/1904040912269600_300_1.z":
			_, _ = w.Write(iqiyiZ.Bytes())
		case r.URL.Path == "/bullet/96/00/1904040912269600_300_2.z":
			http.NotFound(w, r)
		case r.URL.Path == "/trpc.videosearch.mobile_search.MultiTerminalSearch/MbSearch":
			// Return empty Tencent barrage on 测试回退电影 to test fallback from higher-scored empty source to iQiyi
			_ = json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{}})
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()

	store := NewDanmakuStore(t.TempDir(), ts.Client())
	store.biliBase = ts.URL
	store.kan360Base = ts.URL
	store.renrenSearchBase = ts.URL
	store.renrenDetailBases = []string{ts.URL}
	store.renrenDanmuBases = []string{ts.URL}
	store.iqiyiSearchBase = ts.URL
	store.iqiyiAlbumBase = ts.URL
	store.iqiyiBulletBase = ts.URL
	store.tencentSearchBase = ts.URL
	store.tencentBarrageBase = ts.URL
	store.dandanMirrorBase = ts.URL

	// 1. Dune 2 via 360kan -> Bilibili
	metaDune, itemsDune, err := store.Match(
		context.Background(),
		"/115/影视库/沙丘2 (2024)/沙丘2 (2024).mkv",
		&Poster{Kind: "movie", ID: 693134, Title: "沙丘2"},
	)
	if err != nil || metaDune.Source != "bili" || len(itemsDune) != 1 || itemsDune[0].Text != "沙丘2保罗觉醒" {
		t.Fatalf("expected Dune 2 to match bili via 360kan, got meta=%+v items=%+v err=%v", metaDune, itemsDune, err)
	}

	// 2. Dexter S02E02 with season-suffixed poster -> Renren Season 2 Ep 2
	metaDex, itemsDex, err := store.Match(
		context.Background(),
		"/115/影视库/嗜血法医 (2006)/嗜血法医 第二季 (2007)/Dexter.S02E02.mkv",
		&Poster{Kind: "tv", ID: 1405, Title: "嗜血法医 第 2 季", Season: 2},
	)
	if err != nil || metaDex.Source != "renren" || len(itemsDex) != 1 || itemsDex[0].Text != "Dexter 第二季名场面" {
		t.Fatalf("expected Dexter S02E02 to match renren, got meta=%+v items=%+v err=%v", metaDex, itemsDex, err)
	}

	// 3. Unrelated anime must be rejected for unknown movie
	metaMiss, itemsMiss, _ := store.Match(
		context.Background(),
		"/115/影视库/不存在的冷门片.mkv",
		&Poster{Kind: "movie", ID: 999999, Title: "不存在的冷门片"},
	)
	if len(itemsMiss) != 0 || metaMiss.Source != "" {
		t.Fatalf("expected unrelated anime to be rejected, got meta=%+v items=%+v", metaMiss, itemsMiss)
	}

	// 4. iQiyi zlib XML match
	metaIqiyi, itemsIqiyi, err := store.Match(
		context.Background(),
		"/115/影视库/测试回退电影.mkv",
		&Poster{Kind: "movie", ID: 888888, Title: "测试回退电影"},
	)
	if err != nil || metaIqiyi.Source != "iqiyi" || len(itemsIqiyi) != 1 || itemsIqiyi[0].Text != "爱奇艺沙丘2弹幕" {
		t.Fatalf("expected iQiyi zlib match, got meta=%+v items=%+v err=%v", metaIqiyi, itemsIqiyi, err)
	}
}

func encodeTestProtoVarint(v uint64) []byte {
	var buf [binary.MaxVarintLen64]byte
	n := binary.PutUvarint(buf[:], v)
	return buf[:n]
}

func encodeTestDanmakuElem(ms uint64, mode uint64, color uint64, text string) []byte {
	var elem bytes.Buffer
	elem.Write(encodeTestProtoVarint((2 << 3) | 0))
	elem.Write(encodeTestProtoVarint(ms))
	elem.Write(encodeTestProtoVarint((3 << 3) | 0))
	elem.Write(encodeTestProtoVarint(mode))
	elem.Write(encodeTestProtoVarint((5 << 3) | 0))
	elem.Write(encodeTestProtoVarint(color))
	elem.Write(encodeTestProtoVarint((7 << 3) | 2))
	elem.Write(encodeTestProtoVarint(uint64(len(text))))
	elem.WriteString(text)
	var out bytes.Buffer
	out.Write(encodeTestProtoVarint((1 << 3) | 2))
	out.Write(encodeTestProtoVarint(uint64(elem.Len())))
	out.Write(elem.Bytes())
	return out.Bytes()
}

func TestBiliSegProtobufAndMultiSourceMergeAndUGCFallback(t *testing.T) {
	seg1 := append(encodeTestDanmakuElem(10500, 1, 0xFFFFFF, "高能预警"), encodeTestDanmakuElem(20000, 5, 0xFF0000, "顶部弹幕")...)
	seg2 := encodeTestDanmakuElem(370000, 1, 0xC4EC5C, "第二段弹幕")

	parsed := parseBiliSegProtobuf(seg1)
	if len(parsed) != 2 || parsed[0].Time != 10.5 || parsed[1].Mode != 5 || parsed[1].Color != 0xFF0000 {
		t.Fatalf("unexpected protobuf parse: %+v", parsed)
	}

	var iqiyiZ bytes.Buffer
	zw := zlib.NewWriter(&iqiyiZ)
	_, _ = zw.Write([]byte(`<?xml version="1.0"?><danmu><data><entry><list><bulletInfo><content>高能预警</content><showTime>11</showTime><color>ffffff</color><position>0</position></bulletInfo><bulletInfo><content>爱奇艺独有弹幕</content><showTime>25</showTime><color>ffffff</color><position>0</position></bulletInfo></list></entry></data></danmu>`))
	_ = zw.Close()

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/x/frontend/finger/spi":
			_, _ = w.Write([]byte(`{"data":{"b_3":"b3","b_4":"b4"}}`))
		case r.URL.Path == "/index":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": map[string]any{"longData": map[string]any{"rows": []map[string]any{
					{"titleTxt": "恐怖测试片", "playlinks": map[string]string{"bilibili1": "https://www.bilibili.com/bangumi/play/ep12345"}},
				}}},
			})
		case r.URL.Path == "/pgc/view/web/season":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"result": map[string]any{
					"title":    "恐怖测试片",
					"episodes": []map[string]any{{"id": 12345, "cid": 556677, "title": "正片"}},
				},
			})
		case r.URL.Path == "/x/v2/dm/web/seg.so":
			switch r.URL.Query().Get("segment_index") {
			case "1":
				_, _ = w.Write(seg1)
			case "2":
				_, _ = w.Write(seg2)
			default:
				http.NotFound(w, r)
			}
		case r.URL.Path == "/portal/lw/search/homePageV3":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": map[string]any{"templates": []map[string]any{{
					"albumInfo": map[string]any{"title": "恐怖测试片", "qipuId": 1904040912269601, "siteId": "iqiyi"},
				}}},
			})
		case r.URL.Path == "/bullet/96/01/1904040912269601_300_1.z":
			_, _ = w.Write(iqiyiZ.Bytes())
		case r.URL.Path == "/x/web-interface/search/type" || r.URL.Path == "/x/web-interface/wbi/search/type":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": map[string]any{"result": []map[string]any{
					{"bvid": "BV1RECAP", "title": "5分钟解说恐怖测试片", "duration": "120:00"},
					{"bvid": "BV1FULL", "title": "恐怖测试片 完整版", "duration": "120:10"},
				}},
			})
		case r.URL.Path == "/x/player/pagelist":
			if r.URL.Query().Get("bvid") == "BV1FULL" {
				_ = json.NewEncoder(w).Encode(map[string]any{"data": []map[string]any{{"cid": 889900}}})
				return
			}
			t.Fatalf("must reject recap video BV1RECAP")
		case r.URL.Path == "/x/v2/dm/web/seg.so" && r.URL.Query().Get("oid") == "889900":
			_, _ = w.Write(encodeTestDanmakuElem(50000, 1, 0xFFFFFF, "UGC独有全片弹幕"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()

	// Note: go's switch hits the first /x/v2/dm/web/seg.so case above, so handle oid 889900 cleanly via separate server for UGC test.
	ugcTS := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/x/frontend/finger/spi":
			_, _ = w.Write([]byte(`{"data":{"b_3":"b3","b_4":"b4"}}`))
		case r.URL.Path == "/x/web-interface/search/type" || r.URL.Path == "/x/web-interface/wbi/search/type":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": map[string]any{"result": []map[string]any{
					{"bvid": "BV1RECAP", "title": "恐怖片解说 恐怖测试片", "duration": "120:00"},
					{"bvid": "BV1SHORT", "title": "恐怖测试片", "duration": "45:00"},
					{"bvid": "BV1FULL", "title": "恐怖测试片 完整版", "duration": "120:10"},
				}},
			})
		case r.URL.Path == "/x/player/pagelist":
			if r.URL.Query().Get("bvid") != "BV1FULL" {
				t.Fatalf("unexpected bvid %q", r.URL.Query().Get("bvid"))
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"data": []map[string]any{{"cid": 889900}}})
		case r.URL.Path == "/x/v2/dm/web/seg.so" && r.URL.Query().Get("oid") == "889900" && r.URL.Query().Get("segment_index") == "1":
			_, _ = w.Write(encodeTestDanmakuElem(50000, 1, 0xFFFFFF, "UGC独有全片弹幕"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer ugcTS.Close()

	store := NewDanmakuStore(t.TempDir(), ts.Client())
	store.biliBase = ts.URL
	store.kan360Base = ts.URL
	store.iqiyiSearchBase = ts.URL
	store.iqiyiAlbumBase = ts.URL
	store.iqiyiBulletBase = ts.URL
	meta, items, err := store.MatchWithDuration(
		context.Background(),
		"/115/影视库/恐怖测试片 (2024)/恐怖测试片.mkv",
		&Poster{Kind: "movie", ID: 910001, Title: "恐怖测试片", Genres: []string{"恐怖"}},
		7200,
	)
	if err != nil {
		t.Fatalf("multi-source match failed: %v", err)
	}
	if !strings.Contains(meta.Source, "bili") || !strings.Contains(meta.Source, "iqiyi") {
		t.Fatalf("expected merged bili+iqiyi source, got %q", meta.Source)
	}
	// Duplicate "高能预警" at 10.5s and 11s (both bucket 3) must deduplicate to 1.
	dupCount := 0
	for _, it := range items {
		if it.Text == "高能预警" {
			dupCount++
		}
	}
	if dupCount != 1 || len(items) != 4 {
		t.Fatalf("expected 4 deduplicated comments (1x 高能预警), got dup=%d items=%+v", dupCount, items)
	}

	// Verify duration-matched bili_ugc fallback skips recaps and short clips.
	ugcStore := NewDanmakuStore(t.TempDir(), ugcTS.Client())
	ugcStore.biliBase = ugcTS.URL
	ugcMeta, ugcItems, err := ugcStore.MatchWithDuration(
		context.Background(),
		"/115/影视库/恐怖测试片 (2024)/恐怖测试片.mkv",
		&Poster{Kind: "movie", ID: 910002, Title: "恐怖测试片", Runtime: 120},
		7200,
	)
	if err != nil || ugcMeta.Source != "bili_ugc" || len(ugcItems) != 1 || ugcItems[0].Text != "UGC独有全片弹幕" {
		t.Fatalf("unexpected ugc fallback: meta=%+v items=%+v err=%v", ugcMeta, ugcItems, err)
	}
}

func TestJumpScareDetectionAndNotScareParser(t *testing.T) {
	html := `<ul><li><strong>00:14:29</strong> - Major jump scare in hallway</li><li>00:37:50 - Minor creak</li><li>00:00:05 - Intro title</li></ul>`
	markers := parseNotScareHTML(strings.NewReader(html))
	if len(markers) != 2 {
		t.Fatalf("expected 2 valid notscare markers, got %+v", markers)
	}
	if markers[0].At != 869 || markers[0].Intensity != "major" || markers[1].At != 2270 || markers[1].Intensity != "minor" {
		t.Fatalf("unexpected markers: %+v", markers)
	}

	comments := []DanmakuItem{
		{Time: 10, Text: "弹幕护体"},
		{Time: 12, Text: "有高能君吗"},
		{Time: 14, Text: "弹幕护体"},
		{Time: 16, Text: "高能预警"},
		{Time: 100, Text: "前方高能预警"},
		{Time: 101, Text: "弹幕护体"},
		{Time: 102, Text: "吓死我了"},
		{Time: 103, Text: "闭眼静音"},
		{Time: 500, Text: "普通评论"},
	}
	detected := DetectDanmakuHighEnergy(comments, true)
	if len(detected) != 1 || detected[0].At > 102 || detected[0].At < 96 {
		t.Fatalf("expected shifted spike around 98-100s (skipping intro <35s), got %+v", detected)
	}

	// Verify wheresthejump.com <p>00:14:29 <span class="spoilerdescription">...</span></p> parsing.
	wtjHTML := `<div>
		<p>00:14:29 <span class="spoilerdescription">– A bird flies into the window.</span></p>
		<p><strong>01:27:58</strong> <span class="spoilerdescription">– Sudden arm grab in the corner.</span></p>
		<p>01:53:22 <span class="spoilerdescription">– Annie rushes from the ceiling.</span></p>
	</div>`
	wtjMarkers := parseJumpScareHTML(strings.NewReader(wtjHTML), "wheresthejump")
	if len(wtjMarkers) != 3 || wtjMarkers[0].At != 869 || wtjMarkers[1].Intensity != "major" || wtjMarkers[2].At != 6802 {
		t.Fatalf("unexpected wheresthejump markers: %+v", wtjMarkers)
	}

	// Verify alignCuratedMarkers snaps a constant -60s opening-logo offset using danmaku reactions.
	var dm []DanmakuItem
	for i := 0; i < 220; i++ {
		dm = append(dm, DanmakuItem{Time: float64(50 + i*30), Text: "普通讨论"})
	}
	for _, base := range []float64{809, 5218, 6742} {
		for k := 0; k < 5; k++ {
			dm = append(dm, DanmakuItem{Time: base + float64(k), Text: "吓死我了前方高能"})
		}
	}
	aligned := alignCuratedMarkers(wtjMarkers, dm)
	if math.Abs(aligned[0].At-809) > 4 || math.Abs(aligned[2].At-6742) > 4 {
		t.Fatalf("expected curated markers snapped by ~-60s, got %+v", aligned)
	}

	// Verify cross-source danmaku alignment aligns a -48s shifted secondary track onto the anchor.
	var anchor, secondary []DanmakuItem
	bursts := []float64{300, 900, 1500, 2400, 3600, 4800}
	for i := 0; i < 120; i++ {
		anchor = append(anchor, DanmakuItem{Time: float64(40 + i*45), Text: "背景弹幕A"})
		secondary = append(secondary, DanmakuItem{Time: float64(40 + i*45), Text: "背景弹幕B"})
	}
	for _, b := range bursts {
		for k := 0; k < 12; k++ {
			anchor = append(anchor, DanmakuItem{Time: b + float64(k%3), Text: "高潮A"})
			secondary = append(secondary, DanmakuItem{Time: b - 48 + float64(k%3), Text: "高潮B"})
		}
	}
	shift, _, _, ok := estimateDanmakuShift(anchor, secondary)
	if !ok || math.Abs(shift-48) > 4 {
		t.Fatalf("expected +48s shift to align secondary onto anchor, got shift=%.1f ok=%v", shift, ok)
	}

	// Verify auto-merge policy drops a completely uncorrelated wrong-cut track (len >= 150).
	// Anchor has bursts at [300, 900, 1500, 2400, 3600, 4800]; wrongCut has bursts at
	// completely unrelated timestamps (>150s away from every anchor burst).
	var wrongCut []DanmakuItem
	for i := 0; i < 120; i++ {
		wrongCut = append(wrongCut, DanmakuItem{Time: float64(50 + i*37), Text: "错版背景"})
	}
	for _, b := range []float64{610, 1210, 1950, 2950, 4150, 5250} {
		for k := 0; k < 12; k++ {
			wrongCut = append(wrongCut, DanmakuItem{Time: b + float64(k%3), Text: "错版弹幕"})
		}
	}
	autoMerged := mergeMultiSourceDanmakuWithPolicy([][]DanmakuItem{anchor, wrongCut}, []string{"renren", "bili_bv"}, nil, true)
	for _, it := range autoMerged {
		if it.Text == "错版弹幕" {
			t.Fatalf("expected uncorrelated wrong-cut track to be dropped during auto-merge")
		}
	}

	// Verify official release track (renren, 192 items) is preferred as anchor over a
	// larger shifted UGC track (bili_bv, 300 items shifted -48s), shifting UGC by +48s.
	var bigUGC []DanmakuItem
	for i := 0; i < 180; i++ {
		bigUGC = append(bigUGC, DanmakuItem{Time: float64(40 + i*30), Text: "UGC背景"})
	}
	for _, b := range bursts {
		for k := 0; k < 20; k++ {
			bigUGC = append(bigUGC, DanmakuItem{Time: b - 48 + float64(k%3), Text: "UGC高潮"})
		}
	}
	ugcAligned := mergeMultiSourceDanmakuWithPolicy([][]DanmakuItem{bigUGC, anchor}, []string{"bili_bv", "renren"}, nil, false)
	near300 := 0
	for _, it := range ugcAligned {
		if it.Text == "UGC高潮" && math.Abs(it.Time-300) <= 6 {
			near300++
		}
	}
	if near300 == 0 {
		t.Fatalf("expected larger bili_bv UGC track to shift +48s onto official renren anchor around 300s")
	}
}

func TestBiliUGCPaddedMovieRecallAndTailTrim(t *testing.T) {
	var sawDuration4 bool
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasPrefix(r.URL.Path, "/x/frontend/finger/spi"):
			_, _ = w.Write([]byte(`{"code":0,"data":{"b_3":"test_b3"}}`))
		case strings.HasPrefix(r.URL.Path, "/x/web-interface/nav"):
			_, _ = w.Write([]byte(`{"code":0,"data":{"wbi_img":{"img_url":"","sub_url":""}}}`))
		case strings.Contains(r.URL.Path, "/search/type"):
			if r.URL.Query().Get("search_type") != "video" {
				_, _ = w.Write([]byte(`{"code":0,"data":{"result":[]}}`))
				return
			}
			if r.URL.Query().Get("duration") == "4" {
				sawDuration4 = true
			}
			_, _ = w.Write([]byte(`{"code":0,"data":{"result":[
				{"bvid":"BVdouble","title":"恐怖样本+续集双片合集","duration":"250:00","video_review":50000},
				{"bvid":"BVreact","title":"恐怖样本 reaction 反应","duration":"130:00","video_review":20000},
				{"bvid":"BVlow","title":"恐怖样本 2018 4K","duration":"150:00","video_review":120},
				{"bvid":"BVhigh","title":"高清《恐怖样本》2018 中英双字","duration":"169:54","video_review":9356}
			]}}`))
		case strings.HasPrefix(r.URL.Path, "/x/player/pagelist"):
			if r.URL.Query().Get("bvid") == "BVhigh" {
				_, _ = w.Write([]byte(`{"code":0,"data":[{"cid":88801}]}`))
				return
			}
			_, _ = w.Write([]byte(`{"code":0,"data":[{"cid":88802}]}`))
		case strings.HasPrefix(r.URL.Path, "/x/v2/dm/web/seg.so"):
			if r.URL.Query().Get("segment_index") == "1" {
				var buf []byte
				buf = append(buf, encodeTestDanmakuElem(120000, 1, 0xffffff, "正片开场弹幕")...)
				buf = append(buf, encodeTestDanmakuElem(7500000, 1, 0xffffff, "正片结尾弹幕")...)
				buf = append(buf, encodeTestDanmakuElem(8500000, 1, 0xffffff, "片尾防版权填充弹幕")...)
				_, _ = w.Write(buf)
			}
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer ts.Close()

	store := NewDanmakuStore(t.TempDir(), ts.Client())
	store.biliBase = ts.URL
	store.kan360Base = ts.URL
	store.renrenSearchBase = ts.URL
	store.iqiyiSearchBase = ts.URL
	store.tencentSearchBase = ts.URL
	store.dandanBase = ts.URL
	store.dandanMirrorBase = ts.URL

	meta, items, err := store.MatchWithDuration(
		context.Background(),
		"/115/影视库/恐怖样本 (2018)/恐怖样本.mkv",
		&Poster{Kind: "movie", ID: 920001, Title: "恐怖样本", Runtime: 127},
		7645,
	)
	if err != nil {
		t.Fatalf("MatchWithDuration error: %v", err)
	}
	if !sawDuration4 {
		t.Fatalf("expected movie fallback search to include duration=4")
	}
	if meta.Source != "bili_ugc" {
		t.Fatalf("expected bili_ugc source, got %q", meta.Source)
	}
	if len(items) != 2 {
		t.Fatalf("expected 2 trimmed movie items (excluding trailing padding at 8500s), got %+v", items)
	}
	for _, it := range items {
		if strings.Contains(it.Text, "填充") {
			t.Fatalf("trailing padding comment should be trimmed: %+v", it)
		}
	}
}

func TestRankDanmakuMovieSequelGuard(t *testing.T) {
	animes := []DanmakuAnime{
		{Title: "死神", Source: "dandan_mirror", Episodes: []DanmakuEpisode{
			{Key: "dm:1", Title: "第1集", Episode: 1},
			{Key: "dm:2", Title: "第2集", Episode: 2},
			{Key: "dm:3", Title: "第3集", Episode: 3},
			{Key: "dm:4", Title: "第4集", Episode: 4},
		}},
		{Title: "死神", Source: "bili", Episodes: []DanmakuEpisode{{Key: "bili:bleach", Title: "正片", Episode: 1}}},
		{Title: "死神来了3", Source: "renren", Episodes: []DanmakuEpisode{{Key: "renren:3", Title: "正片", Episode: 1}}},
		{Title: "死神来了：血脉诅咒", Source: "iqiyi", Episodes: []DanmakuEpisode{{Key: "iqiyi:6", Title: "正片", Episode: 1}}},
		{Title: "死神来了2", Source: "iqiyi", Episodes: []DanmakuEpisode{{Key: "iqiyi:2", Title: "正片", Episode: 1}}},
		{Title: "死神来了", Source: "tencent", Episodes: []DanmakuEpisode{{Key: "tencent:1", Title: "正片", Episode: 1}}},
		{Title: "招魂2", Source: "bili", Episodes: []DanmakuEpisode{{Key: "bili:2", Title: "正片", Episode: 1}}},
		{Title: "变形金刚", Source: "bili", Episodes: []DanmakuEpisode{{Key: "bili:tf1", Title: "正片", Episode: 1}}},
		{Title: "变形金刚4", Source: "iqiyi", Episodes: []DanmakuEpisode{{Key: "iqiyi:tf4", Title: "正片", Episode: 1}}},
	}

	got1 := rankDanmakuCandidates(animes, DanmakuIdentity{Title: "死神来了", AltTitle: "Final Destination", IsMovie: true, Episode: 1})
	if len(got1) != 1 || got1[0].anime.Title != "死神来了" {
		t.Fatalf("expected only 死神来了 for movie #1, got %+v", got1)
	}

	if movieSequelConflict("死神来了：导演剪辑版", "死神来了") {
		t.Fatalf("harmless edition suffix should not conflict with base movie")
	}
	if !movieSequelConflict("死神来了：血脉诅咒", "死神来了") {
		t.Fatalf("subtitled sequel should conflict with base movie")
	}
	if !isRecapOrClipTitle("一口气看完《死神来了》1-6部") {
		t.Fatalf("multi-movie marathon recap should be rejected by isRecapOrClipTitle")
	}
	if !isRecapOrClipTitle("【完整版】外国人看周星驰爆笑电影《少林足球》！") {
		t.Fatalf("reaction video should be rejected by isRecapOrClipTitle")
	}
	if !movieSequelConflict("蝙蝠侠：黑暗骑士", "蝙蝠侠：黑暗骑士归来（上）") {
		t.Fatalf("different franchise subtitles should conflict")
	}

	got2 := rankDanmakuCandidates(animes, DanmakuIdentity{Title: "死神来了2", AltTitle: "Final Destination 2", IsMovie: true, Episode: 1})
	if len(got2) != 1 || got2[0].anime.Title != "死神来了2" {
		t.Fatalf("expected only 死神来了2 for sequel #2, got %+v", got2)
	}

	gotConj := rankDanmakuCandidates(animes, DanmakuIdentity{Title: "招魂", AltTitle: "The Conjuring", IsMovie: true, Episode: 1})
	if len(gotConj) != 0 {
		t.Fatalf("expected 招魂 to reject 招魂2, got %+v", gotConj)
	}

	gotTF4 := rankDanmakuCandidates(animes, DanmakuIdentity{Title: "变形金刚4：绝迹重生", AltTitle: "Transformers: Age of Extinction", IsMovie: true, Episode: 1})
	if len(gotTF4) != 1 || gotTF4[0].anime.Title != "变形金刚4" {
		t.Fatalf("expected 变形金刚4：绝迹重生 to match 变形金刚4 and reject 变形金刚, got %+v", gotTF4)
	}

	if movieSequelConflict("死神来了1", "死神来了") {
		t.Fatalf("part 1 explicit suffix should match part 1 without suffix")
	}
	if !movieSequelConflict("【4K修复】死神来了3 (2006) 完整版", "死神来了") {
		t.Fatalf("UGC sequel #3 should conflict with movie #1")
	}
	if movieSequelConflict("Blade Runner 2049", "Blade Runner 2049") {
		t.Fatalf("4-digit year in title should not cause false conflict")
	}

	// Short 2-char movie titles must not match unrelated 3-char movies ("潜伏" vs "潜伏者")
	insidious := rankDanmakuCandidates([]DanmakuAnime{
		{Title: "潜伏者", Source: "renren", Episodes: []DanmakuEpisode{{Key: "r:1", Title: "AI中字", Episode: 1}}},
		{Title: "潜伏", Source: "iqiyi", Episodes: []DanmakuEpisode{
			{Key: "i:1", Title: "第1集", Episode: 1}, {Key: "i:2", Title: "第2集", Episode: 2},
			{Key: "i:3", Title: "第3集", Episode: 3}, {Key: "i:4", Title: "第4集", Episode: 4},
		}},
	}, DanmakuIdentity{Title: "潜伏", AltTitle: "Insidious", IsMovie: true, Episode: 1})
	if len(insidious) != 0 {
		t.Fatalf("expected 潜伏 (movie) to reject 潜伏者 and 4-ep TV drama, got %+v", insidious)
	}

	// Reversed/shared subtitle matching ("星球大战外传2：游侠索罗" vs "游侠索罗：星球大战外传" / "星球大战外传：游侠索罗")
	solo := rankDanmakuCandidates([]DanmakuAnime{
		{Title: "游侠索罗：星球大战外传", Source: "bili", Episodes: []DanmakuEpisode{{Key: "b:1", Title: "正片", Episode: 1}}},
		{Title: "星球大战外传：游侠索罗", Source: "tencent", Episodes: []DanmakuEpisode{{Key: "t:1", Title: "正片", Episode: 1}}},
		{Title: "【游侠索罗：星球大战外传】超前观影报道", Source: "iqiyi", Episodes: []DanmakuEpisode{{Key: "i:1", Title: "正片", Episode: 1}}},
	}, DanmakuIdentity{Title: "星球大战外传2：游侠索罗", AltTitle: "Solo: A Star Wars Story", IsMovie: true, Episode: 1})
	if len(solo) != 2 {
		t.Fatalf("expected Solo to match bili + tencent and reject iqiyi promo, got %+v", solo)
	}

	// Clip/lesson UGC from official providers must be rejected for TV too
	rm := rankDanmakuCandidates([]DanmakuAnime{
		{Title: "【看电视学英语】《瑞克和莫蒂》S2E2", Source: "iqiyi", Episodes: []DanmakuEpisode{{Key: "i:1", Title: "ep1", Episode: 1}}},
	}, DanmakuIdentity{Title: "瑞克和莫蒂", AltTitle: "Rick and Morty", IsMovie: false, Season: 1, Episode: 1})
	if len(rm) != 0 {
		t.Fatalf("expected English-learning clip to be rejected, got %+v", rm)
	}

	// wheresthejump Roman numeral + festival year-1 slug generation
	conj2Slugs := buildNotScareSlugs("The Conjuring 2", "招魂2", 2016)
	hasRoman := false
	for _, s := range conj2Slugs {
		if s == "the-conjuring-ii-2016" {
			hasRoman = true
		}
	}
	if !hasRoman {
		t.Fatalf("expected the-conjuring-ii-2016 in slugs, got %v", conj2Slugs)
	}
	insSlugs := buildNotScareSlugs("Insidious", "潜伏", 2011)
	hasPrevYear := false
	for _, s := range insSlugs {
		if s == "insidious-2010" {
			hasPrevYear = true
		}
	}
	if !hasPrevYear {
		t.Fatalf("expected insidious-2010 (year-1) in slugs, got %v", insSlugs)
	}
}

func TestSearch360KanArrayPlaylinksField(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"data":{"longData":{"rows":[{"titleTxt":"潜伏","playlinks":{"douyin":[],"youku":"https://v.youku.com/x"}}]}}}`))
	}))
	defer ts.Close()
	store := NewDanmakuStore(t.TempDir(), ts.Client())
	store.kan360Base = ts.URL
	got, err := store.search360KanBili(context.Background(), "潜伏")
	if err != nil {
		t.Fatalf("expected nil error when non-bilibili playlinks field is array, got %v", err)
	}
	if len(got) != 0 {
		t.Fatalf("expected 0 animes, got %d", len(got))
	}
}

func TestSearch360KanEmptyArrayLongData(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"data":{"longData":[]}}`))
	}))
	defer ts.Close()

	store := NewDanmakuStore(t.TempDir(), ts.Client())
	store.kan360Base = ts.URL
	got, err := store.search360KanBili(context.Background(), "美国恐怖故事")
	if err != nil {
		t.Fatalf("expected nil error for empty longData array, got %v", err)
	}
	if len(got) != 0 {
		t.Fatalf("expected 0 animes, got %d", len(got))
	}
}

func TestDetectDanmakuHighEnergyHorror15kCap(t *testing.T) {
	items := make([]DanmakuItem, 0, 15000)
	for i := 0; i < 14990; i++ {
		items = append(items, DanmakuItem{
			Time: float64(i) * 0.4,
			Text: "普通剧情讨论",
		})
	}
	for i := 0; i < 10; i++ {
		items = append(items, DanmakuItem{
			Time: 600.0 + float64(i)*0.5,
			Text: "吓死我了前方高能",
		})
	}
	horrorMarkers := DetectDanmakuHighEnergy(items, true)
	if len(horrorMarkers) == 0 {
		t.Fatalf("expected 15k-comment horror movie with 10 scare hits to detect high-energy marker")
	}
	nonHorrorMarkers := DetectDanmakuHighEnergy(items, false)
	if len(nonHorrorMarkers) != 0 {
		t.Fatalf("expected 15k-comment non-horror movie with 10 scare hits to remain 0 false positives, got %+v", nonHorrorMarkers)
	}
}

func TestRankDanmakuTVSpinoffSeasonAndMovieGuards(t *testing.T) {
	// 1. Spinoff TV show must not match original series ("嗜血法医：杀魔新生" vs "嗜血法医 第一季")
	nb := rankDanmakuCandidates([]DanmakuAnime{
		{Title: "嗜血法医 第一季", Source: "renren", Episodes: []DanmakuEpisode{{Key: "r:1", Title: "第1集", Episode: 1}, {Key: "r:2", Title: "第2集", Episode: 2}}},
	}, DanmakuIdentity{Title: "嗜血法医：杀魔新生", AltTitle: "Dexter: New Blood", IsMovie: false, Season: 1, Episode: 1})
	if len(nb) != 0 {
		t.Fatalf("expected Dexter: New Blood to reject original Dexter S1, got %+v", nb)
	}

	// 2. Base TV show must not match spinoff movie ("绝命毒师" vs "绝命毒师：续命之徒")
	bb := rankDanmakuCandidates([]DanmakuAnime{
		{Title: "绝命毒师：续命之徒", Source: "renren", Episodes: []DanmakuEpisode{{Key: "r:m", Title: "正片", Episode: 1}}},
	}, DanmakuIdentity{Title: "绝命毒师", AltTitle: "Breaking Bad", IsMovie: false, Season: 1, Episode: 1})
	if len(bb) != 0 {
		t.Fatalf("expected Breaking Bad TV to reject El Camino movie, got %+v", bb)
	}

	// 3. Bare trailing season number ("赛博朋克：边缘行者 2") must not match Season 1
	cp := rankDanmakuCandidates([]DanmakuAnime{
		{Title: "赛博朋克：边缘行者 2", Source: "dandan_mirror", Episodes: []DanmakuEpisode{{Key: "d:1", Title: "第1集", Episode: 1}, {Key: "d:2", Title: "第2集", Episode: 2}}},
	}, DanmakuIdentity{Title: "赛博朋克：边缘行者", AltTitle: "Cyberpunk: Edgerunners", IsMovie: false, Season: 1, Episode: 1})
	if len(cp) != 0 {
		t.Fatalf("expected Edgerunners S1 to reject Edgerunners 2, got %+v", cp)
	}

	// 4. TV series must not match 1-episode movie entry ("泰迪熊" 正片)
	ted := rankDanmakuCandidates([]DanmakuAnime{
		{Title: "泰迪熊", Source: "bili", Episodes: []DanmakuEpisode{{Key: "b:m", Title: "正片", Episode: 1}}},
	}, DanmakuIdentity{Title: "泰迪熊", AltTitle: "Ted", IsMovie: false, Season: 1, Episode: 1})
	if len(ted) != 0 {
		t.Fatalf("expected Ted TV series to reject 1-episode movie entry, got %+v", ted)
	}

	// 5. notscare.me single bogus header clock must be rejected
	shellHTML := `<html><body><header><p>00:02:28 Featured</p></header><main><p>No jump scares yet.</p></main></body></html>`
	if got := parseJumpScareHTML(strings.NewReader(shellHTML), "notscare"); len(got) != 0 {
		t.Fatalf("expected notscare single-clock shell page to yield 0 markers, got %+v", got)
	}
}

func TestMultiSeasonIdentityAndRankingHardening(t *testing.T) {
	// 1. CachedPosterForPath must not inherit a bogus poster matched to library root "影视库"
	tm := &TMDB{entries: map[string]*Poster{
		"影视库": {Kind: "movie", ID: 1160594, Title: "影视库", Name: "影视库", Dir: "/115"},
	}}
	if p := tm.CachedPosterForPath("/115/影视库/越狱兔 (2006) {tmdb-13961}/越狱兔 第一季 (2006)/越狱兔 - S01E01.mp4"); p != nil {
		t.Fatalf("expected library root poster not to leak to child show, got %+v", p)
	}

	// 2. Movie without poster containing "(2002)" must stay IsMovie=true and not parse E2002
	spidey := ParseDanmakuIdentity("/115/影视库/蜘蛛侠合集/蜘蛛侠 (2002)/蜘蛛侠 (2002).mkv", nil)
	if !spidey.IsMovie || spidey.Episode != 1 {
		t.Fatalf("expected posterless movie with (2002) to be movie ep=1, got %+v", spidey)
	}

	// 3. Explicit S01E01 must override mismatched movie poster and cut episode title
	bakuman := ParseDanmakuIdentity("/115/影视库/爆漫王。/爆漫王。 (2010)/爆漫王。 第一季 (2010)/爆漫王。 - S01E10 - 10与2.mkv", nil)
	if bakuman.IsMovie || bakuman.Season != 1 || bakuman.Episode != 10 || strings.Contains(bakuman.Title, "10与2") {
		t.Fatalf("unexpected identity for posterless episode: %+v", bakuman)
	}

	// 4. S04E00 must stay Episode=0, and Blu-ray extras must set IsExtra=true
	ep0 := ParseDanmakuIdentity("/115/影视库/东京喰种 (2014)/S04/东京喰种 - S04E00.mkv", &Poster{Kind: "tv", Title: "东京喰种"})
	if ep0.Season != 4 || ep0.Episode != 0 {
		t.Fatalf("expected S04E00 to parse season=4 ep=0, got %+v", ep0)
	}
	extra := ParseDanmakuIdentity("/115/影视库/黑色五叶草 (2017)/黑色五叶草 第一季 (2017)/特典/NCOP&NCED/[DBD-Raws][黑色五叶草][NCOP9].mkv", &Poster{Kind: "tv", Title: "黑色五叶草"})
	if !extra.IsExtra || extra.Episode != 0 {
		t.Fatalf("expected NCOP extra to set IsExtra=true ep=0, got %+v", extra)
	}

	// 5. Post-season subtitle "我独自升级 第二季 -起于暗影-" must match S02
	sl := rankDanmakuCandidates([]DanmakuAnime{
		{Title: "我独自升级 第二季 -起于暗影-", Source: "bili", Episodes: []DanmakuEpisode{{Key: "b:1", Title: "第1集", Episode: 1}, {Key: "b:2", Title: "第2集", Episode: 2}}},
	}, DanmakuIdentity{Title: "我独自升级", Season: 2, Episode: 1})
	if len(sl) == 0 {
		t.Fatalf("expected Solo Leveling S02 to match post-season subtitled candidate")
	}

	// 6. Season-specific arc "鬼灭之刃 游郭篇" must match Bilibili "鬼灭之刃 游郭篇" for S03
	ds := rankDanmakuCandidates([]DanmakuAnime{
		{Title: "鬼灭之刃 游郭篇", Source: "bili", Episodes: []DanmakuEpisode{{Key: "b:1", Title: "第1集", Episode: 1}, {Key: "b:2", Title: "第2集", Episode: 2}}},
	}, DanmakuIdentity{Title: "鬼灭之刃 游郭篇", SeriesTitle: "鬼灭之刃", Season: 3, Episode: 1})
	if len(ds) == 0 {
		t.Fatalf("expected Demon Slayer S03 arc title to match Bilibili arc title")
	}

	// 7. S02E25 must never fall back to Season 1 E25
	s1eps := make([]DanmakuEpisode, 25)
	for i := range s1eps {
		s1eps[i] = DanmakuEpisode{Key: fmt.Sprintf("d:%d", i+1), Title: fmt.Sprintf("第%d话", i+1), Episode: i + 1}
	}
	bm := rankDanmakuCandidates([]DanmakuAnime{
		{Title: "爆漫王", Source: "dandan_mirror", Episodes: s1eps},
	}, DanmakuIdentity{Title: "爆漫王。", Season: 2, Episode: 25})
	if len(bm) != 0 {
		t.Fatalf("expected S02E25 not to match Season 1 E25, got %+v", bm)
	}

	// 8. Non-episode interview clip must be rejected
	ahs := rankDanmakuCandidates([]DanmakuAnime{
		{Title: "美国恐怖故事第四季", Source: "tencent", Episodes: []DanmakuEpisode{
			{Key: "t:1", Title: "《美国恐怖故事第四季》-主角们的采访", Episode: 1},
			{Key: "t:2", Title: "《美国恐怖故事第四季》-幕后花絮", Episode: 2},
		}},
	}, DanmakuIdentity{Title: "美国恐怖故事", Season: 4, Episode: 1})
	if len(ahs) != 0 {
		t.Fatalf("expected interview/BTS clip episodes to be rejected, got %+v", ahs)
	}

	// 9. Subtitle translation variant ("边缘行者" vs "边缘跑手 第一季") must match S01
	edge := rankDanmakuCandidates([]DanmakuAnime{
		{Title: "赛博朋克：边缘跑手 第一季", Source: "renren", Episodes: []DanmakuEpisode{{Key: "r:1", Title: "第1集", Episode: 1}, {Key: "r:2", Title: "第2集", Episode: 2}}},
	}, DanmakuIdentity{Title: "赛博朋克：边缘行者", Season: 1, Episode: 1})
	if len(edge) == 0 {
		t.Fatalf("expected Edgerunners S01 to match translation variant 边缘跑手 第一季")
	}

	// 10. CJK bare season digit without space ("爱情公寓3") must match S03
	ip := rankDanmakuCandidates([]DanmakuAnime{
		{Title: "爱情公寓3", Source: "iqiyi", Episodes: []DanmakuEpisode{{Key: "i:1", Title: "爱情公寓3第1集", Episode: 1}, {Key: "i:2", Title: "爱情公寓3第2集", Episode: 2}}},
	}, DanmakuIdentity{Title: "爱情公寓", Season: 3, Episode: 1})
	if len(ip) == 0 {
		t.Fatalf("expected 爱情公寓 S03 to match 爱情公寓3")
	}

	// 11. Spinoff folder under original show ("嗜血法医 (2006)/嗜血法医：杀魔新生 第一季") must not set SeriesTitle,
	// whereas colon-titled series with a space-separated season title ("赛博朋克：边缘行者 赛博朋克：边缘行者2") must preserve SeriesTitle.
	nbID := ParseDanmakuIdentity("/115/影视库/嗜血法医 (2006)/嗜血法医：杀魔新生 第一季 (2021)/嗜血法医：杀魔新生 - S01E01.mp4", &Poster{Kind: "tv", ID: 131927, Title: "嗜血法医：杀魔新生"})
	if nbID.SeriesTitle != "" {
		t.Fatalf("expected spinoff series not to inherit parent SeriesTitle, got %+v", nbID)
	}
	cp2ID := ParseDanmakuIdentity("/115/影视库/赛博朋克：边缘行者 (2022)/赛博朋克：边缘行者 第二季 (2026)/赛博朋克：边缘行者 - S02E01.mkv", &Poster{Kind: "tv", ID: 105248, Title: "赛博朋克：边缘行者 赛博朋克：边缘行者2", Season: 2})
	if cp2ID.SeriesTitle == "" {
		t.Fatalf("expected colon-titled series season poster to preserve SeriesTitle, got %+v", cp2ID)
	}

	// 12. Quality subdir ("鬼灭之刃 (2019)/4K 日语/鬼灭之刃 第二季 (2021)") must not set SeriesTitle="4K 日语"
	ds4k := ParseDanmakuIdentity("/115/影视库/鬼灭之刃 (2019)/4K 日语/鬼灭之刃 第二季 (2021)/鬼灭之刃 - S02E01.mkv", &Poster{Kind: "tv", ID: 85937, Title: "鬼灭之刃"})
	if ds4k.SeriesTitle != "" {
		t.Fatalf("expected 4K quality subdir not to pollute SeriesTitle, got %+v", ds4k)
	}

	// 13. Split-episode numbering ("1上"/"1下", "11上"/"11下") and anti-off-by-one fallback
	if got := extractEpisodeNum("11上", 12); got != 11 {
		t.Fatalf("expected 11上 -> 11, got %d", got)
	}
	if got := extractEpisodeNum("11下", 13); got != 0 {
		t.Fatalf("expected 11下 -> 0, got %d", got)
	}
	splitAnime := DanmakuAnime{
		Title:  "鬼灭之刃 刀匠村篇",
		Source: "bili",
		Episodes: []DanmakuEpisode{
			{Key: "b:1a", Title: "1上 某人的梦（上）", Episode: extractEpisodeNum("1上", 1)},
			{Key: "b:1b", Title: "1下 某人的梦（下）", Episode: extractEpisodeNum("1下", 2)},
			{Key: "b:2", Title: "2 缘一零式", Episode: extractEpisodeNum("2", 3)},
			{Key: "b:10", Title: "10 恋柱 甘露寺蜜璃", Episode: extractEpisodeNum("10", 11)},
			{Key: "b:11a", Title: "11上 连结的羁绊（上）", Episode: extractEpisodeNum("11上", 12)},
			{Key: "b:11b", Title: "11下 连结的羁绊（下）", Episode: extractEpisodeNum("11下", 13)},
		},
	}
	ds11 := rankDanmakuCandidates([]DanmakuAnime{splitAnime}, DanmakuIdentity{Title: "鬼灭之刃 刀匠村篇", SeriesTitle: "鬼灭之刃", Season: 4, Episode: 11})
	if len(ds11) == 0 || ds11[0].ep.Key != "b:11a" {
		t.Fatalf("expected S04E11 to pick 11上 (b:11a) instead of episode 10, got %+v", ds11)
	}
}

func TestMovieDanmakuRejectsShortPrefixSeriesAndDeduplicatesSources(t *testing.T) {
	if got := joinUniqueDanmakuSources([]string{"bili", "bili"}); got != "bili" {
		t.Fatalf("expected deduplicated bili, got %q", got)
	}
	if got := joinUniqueDanmakuSources([]string{"bili+bili", "renren"}); got != "bili+renren" {
		t.Fatalf("expected bili+renren, got %q", got)
	}

	animes := []DanmakuAnime{
		{
			Title:  "复仇者",
			Source: "renren",
			Episodes: []DanmakuEpisode{
				{Key: "renren:ep:1", Title: "第1集", Episode: 1},
			},
		},
		{
			Title:  "复仇者联盟",
			Source: "renren",
			Episodes: []DanmakuEpisode{
				{Key: "renren:mini:1", Title: "第1集", Episode: 1},
				{Key: "renren:mini:2", Title: "第2集", Episode: 2},
			},
		},
		{
			Title:  "复仇者联盟",
			Source: "bili",
			Episodes: []DanmakuEpisode{
				{Key: "bili:ep:66886:254642", Title: "原版", Episode: 0},
				{Key: "bili:ep:66887:254643", Title: "中文", Episode: 0},
			},
		},
	}
	ranked := rankDanmakuCandidates(animes, DanmakuIdentity{
		Title:    "复仇者联盟",
		AltTitle: "The Avengers",
		IsMovie:  true,
		Episode:  1,
		TMDBID:   24428,
	})
	if len(ranked) != 1 || ranked[0].anime.Source != "bili" || ranked[0].ep.Key != "bili:ep:66886:254642" {
		t.Fatalf("expected only bili movie 原版 to match 复仇者联盟, got %+v", ranked)
	}
}

func TestHighEnergyRequiresSupportedGenre(t *testing.T) {
	var burst []DanmakuItem
	for i := range 40 {
		burst = append(burst, DanmakuItem{Time: 120 + float64(i)/10, Text: "前方高能"})
	}
	if len(DetectDanmakuHighEnergy(burst, false)) != 0 {
		t.Error("a keyword spike bypassed the genre gate")
	}
	curated := []HighEnergyMarker{{At: 45, Source: "notscare"}}
	for _, p := range []*Poster{nil, {}, {Genres: []string{"动画", "奇幻"}}, {Genres: []string{"犯罪", "动作", "剧情"}}} {
		if got := BuildHighEnergyTimelineWithCurated(p, curated, burst); len(got) > 0 {
			t.Errorf("unexpected warning for unsupported genre: %+v", got)
		}
	}
	for _, genre := range []string{"恐怖", " Horror ", "惊悚", "Thriller", "悬疑", " Mystery ", "Suspense"} {
		p := &Poster{Genres: []string{"剧情", genre}}
		if len(BuildHighEnergyTimelineWithCurated(p, nil, nil)) != 0 {
			t.Errorf("genre alone triggered a warning for %q", genre)
		}
		if len(BuildHighEnergyTimelineWithCurated(p, nil, burst)) == 0 || len(BuildHighEnergyTimelineWithCurated(p, curated, nil)) == 0 {
			t.Errorf("lost valid warning markers for %q", genre)
		}
	}
}
