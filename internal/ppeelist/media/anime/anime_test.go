package anime

import "testing"

func TestAnimeParseAndAbsoluteMapping(t *testing.T) {
	p := Parse("[ANi] 葬送的芙莉莲 - 31 [1080P].mkv")
	if p.FansubGroup != "ANi" || p.AbsoluteEpisode != 31 {
		t.Fatalf("unexpected anime parse: %+v", p)
	}
	s, ep := MapAbsoluteToSeason(31, []int{28, 10})
	if s != 2 || ep != 3 {
		t.Fatalf("mapped abs 31 -> S%02dE%02d, want S02E03", s, ep)
	}
}
