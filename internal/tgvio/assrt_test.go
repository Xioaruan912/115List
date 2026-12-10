package tgvio

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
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
