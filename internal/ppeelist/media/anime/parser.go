package anime

import (
	"regexp"
	"strings"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/classifier"
)

var (
	bracketGroupRe = regexp.MustCompile(`^\[([^\]]{2,32})\]\s*`)
	ovaRe          = regexp.MustCompile(`(?i)\b(ova|oad|sp|special)\b`)
)

// ParsedAnime holds fansub group, title, season, absolute episode, and OVA/SP flags.
type ParsedAnime struct {
	FansubGroup     string
	Query           string
	Season          int
	AbsoluteEpisode int
	IsSpecial       bool
	IsFilm          bool
}

// Parse extracts anime metadata including fansub tags and absolute episode numbers.
func Parse(name string) ParsedAnime {
	var out ParsedAnime
	work := strings.TrimSpace(classifier.MediaExtRe.ReplaceAllString(name, ""))
	if m := bracketGroupRe.FindStringSubmatch(work); m != nil {
		out.FansubGroup = strings.TrimSpace(m[1])
		work = strings.TrimSpace(work[len(m[0]):])
	}
	out.Season = classifier.ExtractSeason(work)
	out.IsSpecial = ovaRe.MatchString(work)
	out.AbsoluteEpisode = ParseAbsoluteEpisode(work)
	out.IsFilm = !out.IsSpecial && out.AbsoluteEpisode == 0 && out.Season == 0 && classifier.ParenYearRe.MatchString(work)

	cut := bracketGroupRe.ReplaceAllString(work, "")
	if idx := strings.IndexAny(cut, "[("); idx > 0 {
		cut = cut[:idx]
	}
	out.Query = strings.Trim(cut, " -_.")
	return out
}
