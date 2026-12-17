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

// EpisodeIdentity strips all release details following the episode marker.
// It intentionally never accepts partial title matches (parent vs spin-off).
func EpisodeIdentity(name string) ParsedSeries {
	p := Parse(name)
	if loc := classifier.SingleEpisodeRe.FindStringIndex(name); loc != nil {
		p.Query, p.Year = cleanStemAndYear(strings.Trim(name[:loc[0]], " ._-"))
	}
	p.Query = normalizeTokens(p.Query)
	return p
}

func (p ParsedSeries) MatchesSeries(id, year int, title, original string) bool {
	if p.TMDBID > 0 {
		return id == p.TMDBID
	}
	if p.Year > 0 && p.Year != year {
		return false
	}
	return p.Query != "" && (p.Query == normalizeTokens(title) || p.Query == normalizeTokens(original))
}

// QualityWrapper accepts release quality labels, never arbitrary collection names.
func QualityWrapper(name string) bool {
	fields := strings.Fields(strings.ToLower(name))
	if len(fields) == 0 {
		return false
	}
	switch fields[0] {
	case "720p", "1080p", "2160p", "4k", "uhd":
		return true
	}
	return false
}
