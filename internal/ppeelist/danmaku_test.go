package ppeelist

import (
	"bytes"
	"compress/flate"
	"compress/zlib"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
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
