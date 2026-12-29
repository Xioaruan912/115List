package classifier

import (
	"regexp"
	"strconv"
	"strings"
)

// Canonical pattern library shared across all media classification and parsing modules.
// Keep episode, season, issue, collection, and extension patterns here so modules never
// duplicate diverging regexes.
var (
	VideoExtRe    = regexp.MustCompile(`(?i)\.(mp4|mkv|avi|mov|wmv|flv|ts|m2ts|rmvb|webm|m4v)$`)
	MediaExtRe    = regexp.MustCompile(`(?i)\.(mp4|mkv|avi|mov|wmv|flv|ts|m2ts|rmvb|webm|iso|m4v|mpg|mpeg|vob)$`)
	SubtitleExtRe = regexp.MustCompile(`(?i)\.(srt|ass|ssa|vtt|sub|idx|sup)$`)
	SidecarExtRe  = regexp.MustCompile(`(?i)\.(nfo|jpe?g|png|webp|gif|bmp|svg|txt|url|html?|torrent|xml|json|lrc|log|db|bdmv|mpls|clpi)$`)

	TMDBTagRe = regexp.MustCompile(`(?i)[{\[(]?\btmdb(?:id)?[-=_: ]?(\d{2,9})\b[}\])]?`)
	IMDbTagRe = regexp.MustCompile(`\btt(\d{6,9})\b`)

	ParenYearRe = regexp.MustCompile(`[(（]((?:19|20)\d{2})[)）]`)
	YearTagRe   = regexp.MustCompile(`(?:^|[\s.\-_(\[（【])((?:19|20)\d{2})(?:$|[\s.\-_)\]）】])`)

	SeasonCNRe    = regexp.MustCompile(`第\s*([0-9一二三四五六七八九十]{1,3})\s*[季部]`)
	SeasonENRe    = regexp.MustCompile(`(?i)\bseason[ ._-]?(\d{1,2})\b`)
	SeasonShortRe = regexp.MustCompile(`(?i)(?:^|[\s._\-\[(])s(\d{1,2})(?:e\d{1,3})?(?:$|[\s._\-\])])`)
	MultiSeasonRe = regexp.MustCompile(`(?i)(?:全\s*[0-9一二三四五六七八九十]+\s*季|第\s*\d+\s*[-~～到至]\s*\d+\s*季|\bs\d{1,2}\s*[-~～]\s*s?\d{1,2}\b|\bseason\s*\d+\s*[-~～]\s*\d+\b)`)
	SpecialS0Re   = regexp.MustCompile(`(?i)^(?:season\s*0+|s0+|第\s*[0零]\s*季|specials?|ova|oad|sp)$`)

	// Single-episode markers: S01E03, 1x03, EP03, 第03集, [SubGroup] Show - 171
	SingleEpisodeRe = regexp.MustCompile(`(?i)(?:s\d{1,2}[ ._-]?e\d{1,3}|\b\d{1,2}x\d{2,3}\b|(?:^|[\s._\-\[(])s\d{1,2}(?:[._]|\s+-\s+)\d{1,3}(?:v\d)?(?:$|[^\da-z])|(?:^|[\s._\-\[])e[p]?\d{1,3}(?:v\d)?(?:$|[\s._\-\]])|第\s*\d{1,4}\s*[集话話])`)
	FansubTagRe     = regexp.MustCompile(`^\[[^\]]{2,32}\]`)
	AbsEpisodeRe    = regexp.MustCompile(`(?i)(?:^|[\s\]】])[-–—]?\s*(\d{2,4})(?:v\d)?(?:\s*[\[(]|\.[a-z0-9]{2,4}$|$)`)

	// Variety show issue/date markers
	VarietyDateRe  = regexp.MustCompile(`(?:^|[\s._\-\[(])((?:19|20)\d{2})[-.]?(0[1-9]|1[0-2])[-.]?(0[1-9]|[12]\d|3[01])(?:$|[\s._\-\])])`)
	VarietyIssueRe = regexp.MustCompile(`第\s*\d{1,4}\s*期|[上下]期|加更版?|先导片|纯享版?`)

	// Collection / category shelf markers
	CollectionWordRe = regexp.MustCompile(`(?i)(电影集|作品集|合集|系列|三部曲|四部曲|五部曲|collection|complete\s+series|anthology)`)
	MultiPartPlusRe  = regexp.MustCompile(`\([^)]*\+[^)]*\)`)
)

// KnownCategoryShelves lists curated category/franchise shelf names that represent
// shelf directories rather than a single standalone film or TV work.
var KnownCategoryShelves = map[string]bool{
	"漫威动画":        true,
	"漫威电影":        true,
	"漫威宇宙":        true,
	"dc动画":        true,
	"皮克斯":         true,
	"吉卜力":         true,
	"宫崎骏":         true,
	"奥斯卡":         true,
	"豆瓣top250":    true,
	"imdb top250": true,
	"4k合集":        true,
	"国语动画":        true,
	"欧美剧":         true,
	"日韩剧":         true,
	"国产剧":         true,
	"纪录片":         true,
	"综艺":          true,
	"动漫":          true,
	"电影":          true,
	"电视剧":         true,
}

// ParseCNNumber converts Chinese numerals 1..99 or ASCII digits into int.
func ParseCNNumber(s string) int {
	if n, err := strconv.Atoi(strings.TrimSpace(s)); err == nil {
		return n
	}
	digits := map[rune]int{'一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9}
	n, unit := 0, 0
	for _, r := range s {
		if r == '十' {
			if unit == 0 {
				unit = 1
			}
			n += unit * 10
			unit = 0
		} else if d, ok := digits[r]; ok {
			unit = d
		}
	}
	return n + unit
}

// ExtractSeason reads a season number from a file or folder name.
func ExtractSeason(name string) int {
	if MultiSeasonRe.MatchString(name) {
		return 0
	}
	if m := SeasonCNRe.FindStringSubmatch(name); m != nil {
		return ParseCNNumber(m[1])
	}
	if m := SeasonENRe.FindStringSubmatch(name); m != nil {
		n, _ := strconv.Atoi(m[1])
		return n
	}
	trimmed := MediaExtRe.ReplaceAllString(name, "")
	if m := SeasonShortRe.FindStringSubmatch(trimmed); m != nil {
		n, _ := strconv.Atoi(m[1])
		return n
	}
	return 0
}

// HasExplicitYearSuffix checks whether a folder/file name ends with "(YYYY)".
func HasExplicitYearSuffix(name string) bool {
	return ParenYearRe.MatchString(strings.TrimSpace(MediaExtRe.ReplaceAllString(name, ""))) &&
		strings.HasSuffix(strings.TrimSpace(MediaExtRe.ReplaceAllString(name, "")), ")") ||
		strings.HasSuffix(strings.TrimSpace(MediaExtRe.ReplaceAllString(name, "")), "）")
}

var EpSxxEyyRe = regexp.MustCompile(`(?i)(?:^|[^a-z0-9])s(\d{1,2})[ ._-]?e(\d{1,4})(?:[^0-9]|$)`)

var EpSeasonNumRe = regexp.MustCompile(`(?i)(?:^|[^a-z0-9])s(\d{1,2})(?:[._]|\s+-\s+)(\d{1,3})(?:v\d)?(?:$|[\s._\-\[\]()（）【】])`)

var EpCNRe = regexp.MustCompile(`第\s*(\d{1,4}|[一二三四五六七八九十百]{1,4})\s*[集话話]`)

var EpTagRe = regexp.MustCompile(`(?i)(?:^|[^a-z0-9])(?:ep?|episode)[ ._-]?(\d{1,4})(?:[^0-9]|$)`)

var EpBracketRe = regexp.MustCompile(`[\[【(（]\s*(\d{1,4})(?:v\d)?\s*(?:END|完)?\s*[\]】)）]`)

var EpDashRe = regexp.MustCompile(`\s-\s(\d{1,4})(?:v\d)?(?:\s|$|[\[(.])`)

var EpBareRe = regexp.MustCompile(`^(\d{1,4})$`)

var EpLeadRe = regexp.MustCompile(`^0*(\d{1,3})(?:[._\-\s]+|$)`)

var EpTailRe = regexp.MustCompile(`(?:^|[\s._\-])(\d{1,3})$`)

var NotEpRe = regexp.MustCompile(`(?i)\b\d{3,4}p\b|[xh]\.?26[45]|\b(?:19|20)\d{2}\b|\b\d+bit\b|\bddp?\d\.\d\b|\b[257]\.1\b`)

var EpNxNNRe = regexp.MustCompile(`(?i)\b(\d{1,2})x(\d{2,3})\b`)
var ReleaseBracketsRe = regexp.MustCompile(`[\[【{][^\]】}]*[\]】}]`)

var (
	EpSxxEyyRangeRe   = regexp.MustCompile(`(?i)(?:^|[^a-z0-9])s(\d{1,2})[ ._-]?e(\d{1,4})(?:e(\d{1,4})|[ ._-]*[-~][ ._-]*e(?:p)?(\d{1,4})|[-~](\d{1,4}))(?:[^0-9月日年号点分秒季部期%]|$)`)
	EpNxNNRangeRe     = regexp.MustCompile(`(?i)\b(\d{1,2})x(\d{2,3})(?:[-~](\d{2,3})|x(\d{2,3}))\b`)
	EpTagRangeRe      = regexp.MustCompile(`(?i)(?:^|[^a-z0-9])(?:ep?|episode)[ ._-]?(\d{1,4})[ ._-]*[-~][ ._-]*(?:ep?)?(\d{1,4})(?:[^0-9]|$)`)
	EpCNRangeRe       = regexp.MustCompile(`第\s*(\d{1,4})\s*[-~至到]\s*(\d{1,4})\s*[集话話]`)
	SeriesExtraNameRe = regexp.MustCompile(`(?i)(?:^|[\s._\-\[(])(ncop\d*|nced\d*|pv\d*|cm\d*|menus?|previews?|trailers?|teasers?|featurettes?|behind[ ._-]*the[ ._-]*scenes|deleted[ ._-]*scenes?|making[ ._-]*of|interviews?|sp\s*menu)(?:$|[\s._\-\])])|预告片?|花絮|幕后|特典`)
)

// AbsoluteEpisode avoids treating a release year, codec or resolution as an episode.
func AbsoluteEpisode(name string) int {
	stem := MediaExtRe.ReplaceAllString(name, "")
	if m := AbsEpisodeRe.FindStringSubmatch(stem); m != nil {
		n, _ := strconv.Atoi(m[1])
		if n >= 1900 && n <= 2099 {
			return 0
		}
		switch n {
		case 264, 265, 360, 480, 576, 720, 1080, 1440, 2160, 4320:
			return 0
		}
		return n
	}
	return 0
}
func FansubEpisode(name string) bool {
	return FansubTagRe.MatchString(name) && AbsoluteEpisode(name) > 0
}
