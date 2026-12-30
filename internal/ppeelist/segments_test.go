package ppeelist

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestParseProbeChaptersExplicitAndAnimeFallback(t *testing.T) {
	raw := []RawProbeChapter{
		{StartTime: "0.0", EndTime: "110.0", Tags: struct {
			Title string `json:"title"`
		}{Title: "Avant"}},
		{StartTime: "110.0", EndTime: "200.5", Tags: struct {
			Title string `json:"title"`
		}{Title: "OP"}},
		{StartTime: "200.5", EndTime: "1260.0", Tags: struct {
			Title string `json:"title"`
		}{Title: "Part A"}},
		{StartTime: "1260.0", EndTime: "1350.0", Tags: struct {
			Title string `json:"title"`
		}{Title: "ED"}},
		{StartTime: "1350.0", EndTime: "1380.0", Tags: struct {
			Title string `json:"title"`
		}{Title: "Preview"}},
	}
	got := ParseProbeChapters(raw, 1380, true)
	if got.Intro == nil || got.Intro.Start != 110 || got.Intro.End != 200.5 || got.Intro.Source != "chapter" {
		t.Fatalf("unexpected intro: %+v", got.Intro)
	}
	if got.Outro == nil || got.Outro.Start != 1260 || got.Outro.End != 1350 {
		t.Fatalf("unexpected outro: %+v", got.Outro)
	}
	if got.Preview == nil || got.Preview.Start != 1350 || got.Preview.End != 1380 {
		t.Fatalf("unexpected preview: %+v", got.Preview)
	}

	// Cold-open US drama chapter labeled "Intro"
	usRaw := []RawProbeChapter{
		{StartTime: "0.0", EndTime: "126.0", Tags: struct {
			Title string `json:"title"`
		}{Title: "Cold Open"}},
		{StartTime: "126.0", EndTime: "228.0", Tags: struct {
			Title string `json:"title"`
		}{Title: "Opening Credits"}},
		{StartTime: "228.0", EndTime: "3100.0", Tags: struct {
			Title string `json:"title"`
		}{Title: "Main Episode"}},
	}
	us := ParseProbeChapters(usRaw, 3100, false)
	if us.Intro == nil || us.Intro.Start != 126 || us.Intro.End != 228 {
		t.Fatalf("unexpected US drama intro: %+v", us.Intro)
	}

	// Untitled generic 90s anime chapters match when isAnime=true, ignored when isAnime=false.
	untitled := []RawProbeChapter{
		{StartTime: "0.0", EndTime: "174.0", Tags: struct {
			Title string `json:"title"`
		}{Title: "Chapter 01"}},
		{StartTime: "174.0", EndTime: "264.0", Tags: struct {
			Title string `json:"title"`
		}{Title: "Chapter 02"}},
		{StartTime: "264.0", EndTime: "1277.0", Tags: struct {
			Title string `json:"title"`
		}{Title: "Chapter 03"}},
		{StartTime: "1277.0", EndTime: "1367.0", Tags: struct {
			Title string `json:"title"`
		}{Title: "Chapter 04"}},
	}
	animeSeg := ParseProbeChapters(untitled, 1430, true)
	if animeSeg.Intro == nil || animeSeg.Intro.Start != 174 || animeSeg.Intro.End != 264 {
		t.Fatalf("expected untitled anime OP, got %+v", animeSeg.Intro)
	}
	if animeSeg.Outro == nil || animeSeg.Outro.Start != 1277 || animeSeg.Outro.End != 1367 {
		t.Fatalf("expected untitled anime ED, got %+v", animeSeg.Outro)
	}
	liveSeg := ParseProbeChapters(untitled, 1430, false)
	if liveSeg.Intro != nil || liveSeg.Outro != nil {
		t.Fatalf("live action untitled chapters must not guess intro/outro: %+v", liveSeg)
	}
}

func TestResolveCloudSegmentsAniSkipAndIntroDB(t *testing.T) {
	introDBHits := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/anilist":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": map[string]any{
					"Page": map[string]any{
						"media": []map[string]any{
							{
								"id":         87528,
								"idMal":      33950,
								"format":     "SPECIAL",
								"seasonYear": 2016,
								"episodes":   1,
								"title":      map[string]string{"native": "ブラッククローバー", "english": "Black Clover: Jump Festa Special"},
							},
							{
								"id":         97940,
								"idMal":      34572,
								"format":     "TV",
								"seasonYear": 2017,
								"episodes":   170,
								"title":      map[string]string{"native": "ブラッククローバー", "english": "Black Clover"},
							},
						},
					},
				},
			})
		case r.URL.Path == "/v2/skip-times/34572/1":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"found": true,
				"results": []map[string]any{
					{"skipType": "op", "episodeLength": 1429.9, "interval": map[string]float64{"startTime": 173.927, "endTime": 263.917}},
					{"skipType": "ed", "episodeLength": 1435.9, "interval": map[string]float64{"startTime": 1276.963, "endTime": 1430.963}},
				},
			})
		case r.URL.Path == "/intro":
			introDBHits++
			if r.URL.Query().Get("imdb_id") == "tt0773262" {
				_ = json.NewEncoder(w).Encode(map[string]any{"start_sec": 126, "end_sec": 228})
				return
			}
			w.WriteHeader(http.StatusNotFound)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	store := newSegmentStore(filepath.Join(t.TempDir(), "media_segments.json"))
	store.aniListEndpoint = srv.URL + "/anilist"
	store.aniSkipBase = srv.URL
	store.introDBBase = srv.URL

	// 1. Anime hits TV series (MAL 34572), rejects 1-episode SPECIAL (33950)
	bcPath := "/115/影视库/黑色五叶草 (2017)/S01E01.mkv"
	bc := store.ResolveAndCacheCloud(context.Background(), bcPath, CloudSegmentQuery{
		Kind: "tv", TMDBID: 73223, Title: "黑色五叶草", Original: "ブラッククローバー", EnTitle: "Black Clover",
		Year: 2017, IsAnime: true, Season: 1, Episode: 1, Duration: 1430,
	})
	if bc.Intro == nil || bc.Intro.Start != 173.93 || bc.Intro.End != 263.92 || bc.Intro.Source != "aniskip" {
		t.Fatalf("unexpected Black Clover intro: %+v", bc.Intro)
	}
	if bc.Outro == nil || bc.Outro.Start != 1276.96 {
		t.Fatalf("unexpected Black Clover outro: %+v", bc.Outro)
	}

	// 2. Duration mismatch (>45s) rejects AniSkip interval cleanly
	badDur := store.ResolveAndCacheCloud(context.Background(), "/115/影视库/黑色五叶草 (2017)/S01E01-cut.mkv", CloudSegmentQuery{
		Kind: "tv", TMDBID: 73223, Title: "黑色五叶草", Original: "ブラッククローバー", EnTitle: "Black Clover",
		Year: 2017, IsAnime: true, Season: 1, Episode: 1, Duration: 1600,
	})
	if badDur.Intro != nil || badDur.Outro != nil {
		t.Fatalf("expected duration mismatch to reject AniSkip, got %+v", badDur)
	}

	// 3. IntroDB hit for Dexter S01E02
	dx := store.ResolveAndCacheCloud(context.Background(), "/115/影视库/嗜血法医 (2006)/S01E02.mkv", CloudSegmentQuery{
		Kind: "tv", TMDBID: 1405, IMDbID: "tt0773262", Season: 1, Episode: 2, Duration: 3100,
	})
	if dx.Intro == nil || dx.Intro.Start != 126 || dx.Intro.End != 228 || dx.Intro.Source != "introdb" {
		t.Fatalf("unexpected Dexter intro: %+v", dx.Intro)
	}

	// 4. IntroDB 404 negative cache avoids duplicate HTTP calls
	before := introDBHits
	_ = store.ResolveAndCacheCloud(context.Background(), "/115/影视库/missing/S01E01.mkv", CloudSegmentQuery{
		Kind: "tv", IMDbID: "tt9999999", Season: 1, Episode: 1, Duration: 2800,
	})
	_ = store.ResolveAndCacheCloud(context.Background(), "/115/影视库/missing/S01E01.mkv", CloudSegmentQuery{
		Kind: "tv", IMDbID: "tt9999999", Season: 1, Episode: 1, Duration: 2800,
	})
	if introDBHits-before != 1 {
		t.Fatalf("expected 1 IntroDB request due to negative cache, got %d", introDBHits-before)
	}
}

func TestInferSegmentsFromASS(t *testing.T) {
	ass := strings.Join([]string{
		"[Script Info]",
		"Title: Demo",
		"[Events]",
		"Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
		"Dialogue: 0,0:00:10.00,0:00:14.00,TopNote,,0,0,0,,Note should not match OP",
		"Dialogue: 0,0:01:25.00,0:01:35.00,OP-JP,,0,0,0,,line 1",
		"Dialogue: 0,0:01:36.00,0:02:10.00,OP-JP,,0,0,0,,line 2",
		"Dialogue: 0,0:02:11.00,0:02:55.00,OP-CN,,0,0,0,,line 3",
		"Dialogue: 0,0:10:00.00,0:10:05.00,RedText,,0,0,0,,Should not match ED",
		"Dialogue: 0,0:21:00.00,0:21:20.00,ED-JP,,0,0,0,,ed 1",
		"Dialogue: 0,0:21:21.00,0:21:55.00,ED-JP,,0,0,0,,ed 2",
		"Dialogue: 0,0:21:56.00,0:22:30.00,ED-CN,,0,0,0,,ed 3",
	}, "\n")
	seg := InferSegmentsFromASS(ass, 1440)
	if seg.Intro == nil || seg.Intro.Start != 85 || seg.Intro.End != 175 || seg.Intro.Source != "ass" {
		t.Fatalf("unexpected ASS intro: %+v", seg.Intro)
	}
	if seg.Outro == nil || seg.Outro.Start != 1260 || seg.Outro.End != 1350 || seg.Outro.Source != "ass" {
		t.Fatalf("unexpected ASS outro: %+v", seg.Outro)
	}
}

func TestInferSegmentsFromDanmaku(t *testing.T) {
	items := make([]DanmakuItem, 0, 40)
	for i := 0; i < 20; i++ {
		items = append(items, DanmakuItem{Time: float64(300 + i*10), Text: "剧情真好看"})
	}
	items = append(items,
		DanmakuItem{Time: 120, Text: "空降 03:48"},
		DanmakuItem{Time: 123, Text: "指路 03:50"},
		DanmakuItem{Time: 125, Text: "片头结束 3:49"},
		DanmakuItem{Time: 1320, Text: "完结撒花"},
		DanmakuItem{Time: 1321, Text: "撒花"},
		DanmakuItem{Time: 1322, Text: "下集再见"},
		DanmakuItem{Time: 1324, Text: "ED好听"},
		DanmakuItem{Time: 1326, Text: "本集完"},
	)
	seg := InferSegmentsFromDanmaku(items, 1440)
	if seg.Intro == nil || seg.Intro.Start != 118 || seg.Intro.End != 229 || seg.Intro.Source != "danmaku" {
		t.Fatalf("unexpected danmaku intro: %+v", seg.Intro)
	}
	if seg.Outro == nil || seg.Outro.Start != 1320 || seg.Outro.Source != "danmaku" {
		t.Fatalf("unexpected danmaku outro: %+v", seg.Outro)
	}
}

func TestSegmentStoreProfileIsolationAndPriority(t *testing.T) {
	store := newSegmentStore(filepath.Join(t.TempDir(), "media_segments.json"))
	ep := "/115/影视库/示例剧 (2024)/S01E01.mkv"

	store.RecordInferred(ep, MediaSegments{
		Intro: &SegmentRange{Start: 60, End: 150, Source: "danmaku", Confidence: 0.78},
	})
	store.RecordProbedChapters(ep, []RawProbeChapter{
		{StartTime: "100", EndTime: "190", Tags: struct {
			Title string `json:"title"`
		}{Title: "Opening"}},
	}, 2400, false)

	// Chapter beats danmaku.
	owner := store.ResolveForScope("u:1:p:", ep, 2400)
	if owner.Intro == nil || owner.Intro.Start != 100 || owner.Intro.End != 190 || owner.Intro.Source != "chapter" {
		t.Fatalf("expected chapter priority, got %+v", owner.Intro)
	}

	// Manual override for kids profile beats chapter ONLY for kids profile.
	store.SetManual("u:1:p:kids", ep, "intro", 80, 170, 0, 2400)
	kids := store.ResolveForScope("u:1:p:kids", ep, 2400)
	if kids.Intro == nil || kids.Intro.Start != 80 || kids.Intro.End != 170 || kids.Intro.Source != "manual" {
		t.Fatalf("expected manual override for kids profile, got %+v", kids.Intro)
	}
	ownerAfter := store.ResolveForScope("u:1:p:", ep, 2400)
	if ownerAfter.Intro == nil || ownerAfter.Intro.Source != "chapter" {
		t.Fatalf("owner profile must remain isolated from kids manual override: %+v", ownerAfter.Intro)
	}
}

func TestIsEpisodicMediaPathAndPrunesNonVideoKeys(t *testing.T) {
	tv := &Poster{Kind: "tv", ID: 73223, Title: "黑色五叶草", Cat: "anime"}
	if IsEpisodicMediaPath("/115/影视库/黑色五叶草 (2017)/黑色五叶草 第一季 (2017)/黑色五叶草 - S01E01.tc.ass", tv) {
		t.Fatal("subtitle sidecar must not be treated as episodic video")
	}
	if IsEpisodicMediaPath("/115/影视库/黑色五叶草 (2017)/黑色五叶草 第一季 (2017)/特典/SP/[DBD-Raws][黑色五叶草][SP][07].mkv", tv) {
		t.Fatal("bonus/SP subfolder video must not be treated as episodic")
	}
	if IsEpisodicMediaPath("/115/影视库/黑色五叶草 (2017)/黑色五叶草 第一季 (2017)/NCOP/01.mkv", tv) {
		t.Fatal("NCOP aux subfolder video must not be treated as episodic")
	}
	if !IsEpisodicMediaPath("/115/影视库/黑色五叶草 (2017)/黑色五叶草 第一季 (2017)/黑色五叶草 - S01E01.mkv", tv) {
		t.Fatal("regular episode mkv must be episodic")
	}

	file := filepath.Join(t.TempDir(), "media_segments.json")
	seed := `{"auto_by_path":{"/115/影视库/黑色五叶草 (2017)/S01E01.tc.ass":{"segments":{"episodic":true},"updated_at":1},"/115/影视库/黑色五叶草 (2017)/S01E01.mkv":{"segments":{"intro":{"start":10,"end":100,"source":"aniskip"},"episodic":true},"updated_at":1}}}`
	if err := os.WriteFile(file, []byte(seed), 0o600); err != nil {
		t.Fatal(err)
	}
	store := newSegmentStore(file)
	if _, leaked := store.data.AutoByPath["/115/影视库/黑色五叶草 (2017)/S01E01.tc.ass"]; leaked {
		t.Fatal("expected non-video .tc.ass key pruned on load")
	}
	if _, ok := store.data.AutoByPath["/115/影视库/黑色五叶草 (2017)/S01E01.mkv"]; !ok {
		t.Fatal("expected valid video key retained on load")
	}
}
