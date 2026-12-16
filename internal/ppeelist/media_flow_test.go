package ppeelist

import (
	"context"
	"testing"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/core"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/repository"
)

func TestMediaFlowReview(t *testing.T) {
	for _, action := range []string{"ignore", "set_role"} {
		t.Run(action, func(t *testing.T) {
			tm := filmsTMDB(t, nil, nil)
			const name = "Solaris (1972)"
			targets := []ReviewTarget{{Dir: "/lib", Name: name}}
			_, pending := tm.Lookup("/lib", []string{name})
			if pending != 1 {
				t.Fatal("expected pending before review")
			}
			if n, err := tm.ResolveReview(context.Background(), ResolveRequest{Action: action, Role: "collection_dir", Targets: targets}); err != nil || n != 1 {
				t.Fatal(n, err)
			}
			// A request already in flight completes after the admin decision.
			tm.mu.Lock()
			tm.storeEntryLocked("/lib", name, &Poster{ID: 593, Kind: "movie", Name: name, Dir: "/lib"}, "", "", "", 80, "bg-lookup")
			tm.mu.Unlock()
			if err := tm.index.SaveNow(); err != nil {
				t.Fatal(err)
			}
			for _, restart := range []bool{false, true} {
				if restart {
					dir := tm.dir
					tm = filmsTMDB(t, nil, nil)
					tm.index, _ = repository.OpenIndex(dir)
					tm.entries[Key(name)] = &Poster{ID: 593, Kind: "movie", Name: name, Dir: "/lib"}
					tm.hydratePathIndex()
				}
				out, queued := tm.Lookup("/lib", []string{name})
				rec := tm.index.Get(core.SpaceOrdinary, "/lib", name)
				if len(out) > 0 || queued != 0 || len(tm.Library()) != 0 || rec == nil || action == "ignore" && !rec.Ignored || action == "set_role" && rec.Role != core.RoleCollectionDir {
					t.Fatalf("restart=%t, found=%v, pending=%d, record=%+v", restart, out, queued, rec)
				}
			}
			if action == "ignore" {
				tm.ResolveReview(context.Background(), ResolveRequest{Action: "unignore", Targets: targets})
				if _, n := tm.Lookup("/lib", []string{name}); n != 1 {
					t.Fatal("unignore must allow lookup")
				}
			}
		})
	}
}

func TestMediaFlowMoveAndPlan(t *testing.T) {
	tm := filmsTMDB(t, nil, nil)
	const n = "Film.mkv"
	tm.Set(n, "/lib/old/child", &Poster{ID: 101, Title: "Title A", Kind: "movie", Year: 2023})
	tm.RenamedDir("/lib/old", "/lib/new")
	tm.Set(n, "/lib/B", &Poster{ID: 202, Title: "Title B", Kind: "movie", Year: 2024})
	if tm.entryAt("/lib/old/child", n) != nil {
		t.Error("stale old path")
	}
	if p := tm.entryAt("/lib/new/child", n); p == nil || p.ID != 101 {
		t.Error("missing new path")
	}
	p, err := tm.PlanFiles(context.Background(), "/lib/new/child", []RenameEntry{{Name: n, Size: 2000000000}}, []string{n}, 0)
	if err != nil || len(p.Items) != 1 || p.Items[0].New != "Title A (2023).mkv" {
		t.Errorf("manual override lost: %+v %v", p, err)
	}
	if err := tm.index.SaveNow(); err != nil {
		t.Fatal(err)
	}
	idx, _ := repository.OpenIndex(tm.dir)
	if got := idx.Get(core.SpaceOrdinary, "/lib/new/child", n); got == nil || got.ID != 101 {
		t.Error("index mismatch")
	}
}

func TestMediaFlowLegacy(t *testing.T) {
	tm := filmsTMDB(t, nil, nil)
	const n = "Solaris"
	tm.storeEntryLocked("/lib/B", n, &Poster{ID: 202, Kind: "movie", Dir: "/lib/B", Name: n}, "", "", "", 80, "")
	tm.entries[Key(n)] = &Poster{Manual: true, Name: n, ID: 101, Kind: "movie"}
	if got := tm.entryAt("/lib/B", n); got == nil || got.ID != 202 {
		t.Error("unscoped legacy record shadowed exact path")
	}
	if got := tm.entryAt("/lib/C", n); got != nil {
		t.Error("ambiguous legacy record leaked")
	}
}

func TestMediaFlowFansub(t *testing.T) {
	tm := filmsTMDB(t, nil, nil)
	for _, name := range []string{"[ANi] 葬送的芙莉莲 - 31 [1080P].mkv", "[Fansub] Show - 171.mkv"} {
		if _, pending := tm.Lookup("/lib/Show", []string{name}); pending != 0 {
			t.Errorf("standalone lookup for %s", name)
		}
	}
	if _, pending := tm.Lookup("/lib", []string{"[Group] Movie (2024).mkv"}); pending != 1 {
		t.Error("film lost")
	}
}

func TestMediaFlowEpisodeOrganize(t *testing.T) {
	tm := filmsTMDB(t, nil, nil)
	const n = "Dexter.New.Blood.S01E03.1080p.BluRay.x265-GROUP"
	tm.Set("Dexter (2006)", "/lib", &Poster{ID: 1405, Kind: "tv", Title: "Dexter", Year: 2006})
	tm.Set("杀魔新生 (2021)", "/lib", &Poster{ID: 131927, Kind: "tv", Title: "杀魔新生", Original: "Dexter: New Blood", Year: 2021})
	for _, name := range []string{n, n + ".mkv"} {
		if out, pending := tm.Lookup("/lib", []string{name}); len(out) != 0 || pending != 0 {
			t.Fatal("poster lookup leaked")
		}
		if p := tm.EpisodeSeries("/lib", name); p == nil || p.ID != 131927 {
			t.Fatalf("wrong episode identity: %+v", p)
		}
	}
	tm.Set("Other", "/lib", &Poster{ID: 777, Kind: "tv", Title: "Dexter New Blood"})
	if tm.EpisodeSeries("/lib", n) != nil || tm.EpisodeSeries("/lib", "S01E03.mkv") != nil {
		t.Fatal("ambiguous title matched")
	}
	tm.storeEntryLocked("/lib", n, &Poster{ID: 131927, Name: n, Dir: "/lib", Title: "New Blood", Kind: "tv"}, "", "", "", 90, "")
	if p := tm.EpisodeSeries("/lib", n); p == nil || p.ID != 131927 {
		t.Fatal("exact cached episode was lost")
	}
	if len(tm.Library()) != 3 {
		t.Fatal("episode became library work")
	}
	if tm.CanAutoOrganize("/lib/Subs") || tm.CanAutoOrganize("/lib/周星驰电影合集") {
		t.Fatal("unsafe auto organize")
	}
}

func TestMediaFlowReviewSurvivesRescanAndRename(t *testing.T) {
	tm := filmsTMDB(t, nil, nil)
	name := "Ignore Me"
	target := ReviewTarget{Dir: "/lib", Name: name}
	tm.ResolveReview(context.Background(), ResolveRequest{Action: "ignore", Targets: []ReviewTarget{target}})
	tm.Reset("auto")
	tm.ForgetMissing("/lib", nil)
	tm.Renamed("/lib", name, "Still Ignored", "/lib")
	if tm.CanAutoOrganize("/lib/Still Ignored") {
		t.Fatal("ignore lost on rename")
	}
	if _, q := tm.Lookup("/lib", []string{"Still Ignored"}); q != 0 {
		t.Fatal("review lost")
	}
	tm.Set("Still Ignored", "/lib", &Poster{ID: 42, Kind: "movie"})
	if p := tm.entryAt("/lib", "Still Ignored"); p == nil || p.ID != 42 {
		t.Fatal("explicit manual assignment must win")
	}
}
func TestMediaFlowVariety(t *testing.T) {
	if _, n := varietyEpisode("舞台 第12期 上期.mp4"); n != 12 {
		t.Fatalf("issue=%d", n)
	}
	if _, n := ParseEpisode("舞台 第12期 上期.mp4"); n != 0 {
		t.Fatal("variety leaked into series")
	}
}

func TestMediaFlowSeasonTarget(t *testing.T) {
	tm := filmsTMDB(t, nil, nil)
	parent := Poster{ID: 1405, Kind: "tv", Dir: "/lib", Name: "Dexter (2006)", Title: "Dexter", Year: 2006}
	if !tm.AcceptSeasonChild(parent, "Season 1", 1) {
		t.Fatal("lost ordinary season")
	}
	for _, name := range []string{"Dexter.New.Blood.S01", "Dexter.S01E01", "Dexter (2021) S01", "Season 2"} {
		if tm.AcceptSeasonChild(parent, name, 1) {
			t.Fatalf("invalid target %q", name)
		}
	}
	tm.Set("Season 1", "/lib/Dexter (2006)", &Poster{ID: 131927, Kind: "tv"})
	if tm.AcceptSeasonChild(parent, "Season 1", 1) {
		t.Fatal("manual identity overridden")
	}
}

func TestShouldShowInLibraryAndDomainPredicates(t *testing.T) {
	if ShouldShowInLibrary("/影视库/黑袍纠察队", "Subs", "/影视库/黑袍纠察队/Subs", false) {
		t.Fatal("non-manual Subs folder must not enter library")
	}
	if ShouldShowInLibrary("/影视库/星际穿越 (2014)", "Disc", "/影视库/星际穿越 (2014)/Disc", false) {
		t.Fatal("non-manual Disc folder must not enter library")
	}
	if ShouldShowInLibrary("/影视库", "周星驰电影合集", "/影视库/周星驰电影合集", false) {
		t.Fatal("non-manual collection folder must not enter library")
	}
	if !ShouldShowInLibrary("/影视库", "Extras", "/影视库/Extras", true) {
		t.Fatal("explicit manual match at top-level folder must remain visible in library")
	}
	if !ShouldShowInLibrary("/影视库", "Proof", "/影视库/Proof", true) {
		t.Fatal("explicit manual match for Proof at top-level folder must remain visible in library")
	}
	if ShouldShowInLibrary("/影视库/某片/Subs", "zh.srt", "/影视库/某片/Subs/zh.srt", true) {
		t.Fatal("item nested inside Subs ancestor must never surface in library")
	}
	if !HasUHDTag("Movie_2160p_HDR.mkv") {
		t.Fatal("expected HasUHDTag to detect 2160p")
	}
	if HasUHDTag("Movie_1080p.mkv") {
		t.Fatal("unexpected HasUHDTag match on 1080p")
	}
	if !HasExplicitYearSuffix("/影视库/星际穿越 (2014)") {
		t.Fatal("expected HasExplicitYearSuffix to detect (2014)")
	}
	if HasExplicitYearSuffix("/影视库/星际穿越") {
		t.Fatal("unexpected HasExplicitYearSuffix match without year")
	}
}

func TestEnrichPosterFromMeta(t *testing.T) {
	dir := t.TempDir()
	tmdb := Posters(dir)
	tmdb.mu.Lock()
	tmdb.entries["星际穿越 (2014)"] = &Poster{
		Kind:  "movie",
		ID:    157336,
		Title: "星际穿越",
		Dir:   "/影视库",
		Name:  "星际穿越 (2014)",
	}
	tmdb.mu.Unlock()

	tmdb.EnrichPosterFromMeta("movie", 157336, &TitleMeta{
		Kind:          "movie",
		ID:            157336,
		Runtime:       169,
		Certification: "PG-13",
		Aliases:       []string{"星際效應", "Interstellar"},
		Directors:     []PersonCredit{{ID: 525, Name: "克里斯托弗·诺兰"}},
		Cast:          []PersonCredit{{ID: 10297, Name: "马修·麦康纳"}},
	})

	tmdb.mu.Lock()
	got := tmdb.entries["星际穿越 (2014)"]
	tmdb.mu.Unlock()
	if got.Runtime != 169 || got.Certification != "PG-13" {
		t.Fatalf("unexpected enriched fields: %+v", got)
	}
	if len(got.People) != 2 || got.People[0] != "克里斯托弗·诺兰" || len(got.Aliases) != 2 {
		t.Fatalf("unexpected people/aliases: %+v", got)
	}

	tmdb.mu.Lock()
	tmdb.entries["嗜血法医 (2006)"] = &Poster{Kind: "tv", ID: 1405, Title: "嗜血法医", Name: "嗜血法医 (2006)", Dir: "/115/剧集", Manual: true}
	tmdb.byPath["ordinary:/115/剧集/嗜血法医 (2006)"] = tmdb.entries["嗜血法医 (2006)"]
	tmdb.mu.Unlock()
	tmdb.EnrichPosterFromMeta("tv", 1405, &TitleMeta{
		Kind:          "tv",
		ID:            1405,
		SeriesStatus:  NormalizeSeriesStatus("Ended", "Scripted"),
		TotalSeasons:  8,
		TotalEpisodes: 96,
		Certification: "TV-MA",
	})
	tmdb.mu.Lock()
	tvGot := tmdb.entries["嗜血法医 (2006)"]
	tmdb.mu.Unlock()
	if tvGot.SeriesStatus != "ended" || tvGot.TotalSeasons != 8 || tvGot.TotalEpisodes != 96 || tvGot.Certification != "TV-MA" {
		t.Fatalf("unexpected enriched TV fields: %+v", tvGot)
	}
	if NormalizeSeriesStatus("Returning Series", "Miniseries") != "miniseries" {
		t.Fatal("expected miniseries status")
	}
}
