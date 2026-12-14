package tgvio

import (
	"bytes"
	"compress/flate"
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
