package series

import (
	"regexp"
	"strconv"
	"strings"
	"unicode"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/classifier"
)

// ParentSeries describes the parent series folder used to validate season inheritance.
type ParentSeries struct {
	ID          int
	Title       string
	Original    string
	FolderName  string
	Year        int
	SeasonYears map[int]int
}

// InheritanceResult reports whether a child folder is a true season of ParentSeries.
type InheritanceResult struct {
	Inherited        bool
	Season           int
	SpinOffCandidate bool
	YearConflict     bool
	Reason           string
}

var (
	inheritBrackets   = regexp.MustCompile(`[\[【{][^\]】}]*[\]】}]`)
	inheritParens     = regexp.MustCompile(`[(（][^)）]*[)）]`)
	inheritJunk       = regexp.MustCompile(`(?i)\b(2160p|1080p|720p|480p|4k|uhd|hdr10?\+?|hdr|dv|dolby ?vision|web-?dl|web-?rip|webrip|blu-?ray|bdrip|remux|x26[45]|h\.?26[45]|hevc|avc|aac|ddp?\d?\.?\d?|atmos|truehd|dts(-hd)?|10bit|ma|hmax|nf|amzn|dsnp|repack|proper|complete|s\d{1,2}(e\d{1,3})?|season ?\d{1,2})\b`)
	inheritCJKSeason  = regexp.MustCompile(`第\s*[0-9一二三四五六七八九十百]{1,3}\s*[季部集辑期]`)
	inheritCJKJunk    = regexp.MustCompile(`(国粤语|国语|粤语|中字|中英字幕|简繁|双语|原盘|全集|合集|特效字幕|蓝光|高清|超清|完结)`)
	inheritSpaces     = regexp.MustCompile(`\s+`)
)

// VerifySeasonInheritance decides whether childName inside parent's folder is truly
// a season of parent or an independent spin-off / unrelated title.
func VerifySeasonInheritance(parent ParentSeries, childName string) InheritanceResult {
	season := classifier.ExtractSeason(childName)
	if season <= 0 {
		return InheritanceResult{Inherited: false, Reason: "no-season-marker"}
	}

	childStem, childYear := cleanStemAndYear(childName)
	if childStem == "" {
		// Bare season directory ("第一季", "Season 1", "S02") inherits parent cleanly.
		return InheritanceResult{Inherited: true, Season: season, Reason: "bare-season-folder"}
	}

	childNorm := normalizeTokens(childStem)
	if childNorm == "" {
		return InheritanceResult{Inherited: true, Season: season, Reason: "bare-season-tokens"}
	}

	parentNorms := make([]string, 0, 3)
	for _, raw := range []string{parent.Title, parent.Original, parent.FolderName} {
		if raw == "" {
			continue
		}
		stem, _ := cleanStemAndYear(raw)
		if n := normalizeTokens(stem); n != "" {
			parentNorms = append(parentNorms, n)
		}
		if n := normalizeTokens(raw); n != "" {
			parentNorms = append(parentNorms, n)
		}
	}

	stemMatched := false
	for _, pn := range parentNorms {
		if pn == childNorm {
			stemMatched = true
			break
		}
	}
	if !stemMatched {
		return InheritanceResult{
			Inherited:        false,
			Season:           season,
			SpinOffCandidate: true,
			Reason:           "subtitle-or-title-mismatch",
		}
	}

	// Guard Season 1 against a spin-off or reboot whose explicit year differs from parent's Season 1.
	if season == 1 && childYear > 0 && parent.Year > 0 {
		expectedYear := parent.SeasonYears[1]
		if expectedYear == 0 {
			expectedYear = parent.Year
		}
		diff := childYear - expectedYear
		if diff < 0 {
			diff = -diff
		}
		if diff >= 2 {
			return InheritanceResult{
				Inherited:    false,
				Season:       season,
				YearConflict: true,
				Reason:       "season1-year-conflict",
			}
		}
	}

	return InheritanceResult{Inherited: true, Season: season, Reason: "verified-parent-stem"}
}

func cleanStemAndYear(name string) (string, int) {
	s := classifier.MediaExtRe.ReplaceAllString(strings.TrimSpace(name), "")
	year := 0
	if m := classifier.ParenYearRe.FindStringSubmatchIndex(s); m != nil {
		year, _ = strconv.Atoi(s[m[2]:m[3]])
		s = s[:m[1]]
	} else if m := classifier.YearTagRe.FindStringSubmatch(s); m != nil {
		year, _ = strconv.Atoi(m[1])
	}
	s = inheritBrackets.ReplaceAllString(s, " ")
	s = inheritParens.ReplaceAllString(s, " ")
	if strings.Count(s, ".") >= 2 && !strings.Contains(s, " ") {
		s = strings.ReplaceAll(s, ".", " ")
	}
	if year > 0 {
		if idx := strings.Index(s, strconv.Itoa(year)); idx > 0 {
			s = s[:idx]
		}
	}
	s = inheritJunk.ReplaceAllString(s, " ")
	s = inheritCJKSeason.ReplaceAllString(s, " ")
	s = inheritCJKJunk.ReplaceAllString(s, " ")
	s = strings.NewReplacer("_", " ", "·", " ", "：", " ", ":", " ", "-", " ").Replace(s)
	s = strings.TrimSpace(inheritSpaces.ReplaceAllString(s, " "))
	return s, year
}

func normalizeTokens(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(s) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
		}
	}
	return b.String()
}
