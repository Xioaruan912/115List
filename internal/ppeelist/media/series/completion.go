package series

import (
	"path"
	"regexp"
	"strings"
	"unicode"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/classifier"
)

var (
	legacySDTVRe = regexp.MustCompile(`(?i)(?:^|[ ._\-\[])(?:pdtv|ws\.pdtv|dsr|dsrip|tvrip|vhsrip|dvbrip|xvid|divx)(?:$|[ ._\-\]])`)
	modernHDRe   = regexp.MustCompile(`(?i)(?:2160p|1080[pi]|720p|4k|uhd|web-?dl|webrip|blu-?ray|bdrip|remux|x26[45]|h\.?26[45]|hevc|avc)`)
)

func stripLeadingFansubTags(s string) string {
	raw := strings.TrimSpace(s)
	for {
		var closeCh byte
		if strings.HasPrefix(raw, "[") {
			closeCh = ']'
		} else if strings.HasPrefix(raw, "【") {
			idx := strings.Index(raw, "】")
			if idx <= 0 {
				break
			}
			rest := strings.TrimSpace(raw[idx+len("】"):])
			if rest == "" || classifier.EpBracketRe.MatchString(strings.TrimSpace(raw[:idx+len("】")])) {
				break
			}
			raw = rest
			continue
		} else {
			break
		}
		idx := strings.IndexByte(raw, closeCh)
		if idx <= 0 {
			break
		}
		rest := strings.TrimSpace(raw[idx+1:])
		if rest == "" {
			break
		}
		// Never strip a bracketed token that is the entire show title before [08].
		if strings.HasPrefix(rest, "[") || strings.HasPrefix(rest, "【") {
			if classifier.EpBracketRe.MatchString(rest) && strings.Index(rest, "]") > 0 {
				nextEnd := strings.IndexByte(rest, ']')
				if strings.HasPrefix(rest, "【") {
					nextEnd = strings.Index(rest, "】")
				}
				if nextEnd > 0 && classifier.EpBracketRe.MatchString(rest[:nextEnd+len("]")]) {
					// Next bracket is the episode marker, so current bracket is the title.
					break
				}
			}
		}
		raw = rest
	}
	return raw
}

func extractPreEpisodeStem(raw string) string {
	for _, re := range []*regexp.Regexp{classifier.SingleEpisodeRe, classifier.EpDashRe, classifier.EpBracketRe, classifier.AbsEpisodeRe} {
		if loc := re.FindStringIndex(raw); loc != nil && loc[0] > 0 {
			return strings.Trim(raw[:loc[0]], " ._-")
		}
	}
	return ""
}

func matchesBilingualSlash(stem string, id, year int, pYear int, title, original string, aliases []string) bool {
	if !strings.Contains(stem, "/") || (pYear > 0 && year > 0 && pYear != year) {
		return false
	}
	parts := strings.Split(stem, "/")
	norms := make([]string, 0, len(parts))
	for _, part := range parts {
		clean, _ := cleanStemAndYear(part)
		n := normalizeTokens(clean)
		if n != "" {
			norms = append(norms, n)
		}
	}
	if len(norms) < 2 {
		return false
	}
	allowed := map[string]bool{}
	for _, cand := range append([]string{title, original}, aliases...) {
		if n := normalizeTokens(cand); n != "" {
			allowed[n] = true
		}
	}
	for _, n := range norms {
		if !allowed[n] {
			return false
		}
	}
	return true
}

func matchesAnySeries(p ParsedSeries, id, year int, title, original string, aliases []string) bool {
	if p.MatchesSeries(id, year, title, original) {
		return true
	}
	for _, a := range aliases {
		if p.MatchesSeries(id, year, a, "") {
			return true
		}
	}
	return false
}

// Match a single named episode only. A pack title is never authority to import all files.
func MatchesRelease(name string, id, year int, title, original string, aliases []string, s, e int) bool {
	if IsExplicitSpecialEpisode(name) || PreserveBonus(name) {
		return false
	}
	season, first, last := ParseEpisodeRange(name)
	if first != e || last != e || (season != s && !(season == 0 && s == 1 && !IsExplicitSpecialEpisode(name))) {
		return false
	}
	raw := stripLeadingFansubTags(name)
	// Handle bracketed anime titles like "[SubGroup][葬送的芙莉莲][08][1080p].mkv".
	unwrapCandidate := raw
	if strings.HasPrefix(raw, "[") {
		if idx := strings.IndexByte(raw, ']'); idx > 1 {
			unwrapCandidate = strings.TrimSpace(raw[1:idx]) + " " + strings.TrimSpace(raw[idx+1:])
		}
	} else if strings.HasPrefix(raw, "【") {
		if idx := strings.Index(raw, "】"); idx > len("【") {
			unwrapCandidate = strings.TrimSpace(raw[len("【"):idx]) + " " + strings.TrimSpace(raw[idx+len("】"):])
		}
	}
	candidates := []string{raw}
	if unwrapCandidate != raw {
		candidates = append(candidates, unwrapCandidate)
	}
	for _, cand := range candidates {
		p := EpisodeIdentity(cand)
		if p.Special || p.IMDbID != "" || p.Year > 0 && year > 0 && p.Year != year {
			return false
		}
		// Reject pre-HD SD TV rips (e.g. 2004 UK PDTV.XviD) for modern remakes when year is omitted.
		if p.Year == 0 && year >= 2011 && legacySDTVRe.MatchString(name) && !modernHDRe.MatchString(name) {
			return false
		}
		stem := extractPreEpisodeStem(cand)
		if stem != "" {
			if matchesBilingualSlash(stem, id, year, p.Year, title, original, aliases) {
				return true
			}
			// If SingleEpisodeRe did not match (e.g. anime "- 08" or "[08]"), also derive query from stem.
			if classifier.SingleEpisodeRe.FindStringIndex(cand) == nil {
				q, y := cleanStemAndYear(stem)
				ps := p
				ps.Query = normalizeTokens(q)
				if y > 0 {
					ps.Year = y
				}
				if ps.Year > 0 && year > 0 && ps.Year != year {
					return false
				}
				if matchesAnySeries(ps, id, year, title, original, aliases) {
					return true
				}
			}
		}
		if matchesAnySeries(p, id, year, title, original, aliases) {
			return true
		}
	}
	return false
}

type Traits struct{ Resolution, Subtitle, Group string }

func ReleaseTraits(name string) Traits {
	n := strings.ToLower(strings.TrimSpace(name))
	if ext := path.Ext(n); ext == ".mkv" || ext == ".mp4" || ext == ".avi" || ext == ".ts" {
		n = strings.TrimSuffix(n, ext)
	}
	var t Traits
	for _, q := range []string{"2160p", "1080p", "720p", "480p"} {
		if strings.Contains(n, q) {
			t.Resolution = q
			break
		}
	}
	if strings.Contains(n, "4k") || strings.Contains(n, "uhd") {
		t.Resolution = "2160p"
	}
	for _, pair := range [][2]string{{"中英", "dual"}, {"双语", "dual"}, {"简繁", "both"}, {"chs", "chs"}, {"简中", "chs"}, {"cht", "cht"}, {"繁中", "cht"}, {"中字", "zh"}} {
		if strings.Contains(n, pair[0]) {
			t.Subtitle = pair[1]
			break
		}
	}
	if i := strings.IndexByte(n, ']'); strings.HasPrefix(n, "[") && i > 1 {
		t.Group = n[1:i]
	} else if i := strings.LastIndexByte(n, '-'); i > 0 && !strings.HasSuffix(n[:i], " ") {
		g := n[i+1:]
		if len(g) >= 2 && len(g) <= 30 && strings.IndexFunc(g, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) }) < 0 {
			t.Group = g
		}
	}
	return t
}

// Votes across local releases avoid making a single alternate edition the default.
func Affinity(local []Traits, name string) int {
	if len(local) == 0 {
		return 0
	}
	x := ReleaseTraits(name)
	score := 0
	for _, l := range local {
		if x.Resolution != "" && l.Resolution == x.Resolution {
			score += 240
		}
		if x.Subtitle != "" && l.Subtitle == x.Subtitle {
			score += 180
		}
		if x.Group != "" && l.Group == x.Group {
			score += 160
		}
	}
	return score / len(local)
}
