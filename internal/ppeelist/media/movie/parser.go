package movie

import (
	"regexp"
	"strconv"
	"strings"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/classifier"
)

var (
	movieBrackets   = regexp.MustCompile(`[\[【{][^\]】}]*[\]】}]`)
	movieParens     = regexp.MustCompile(`[(（][^)）]*[)）]`)
	movieSpaces     = regexp.MustCompile(`\s+`)
	movieHalfTag    = regexp.MustCompile(`(?:[(（]([上下])[)）]|\d([上下]))$`)
	movieSplitDisc  = regexp.MustCompile(`(?i)\b(?:cd|disc|part)[ ._-]*([1-9])\b`)
	movieDiscFormat = regexp.MustCompile(`(?i)[\s._-]*(?:3d|imax)$`)
	movieRelease    = regexp.MustCompile(`(?i)\b(2160p|1080[pi]|720p|480p|4k|uhd|hdr10?\+?|hdr|dv|dolby ?vision|web-?dl|web-?rip|webrip|blu-?ray|bdrip|remux|x26[45]|h\.?26[45]|hevc|avc|aac|ddp?\d?\.?\d?|atmos|truehd|dts(-hd)?|10bit|ma|repack|proper)\b`)
)

// ParsedMovie holds normalized movie metadata extracted from a filename or folder name.
// Note: the movie domain never parses TV episode numbers.
type ParsedMovie struct {
	Query       string
	Year        int
	HalfPart    string
	DiscPart    int
	TMDBID      int
	IMDbID      string
	VersionTags []string
}

// Parse extracts movie query, year, edition tags, and split-disc markers.
func Parse(name string) ParsedMovie {
	raw := strings.TrimSpace(name)
	stem := classifier.MediaExtRe.ReplaceAllString(raw, "")
	stem = movieDiscFormat.ReplaceAllString(stem, "")

	var out ParsedMovie
	out.VersionTags = ExtractVersions(raw)

	if m := classifier.TMDBTagRe.FindStringSubmatch(stem); m != nil {
		out.TMDBID, _ = strconv.Atoi(m[1])
		stem = strings.Replace(stem, m[0], " ", 1)
	}
	if m := classifier.IMDbTagRe.FindStringSubmatch(stem); m != nil {
		out.IMDbID = "tt" + m[1]
	}
	if m := classifier.ParenYearRe.FindStringSubmatchIndex(stem); m != nil {
		out.Year, _ = strconv.Atoi(stem[m[2]:m[3]])
		stem = strings.TrimSpace(stem[:m[0]] + " " + stem[m[1]:])
	} else if m := classifier.YearTagRe.FindStringSubmatch(stem); m != nil {
		out.Year, _ = strconv.Atoi(m[1])
	}
	if m := movieHalfTag.FindStringSubmatchIndex(stem); m != nil && m[0] > 0 {
		if m[2] >= 0 {
			out.HalfPart, stem = stem[m[2]:m[3]], strings.TrimSpace(stem[:m[0]])
		} else {
			out.HalfPart, stem = stem[m[4]:m[5]], stem[:m[4]]
		}
	}
	if m := movieSplitDisc.FindStringSubmatch(stem); m != nil {
		out.DiscPart, _ = strconv.Atoi(m[1])
	}

	cut := movieBrackets.ReplaceAllString(stem, " ")
	cut = movieParens.ReplaceAllString(cut, " ")
	if strings.Count(cut, ".") >= 2 && !strings.Contains(cut, " ") {
		cut = strings.ReplaceAll(cut, ".", " ")
	}
	cut = strings.NewReplacer("_", " ", "·", " ", "：", " ", ":", " ").Replace(cut)
	if out.Year > 0 {
		if i := strings.Index(cut, strconv.Itoa(out.Year)); i > 0 {
			cut = cut[:i]
		}
	}
	cut = movieRelease.ReplaceAllString(cut, " ")
	cut = movieSplitDisc.ReplaceAllString(cut, " ")
	cut = strings.Trim(movieSpaces.ReplaceAllString(cut, " "), " .-_")
	if out.HalfPart != "" && cut != "" {
		cut += " " + out.HalfPart
	}
	out.Query = cut
	return out
}
