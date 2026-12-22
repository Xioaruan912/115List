package ppeelist

import (
	"path"
	"strconv"
	"strings"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/classifier"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/core"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/movie"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/series"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/service"
)

func (t *TMDB) recognition(dir, name string) service.RecognitionPlan {
	return service.PlanRecognition(core.ClassifyContext{Space: core.SpaceOrdinary, Dir: dir, IsLibraryRoot: t.isRoot(dir)}, core.EntryInput{Name: name})
}

func (t *TMDB) CanAutoOrganize(folder string) bool {
	dir, name := path.Dir(folder), path.Base(folder)
	plan := t.recognition(dir, name)
	if !service.ShouldAllowAutoOrganize(plan) {
		return false
	}
	if t.reviewExcluded(folder) {
		return false
	}
	if plan.Classification.Role == core.RoleEpisode {
		return t.EpisodeSeries(dir, name) != nil
	}
	return true
}

func (t *TMDB) reviewExcluded(folder string) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.blockedLocked(path.Dir(folder), path.Base(folder))
}

// EpisodeSeries consumes local identities only. It neither requests new posters nor
// puts an episode into Library. A remake with the same title needs disambiguation.
func (t *TMDB) EpisodeSeries(dir, name string) *Poster {
	plan := t.recognition(dir, name)
	if plan.Classification.Role != core.RoleEpisode || !service.ShouldAllowAutoOrganize(plan) {
		return nil
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.blockedLocked(dir, name) {
		return nil
	}
	if e := t.entryAtLocked(dir, name); e != nil {
		if e.Kind == "tv" && !e.None && e.ID > 0 {
			cp := *e
			return &cp
		}
		if e.Manual {
			return nil
		}
	}
	q := series.EpisodeIdentity(name)
	if q.Query == "" && q.TMDBID == 0 {
		return nil
	}
	var match *Poster
	prefix := strings.TrimSuffix(dir, "/") + "/"
	for _, p := range t.byPath {
		if p.Kind != "tv" || p.None || p.ID <= 0 || !(p.Dir == dir || strings.HasPrefix(p.Dir, prefix)) || IsMediaFile(p.Name) || t.blockedLocked(p.Dir, p.Name) {
			continue
		}
		matches := q.MatchesSeries(p.ID, p.Year, p.Title, p.Original)
		// A manually corrected local folder name is an exact, scoped alias only.
		if !matches && p.Manual && p.Season == 0 && q.TMDBID == 0 && q.IMDbID == "" && q.Query != "" {
			for _, local := range append([]string{p.Name}, p.Aliases...) {
				alias := series.EpisodeIdentity(local)
				if alias.Query == q.Query && (q.Year == 0 || q.Year == p.Year) && (alias.Year == 0 || alias.Year == p.Year) && (p.Dir == dir || q.Year > 0) {
					matches = true
					break
				}
			}
		}
		if !matches || !libraryNode(p.Dir, p.Name) {
			continue
		}
		if match != nil && match.ID != p.ID {
			return nil
		}
		if match == nil || match.Season > 0 && p.Season == 0 {
			cp := *p
			match = &cp
		}
	}
	return match
}

// AcceptSeasonChild validates an uncached child seen during organization. A
// season number alone is not enough: a spin-off may live under the same show.
func (t *TMDB) AcceptSeasonChild(parent Poster, name string, season int) bool {
	dir := path.Join(parent.Dir, parent.Name)
	c := t.recognition(dir, name).Classification
	if parent.Kind != "tv" || parent.ID <= 0 || season <= 0 || c.Role != core.RoleSeason || c.Season != season || (c.ExplicitTMDBID > 0 && c.ExplicitTMDBID != parent.ID) {
		return false
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if p := t.entryAtLocked(dir, name); p != nil {
		return !p.None && p.Kind == "tv" && p.ID == parent.ID && (p.Season == 0 || p.Season == season)
	}
	if t.blockedLocked(dir, name) {
		return false
	}
	return series.VerifySeasonInheritance(series.ParentSeries{
		ID: parent.ID, Title: parent.Title, Original: parent.Original, FolderName: parent.Name, Year: parent.Year,
	}, name).Inherited
}

// HasExplicitYearSuffix reports whether the final path segment ends with "(YYYY)".
func HasExplicitYearSuffix(p string) bool {
	return classifier.HasExplicitYearSuffix(path.Base(p))
}

// HasUHDTag reports whether a path or filename carries a 4K/2160p/UHD release tag.
func HasUHDTag(s string) bool {
	return movie.HasUHDTag(s)
}

// HasDVHDRTag reports whether a path or filename carries a Dolby Vision or HDR tag.
func HasDVHDRTag(s string) bool {
	return movie.HasDVHDRTag(s)
}

// HasRemuxTag reports whether a path or filename carries a REMUX release tag.
func HasRemuxTag(s string) bool {
	return movie.HasRemuxTag(s)
}

// ParseEpisodeRange extracts season and inclusive [startEp, endEp] episode numbers.
func ParseEpisodeRange(name string) (season, startEp, endEp int) {
	return series.ParseEpisodeRange(name)
}

// ScoreEpisodeVersion ranks multiple video files for the same episode by quality and size.
func ScoreEpisodeVersion(name string, size int64) int64 {
	return series.ScoreEpisodeVersion(name, size)
}

// IsSeriesExtraName reports whether a filename looks like NCOP/NCED/PV/featurette bonus media.
func IsSeriesExtraName(name string) bool {
	return series.IsSeriesExtraName(name)
}

// IsExplicitSpecialEpisode reports whether a filename explicitly specifies Season 0 (e.g. S00E01).
func IsExplicitSpecialEpisode(name string) bool {
	return series.IsExplicitSpecialEpisode(name)
}

// HasAuxPath reports whether any segment in p is an internal or auxiliary directory.
func HasAuxPath(p string) bool {
	return classifier.HasAuxAncestor(p)
}

// ShouldShowInLibrary decides whether an entry may surface as a Library card.
// Ancestor auxiliary directories always suppress nested items, while explicit
// manual matches at a non-auxiliary parent remain visible.
func ShouldShowInLibrary(dir, name, shownPath string, manual bool) bool {
	if classifier.HasAuxAncestor(dir) {
		return false
	}
	if shownPath != "" {
		if parentShown := path.Dir(strings.TrimRight(shownPath, "/")); parentShown != "." && parentShown != "/" && classifier.HasAuxAncestor(parentShown) {
			return false
		}
	}
	if manual {
		return true
	}
	if classifier.IsAuxDirName(strings.TrimSpace(name), false, nil) || (shownPath != "" && classifier.HasAuxAncestor(shownPath)) {
		return false
	}
	cls := classifier.Classify(core.ClassifyContext{Space: core.SpaceOrdinary, Dir: dir}, core.EntryInput{Name: name})
	return cls.Role != core.RoleAuxDir && cls.Role != core.RoleAuxFile && cls.Role != core.RoleCollectionDir && cls.Role != core.RoleCategoryDir
}

// EditionKey keeps release vocabulary inside the movie package.
func EditionKey(name string) string { return movie.FormatEditionSuffix(movie.ExtractVersions(name)) }

func IsSeriesBonus(name string) bool { return series.PreserveBonus(name) }

// AuditEpisodes uses the same absolute-number conversion as the rename plan.
// Do not project a bare number across seasons without a contiguous calendar.
func AuditEpisodes(name string, folder int, counts []int, add func(int, int)) bool {
	season, start, end := series.ParseEpisodeRange(name)
	if start <= 0 || end < start || end > 2000 {
		return false
	}
	explicit := season > 0
	if !explicit {
		season = max(1, folder)
	}
	sizes := make(map[int]int, len(counts))
	for i, n := range counts {
		sizes[i+1] = n
	}
	for ep := start; ep <= end; ep++ {
		s, e := series.PlaceEpisode(sizes, len(counts), season, ep, explicit)
		add(s, e)
	}
	return true
}

// CompletionCandidates is the series policy facade for ordinary library workers.
func (p Poster) MatchesRelease(name string, season, ep int) bool {
	return p.Kind == "tv" && p.ID > 0 && series.MatchesRelease(name, p.ID, p.Year, p.Title, p.Original, p.Aliases, season, ep)
}
func ReleaseAffinity(names []string) func(string) int {
	var local []series.Traits
	for _, n := range names {
		if IsVideo(n) || IsCompanion(n) {
			local = append(local, series.ReleaseTraits(n))
		}
	}
	return func(n string) int { return series.Affinity(local, n) }
}
func SeasonDirectory(title string, s, year int) string {
	return titleYear(title+" 第"+cnNumeral(s)+"季", year)
}
func (p Poster) SeasonDirectory(s int) string {
	seasons, _, _ := seasonsMemo.get(strconv.Itoa(p.ID))
	for _, item := range seasons {
		if item.Season == s {
			return SeasonDirectory(p.Title, s, firstYear(item.Year, p.Year))
		}
	}
	return SeasonDirectory(p.Title, s, p.Year)
}
