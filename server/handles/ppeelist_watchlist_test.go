package handles

import (
	"path/filepath"
	"testing"
)

func TestWatchlistStoreCRUD(t *testing.T) {
	dir := t.TempDir()
	s := newWatchlistStore(filepath.Join(dir, "watchlist.json"))

	got := s.add(1, WatchlistItem{Kind: "movie", ID: 157336, Title: "星际穿越", Year: 2014})
	if len(got) != 1 || got[0].Key != "movie:157336" {
		t.Fatalf("unexpected after add: %+v", got)
	}
	// Re-adding updates metadata without duplicating.
	got = s.add(1, WatchlistItem{Kind: "movie", ID: 157336, Title: "星际穿越", Year: 2014, Rating: 8.4})
	if len(got) != 1 || got[0].Rating != 8.4 {
		t.Fatalf("unexpected after update: %+v", got)
	}
	s.add(1, WatchlistItem{Kind: "tv", ID: 1396, Title: "绝命毒师"})
	got = s.remove(1, "movie:157336")
	if len(got) != 1 || got[0].Key != "tv:1396" {
		t.Fatalf("unexpected after remove: %+v", got)
	}

	// Reload from disk.
	reloaded := newWatchlistStore(filepath.Join(dir, "watchlist.json"))
	if list := reloaded.list(1); len(list) != 1 || list[0].Key != "tv:1396" {
		t.Fatalf("expected persisted item after reload, got %+v", list)
	}
}

func TestGroupLibraryDuplicatesFiltersAncestorAndExtractsTags(t *testing.T) {
	items := []rawDupItem{
		// Movie A: parent folder + its inner video file -> NOT a duplicate!
		{Kind: "movie", ID: 1, Title: "盗梦空间", Copy: LibraryDupCopy{Path: "/影视/盗梦空间 (2010)", Name: "盗梦空间 (2010)"}},
		{Kind: "movie", ID: 1, Title: "盗梦空间", Copy: LibraryDupCopy{Path: "/影视/盗梦空间 (2010)/Inception.4K.mkv", Name: "Inception.4K.mkv", File: true}},
		// Movie B: two separate copies (1080p vs 4K REMUX) -> IS a duplicate!
		{Kind: "movie", ID: 2, Title: "沙丘", Copy: LibraryDupCopy{Path: "/影视/Dune.2021.1080p.mkv", Name: "Dune.2021.1080p.mkv", Size: 4_000_000_000, Tags: extractQualityTags("Dune.2021.1080p.mkv")}},
		{Kind: "movie", ID: 2, Title: "沙丘", Copy: LibraryDupCopy{Path: "/影视/Dune.2021.2160p.REMUX.DV.中字.mkv", Name: "Dune.2021.2160p.REMUX.DV.中字.mkv", Size: 42_000_000_000, Tags: extractQualityTags("Dune.2021.2160p.REMUX.DV.中字.mkv")}},
		// TV Show: Season 1 and Season 2 -> NOT duplicates!
		{Kind: "tv", ID: 10, Season: 1, Title: "庆余年", Copy: LibraryDupCopy{Path: "/剧集/庆余年/S01", Name: "S01"}},
		{Kind: "tv", ID: 10, Season: 2, Title: "庆余年", Copy: LibraryDupCopy{Path: "/剧集/庆余年/S02", Name: "S02"}},
	}

	groups := groupLibraryDuplicates(items)
	if len(groups) != 1 {
		t.Fatalf("expected exactly 1 duplicate group (Movie B), got %d: %+v", len(groups), groups)
	}
	if groups[0].ID != 2 || len(groups[0].Copies) != 2 {
		t.Fatalf("unexpected group: %+v", groups[0])
	}
	// Largest copy sorted first.
	if groups[0].Copies[0].Size != 42_000_000_000 {
		t.Fatalf("expected largest copy first, got %+v", groups[0].Copies)
	}
	if len(groups[0].Copies[0].Tags) < 3 {
		t.Fatalf("expected 4K/REMUX/DV/中字 tags extracted, got %+v", groups[0].Copies[0].Tags)
	}
}

func TestBetterWatchlistCandidatePrefersCanonicalWorkFolder(t *testing.T) {
	if !betterWatchlistCandidate("/影视库/寄生虫.mp4", true, 0, "/影视库/寄生虫 (2019)", false, 0) {
		t.Fatal("expected folder placement to beat loose video file")
	}
	if betterWatchlistCandidate("/影视库/寄生虫 (2019)", false, 0, "/影视库/寄生虫.mp4", true, 0) {
		t.Fatal("expected loose video file not to beat folder placement")
	}
	if !betterWatchlistCandidate("/影视库/嗜血法医 (2006)/第一季", false, 1, "/影视库/嗜血法医 (2006)", false, 0) {
		t.Fatal("expected series root (season 0) to beat season subfolder")
	}
	if !betterWatchlistCandidate("/影视库/合集/潜伏 (2010)", false, 0, "/影视库/潜伏 (2010)", false, 0) {
		t.Fatal("expected shallower folder to beat deeper duplicate")
	}
}
