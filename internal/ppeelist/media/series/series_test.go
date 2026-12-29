package series

import "testing"

func TestSeriesParserAndEpisodeFormatting(t *testing.T) {
	s, e := ParseEpisode("Dexter.New.Blood.S01E03.1080p.BluRay.x265.mkv")
	if s != 1 || e != 3 {
		t.Fatalf("got S%02dE%02d, want S01E03", s, e)
	}
	p := Parse("嗜血法医：杀魔新生 第一季 (2021)")
	if p.Season != 1 || p.Year != 2021 {
		t.Fatalf("unexpected parse: %+v", p)
	}
	fn := FormatEpisodeFile("嗜血法医：杀魔新生", 1, 3, "Smoke Signals", "Dexter.New.Blood.S01E03.mkv")
	if fn != "嗜血法医：杀魔新生 - S01E03 - Smoke Signals.mkv" {
		t.Fatalf("got %q", fn)
	}
}

func TestParseEpisodeRangeAndVersionScoring(t *testing.T) {
	cases := []struct {
		name      string
		wantS     int
		wantStart int
		wantEnd   int
	}{
		{"Dexter.S02E01E02.2160p.WEB-DL.mkv", 2, 1, 2},
		{"Show.S01E03-E04.1080p.mkv", 1, 3, 4},
		{"Show.S01E03 - E04.1080p.mkv", 1, 3, 4},
		{"Show.S01E03-04.1080p.mkv", 1, 3, 4},
		{"Show.S01E03~04.1080p.mkv", 1, 3, 4},
		{"美国恐怖故事 - S07E04 - 11月9日.mp4", 7, 4, 4},
		{"Show.S01E04 - 11月9日.mkv", 1, 4, 4},
		{"Show.1x05-06.mkv", 1, 5, 6},
		{"Show.EP07-08.1080p.mkv", 0, 7, 8},
		{"某剧 第3-4集.mkv", 0, 3, 4},
		{"Show.S01E01.1080p.x264.mkv", 1, 1, 1},
	}
	for _, tc := range cases {
		s, a, b := ParseEpisodeRange(tc.name)
		if s != tc.wantS || a != tc.wantStart || b != tc.wantEnd {
			t.Fatalf("ParseEpisodeRange(%q) = (%d,%d,%d), want (%d,%d,%d)", tc.name, s, a, b, tc.wantS, tc.wantStart, tc.wantEnd)
		}
	}
	if ScoreEpisodeVersion("Show.S01E01.2160p.DoVi.REMUX.mkv", 100) <= ScoreEpisodeVersion("Show.S01E01.1080p.mkv", 999999999) {
		t.Fatal("expected 2160p DoVi REMUX to outrank 1080p")
	}
	if !IsSeriesExtraName("Dexter.NCOP.mkv") || !IsSeriesExtraName("特典花絮.mp4") || IsSeriesExtraName("Dexter.S01E01.mkv") {
		t.Fatal("unexpected IsSeriesExtraName result")
	}
	if !IsExplicitSpecialEpisode("Dexter.S00E01.mkv") || IsExplicitSpecialEpisode("E01.mkv") {
		t.Fatal("unexpected IsExplicitSpecialEpisode result")
	}
}
