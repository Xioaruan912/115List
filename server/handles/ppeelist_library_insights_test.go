package handles

import "testing"

func TestRankVersionGroupCopiesAndScore(t *testing.T) {
	copies := []insightVersionCopy{
		{Path: "/115/影视库/沙丘 (2021)/Dune.2021.1080p.mp4", Dir: "/115/影视库/沙丘 (2021)", Name: "Dune.2021.1080p.mp4", File: true, Size: 4 << 30},
		{Path: "/115/影视库/沙丘 (2021)/Dune.2021.2160p.DV.REMUX.中字.mkv", Dir: "/115/影视库/沙丘 (2021)", Name: "Dune.2021.2160p.DV.REMUX.中字.mkv", File: true, Size: 45 << 30},
	}
	ranked, reclaim := rankVersionGroupCopies(copies)
	if !ranked[0].RecommendedKeep || ranked[0].Name != "Dune.2021.2160p.DV.REMUX.中字.mkv" {
		t.Fatalf("expected 4K DV REMUX to be recommended keep, got %+v", ranked)
	}
	if reclaim != 4<<30 {
		t.Fatalf("expected 4 GiB reclaimable, got %d", reclaim)
	}
}
