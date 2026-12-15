package ppeelist

import (
	"context"
	"testing"
)

// TestMediaRegressionAuxSubsAndEpisodeDirs reproduces the production Dexter: New Blood
// Subs/RARBG anomaly:
// 1. "Subs" inside a release folder must never match movie 1054041 ("Subs") or enter TMDB queue.
// 2. Extensionless episode folders ("Dexter.New.Blood.S01E03...RARBG[eztv.re]") inside Subs
//    or anywhere else must never enter standalone work poster lookup or Stats().Unmatched.
func TestMediaRegressionAuxSubsAndEpisodeDirs(t *testing.T) {
	tm := filmsTMDB(t, nil, nil)
	tm.http.Transport = rawTMDB{
		"search/movie": `{"results":[{"id":1054041,"title":"Subs","release_date":"2022-01-01"}]}`,
		"search/tv":    `{"results":[]}`,
		"search/multi": `{"results":[]}`,
	}
	releaseDir := "/lib/嗜血法医 (2006)/嗜血法医：杀魔新生 第一季 (2021)/Dexter.New.Blood.S01.1080p.BluRay.x265[eztv.re]"
	found, pending := tm.Lookup(releaseDir, []string{"Subs", "Dexter.New.Blood.S01E01.1080p.BluRay.x265[eztv.re].mkv"})
	if pending != 0 {
		t.Fatalf("expected 0 pending lookups for Subs + episode file, got %d", pending)
	}
	if _, ok := found["Subs"]; ok {
		t.Fatalf("Subs must not match a poster: %+v", found["Subs"])
	}

	subsDir := releaseDir + "/Subs"
	rarbgDirs := []string{
		"Dexter.New.Blood.S01E03.1080p.BluRay.x265-RARBG[eztv.re]",
		"Dexter.New.Blood.S01E04.1080p.BluRay.x265-RARBG[eztv.re]",
		"Dexter.New.Blood.S01E05.1080p.BluRay.x265-RARBG[eztv.re]",
		"Dexter.New.Blood.S01E06.1080p.BluRay.x265-RARBG[eztv.re]",
		"Dexter.New.Blood.S01E08.1080p.BluRay.x265-RARBG[eztv.re]",
		"Dexter.New.Blood.S01E09.1080p.BluRay.x265-RARBG[eztv.re]",
		"Dexter.New.Blood.S01E10.1080p.BluRay.x265-RARBG[eztv.re]",
	}
	_, pending = tm.Lookup(subsDir, rarbgDirs)
	if pending != 0 {
		t.Fatalf("expected 0 pending lookups inside Subs, got %d", pending)
	}
	if st := tm.Stats(); len(st.Unmatched) != 0 {
		t.Fatalf("expected 0 unmatched works for Subs children, got %v", st.Unmatched)
	}

	// Even outside Subs, an extensionless directory with an explicit SxxEyy tag
	// must not be queued as a standalone work poster.
	_, pending = tm.Lookup("/lib/嗜血法医：杀魔新生 (2021)", []string{"Dexter.New.Blood.S01E03.1080p.BluRay.x265-RARBG"})
	if pending != 0 {
		t.Fatalf("expected 0 pending lookups for explicit single-episode directory, got %d", pending)
	}
}

// TestMediaRegressionSpinOffNotHijackedByParent reproduces the Dexter (2006) ->
// Dexter: New Blood (2021) false inheritance bug in both lookupIn/strayLocked and PlanRenameIn.
func TestMediaRegressionSpinOffNotHijackedByParent(t *testing.T) {
	tm := filmsTMDB(t, nil, nil)
	tm.http.Transport = rawTMDB{
		"tv/1405":             `{"id":1405,"name":"嗜血法医","original_name":"Dexter","first_air_date":"2006-10-01","seasons":[{"season_number":1,"episode_count":12,"air_date":"2006-10-01"}]}`,
		"tv/131927":           `{"id":131927,"name":"嗜血法医：杀魔新生","original_name":"Dexter: New Blood","poster_path":"/nb.jpg","first_air_date":"2021-11-07","seasons":[{"season_number":1,"episode_count":10,"air_date":"2021-11-07"}]}`,
		"tv/131927/season/1":  `{"season_number":1,"name":"第 1 季","poster_path":"/nb_s1.jpg","air_date":"2021-11-07"}`,
		"tv/1405/season/1":    `{"season_number":1,"name":"第 1 季","poster_path":"/dx_s1.jpg","air_date":"2006-10-01"}`,
		"search/tv":           `{"results":[{"id":131927,"name":"嗜血法医：杀魔新生","original_name":"Dexter: New Blood","poster_path":"/nb.jpg","first_air_date":"2021-11-07"}]}`,
		"search/multi":        `{"results":[{"media_type":"tv","id":131927,"name":"嗜血法医：杀魔新生","original_name":"Dexter: New Blood","poster_path":"/nb.jpg","first_air_date":"2021-11-07"}]}`,
	}
	tm.entries[Key("嗜血法医 (2006)")] = &Poster{
		Kind: "tv", ID: 1405, Title: "嗜血法医", Original: "Dexter", Year: 2006,
		Name: "嗜血法医 (2006)", Dir: "/lib", Rev: cleanerRev,
	}
	// Pre-populate polluted spin-off entry as seen in production (erroneously pointing to 1405).
	tm.entries[Key("嗜血法医：杀魔新生 第一季 (2021)")] = &Poster{
		Kind: "tv", ID: 1405, Title: "嗜血法医", Year: 2006, Season: 1,
		Name: "嗜血法医：杀魔新生 第一季 (2021)", Dir: "/lib/嗜血法医 (2006)", Rev: cleanerRev,
	}

	p, err := tm.resolve(context.Background(), "嗜血法医：杀魔新生 第一季 (2021)", "/lib/嗜血法医 (2006)")
	if err != nil {
		t.Fatalf("resolve spin-off: %v", err)
	}
	if p == nil || p.None || p.ID != 131927 || p.Season != 1 {
		t.Fatalf("expected spin-off TV 131927 S1, got %+v", p)
	}

	// PlanRenameIn under parent series must also preserve spin-off identity instead of forcing 1405.
	plan, err := tm.PlanRenameIn(
		context.Background(),
		"/lib/嗜血法医 (2006)/嗜血法医：杀魔新生 第一季 (2021)",
		[]RenameEntry{{Name: "Dexter.New.Blood.S01E01.1080p.mkv", Size: 100}},
		0,
		&RenameInherit{Kind: "tv", ID: 1405},
	)
	if err != nil {
		t.Fatalf("PlanRenameIn spin-off: %v", err)
	}
	if plan.Subject == nil || plan.Subject.ID != 131927 {
		t.Fatalf("expected PlanRenameIn subject 131927, got %+v (inherited=%v)", plan.Subject, plan.Inherited)
	}
}

// TestMediaRegressionCollectionAndCategoryDirs ensures collection/category folders
// like 周星驰电影合集, 漫威动画, and 蜘蛛侠系列 (...) are never mis-matched as single movies
// and never pollute unmatched works.
func TestMediaRegressionCollectionAndCategoryDirs(t *testing.T) {
	tm := filmsTMDB(t, nil, nil)
	tm.http.Transport = rawTMDB{
		"search/movie": `{"results":[{"id":557,"title":"蜘蛛侠","release_date":"2002-05-03"}]}`,
		"search/multi": `{"results":[{"media_type":"movie","id":557,"title":"蜘蛛侠","release_date":"2002-05-03"}]}`,
	}
	found, pending := tm.Lookup("/lib", []string{"周星驰电影合集", "漫威动画"})
	if pending != 0 {
		t.Fatalf("expected 0 pending work lookups for collection/category dirs, got %d", pending)
	}
	for _, name := range []string{"周星驰电影合集", "漫威动画"} {
		if p := found[name]; p != nil && !p.None && p.Kind == "movie" {
			t.Fatalf("%s must not match a single movie: %+v", name, p)
		}
	}
	found2, pending2 := tm.Lookup("/lib/蜘蛛侠合集", []string{"蜘蛛侠系列 (三部曲 + 超凡 + 漫威 +动画)"})
	if pending2 != 0 {
		t.Fatalf("expected 0 pending single-movie lookup for 蜘蛛侠系列 box, got %d", pending2)
	}
	if p := found2["蜘蛛侠系列 (三部曲 + 超凡 + 漫威 +动画)"]; p != nil && p.ID == 557 {
		t.Fatalf("蜘蛛侠系列 box must not match single movie 557: %+v", p)
	}
	if st := tm.Stats(); len(st.Unmatched) != 0 {
		t.Fatalf("collection/category dirs must not enter unmatched works: %v", st.Unmatched)
	}
}

// TestMediaRegressionCrossDirIsolationAndPartialLookup verifies that identical child
// folder names under different parents never overwrite each other and partial lookups
// never delete sibling entries.
func TestMediaRegressionCrossDirIsolationAndPartialLookup(t *testing.T) {
	tm := filmsTMDB(t, nil, nil)
	tm.Set("Season 1", "/lib/剧A", &Poster{Kind: "tv", ID: 101, Title: "剧A", Season: 1})
	tm.Set("Season 1", "/lib/剧B", &Poster{Kind: "tv", ID: 202, Title: "剧B", Season: 1})
	tm.Set("电影甲 (2020)", "/lib", &Poster{Kind: "movie", ID: 301, Title: "电影甲", Year: 2020})
	// Simulate an auto sibling in /lib
	tm.Set("电影乙 (2021)", "/lib", &Poster{Kind: "movie", ID: 302, Title: "电影乙", Year: 2021})
	if e := tm.entryAt("/lib", "电影乙 (2021)"); e != nil {
		e.Manual = false
	}

	gotA, _ := tm.Lookup("/lib/剧A", []string{"Season 1"})
	gotB, _ := tm.Lookup("/lib/剧B", []string{"Season 1"})
	if gotA["Season 1"] == nil || gotA["Season 1"].ID != 101 {
		t.Fatalf("/lib/剧A/Season 1 overwritten: %+v", gotA["Season 1"])
	}
	if gotB["Season 1"] == nil || gotB["Season 1"].ID != 202 {
		t.Fatalf("/lib/剧B/Season 1 overwritten: %+v", gotB["Season 1"])
	}

	// Partial lookup of only 电影甲 must not prune 电影乙 in /lib.
	_, _ = tm.Lookup("/lib", []string{"电影甲 (2020)"})
	if e := tm.entryAt("/lib", "电影乙 (2021)"); e == nil || e.ID != 302 {
		t.Fatalf("partial lookup pruned sibling entry 电影乙: %+v", e)
	}
}

func TestMediaRegressionLowConfidenceBlocksAutoOrganize(t *testing.T) {
	tm := filmsTMDB(t, []tmdbItem{film(888, "完全不同的电影", "2024-01-01", 0, "")}, nil)
	tm.entries[Key("模糊文件夹")] = &Poster{
		Kind: "movie", ID: 888, Title: "完全不同的电影", Year: 2024,
		Name: "模糊文件夹", Dir: "/lib", Rev: cleanerRev,
	}
	plan, err := tm.PlanRenameIn(context.Background(), "/lib/模糊文件夹", []RenameEntry{{Name: "video.mkv", Size: 100}}, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if plan.Need != "confirm" {
		t.Fatalf("expected plan.Need == confirm for low-confidence mismatch, got %q", plan.Need)
	}
}

