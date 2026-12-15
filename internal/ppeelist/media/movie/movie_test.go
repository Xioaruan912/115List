package movie

import "testing"

func TestMovieParseAndVersions(t *testing.T) {
	p := Parse("Dune.Part.Two.2024.2160p.WEB-DL.DV.HDR.mkv")
	if p.Year != 2024 || p.Query == "" {
		t.Fatalf("unexpected parse: %+v", p)
	}
	if len(p.VersionTags) < 3 {
		t.Fatalf("expected 4K/DV/HDR tags, got %v", p.VersionTags)
	}

	p2 := Parse("哈利·波特与死亡圣器(上) (2010).iso")
	if p2.Year != 2010 || p2.HalfPart != "上" {
		t.Fatalf("expected half part 上 and year 2010, got %+v", p2)
	}

	folder, file := OrganizeTarget("沙丘2", 2024, "Dune.Part.Two.2024.2160p.DV.mkv", Parse("Dune.Part.Two.2024.2160p.DV.mkv"))
	if folder != "沙丘2 (2024)" || file == "" {
		t.Fatalf("unexpected organize target: %q / %q", folder, file)
	}
}
