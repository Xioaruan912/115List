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

func plausibleRangeEnd(start, end int) bool {
	if end <= start || end-start > 12 {
		return false
	}
	if end >= 1900 && end <= 2099 {
		return false
	}
	switch end {
	case 264, 265, 360, 480, 576, 720, 1080, 1440, 2160, 4320:
		return false
	}
	return true
}

// ParseEpisodeRange extracts season and inclusive [startEp, endEp] episode numbers
// for multi-episode files (e.g. S01E01E02, S01E01-E02, 1x01-02, EP01-02, 第1-2集).
func ParseEpisodeRange(name string) (season, startEp, endEp int) {
	base := classifier.MediaExtRe.ReplaceAllString(strings.TrimSpace(name), "")
	if m := classifier.EpSxxEyyRangeRe.FindStringSubmatch(base); m != nil {
		s, _ := strconv.Atoi(m[1])
		a, _ := strconv.Atoi(m[2])
		endStr := m[3]
		if endStr == "" {
			endStr = m[4]
		}
		if endStr == "" {
			endStr = m[5]
		}
		b, _ := strconv.Atoi(endStr)
		if plausibleRangeEnd(a, b) {
			return s, a, b
		}
	}
	if m := classifier.EpNxNNRangeRe.FindStringSubmatch(base); m != nil {
		s, _ := strconv.Atoi(m[1])
		a, _ := strconv.Atoi(m[2])
		endStr := m[3]
		if endStr == "" {
			endStr = m[4]
		}
		b, _ := strconv.Atoi(endStr)
		if plausibleRangeEnd(a, b) {
			return s, a, b
		}
	}
	if m := classifier.EpCNRangeRe.FindStringSubmatch(base); m != nil {
		a, _ := strconv.Atoi(m[1])
		b, _ := strconv.Atoi(m[2])
		if plausibleRangeEnd(a, b) {
			return classifier.ExtractSeason(base), a, b
		}
	}
	clean := classifier.NotEpRe.ReplaceAllString(base, " ")
	if m := classifier.EpTagRangeRe.FindStringSubmatch(clean); m != nil {
		a, _ := strconv.Atoi(m[1])
		b, _ := strconv.Atoi(m[2])
		if plausibleRangeEnd(a, b) {
			return classifier.ExtractSeason(base), a, b
		}
	}
	s, ep := ParseEpisode(name)
	return s, ep, ep
}

// ScoreEpisodeVersion ranks multiple video files for the same episode so higher
// resolution/spec editions beat alphabetical lower-resolution defaults.
func ScoreEpisodeVersion(name string, size int64) int64 {
	lower := strings.ToLower(name)
	var score int64
	switch {
	case strings.Contains(lower, "2160p") || strings.Contains(lower, "4k") || strings.Contains(lower, "uhd"):
		score += 4_000_000_000_000
	case strings.Contains(lower, "1080p"):
		score += 2_000_000_000_000
	case strings.Contains(lower, "720p"):
		score += 1_000_000_000_000
	}
	if strings.Contains(lower, "remux") {
		score += 500_000_000_000
	}
	if strings.Contains(lower, "dovi") || strings.Contains(lower, "dolby.vision") ||
		strings.Contains(lower, ".dv.") || strings.Contains(lower, " dv ") ||
		strings.Contains(lower, "hdr10") || strings.Contains(lower, "hdr") {
		score += 250_000_000_000
	}
	if strings.Contains(lower, "bluray") || strings.Contains(lower, "blu-ray") {
		score += 100_000_000_000
	}
	if size > 0 {
		score += size
	}
	return score
}

// IsSeriesExtraName reports whether a filename looks like NCOP/NCED/PV/featurette bonus media.
func IsSeriesExtraName(name string) bool {
	base := classifier.MediaExtRe.ReplaceAllString(strings.TrimSpace(name), "")
	return classifier.SeriesExtraNameRe.MatchString(base)
}

// IsExplicitSpecialEpisode reports whether a filename explicitly specifies Season 0 (e.g. S00E01 or 0x01).
func IsExplicitSpecialEpisode(name string) bool {
	base := classifier.MediaExtRe.ReplaceAllString(strings.TrimSpace(name), "")
	if m := classifier.EpSxxEyyRe.FindStringSubmatch(base); m != nil {
		s, _ := strconv.Atoi(m[1])
		return s == 0
	}
	if m := classifier.EpNxNNRe.FindStringSubmatch(base); m != nil {
		s, _ := strconv.Atoi(m[1])
		return s == 0
	}
	return false
}

// Preserve unnumbered specials without turning their release numbers into episodes.
var bonusFile = regexp.MustCompile(`(?i)(?:^|[ ._(-])(?:ova|oad|sp|special)[ -]?[0-9]{0,3}(?:$|[ ._)-])`)

func PreserveBonus(name string) bool {
	return IsExplicitSpecialEpisode(name) || IsSeriesExtraName(name) || bonusFile.MatchString(name)
}
