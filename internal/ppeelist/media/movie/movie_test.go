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

func TestMovieVersionPredicates(t *testing.T) {
	if !HasDVHDRTag("Dune.2024.2160p.DV.mkv") || !HasDVHDRTag("Movie.HDR10+.mkv") {
		t.Fatal("expected HasDVHDRTag to match DV and HDR10+")
	}
	if HasDVHDRTag("Movie.1080p.x264.mkv") {
		t.Fatal("unexpected HasDVHDRTag match on SDR 1080p")
	}
	if !HasRemuxTag("Blade.Runner.2049.REMUX.mkv") {
		t.Fatal("expected HasRemuxTag to match REMUX")
	}
	if HasRemuxTag("Blade.Runner.2049.WEB-DL.mkv") {
		t.Fatal("unexpected HasRemuxTag match on WEB-DL")
	}
}
