package ppeelist

import (
	"context"
	stdpath "path"
	"sort"
	"strconv"
	"time"
)

// The series page: what a folder of a TV series is (the series, which season),
// TMDB's episodes of that season with stills and synopses, and which file of
// the folder is which episode. A series' own folder (holding season folders)
// gets its seasons, each pointed at its folder. Everything comes from the
// poster store and TMDB (cached for half a day), never from the drive.

// EpisodeVersion represents one available video file for an episode or bonus clip.
type EpisodeVersion struct {
	File string `json:"file"`
	Size int64  `json:"size,omitempty"`
}

// SeriesEpisode is one episode of the season, with its file when the folder has it.
type SeriesEpisode struct {
	Episode      int              `json:"episode"`
	StartEpisode int              `json:"start_episode,omitempty"`
	EndEpisode   int              `json:"end_episode,omitempty"`
	Name         string           `json:"name,omitempty"`
	Overview     string           `json:"overview,omitempty"`
	Still        string           `json:"still,omitempty"`
	Air          string           `json:"air,omitempty"`
	Runtime      int              `json:"runtime,omitempty"`
	Rating       float64          `json:"rating,omitempty"`
	File         string           `json:"file,omitempty"`
	Versions     []EpisodeVersion `json:"versions,omitempty"`
}

// SeriesSeason is one season of the series and, when known, its folder here.
type SeriesSeason struct {
	SeasonInfo
	Folder  string `json:"folder,omitempty"`
	Virtual bool   `json:"virtual,omitempty"`
}

// SeriesView is what the series page shows for one folder.
type SeriesView struct {
	Base    *Poster // the series itself (title, synopsis, backdrop)
	Subject *Poster // what the folder matched (a season's poster for a season folder)
	// Season the folder holds; 0 for the series' own folder of season folders.
	Season   int
	Seasons  []SeriesSeason
	Episodes []SeriesEpisode
	// Extra: video files of the folder that are no episode of the season.
	Extra      []string
	ExtraFiles []EpisodeVersion
}

var (
	detailsMemo = newMemo[*Poster]("details")       // "kind/id/language"
	seasonsMemo = newMemo[[]SeasonInfo]("seasons2") // series id (seasons2: since episode-group seasons; the old answers are dropped)
)

// cachedDetails is Details kept for half a day.
func (t *TMDB) cachedDetails(ctx context.Context, kind string, id int) (*Poster, error) {
	key := kind + "/" + strconv.Itoa(id) + "/" + t.Config().Language
	return detailsMemo.fetch(ctx, key, func(ctx context.Context) (*Poster, error) { return t.Details(ctx, kind, id) })
}

// cachedSeasons is Seasons kept for half a day.
func (t *TMDB) cachedSeasons(ctx context.Context, id int) []SeasonInfo {
	list, _ := seasonsMemo.fetch(ctx, strconv.Itoa(id), func(ctx context.Context) ([]SeasonInfo, error) { return t.Seasons(ctx, id) })
	return list
}

// CachedEpisodeCounts reads regular seasons from the existing series cache.
// Never start metadata or storage requests while rendering a library page.
func CachedEpisodeCounts(id int) []int {
	seasons, at, ok := seasonsMemo.get(strconv.Itoa(id))
	if !ok || time.Since(at) >= memoKeep {
		return nil
	}
	return episodeCounts(seasons)
}

func episodeCounts(seasons []SeasonInfo) []int {
	var counts []int
	expected := 0
	stopped := false
	for _, season := range seasons {
		if season.Season == 0 {
			continue // specials do not count toward series completion
		}
		expected++
		if season.Season != expected {
			return nil // numbering gaps or out-of-order metadata
		}
		if season.Episodes <= 0 {
			stopped = true
			continue // announced trailing season with no episodes yet
		}
		if stopped {
			return nil // intermediate season missing episode count before a later aired season
		}
		counts = append(counts, season.Episodes)
	}
	if len(counts) == 0 {
		return nil
	}
	return counts
}

// Series builds the series page of a folder; nil when the folder is no series.
func (t *TMDB) Series(ctx context.Context, dir string, entries []RenameEntry) (*SeriesView, error) {
	return t.SeriesAt(ctx, dir, entries, -1)
}

// SeriesAt builds the series page of a folder for an optional requested season (negative = auto).
func (t *TMDB) SeriesAt(ctx context.Context, dir string, entries []RenameEntry, requestedSeason int) (*SeriesView, error) {
	if !t.Enabled() || !t.Config().Enabled || !t.Covers(dir) || dir == "/" {
		return nil, nil
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	subject, err := t.subjectOf(ctx, dir, entries)
	if err != nil || subject == nil || subject.None || subject.Kind != "tv" {
		return nil, err
	}
	base, err := t.cachedDetails(ctx, "tv", subject.ID)
	if err != nil {
		return nil, err
	}
	view := &SeriesView{Base: base, Subject: subject}
	seasons := t.cachedSeasons(ctx, subject.ID)
	counts, last := map[int]int{}, 0
	for _, s := range seasons {
		counts[s.Season] = s.Episodes
		if s.Season > last {
			last = s.Season
		}
	}

	// Season folders inside: "第二季", "Season 2", "Season 0", "Specials".
	folders := map[int]string{}
	var videoEntries []RenameEntry
	for _, e := range entries {
		switch {
		case e.IsDir:
			if s := SeasonOf(e.Name); s > 0 && folders[s] == "" {
				folders[s] = e.Name
			} else if IsSpecialsFolder(e.Name) && folders[0] == "" {
				folders[0] = e.Name
			}
		case mediaExt.MatchString(e.Name):
			videoEntries = append(videoEntries, e)
		}
	}
	sort.Slice(videoEntries, func(i, j int) bool { return videoEntries[i].Name < videoEntries[j].Name })
	seenSeasonInList := map[int]bool{}
	for _, s := range seasons {
		seenSeasonInList[s.Season] = true
		view.Seasons = append(view.Seasons, SeriesSeason{SeasonInfo: s, Folder: folders[s.Season]})
	}
	if folders[0] != "" && !seenSeasonInList[0] {
		seenSeasonInList[0] = true
		view.Seasons = append(view.Seasons, SeriesSeason{
			SeasonInfo: SeasonInfo{Season: 0, Name: "特别篇"},
			Folder:     folders[0],
		})
	}
	if len(videoEntries) == 0 {
		return view, nil // the series' own folder: its seasons only
	}
	folder := pathBase(dir)
	isSpecialDir := IsSpecialsFolder(folder)
	// The series' own folder with seasons' folders in it, and a video or two
	// lying beside them ("泰迪熊 (2024)/泰迪熊.mkv"): still the series' page,
	// its seasons; the loose videos are extras, not a season of their own.
	if len(folders) > 0 && SeasonOf(folder) == 0 && !isSpecialDir && subject.Season == 0 {
		for _, v := range videoEntries {
			view.Extra = append(view.Extra, v.Name)
			view.ExtraFiles = append(view.ExtraFiles, EpisodeVersion{File: v.Name, Size: v.Size})
		}
		return view, nil
	}

	// Detect explicit seasons across files in this folder (supports flat multi-season folders).
	explicitSeasons := map[int]int{}
	for _, v := range videoEntries {
		if IsSeriesExtraName(v.Name) {
			continue
		}
		s, startEp, _ := ParseEpisodeRange(v.Name)
		if startEp == 0 {
			continue
		}
		if s > 0 || IsExplicitSpecialEpisode(v.Name) {
			explicitSeasons[s]++
		}
	}

	folderSeason := subject.Season
	if folderSeason == 0 {
		folderSeason = SeasonOf(folder)
	}
	pinned := folderSeason > 0 || isSpecialDir
	flatMultiSeason := len(folders) == 0 && !pinned && len(explicitSeasons) > 1
	if flatMultiSeason {
		for s, cnt := range explicitSeasons {
			if !seenSeasonInList[s] {
				seenSeasonInList[s] = true
				name := ""
				if s == 0 {
					name = "特别篇"
				}
				view.Seasons = append(view.Seasons, SeriesSeason{
					SeasonInfo: SeasonInfo{Season: s, Name: name, Episodes: cnt},
					Virtual:    true,
				})
			}
		}
		for i := range view.Seasons {
			if explicitSeasons[view.Seasons[i].Season] > 0 {
				view.Seasons[i].Virtual = true
			}
		}
		sort.Slice(view.Seasons, func(i, j int) bool {
			si, sj := view.Seasons[i].Season, view.Seasons[j].Season
			if (si == 0) != (sj == 0) {
				return si != 0
			}
			return si < sj
		})
	}

	season := folderSeason
	switch {
	case isSpecialDir:
		season = 0
	case requestedSeason >= 0 && !pinned && explicitSeasons[requestedSeason] > 0:
		season = requestedSeason
	case flatMultiSeason:
		best := 0
		for s := range explicitSeasons {
			if s > 0 && (best == 0 || s < best) {
				best = s
			}
		}
		season = best
	case season == 0:
		best := 0
		for s, n := range explicitSeasons {
			if n > explicitSeasons[best] || (n == explicitSeasons[best] && s < best) {
				best = s
			}
		}
		season = best
		if season == 0 {
			season = 1
		}
	}
	fixed := pinned
	view.Season = season

	type epCand struct {
		file  string
		size  int64
		start int
		end   int
	}
	candsByEp := map[int][]epCand{}
	for _, v := range videoEntries {
		if IsSeriesExtraName(v.Name) {
			view.Extra = append(view.Extra, v.Name)
			view.ExtraFiles = append(view.ExtraFiles, EpisodeVersion{File: v.Name, Size: v.Size})
			continue
		}
		s, startEp, endEp := ParseEpisodeRange(v.Name)
		if startEp == 0 {
			view.Extra = append(view.Extra, v.Name)
			view.ExtraFiles = append(view.ExtraFiles, EpisodeVersion{File: v.Name, Size: v.Size})
			continue
		}
		explicit := s > 0 || IsExplicitSpecialEpisode(v.Name)
		if fixed || !explicit {
			s = season
		}
		if startEp == endEp {
			s, startEp = placeEpisode(counts, last, s, startEp, explicit)
			endEp = startEp
		}
		if s != season {
			if flatMultiSeason {
				continue // belongs to another virtual season in this flat directory
			}
			view.Extra = append(view.Extra, v.Name)
			view.ExtraFiles = append(view.ExtraFiles, EpisodeVersion{File: v.Name, Size: v.Size})
			continue
		}
		for ep := startEp; ep <= endEp; ep++ {
			candsByEp[ep] = append(candsByEp[ep], epCand{file: v.Name, size: v.Size, start: startEp, end: endEp})
		}
	}

	buildEpisodeBinding := func(epNum int) (file string, startEp, endEp int, versions []EpisodeVersion) {
		cands := candsByEp[epNum]
		if len(cands) == 0 {
			return "", 0, 0, nil
		}
		sort.SliceStable(cands, func(i, j int) bool {
			si := ScoreEpisodeVersion(cands[i].file, cands[i].size)
			sj := ScoreEpisodeVersion(cands[j].file, cands[j].size)
			if si != sj {
				return si > sj
			}
			return cands[i].file < cands[j].file
		})
		best := cands[0]
		if best.end > best.start {
			startEp, endEp = best.start, best.end
		}
		if len(cands) > 1 {
			versions = make([]EpisodeVersion, len(cands))
			for i, c := range cands {
				versions[i] = EpisodeVersion{File: c.file, Size: c.size}
			}
		}
		return best.file, startEp, endEp, versions
	}

	cached := t.episodes(ctx, subject.ID, season)
	seen := map[int]bool{}
	for _, e := range cached.list {
		name := e.Name
		if genericEpisode.MatchString(name) {
			name = ""
		}
		file, startEp, endEp, versions := buildEpisodeBinding(e.EpisodeNumber)
		view.Episodes = append(view.Episodes, SeriesEpisode{
			Episode: e.EpisodeNumber, StartEpisode: startEp, EndEpisode: endEp,
			Name: name, Overview: e.Overview, Still: e.StillPath,
			Air: e.AirDate, Runtime: e.Runtime, Rating: e.VoteAverage,
			File: file, Versions: versions,
		})
		seen[e.EpisodeNumber] = true
	}
	// Files beyond what TMDB lists (a season still airing, a special) keep their place.
	for ep := range candsByEp {
		if !seen[ep] {
			file, startEp, endEp, versions := buildEpisodeBinding(ep)
			view.Episodes = append(view.Episodes, SeriesEpisode{
				Episode: ep, StartEpisode: startEp, EndEpisode: endEp,
				File: file, Versions: versions,
			})
		}
	}
	sort.Slice(view.Episodes, func(i, j int) bool { return view.Episodes[i].Episode < view.Episodes[j].Episode })
	return view, nil
}

// SeriesRoot is the series' own folder above a season folder: the parent, when
// the poster store knows it as the same series ("剧集" holding many is no root).
func (t *TMDB) SeriesRoot(dir string, view *SeriesView) string {
	if view == nil || view.Season == 0 || dir == "/" {
		return ""
	}
	parent := stdpath.Dir(dir)
	t.mu.Lock()
	entry := t.entryAtLocked(stdpath.Dir(parent), pathBase(parent))
	t.mu.Unlock()
	if entry == nil || entry.None || entry.Kind != "tv" || entry.ID != view.Base.ID {
		return ""
	}
	return parent
}
