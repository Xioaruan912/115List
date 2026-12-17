package ppeelist

import (
	"context"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/core"
	"path"
	"strings"
	"time"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/series"
)

// ExpandSeasonFolders reads only already observed listings. The first level is
// always the live list, never a prefix scan over possibly stale old paths.
func (t *TMDB) ExpandSeasonFolders(root string, entries []RenameEntry, view *SeriesView, cached func(string) []NameEntry) {
	if view == nil || view.Base == nil || view.Base.ID <= 0 || view.Season != 0 || len(view.Episodes) > 0 {
		return
	}
	type candidate struct {
		folder string
		count  int
	}
	best := map[int]candidate{}
	wrappers := map[string]bool{}
	var visit func(string, string, int)
	visit = func(rel, name string, depth int) {
		if depth > 3 || name == "" || name == "." || name == ".." || strings.ContainsAny(name, "/\\") || Skip(name) {
			return
		}
		dir := path.Join(root, rel)
		child := path.Join(dir, name)
		if t.reviewExcluded(child) || HasAuxPath(child) {
			return
		}
		base := *view.Base
		base.Kind = "tv"
		base.Dir, base.Name = path.Dir(dir), path.Base(dir)
		n := SeasonOf(name)
		if n > 0 {
			if !t.AcceptSeasonChild(base, name, n) {
				return
			}
		} else {
			id := series.Parse(name).TMDBID
			if id != base.ID && !(id == 0 && series.QualityWrapper(name)) {
				return
			}
			if p := t.entryAt(dir, name); p != nil && (p.Manual || p.ID > 0) && (p.ID != base.ID || p.Kind != "tv") {
				return
			}
		}
		list := cached(child)
		if len(list) == 0 {
			return
		}
		sub := path.Join(rel, name)
		videos := 0
		for _, x := range list {
			if !x.Dir && IsVideo(x.Name) && !IsSeriesExtraName(x.Name) {
				videos++
			}
		}
		if videos > 0 {
			if n > 0 && (depth == 1 || videos > best[n].count) {
				best[n] = candidate{sub, videos}
			}
			return
		}

		for _, x := range list {
			if x.Dir {
				visit(sub, x.Name, depth+1)
			}
		}
		if depth == 1 {
			for _, b := range best {
				if strings.HasPrefix(b.folder, sub+"/") {
					wrappers[name] = true
					break
				}
			}
		}
	}
	for _, e := range entries {
		if e.IsDir {
			visit("", e.Name, 1)
		}
	}
	for i := range view.Seasons {
		s := &view.Seasons[i]
		if s.Virtual {
			continue
		}
		if s.Folder != "" && !wrappers[s.Folder] {
			continue
		}
		if b := best[s.Season]; b.folder != "" {
			s.Folder = b.folder
		} else if wrappers[s.Folder] {
			s.Folder = ""
		}
	}
}

// SeasonContainer is structural work even when no file sits directly inside it.
func SeasonContainer(name string, children []string) bool {
	if len(children) < 2 || (SeasonOf(name) == 0 && !series.QualityWrapper(name)) {
		return false
	}
	for _, child := range children {
		if SeasonOf(child) == 0 && !IsSpecialsFolder(child) {
			return false
		}
	}
	return true
}

// NeedsSeasonRepair only nominates a previously organized tree. The normal
// organizer still refreshes it under its lock and plans every operation.
func (t *TMDB) NeedsSeasonRepair(root string, cached func(string) []NameEntry) bool {
	p := t.entryAt(path.Dir(root), path.Base(root))
	if p == nil || p.Kind != "tv" || p.None || p.ID <= 0 || p.Season != 0 || p.Manual || SeasonOf(path.Base(root)) > 0 {
		return false
	}
	top := cached(root)
	owned := map[int]bool{}
	for _, e := range top {
		if e.Dir {
			owned[SeasonOf(e.Name)] = true
		}
	}
	for _, e := range top {
		season := SeasonOf(e.Name)
		if !e.Dir || season == 0 || !t.AcceptSeasonChild(*p, e.Name, season) {
			continue
		}
		outer := path.Join(root, e.Name)
		kids := cached(outer)
		parent := *p
		parent.Dir, parent.Name = root, e.Name
		seen := map[int]bool{}
		for _, k := range kids {
			n := SeasonOf(k.Name)
			if !k.Dir || seen[n] || (n != season && owned[n]) || !t.AcceptSeasonChild(parent, k.Name, n) {
				break
			}
			entry := t.entryAt(outer, k.Name)
			if entry != nil && entry.Manual {
				break
			}
			seen[n] = true
		}
		if seen[season] && len(seen) == len(kids) && (len(kids) > 1 || kids[0].Name == e.Name) {
			return true
		}
	}
	return false
}

// ExactSeasonWrapper accepts a single redundant level, never a season pack.
// Both the cached inner identity and every episode must agree with the show.
func (t *TMDB) ExactSeasonWrapper(root, name string, top, outer, files []NameEntry) *RenamePlan {
	show := t.entryAt(path.Dir(root), path.Base(root))
	s := SeasonOf(name)
	if show == nil || show.Manual || show.None || show.Kind != "tv" || show.ID <= 0 || show.Season != 0 || s <= 0 || !t.AcceptSeasonChild(*show, name, s) {
		return nil
	}
	count := 0
	for _, e := range top {
		if e.Dir && SeasonOf(e.Name) == s {
			if e.Name != name {
				return nil
			}
			count++
		}
	}
	if count != 1 || len(outer) != 1 || !outer[0].Dir || outer[0].Name != name || len(files) == 0 {
		return nil
	}
	dir := path.Join(root, name)
	if p := t.entryAt(root, name); p != nil && p.Manual {
		return nil
	}
	p := t.entryAt(dir, name)
	if p == nil || p.Manual || p.None || p.Kind != "tv" || p.ID != show.ID || p.Season != s || t.reviewExcluded(dir) || t.reviewExcluded(path.Join(dir, name)) {
		return nil
	}
	return exactSeasonFiles(show, s, files)
}
func exactSeasonFiles(show *Poster, s int, files []NameEntry) *RenamePlan {
	if len(files) == 0 {
		return nil
	}
	plan := &RenamePlan{Subject: show, Season: s}
	seen := map[int]bool{}
	for _, e := range files {
		season, ep, end := ParseEpisodeRange(e.Name)
		identity := series.EpisodeIdentity(e.Name)
		if e.Dir || !IsVideo(e.Name) || e.Size <= 0 || season != s || ep <= 0 || ep != end || seen[ep] || series.PreserveBonus(e.Name) || !identity.MatchesSeries(show.ID, show.Year, show.Title, show.Original) {
			return nil
		}
		seen[ep] = true
		plan.Items = append(plan.Items, RenameItem{Kind: "video", Old: e.Name, Reason: "same", Season: s, Episode: ep})
	}
	return plan
}

// RestoreSeasonIdentity handles a storage removal hook forgetting the old
// season before Renamed can carry it. Only fill a missing, verified child.
func (t *TMDB) RestoreSeasonIdentity(ctx context.Context, root, name string, files []NameEntry) bool {
	s := SeasonOf(name)
	if s <= 0 || t.entryAt(root, name) != nil || t.reviewExcluded(path.Join(root, name)) {
		return false
	}
	parent := t.entryAt(path.Dir(root), path.Base(root))
	if parent == nil || parent.Manual || parent.Season != 0 || parent.None || !t.AcceptSeasonChild(*parent, name, s) || exactSeasonFiles(parent, s, files) == nil {
		return false
	}
	child := *parent
	child.Name, child.Dir, child.At = name, root, time.Now().Unix()
	t.ApplySeason(ctx, &child, s)
	if child.Season != s {
		return false
	}
	t.mu.Lock()
	current := t.entryAtLocked(path.Dir(root), path.Base(root))
	if current == nil || current.Manual || current.None || current.ID != parent.ID || current.Kind != "tv" || t.entryAtLocked(root, name) != nil || t.blockedLocked(root, name) {
		t.mu.Unlock()
		return false
	}
	t.storeEntryLocked(root, name, &child, core.RoleSeason, "", core.SourceInheritedVerified, 95, "verified-unwrapped-season")
	t.mu.Unlock()
	t.save()
	return true
}
