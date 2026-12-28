package handles

import (
	"testing"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
)

func TestFollowFilterMatches(t *testing.T) {
	if !followFilterMatches("[LoliHouse] Frieren - 08 [WebRip 1080p 简日]", "") {
		t.Fatal("empty filter must match")
	}
	if !followFilterMatches("[LoliHouse] Frieren - 08 [WebRip 1080p 简日]", "1080P, 简日") {
		t.Fatal("case-insensitive comma-separated tokens must match")
	}
	if followFilterMatches("[LoliHouse] Frieren - 08 [WebRip 1080p 简日]", "4K 简日") {
		t.Fatal("missing token must fail filter")
	}
}

func TestPickFollowCandidatesPrefers115AndDedupes(t *testing.T) {
	now := int64(1_700_000_000)
	hits := []ppeelist.ResourceHit{
		{ID: "m1", Kind: "magnet", Title: "Demo.S01E05.720p", URL: "magnet:?xt=urn:btih:111", Seeders: 10},
		{ID: "m2", Kind: "magnet", Title: "Demo.S01E05.1080p.中字", URL: "magnet:?xt=urn:btih:222", Seeders: 40},
		{ID: "s1", Kind: "115", Title: "Demo S01E05 1080p 中字", URL: "https://115cdn.com/s/abc#1234"},
		{ID: "m3", Kind: "magnet", Title: "Demo.S01E06.1080p.中字", URL: "magnet:?xt=urn:btih:333", Seeders: 15},
		{ID: "m4", Kind: "magnet", Title: "Demo.S01E04.1080p.中字", URL: "magnet:?xt=urn:btih:444", Seeders: 50}, // already have
		{ID: "m5", Kind: "magnet", Title: "Demo.S02E01.1080p.中字", URL: "magnet:?xt=urn:btih:555", Seeders: 50}, // wrong season
	}
	have := map[[2]int]bool{{1, 4}: true}
	req := map[string]int64{"S01E06": now - 3600} // requested 1h ago

	picks := pickFollowCandidates(hits, 1, map[int]int{1: 12}, have, req, "1080p", now, false)
	if len(picks) != 1 {
		t.Fatalf("expected 1 pick (S01E05), got %d: %+v", len(picks), picks)
	}
	if picks[0].Episode != 5 || picks[0].Best115 == nil || picks[0].Best115.ID != "s1" || picks[0].BestMag == nil || picks[0].BestMag.ID != "m2" {
		t.Fatalf("unexpected pick: %+v", picks[0])
	}

	// With force=true, S01E06 should also be returned despite recent request cooldown.
	forced := pickFollowCandidates(hits, 1, map[int]int{1: 12}, have, req, "1080p", now, true)
	if len(forced) != 2 || forced[1].Episode != 6 {
		t.Fatalf("expected 2 forced picks ending at E06, got %+v", forced)
	}
}

func TestEpisodeFromTitleInfersSeasonForAnime(t *testing.T) {
	s, e := episodeFromTitle("[LoliHouse] 葬送的芙莉莲 - 09 [WebRip 1080p HEVC-10bit 简日内嵌字幕]", 1, map[int]int{1: 28})
	if s != 1 || e != 9 {
		t.Fatalf("expected S01E09, got S%02dE%02d", s, e)
	}
}

func TestFollowStoreMovedUpdatesPrefix(t *testing.T) {
	dir := t.TempDir()
	s := followStore{
		path: dir + "/follows.json",
		items: []followEntry{
			{Path: "/115/影视库/旧剧名/第一季", TMDb: 1, Title: "旧剧名", Season: 1},
			{Path: "/115/影视库/其他剧/第一季", TMDb: 2, Title: "其他剧", Season: 1},
		},
	}
	s.moved("/115/影视库/旧剧名", "/115/影视库/新剧名 (2025)")
	if s.items[0].Path != "/115/影视库/新剧名 (2025)/第一季" {
		t.Fatalf("expected moved path, got %s", s.items[0].Path)
	}
	if s.items[1].Path != "/115/影视库/其他剧/第一季" {
		t.Fatalf("unrelated follow mutated: %s", s.items[1].Path)
	}
}

func TestWatchlistRadarRejectsSingleEpisodeFormats(t *testing.T) {
	item := WatchlistItem{Kind: "tv", Title: "Demo", Year: 2024, TargetSpec: "any"}
	for _, title := range []string{"Demo.2024.EP05.1080p.WEB-DL", "Demo.2024.第05集.1080p", "Demo.2024.1x05.1080p.WEB-DL"} {
		if sc := scoreLibraryRadarHit(item, ppeelist.ResourceHit{Kind: "115", Title: title, URL: "https://115.com/s/abc"}); sc >= 0 {
			t.Fatalf("expected single episode %q rejected by radar, got score %d", title, sc)
		}
	}
	if sc := scoreLibraryRadarHit(item, ppeelist.ResourceHit{Kind: "115", Title: "Demo.2024.S01.1080p.全集", URL: "https://115.com/s/abc"}); sc <= 0 {
		t.Fatalf("expected full season pack accepted by radar, got %d", sc)
	}
}
