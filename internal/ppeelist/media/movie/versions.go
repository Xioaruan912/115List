package movie

import (
	"regexp"
	"strings"
)

var versionPatterns = []struct {
	tag string
	re  *regexp.Regexp
}{
	{"4K", regexp.MustCompile(`(?i)(?:^|[^0-9a-z])(2160p|4k|uhd)(?:$|[^0-9a-z])`)},
	{"1080P", regexp.MustCompile(`(?i)\b1080[pi]\b`)},
	{"杜比视界", regexp.MustCompile(`(?i)(杜比视界|\bdv\b|dovi|dolby\.?\s*vision)`)},
	{"HDR", regexp.MustCompile(`(?i)\bhdr(10\+?)?\b`)},
	{"REMUX", regexp.MustCompile(`(?i)\bremux\b`)},
	{"导演剪辑版", regexp.MustCompile(`(?i)(导演剪辑|director'?s\.?\s*cut)`)},
	{"加长版", regexp.MustCompile(`(?i)(加长版|extended)`)},
	{"ISO", regexp.MustCompile(`(?i)\.iso$`)},
}

// ExtractVersions returns normalized quality/edition tags for multi-version movie files.
func ExtractVersions(name string) []string {
	var tags []string
	for _, vp := range versionPatterns {
		if vp.re.MatchString(name) {
			tags = append(tags, vp.tag)
		}
	}
	return tags
}

// FormatEditionSuffix formats canonical edition tags for organized movie filenames.
func FormatEditionSuffix(tags []string) string {
	if len(tags) == 0 {
		return ""
	}
	return "[" + strings.Join(tags, " ") + "]"
}

// HasUHDTag reports whether a path or filename carries a 4K/2160p/UHD release tag.
func HasUHDTag(s string) bool {
	return versionPatterns[0].re.MatchString(s)
}

// HasDVHDRTag reports whether a path or filename carries a Dolby Vision or HDR tag.
func HasDVHDRTag(s string) bool {
	return versionPatterns[2].re.MatchString(s) || versionPatterns[3].re.MatchString(s)
}

// HasRemuxTag reports whether a path or filename carries a REMUX release tag.
func HasRemuxTag(s string) bool {
	return versionPatterns[4].re.MatchString(s)
}

// VersionLabel only substitutes edition metadata when it distinguishes all copies.
func VersionLabel(names []string, i int, fallback string) string {
	if !strings.HasPrefix(fallback, "版本") {
		return fallback
	}
	seen := map[string]bool{}
	var label string
	for j, n := range names {
		tags := strings.Join(ExtractVersions(n), " ")
		if tags == "" || seen[tags] {
			return fallback
		}
		seen[tags] = true
		if i == j {
			label = tags
		}
	}
	return label
}
