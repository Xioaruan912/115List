package handles

import (
	"context"
	"fmt"
	"path"
	"sort"
	"strings"
	"time"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/organize"
)

type seasonCoverage struct {
	poster ppeelist.Poster
	dir    string
	have   map[int]bool
}
type libraryAudit struct {
	local     map[[2]int]*seasonCoverage
	roots     map[int]seasonCoverage
	unparsed  map[int]bool
	ambiguous map[int]bool
}

func newLibraryAudit() *libraryAudit {
	return &libraryAudit{local: map[[2]int]*seasonCoverage{}, roots: map[int]seasonCoverage{}, unparsed: map[int]bool{}, ambiguous: map[int]bool{}}
}

// A missing folder is evidence only when the indexed show has an explicit
// season structure. An unlisted or unrecognised child is not an empty season.
func (a *libraryAudit) observe(p ppeelist.Poster, dir string, entries []ppeelist.NameEntry) {
	if p.Season > 0 || ppeelist.SeasonOf(path.Base(dir)) > 0 {
		return
	}
	structured := false
	for _, e := range entries {
		if !e.Dir {
			if ppeelist.IsVideo(e.Name) {
				return
			}
			continue
		}
		if ppeelist.IsSpecialsFolder(e.Name) || ppeelist.SkipDir(e.Name) {
			continue
		}
		if ppeelist.SeasonOf(e.Name) <= 0 {
			a.ambiguous[p.ID] = true
			return
		}
		structured = true
	}
	if structured {
		if _, ok := a.roots[p.ID]; ok {
			a.ambiguous[p.ID] = true
		}
		a.roots[p.ID] = seasonCoverage{poster: p, dir: dir}
		for _, e := range entries {
			if e.Dir {
				if n := ppeelist.SeasonOf(e.Name); n > 0 {
					key := [2]int{p.ID, n}
					if _, ok := a.local[key]; !ok {
						a.local[key] = nil
					}
				}
			}
		}
	}
}
func (a *libraryAudit) include(p ppeelist.Poster, dir string, season int, eps map[int]bool) {
	key := [2]int{p.ID, season}
	row := a.local[key]
	if row == nil {
		row = &seasonCoverage{p, dir, map[int]bool{}}
		a.local[key] = row
	}
	if dir < row.dir {
		row.dir = dir
	}
	for n := range eps {
		row.have[n] = true
	}
}

func (a *libraryAudit) results(dates func(int, int) map[int]string, now time.Time) ([]MissingEpisodeGap, map[string][]int, []int) {
	var gaps []MissingEpisodeGap
	coverage := map[string][]int{}
	checked := []int{}
	known := map[int]bool{}
	// Choose the numbering from indexed files before synthesizing absent seasons.
	continuous := map[int]map[int]string{}
	multiple := map[int]bool{}
	incomplete := map[int]bool{}
	for key, row := range a.local {
		if key[1] > 1 {
			multiple[key[0]] = true
		}
		if row == nil {
			incomplete[key[0]] = true
		}
	}
	for key, row := range a.local {
		id := key[0]
		if key[1] != 1 || row == nil {
			continue
		}
		counts := ppeelist.CachedEpisodeCounts(id)
		if len(counts) == 0 {
			continue
		}
		high := 0
		for n := range row.have {
			high = max(high, n)
		}
		if len(counts) == 1 && multiple[id] {
			a.unparsed[id] = true
			continue
		}
		if high <= counts[0] {
			continue
		}
		if multiple[id] || len(counts) == 1 {
			a.unparsed[id] = true
			continue
		}
		continuous[id] = posters().ContinuousDates(id, high)
		if len(continuous[id]) == 0 {
			a.unparsed[id] = true
		}
	}

	for id, root := range a.roots {
		if a.ambiguous[id] || incomplete[id] || a.unparsed[id] || continuous[id] != nil {
			continue
		}
		counts := ppeelist.CachedEpisodeCounts(id)
		for i := range counts {
			key := [2]int{id, i + 1}
			if _, seen := a.local[key]; !seen {
				copy := root
				a.local[key] = &copy
			}
		}
	}
	for key, row := range a.local {
		id, season := key[0], key[1]
		if row == nil {
			a.ambiguous[id] = true
			continue
		}
		label := fmt.Sprintf("tv/%d/%d", id, season)
		highest := 0
		for ep := range row.have {
			highest = max(highest, ep)
			coverage[label] = append(coverage[label], ep)
		}
		sort.Ints(coverage[label])
		d := dates(id, season)
		if season == 1 && continuous[id] != nil {
			d = continuous[id]
		}
		check := organize.CheckAir(d, row.have, now)
		if a.unparsed[id] {
			continue
		}
		g := MissingEpisodeGap{ID: id, Dir: row.dir, Title: strings.TrimSpace(strings.SplitN(row.poster.Title, " 第", 2)[0]), Season: season, Poster: posterURL("w185", row.poster.Poster)}
		if g.Title == "" {
			g.Title = path.Base(row.dir)
		}
		if len(d) > 0 {
			g.Have, g.MaxEp, g.Missing, g.Aired = check.Have, check.Aired, check.Missing, true
			if check.Unknown {
				a.ambiguous[id] = true
			}
			if check.Aired > 0 {
				known[id] = true
			}
		} else {
			a.ambiguous[id] = true
			// Without dates retain observed holes as unconfirmed only.
			g.Have, g.MaxEp = len(row.have), highest
			for ep := 1; ep < highest; ep++ {
				if !row.have[ep] {
					g.Missing = append(g.Missing, ep)
				}
			}
		}
		if len(g.Missing) > 0 {
			gaps = append(gaps, g)
		}
	}
	for id := range known {
		if continuous[id] != nil && !a.ambiguous[id] && !a.unparsed[id] {
			checked = append(checked, id)
			continue
		}
		counts := ppeelist.CachedEpisodeCounts(id)
		if len(counts) == 0 || a.ambiguous[id] {
			continue
		}
		all := true
		for i, n := range counts {
			if a.local[[2]int{id, i + 1}] == nil || len(dates(id, i+1)) < n {
				all = false
				break
			}
		}
		if all {
			checked = append(checked, id)
		}
	}
	sort.Ints(checked)
	return gaps, coverage, checked
}

// Serialized cache warmup, independent of drive I/O and the organizer lock.
// No API call on page render. Reuse the existing rate limiter and TV ordering.
func warmLibraryCalendars() {
	time.Sleep(20 * time.Second)
	for {
		t := posters()
		if t.Enabled() && t.Config().Enabled {
			seen := map[int]bool{}
			failures := 0
			for _, p := range t.Library() {
				if p.Kind != "tv" || p.ID <= 0 || p.None || seen[p.ID] || p.Dir == "" || ppeelist.IsMediaFile(p.Name) {
					continue
				}
				dir := path.Join(p.Dir, p.Name)
				if !t.InLibrary(dir) || isPrivateOrLockedRealPath(dir) || len(names().Entries(dir)) == 0 {
					continue
				}
				seen[p.ID] = true
				ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
				ss := t.WarmCalendar(ctx, p.ID)
				cancel()
				if len(ss) == 0 {
					failures++
				}
				if failures >= 3 {
					time.Sleep(time.Minute)
					failures = 0
				}
				for _, s := range ss {
					if s.Season <= 0 || s.Season > 200 || !t.Enabled() || !t.InLibrary(dir) {
						continue
					}
					ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
					ok := t.WarmEpisodeDates(ctx, p.ID, s.Season)
					cancel()
					if ok {
						failures = 0
					} else {
						failures++
					}
					if failures >= 3 {
						time.Sleep(time.Minute)
						failures = 0
						break
					}
					time.Sleep(time.Second)
				}
				time.Sleep(time.Second)
			}
		}
		time.Sleep(6 * time.Hour)
	}
}

func indexedAudit(foldersByReal map[string]ppeelist.Poster, mayOpen func(string) bool, show func(string) (string, bool)) *libraryAudit {
	audit := newLibraryAudit()
	names().Walk(func(dir string, entries []ppeelist.NameEntry) {
		tvPoster, hasDirPoster := foldersByReal[dir]
		if !hasDirPoster {
			tvPoster = foldersByReal[path.Dir(dir)]
		}
		if tvPoster.Kind != "tv" || tvPoster.ID <= 0 {
			return
		}
		if !posters().InLibrary(dir) || ppeelist.HasAuxPath(dir) || isPrivateOrLockedRealPath(dir) || !mayOpen(dir) {
			return
		}
		if seasonZeroDirRe.MatchString(path.Base(dir)) {
			return
		}
		dirSeason := ppeelist.SeasonOf(path.Base(dir))
		if !hasDirPoster && (dirSeason <= 0 || !posters().AcceptSeasonChild(tvPoster, path.Base(dir), dirSeason)) {
			return
		}
		shownDir, okShown := show(dir)
		if !okShown {
			return
		}
		audit.observe(tvPoster, shownDir, entries)
		counts := ppeelist.CachedEpisodeCounts(tvPoster.ID)
		if dirSeason == 0 {
			dirSeason = tvPoster.Season
		}
		bySeason := map[int]map[int]bool{}
		for _, e := range entries {
			if e.Dir || !ppeelist.IsVideo(e.Name) || ppeelist.IsExplicitSpecialEpisode(e.Name) || ppeelist.IsSeriesBonus(e.Name) {
				continue
			}
			if !ppeelist.AuditEpisodes(e.Name, dirSeason, counts, func(s, ep int) {
				if bySeason[s] == nil {
					bySeason[s] = map[int]bool{}
				}
				bySeason[s][ep] = true
			}) {
				audit.unparsed[tvPoster.ID] = true
			}
		}
		for season, eps := range bySeason {
			audit.include(tvPoster, shownDir, season, eps)
		}
	})

	return audit
}
