package series

import (
	"regexp"
	"strconv"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/classifier"
)

var (
	epSxxEyy  = regexp.MustCompile(`(?i)s(\d{1,2})[ ._-]?e(\d{1,3})`)
	epNxNN    = regexp.MustCompile(`(?i)\b(\d{1,2})x(\d{2,3})\b`)
	epCJK     = regexp.MustCompile(`第\s*(\d{1,4})\s*[集话話]`)
	epBareEP  = regexp.MustCompile(`(?i)(?:^|[\s._\-\[])e[p]?(\d{1,3})(?:v\d)?(?:$|[\s._\-\]])`)
	epBracket = regexp.MustCompile(`[\[\(【](\d{1,3})(?:v\d)?[\]\)】]`)
)

// ParseEpisode extracts (season, episode) from a video or subtitle filename.
func ParseEpisode(name string) (season, episode int) {
	noExt := classifier.MediaExtRe.ReplaceAllString(name, "")
	if m := epSxxEyy.FindStringSubmatch(noExt); m != nil {
		s, _ := strconv.Atoi(m[1])
		e, _ := strconv.Atoi(m[2])
		return s, e
	}
	if m := epNxNN.FindStringSubmatch(noExt); m != nil {
		s, _ := strconv.Atoi(m[1])
		e, _ := strconv.Atoi(m[2])
		return s, e
	}
	if m := epCJK.FindStringSubmatch(noExt); m != nil {
		e, _ := strconv.Atoi(m[1])
		return classifier.ExtractSeason(noExt), e
	}
	if m := epBareEP.FindStringSubmatch(noExt); m != nil {
		e, _ := strconv.Atoi(m[1])
		return classifier.ExtractSeason(noExt), e
	}
	if m := epBracket.FindStringSubmatch(noExt); m != nil {
		e, _ := strconv.Atoi(m[1])
		return classifier.ExtractSeason(noExt), e
	}
	return classifier.ExtractSeason(noExt), 0
}
