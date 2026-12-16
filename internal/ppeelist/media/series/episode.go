package series

import (
	"regexp"
	"strconv"
	"strings"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/classifier"
)

// ParseEpisode reads a season and an episode number from a video name (season 0
// when the name does not say). It ignores resolutions, codecs and years.
func ParseEpisode(name string) (season, episode int) {
	base := classifier.MediaExtRe.ReplaceAllString(strings.TrimSpace(name), "")
	if m := classifier.EpSxxEyyRe.FindStringSubmatch(base); m != nil {
		season, _ = strconv.Atoi(m[1])
		episode, _ = strconv.Atoi(m[2])
		return season, episode
	}
	if m := classifier.EpNxNNRe.FindStringSubmatch(base); m != nil {
		season, _ = strconv.Atoi(m[1])
		episode, _ = strconv.Atoi(m[2])
		return
	}
	if m := classifier.EpSeasonNumRe.FindStringSubmatch(base); m != nil {
		season, _ = strconv.Atoi(m[1])
		episode, _ = strconv.Atoi(m[2])
		switch episode {
		case 264, 265, 360, 480, 576, 720:
		default:
			if season > 0 && episode > 0 {
				return season, episode
			}
		}
	}
	if m := classifier.EpCNRe.FindStringSubmatch(base); m != nil {
		return classifier.ExtractSeason(base), classifier.ParseCNNumber(m[1])
	}
	clean := classifier.NotEpRe.ReplaceAllString(base, " ")
	for _, re := range []*regexp.Regexp{classifier.EpTagRe, classifier.EpBracketRe, classifier.EpDashRe} {
		if m := re.FindStringSubmatch(clean); m != nil {
			n, _ := strconv.Atoi(m[1])
			return classifier.ExtractSeason(base), n
		}
	}
	trimmed := strings.TrimSpace(classifier.ReleaseBracketsRe.ReplaceAllString(clean, " "))
	if m := classifier.EpBareRe.FindStringSubmatch(trimmed); m != nil {
		n, _ := strconv.Atoi(m[1])
		return 0, n
	}
	if m := classifier.EpLeadRe.FindStringSubmatch(trimmed); m != nil {
		n, _ := strconv.Atoi(m[1])
		switch n {
		case 264, 265, 360, 480, 576, 720:
		default:
			if n > 0 {
				return classifier.ExtractSeason(base), n
			}
		}
	}
	if m := classifier.EpTailRe.FindStringSubmatch(trimmed); m != nil {
		n, _ := strconv.Atoi(m[1])
		return classifier.ExtractSeason(base), n
	}
	return 0, 0
}
