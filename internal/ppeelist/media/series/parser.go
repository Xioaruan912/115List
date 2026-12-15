package series

import (
	"strconv"
	"strings"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/classifier"
)

// ParsedSeries holds normalized series/season/episode metadata extracted from a name.
type ParsedSeries struct {
	Query   string
	Year    int
	Season  int
	Episode int
	Special bool
	TMDBID  int
	IMDbID  string
}

// Parse extracts series title, season, episode, special flag, and explicit tags.
func Parse(name string) ParsedSeries {
	var out ParsedSeries
	stem, year := cleanStemAndYear(name)
	out.Query = stem
	out.Year = year
	out.Season = classifier.ExtractSeason(name)
	out.Special = classifier.SpecialS0Re.MatchString(strings.TrimSpace(name))
	if m := classifier.TMDBTagRe.FindStringSubmatch(name); m != nil {
		out.TMDBID, _ = strconv.Atoi(m[1])
	}
	if m := classifier.IMDbTagRe.FindStringSubmatch(name); m != nil {
		out.IMDbID = "tt" + m[1]
	}
	_, ep := ParseEpisode(name)
	out.Episode = ep
	return out
}
