package classifier

import (
	"regexp"
	"strings"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/core"
)

// AuxDirExactRe matches folder names that are auxiliary resources (subtitles, extras,
// samples, menus, artwork, trailers, etc.), never standalone works when nested inside a
// library or alongside media siblings.
var AuxDirExactRe = regexp.MustCompile(`(?i)^(subs?|subtitles?|字幕|外挂字幕|中字字幕|extras?|bonus|featurettes?|behind\s*the\s*scenes|deleted\s*scenes?|samples?|screenshots?|screens?|scans?|fonts?|artwork|booklets?|menus?|covers?|proof|liner|posters?|storyboards?|ncop|nced|ncop[&+ ]?nced|pv|pvs|sp|specials?|ova|oad|trailers?|previews?|映像特典|音楽|预告片?|花絮|幕后花絮|特典|菜单|音乐|原声|ost|cds?|cd\s*\d+|discs?|disc\s*\d+|bdmv|certificate|stream|playlist)$`)

// AdultCodeRe matches JAV / adult release codes (isolated from ordinary library).
var AdultCodeRe = regexp.MustCompile(`(?i)^(?:[\w.]+@)?[a-z]{2,6}-?\d{3,5}(?:[^\d]|$)`)

// BDMenuTagRe matches Blu-ray menu tags.
var BDMenuTagRe = regexp.MustCompile(`(?i)\[menu\]\[b\d+\]`)

// IsInternalName reports hidden dot or thumbnail cache folders.
func IsInternalName(name string) bool {
	s := strings.TrimSpace(name)
	if s == "" || s == "." || s == ".." {
		return false
	}
	return strings.HasPrefix(s, ".") || strings.EqualFold(s, "_thumbnails")
}

// HasAuxAncestor reports whether any ancestor segment of dir is an internal or auxiliary directory.
func HasAuxAncestor(dir string) bool {
	for _, seg := range strings.Split(strings.Trim(core.CleanRealPath(dir), "/"), "/") {
		s := strings.TrimSpace(seg)
		if s == "" {
			continue
		}
		if IsInternalName(s) || AuxDirExactRe.MatchString(s) || SpecialS0Re.MatchString(s) {
			return true
		}
	}
	return false
}

// IsAuxDirName reports whether a folder name itself matches an auxiliary resource folder.
// When isRoot is true and the folder has an explicit "(YYYY)" suffix (e.g. "Extras (2005)"),
// it is protected as a genuine title rather than treated as auxiliary.
func IsAuxDirName(name string, isRoot bool, siblings []core.EntryInput) bool {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" {
		return false
	}
	if IsInternalName(trimmed) || AdultCodeRe.MatchString(trimmed) || BDMenuTagRe.MatchString(trimmed) {
		return true
	}
	if SpecialS0Re.MatchString(trimmed) {
		return true
	}
	if !AuxDirExactRe.MatchString(trimmed) {
		return false
	}
	if isRoot && HasExplicitYearSuffix(trimmed) && !hasVideoSibling(siblings, trimmed) {
		return false
	}
	return true
}

func hasVideoSibling(siblings []core.EntryInput, self string) bool {
	for _, s := range siblings {
		if strings.EqualFold(s.Name, self) {
			continue
		}
		if !s.IsDir && VideoExtRe.MatchString(s.Name) {
			return true
		}
	}
	return false
}
