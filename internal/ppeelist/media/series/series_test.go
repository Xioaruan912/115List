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
