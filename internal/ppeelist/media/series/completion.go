package series

import (
	"path"
	"strings"
	"unicode"
)

// Match a single named episode only. A pack title is never authority to import all files.
func MatchesRelease(name string, id, year int, title, original string, aliases []string, s, e int) bool {
	if IsExplicitSpecialEpisode(name) || PreserveBonus(name) {
		return false
	}
	season, first, last := ParseEpisodeRange(name)
	if season != s || first != e || last != e {
		return false
	}
	raw := strings.TrimSpace(name)
	if strings.HasPrefix(raw, "[") {
		if i := strings.Index(raw, "]"); i > 0 {
			raw = strings.TrimSpace(raw[i+1:])
		}
	}
	p := EpisodeIdentity(raw)
	if p.Special || p.IMDbID != "" || p.Year > 0 && year > 0 && p.Year != year {
		return false
	}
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
