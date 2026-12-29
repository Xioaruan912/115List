package ppeelist

import (
	"context"
	stdpath "path"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/series"
)

// Some series are split into seasons on TMDB only in an episode group of type
// "TV" ("Seasons"): 葬送的芙莉莲 is one season of 38 episodes there, its
// "Seasons" group has Season 1 (episodes 1–28) and Season 2 (29–38), as
// releases and people count them. When such a group has more seasons than the
// series itself, it is the series' seasons everywhere: 整理's names, the
// series page, stills, news. Kept with the other TMDB answers (memo).

type tvOrder struct {
	Applies  bool                     `json:"applies"`
	Seasons  []SeasonInfo             `json:"seasons,omitempty"`
	Episodes map[string][]tmdbEpisode `json:"episodes,omitempty"` // season -> its episodes, numbered 1..n
}

var orderMemo = newMemo[tvOrder]("order") // "id/language"

type tmdbEpisodeGroups struct {
	Results []struct {
		ID         string `json:"id"`
		Type       int    `json:"type"`
		Name       string `json:"name"`
		GroupCount int    `json:"group_count"`
	} `json:"results"`
}

type tmdbEpisodeGroup struct {
	Groups []struct {
		Name     string `json:"name"`
		Order    int    `json:"order"`
		Episodes []struct {
			tmdbEpisode
			Order int `json:"order"`
		} `json:"episodes"`
	} `json:"groups"`
}

var (
	groupSeason  = regexp.MustCompile(`(?i)season\s*(\d+)|第\s*(\d+)\s*季`)
	groupSpecial = regexp.MustCompile(`(?i)special|特别|特典|番外`)
)

const episodeGroupTV = 6

// order is the series' seasons by its "TV" episode group, when that group has
// more regular seasons than TMDB's own (regular: TMDB's count, specials aside).
func (t *TMDB) order(ctx context.Context, id int, own []SeasonInfo) tvOrder {
	regular := 0
	posters := map[int]string{}
	for _, s := range own {
		if s.Season > 0 {
			regular++
		}
		posters[s.Season] = s.Poster
	}
	key := strconv.Itoa(id) + "/" + t.Config().Language
	o, _ := orderMemo.fetch(ctx, key, func(ctx context.Context) (tvOrder, error) {
		var list tmdbEpisodeGroups
		if err := t.get(ctx, "tv/"+strconv.Itoa(id)+"/episode_groups", nil, &list); err != nil {
			return tvOrder{}, err
		}
		best, most := "", 0
		for _, g := range list.Results {
			if g.Type == episodeGroupTV && g.GroupCount > most {
				best, most = g.ID, g.GroupCount
			}
		}
		if best == "" {
			return tvOrder{}, nil
		}
		var group tmdbEpisodeGroup
		if err := t.get(ctx, "tv/episode_group/"+best, nil, &group); err != nil {
			return tvOrder{}, err
		}
		out := tvOrder{Episodes: map[string][]tmdbEpisode{}}
		for _, g := range group.Groups {
			season := g.Order
			if m := groupSeason.FindStringSubmatch(g.Name); m != nil {
				season, _ = strconv.Atoi(firstOf(m[1], m[2]))
			} else if groupSpecial.MatchString(g.Name) {
				season = 0
			}
			eps := g.Episodes
			sort.SliceStable(eps, func(i, j int) bool { return eps[i].Order < eps[j].Order })
			list := make([]tmdbEpisode, 0, len(eps))
			for i, e := range eps {
				ep := e.tmdbEpisode
				ep.EpisodeNumber = i + 1
				list = append(list, ep)
			}
			if len(list) == 0 {
				continue
			}
			info := SeasonInfo{Season: season, Name: strings.TrimSpace(g.Name), Episodes: len(list), Air: list[0].AirDate}
			if len(info.Air) >= 4 {
				info.Year, _ = strconv.Atoi(info.Air[:4])
			}
			out.Seasons = append(out.Seasons, info)
			out.Episodes[strconv.Itoa(season)] = list
		}
		// The stale-while-revalidate loader must persist the selection too.
		out.Applies = regularCount(out.Seasons) > regular
		return out, nil
	})
	applies := regularCount(o.Seasons) > regular
	if applies != o.Applies {
		o.Applies = applies
		orderMemo.put(key, o) // remembered with the answer, so episodes() knows without TMDB's own seasons
	}
	if !applies {
		return tvOrder{}
	}
	seasons := make([]SeasonInfo, len(o.Seasons))
	copy(seasons, o.Seasons)
	for i := range seasons {
		seasons[i].Poster = posters[seasons[i].Season] // TMDB's own season poster, when it has that season
		if seasons[i].Season > 0 {
			seasons[i].Name = "第 " + strconv.Itoa(seasons[i].Season) + " 季"
		}
	}
	sort.SliceStable(seasons, func(i, j int) bool {
		if (seasons[i].Season == 0) != (seasons[j].Season == 0) {
			return seasons[j].Season == 0
		}
		return seasons[i].Season < seasons[j].Season
	})
	o.Seasons = seasons
	return o
}

func regularCount(ss []SeasonInfo) int {
	seen := map[int]bool{}
	for _, s := range ss {
		if s.Season > 0 {
			seen[s.Season] = true
		}
	}
	return len(seen)
}

// Old async refreshes stored group content with Applies reset. Reconcile
// against the actual selected season table, never against a guessed season.
func cachedTVOrder(id int, language string) (tvOrder, time.Time, bool) {
	o, at, ok := orderMemo.get(strconv.Itoa(id) + "/" + language)
	if !ok || o.Applies || len(o.Seasons) == 0 {
		return o, at, ok
	}
	ss, _, found := seasonsMemo.get(strconv.Itoa(id))
	if !found || len(ss) != len(o.Seasons) {
		return o, at, ok
	}
	type key struct {
		s, n int
		air  string
	}
	counts := map[key]int{}
	for _, s := range ss {
		counts[key{s.Season, s.Episodes, s.Air}]++
	}
	for _, s := range o.Seasons {
		k := key{s.Season, s.Episodes, s.Air}
		if counts[k] == 0 {
			return o, at, ok
		}
		counts[k]--
	}
	o.Applies = true
	return o, at, ok
}

// orderedEpisodes: a season's episodes by the series' "TV" episode group, when
// that is how its seasons go (ok false otherwise: TMDB's own season).
func (t *TMDB) orderedEpisodes(ctx context.Context, id, season int) ([]tmdbEpisode, bool) {
	t.cachedSeasons(ctx, id) // works the order out, when it was not yet
	o, _, ok := cachedTVOrder(id, t.Config().Language)
	if !ok || !o.Applies {
		return nil, false
	}
	return o.Episodes[strconv.Itoa(season)], true
}

// regularSeasons counts a series' seasons, specials aside (by its episode group's seasons, when those are its own).
func (t *TMDB) regularSeasons(ctx context.Context, id int) int {
	n := 0
	for _, s := range t.cachedSeasons(ctx, id) {
		if s.Season > 0 {
			n++
		}
	}
	return n
}

// SeriesFolderIn: the folder in dir that is this series' own (by its poster
// record's TMDB id, whatever it is called: "怪物：梅内德斯兄弟的故事 (2024)"
// for TMDB's "Monsters: The Lyle and Erik Menendez Story"), "" when none. No
// drive listing: the records of what was seen there.
func (t *TMDB) SeriesFolderIn(dir string, id int) string {
	t.mu.Lock()
	defer t.mu.Unlock()
	best := ""
	consider := func(name string, e *Poster) {
		if e == nil || e.Dir != dir || e.None || e.Kind != "tv" || e.ID != id || SeasonOf(name) > 0 || IsMediaFile(name) {
			return
		}
		if best == "" || len(name) < len(best) {
			best = name
		}
	}
	for _, e := range t.byPath {
		consider(e.Name, e)
	}
	for key, e := range t.entries {
		name := e.Name
		if name == "" {
			name = key
		}
		consider(name, e)
	}
	return best
}

// IsSeriesFolder: dir is a series' own folder in the library (not a season's,
// not the library itself), by its poster record.
func (t *TMDB) IsSeriesFolder(dir string) bool {
	if t.isRoot(dir) || !t.InLibrary(dir) {
		return false
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	e := t.entryAtLocked(stdpath.Dir(dir), pathBase(dir))
	return e != nil && !e.None && e.Kind == "tv" && (e.Dir == stdpath.Dir(dir) || e.Dir == "") && SeasonOf(pathBase(dir)) == 0
}

func firstYear(years ...int) int {
	for _, y := range years {
		if y > 0 {
			return y
		}
	}
	return 0
}

// parentSeriesLocked: the series whose own folder dir is (its poster record), nil when dir is none. t.mu is held.
func (t *TMDB) parentSeriesLocked(dir string) *Poster {
	if dir == "/" || dir == "" {
		return nil
	}
	p := t.entryAtLocked(stdpath.Dir(dir), pathBase(dir))
	if p == nil || p.None || p.Kind != "tv" || p.Season > 0 || SeasonOf(pathBase(dir)) > 0 || (p.Dir != stdpath.Dir(dir) && p.Dir != "") {
		return nil
	}
	return p
}

// ancestorSeriesLocked resolves the parent TV series for either a series folder
// ("无敌少侠 (2021)") or a season folder nested inside a series folder
// ("无敌少侠 (2021)/无敌少侠 第三季 (2025)"). t.mu is held.
func (t *TMDB) ancestorSeriesLocked(dir string) *Poster {
	if p := t.parentSeriesLocked(dir); p != nil {
		return p
	}
	if dir == "/" || dir == "" {
		return nil
	}
	cur := t.entryAtLocked(stdpath.Dir(dir), pathBase(dir))
	isSeasonDir := SeasonOf(pathBase(dir)) > 0 || (cur != nil && !cur.None && cur.Kind == "tv" && cur.Season > 0)
	if !isSeasonDir {
		return nil
	}
	if up := t.parentSeriesLocked(stdpath.Dir(dir)); up != nil && (cur == nil || cur.None || (cur.Kind == "tv" && cur.ID == up.ID)) {
		return up
	}
	if cur != nil && !cur.None && cur.Kind == "tv" && (cur.Dir == stdpath.Dir(dir) || cur.Dir == "") {
		cp := *cur
		cp.Season = 0
		if base, _, _, _ := CleanName(cp.Title); base != "" {
			cp.Title = base
		}
		return &cp
	}
	return nil
}

func (t *TMDB) verifyChildSeasonLocked(dir, name string, parent *Poster) series.InheritanceResult {
	if parent == nil {
		return series.InheritanceResult{}
	}
	ps := series.ParentSeries{
		ID:         parent.ID,
		Title:      parent.Title,
		Original:   parent.Original,
		FolderName: pathBase(dir),
		Year:       parent.Year,
	}
	return series.VerifySeasonInheritance(ps, name)
}

// lookupIn looks a name up as seen in dir: a season's folder inside a
// series' own folder (or nested inside a season folder) is that series' season
// ("亢奋 (2019)/亢奋 第三季 (2026)"), UNLESS VerifySeasonInheritance detects a spin-off or
// year conflict (e.g. "嗜血法医 (2006)/嗜血法医：杀魔新生 第一季 (2021)").
func (t *TMDB) lookupIn(ctx context.Context, name, dir string) (*Poster, error) {
	if season := SeasonOf(name); season > 0 {
		t.mu.Lock()
		var p *Poster
		var res series.InheritanceResult
		if parent := t.ancestorSeriesLocked(dir); parent != nil {
			res = t.verifyChildSeasonLocked(dir, name, parent)
			if res.Inherited {
				c := *parent
				p = &c
			}
		}
		t.mu.Unlock()
		if p != nil && res.Inherited {
			p.Manual, p.Rev, p.At = false, cleanerRev, time.Now().Unix()
			t.ApplySeason(ctx, p, season)
			p.Season = season // also when TMDB has no page of that season (one from an episode group)
			return p, nil
		}
	}
	return t.lookup(ctx, name)
}

// strayLocked: a season's folder whose record names another series than the
// series' folder it sits in (or a spin-off that was falsely inherited as parent.ID,
// or a season folder falsely cached as a movie): looked up again. t.mu is held.
func (t *TMDB) strayLocked(dir, name string, entry *Poster) bool {
	if entry == nil || entry.Manual || SeasonOf(name) == 0 {
		return false
	}
	if entry.Kind == "movie" {
		return true
	}
	parent := t.ancestorSeriesLocked(dir)
	if parent == nil {
		return false
	}
	res := t.verifyChildSeasonLocked(dir, name, parent)
	if !res.Inherited {
		// Spin-off or year-conflicting folder that was previously forced onto parent.ID must re-resolve.
		return entry.Kind == "tv" && entry.ID == parent.ID
	}
	return entry.None || entry.Kind != "tv" || entry.ID != parent.ID
}
