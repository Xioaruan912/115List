package series

import "testing"

func TestVerifySeasonInheritance(t *testing.T) {
	dexter := ParentSeries{
		ID:         1405,
		Title:      "嗜血法医",
		Original:   "Dexter",
		FolderName: "嗜血法医 (2006)",
		Year:       2006,
		SeasonYears: map[int]int{
			1: 2006,
		},
	}

	if res := VerifySeasonInheritance(dexter, "嗜血法医：杀魔新生 第一季 (2021)"); res.Inherited || !res.SpinOffCandidate {
		t.Fatalf("expected spin-off rejection for 杀魔新生, got %+v", res)
	}
	if res := VerifySeasonInheritance(dexter, "Dexter.New.Blood.S01.1080p.BluRay.x265[eztv.re]"); res.Inherited || !res.SpinOffCandidate {
		t.Fatalf("expected spin-off rejection for Dexter.New.Blood, got %+v", res)
	}
	if res := VerifySeasonInheritance(dexter, "第一季"); !res.Inherited || res.Season != 1 {
		t.Fatalf("expected bare 第一季 to inherit, got %+v", res)
	}
	if res := VerifySeasonInheritance(dexter, "嗜血法医 第二季 (2007)"); !res.Inherited || res.Season != 2 {
		t.Fatalf("expected true season 2 to inherit, got %+v", res)
	}

	euphoria := ParentSeries{
		ID:         85552,
		Title:      "亢奋",
		Original:   "Euphoria",
		FolderName: "亢奋 (2019)",
		Year:       2019,
	}
	if res := VerifySeasonInheritance(euphoria, "亢奋 第三季 (2026)"); !res.Inherited || res.Season != 3 {
		t.Fatalf("expected 亢奋 第三季 (2026) to inherit, got %+v", res)
	}
}
