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
