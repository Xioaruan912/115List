package ppeelist

import (
	"path"
	"strings"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/core"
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
		if !q.MatchesSeries(p.ID, p.Year, p.Title, p.Original) || !libraryNode(p.Dir, p.Name) {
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
