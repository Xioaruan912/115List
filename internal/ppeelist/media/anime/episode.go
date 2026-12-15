package anime

import (
	"strconv"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/classifier"
)

// ParseAbsoluteEpisode extracts an absolute episode number (e.g. "[ANi] 葬送的芙莉莲 - 28" -> 28).
func ParseAbsoluteEpisode(name string) int {
	noExt := classifier.MediaExtRe.ReplaceAllString(name, "")
	if m := classifier.AbsEpisodeRe.FindStringSubmatch(noExt); m != nil {
		n, _ := strconv.Atoi(m[1])
		return n
	}
	return 0
}

// MapAbsoluteToSeason maps an absolute episode index onto (season, episodeInSeason)
// given ordered season episode counts (e.g. [28, 10]).
func MapAbsoluteToSeason(absEp int, seasonCounts []int) (season, ep int) {
	if absEp <= 0 || len(seasonCounts) == 0 {
		return 1, absEp
	}
	rem := absEp
	for i, count := range seasonCounts {
		if count <= 0 {
			continue
		}
		if rem <= count {
			return i + 1, rem
		}
		rem -= count
	}
	return len(seasonCounts), rem
}
