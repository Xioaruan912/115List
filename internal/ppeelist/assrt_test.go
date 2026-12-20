package ppeelist

import (
	"bytes"
	"context"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"golang.org/x/time/rate"
)

func TestMatchSeasonSubtitlesStrictSeasonAndPreference(t *testing.T) {
	videos := make([]string, 0, 12)
	for ep := 1; ep <= 12; ep++ {
		videos = append(videos, fmt.Sprintf("嗜血法医 - S01E%02d - 德克斯特.mkv", ep))
	}

	// Simulate an all-8-season 96-file pack + an English SRT competing with bilingual ASS for S01E02.
	var files []SubtitleFile
	for s := 1; s <= 8; s++ {
		for ep := 1; ep <= 12; ep++ {
			files = append(files, SubtitleFile{Name: fmt.Sprintf("Dexter.S%02dE%02d.1080p.BluRay.x265-RARBG.chs&eng.ass", s, ep)})
		}
	}
	files = append(files, SubtitleFile{Name: "Dexter.S01E02.eng.srt"})

	matches := MatchSeasonSubtitles(videos, files, 1)
	if len(matches) != 12 {
		t.Fatalf("expected 12 matched episodes, got %d", len(matches))
	}
	for i, m := range matches {
		wantSub := fmt.Sprintf("Dexter.S01E%02d.1080p.BluRay.x265-RARBG.chs&eng.ass", i+1)
		if m.File != wantSub {
			t.Fatalf("ep %d matched %q, want %q", i+1, m.File, wantSub)
		}
		if m.Season != 1 || m.Episode != i+1 {
			t.Fatalf("unexpected season/ep on %#v", m)
		}
	}
}

func TestSearchInDirIncludesSeasonQuery(t *testing.T) {
	var seenQueries []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenQueries = append(seenQueries, r.URL.Query().Get("q"))
		_ = json.NewEncoder(w).Encode(map[string]any{
			"status": 0,
			"sub": map[string]any{
				"subs": []map[string]any{
					{"id": 712427, "native_name": "嗜血法医 第一季 Dexter (2006)", "subtype": "ass", "lang": map[string]string{"desc": "双语"}},
					{"id": 999001, "native_name": "嗜血法医 第二季", "subtype": "srt", "lang": map[string]string{"desc": "简"}},
				},
			},
		})
	}))
	defer srv.Close()

	a := &Assrt{
		base:  srv.URL + "/",
		token: "test-token",
		http:  srv.Client(),
	}
	// Bypass rate limiter nil check by creating a non-nil limiter.
	a2 := Subtitles(t.TempDir())
	a2.base = a.base
	a2.token = a.token
	a2.http = a.http

	res, err := a2.SearchInDir(context.Background(), "嗜血法医 - S01E02 - 鳄鱼.mkv", "嗜血法医 第一季 (2006)", "")
	if err != nil {
		t.Fatalf("SearchInDir failed: %v", err)
	}
	if len(seenQueries) == 0 || seenQueries[0] != "嗜血法医 第一季" {
		t.Fatalf("expected first query '嗜血法医 第一季', got %v", seenQueries)
	}
	if len(res) < 2 || res[0].ID != 712427 {
		t.Fatalf("expected season 1 bilingual pack first, got %#v", res)
	}
	_ = url.Values{}
}

func TestAssrtEmptySeasonFallsBackToTitle(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Query().Get("q") {
		case "愚者之夜 第一季":
			fmt.Fprint(w, `{"status":0,"sub":{"subs":{}}}`)
		case "愚者之夜":
			fmt.Fprint(w, `{"status":0,"sub":{"subs":[{"id":123,"native_name":"愚者之夜"}]}}`)
		default:
			t.Errorf("unexpected query: %q", r.URL.Query().Get("q"))
			w.WriteHeader(400)
		}
	}))
	defer srv.Close()
	a := &Assrt{http: srv.Client(), base: srv.URL + "/", token: "test", limiter: rate.NewLimiter(rate.Inf, 1)}
	got, err := a.SearchInDir(context.Background(), "愚者之夜 - S01E01 - 彼岸花：放弃.mkv", "愚者之夜", "")
	if err != nil || len(got) != 1 || got[0].ID != 123 {
		t.Fatalf("fallback: got %v, err %v", got, err)
	}
}

func TestAssrtEmptyResultsEncodeAsList(t *testing.T) {
	for _, raw := range []string{"{}", "{ }", "[]", "null"} {
		t.Run(raw, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				fmt.Fprintf(w, `{"status":0,"sub":{"subs":%s}}`, raw)
			}))
			defer srv.Close()
			a := &Assrt{http: srv.Client(), base: srv.URL + "/", token: "test", limiter: rate.NewLimiter(rate.Inf, 1)}
			got, err := a.Search(context.Background(), "Example.S01E02.mkv", "")
			if err != nil || got == nil || len(got) != 0 {
				t.Fatalf("want empty list, got %#v, err %v", got, err)
			}
			if _, err = a.detail(context.Background(), 123); err != (AssrtError{20900}) {
				t.Fatalf("unexpected detail error: %v", err)
			}
		})
	}
	var answer assrtAnswer
	if json.Unmarshal([]byte(`{"sub":{"subs":{"invalid":true}}}`), &answer) == nil {
		t.Fatal("non-empty malformed result ignored")
	}
}

func TestSearchWithHintsKeepsEnglishSeasonPack(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Query().Get("q") {
		case "怪诞小镇 第二季":
			fmt.Fprint(w, `{"status":0,"sub":{"subs":{}}}`)
		case "怪诞小镇":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"status": 0,
				"sub": map[string]any{
					"subs": []map[string]any{
						{"id": 1001, "native_name": "怪诞小镇 S02E01 单集字幕", "subtype": "srt", "lang": map[string]string{"desc": "简"}},
						{"id": 678699, "native_name": "Gravity Falls.S02.1080P.BluRay 蓝光", "subtype": "ass", "lang": map[string]string{"desc": "双语"}},
					},
				},
			})
		default:
			fmt.Fprint(w, `{"status":0,"sub":{"subs":{}}}`)
		}
	}))
	defer srv.Close()
	a := &Assrt{http: srv.Client(), base: srv.URL + "/", token: "test", limiter: rate.NewLimiter(rate.Inf, 1)}
	res, err := a.SearchWithHints(
		context.Background(),
		"怪诞小镇 - S02E01 - 恐怖的大小.mkv",
		"怪诞小镇 第二季",
		"",
		SubtitleHints{Titles: []string{"怪诞小镇", "Gravity Falls"}, Season: 2, Episode: 1},
	)
	if err != nil {
		t.Fatalf("SearchWithHints failed: %v", err)
	}
	if len(res) != 2 || res[0].ID != 678699 || res[0].Provider != "射手网" {
		t.Fatalf("expected English bilingual season pack ranked #1, got %+v", res)
	}
}

func TestComputeXunleiCIDAndExternalRegistrySSRF(t *testing.T) {
	// Small file (<= 60KB): SHA1 over whole content.
	small := []byte("hello-xunlei-subtitle")
	wantSmall := sha1.Sum(small)
	gotSmall, err := ComputeXunleiCID(int64(len(small)), func(off, length int64) ([]byte, error) {
		return small[off : off+length], nil
	})
	if err != nil || gotSmall != strings.ToUpper(hex.EncodeToString(wantSmall[:])) {
		t.Fatalf("small CID mismatch: got=%q err=%v", gotSmall, err)
	}

	// Large file (> 60KB): SHA1 over 3 x 20KB slices.
	const size = 100 * 1024
	buf := bytes.Repeat([]byte("A"), size)
	copy(buf[size/3:], bytes.Repeat([]byte("B"), 20*1024))
	copy(buf[size-20*1024:], bytes.Repeat([]byte("C"), 20*1024))
	h := sha1.New()
	h.Write(buf[:20*1024])
	h.Write(buf[size/3 : size/3+20*1024])
	h.Write(buf[size-20*1024:])
	wantLarge := strings.ToUpper(hex.EncodeToString(h.Sum(nil)))
	gotLarge, err := ComputeXunleiCID(size, func(off, length int64) ([]byte, error) {
		return buf[off : off+length], nil
	})
	if err != nil || gotLarge != wantLarge {
		t.Fatalf("large CID mismatch: got=%q want=%q err=%v", gotLarge, wantLarge, err)
	}

	// SSRF host check.
	for _, bad := range []string{"http://127.0.0.1/a.srt", "https://evil.example.com/a.srt", "file:///etc/passwd"} {
		u, _ := url.Parse(bad)
		if IsAllowedExternalSubtitleURL(u) {
			t.Fatalf("expected SSRF block for %q", bad)
		}
	}
	for _, good := range []string{"https://subtitle.v.geilijiasu.com/abc.srt", "https://dl.subdl.com/s.zip", "https://cdn.115cdn.net/x.ass"} {
		u, _ := url.Parse(good)
		if !IsAllowedExternalSubtitleURL(u) {
			t.Fatalf("expected allowed URL for %q", good)
		}
	}

	reg := NewExternalSubtitleRegistry(nil)
	res := reg.Register(ExternalSubtitleCandidate{
		Provider: "迅雷",
		Name:     "Show.S01E01.chs.srt",
		Lang:     "简体中文",
		Format:   "srt",
		URL:      "http://127.0.0.1/forbidden.srt",
	})
	if res.ID < ExternalSubIDBase || res.DirectFile == "" {
		t.Fatalf("unexpected registered result: %+v", res)
	}
	if _, err := reg.Download(context.Background(), res.ID, res.DirectFile); err == nil {
		t.Fatal("expected SSRF rejection on download")
	}
}
