package series

import "testing"

func TestReleaseIdentityAndPreference(t *testing.T) {
	for _, n := range []string{"River.S01E03.1080p.WEB-DL-GRP.mkv", "[Group] River S01E03 [1080p].mkv", "河流 - S01E03 - 归来.mkv", "River.2020.S01E03.mkv"} {
		if !MatchesRelease(n, 1, 2020, "河流", "River", nil, 1, 3) {
			t.Errorf("reject %s %+v", n, EpisodeIdentity(n))
		}
	}
	for _, n := range []string{"River.Blood.S01E03.mkv", "Other.S01E03.mkv", "River.S00E03.mkv", "River.S01E03E04.mkv", "River.1999.S01E03.mkv", "River.S02E03.mkv", "River.S01E02.mkv", "S01E03.mkv"} {
		if MatchesRelease(n, 1, 2020, "河流", "River", nil, 1, 3) {
			t.Errorf("accept %s", n)
		}
	}
	local := []Traits{ReleaseTraits("River.S01E02.1080p.CHS-GRP.mkv")}
	good := Affinity(local, "River.S01E03.1080p.CHS-GRP")
	for _, n := range []string{"River.S01E03.2160p.CHS-GRP", "River.S01E03.1080p.CHT-GRP", "River.S01E03.1080p.CHS-OTHER"} {
		if good <= Affinity(local, n) {
			t.Error(n, good)
		}
	}
}

func TestMatchesReleaseAnimeBilingualAndLegacySD(t *testing.T) {
	for _, n := range []string{
		"[SubGroup] 葬送的芙莉莲 - 08 [1080p].mkv",
		"[SubGroup][葬送的芙莉莲][08][1080p].mkv",
		"【字幕组】葬送的芙莉莲 - 08 [1080p].mkv",
	} {
		if !MatchesRelease(n, 209867, 2023, "葬送的芙莉莲", "Frieren", nil, 1, 8) {
			t.Errorf("expected anime release to match S01E08: %s", n)
		}
		if MatchesRelease(n, 209867, 2023, "葬送的芙莉莲", "Frieren", nil, 2, 8) {
			t.Errorf("seasonless anime release must not match S02E08: %s", n)
		}
	}
	if !MatchesRelease("怪奇物语 / Stranger Things.S01E02.1080p.WEB-DL.mkv", 66732, 2016, "怪奇物语", "Stranger Things", nil, 1, 2) {
		t.Error("expected bilingual slash release to match")
	}
	if MatchesRelease("Show A / Other Show.S01E02.1080p.WEB-DL.mkv", 1, 2020, "Show A", "Show A", nil, 1, 2) {
		t.Error("crossover slash release must not match single show")
	}
	if MatchesRelease("Shameless.S04E04.WS.PDTV.XviD.avi", 34307, 2011, "无耻之徒", "Shameless", nil, 4, 4) {
		t.Error("legacy SD PDTV XviD without year must not match 2011 remake")
	}
	if !MatchesRelease("Shameless.US.2011.S04E04.1080p.WEB-DL.x264.mkv", 34307, 2011, "无耻之徒", "Shameless", []string{"Shameless US"}, 4, 4) {
		t.Error("modern 2011 HD release with alias should match")
	}
	if !MatchesRelease("Shameless.S04E04.WS.PDTV.XviD.avi", 2681, 2004, "无耻之徒", "Shameless", nil, 4, 4) {
		t.Error("legacy SD PDTV XviD should remain valid for 2004 original series")
	}
}
