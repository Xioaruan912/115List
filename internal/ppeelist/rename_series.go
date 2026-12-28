package ppeelist

import (
	"context"
	"fmt"
	stdpath "path"
	"sort"
	"strings"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/documentary"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/series"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/variety"
)

func varietyEpisode(name string) (int, int) {
	issue := variety.ParseIssue(name)
	if issue.IssueDate != "" && issue.IssueNum == 0 && !epSxxEyy.MatchString(name) {
		return issue.Season, 0
	}
	s, e := ParseEpisode(name)
	if e > 0 {
		return s, e
	}
	return issue.Season, issue.IssueNum
}

func (t *TMDB) planSeriesVideos(ctx context.Context, b videoBatch, folder string, season int, ownSeason bool, inherit *RenameInherit, episodeBase map[[2]int]string) (folderSeason, seasonYear int) {
	base, subject, title, plan := b.base, b.subject, b.title, b.plan
	entries, videos := b.entries, b.videos
	newBase, into, add := b.newBase, b.into, b.add
	parsedSeason := SeasonOf(folder)
	category := subject.Cat
	if category == "" {
		category = base.Cat
	}
	if category == "documentary" {
		parsedSeason = documentary.Parse(folder).Season
	}
	parse := func(name string) (int, int) {
		if series.PreserveBonus(name) {
			return 0, 0
		}
		if category == "variety" {
			return varietyEpisode(name)
		}
		s, e, _ := ParseEpisodeRange(name)
		return s, e
	}
	seasonDirs := map[int]string{}
	for _, e := range entries {
		if e.IsDir && !Skip(e.Name) {
			if s := SeasonOf(e.Name); s > 0 && seasonDirs[s] == "" {
				seasonDirs[s] = e.Name
			}
		}
	}
	// Which season: chosen by hand, the folder's name ("第五季", "Season 2"),
	// the folder's own poster, then the folder above. A folder without a season
	// in its own name that already holds season subdirectories is a series root.
	switch {
	case season > 0:
		folderSeason = season
	case len(seasonDirs) >= 1 && parsedSeason == 0:
		folderSeason = 0
	case parsedSeason > 0:
		folderSeason = parsedSeason
	case ownSeason && subject.Season > 0:
		folderSeason = subject.Season
	case inherit != nil && inherit.Season > 0:
		folderSeason = inherit.Season
	}
	// The videos themselves name one season ("… S01E170 …"): the folder is
	// that season, whatever its own name says.
	if folderSeason == 0 && len(seasonDirs) == 0 {
		one := 0
		for _, v := range videos {
			s, _ := parse(v)
			if s == 0 {
				continue
			}
			if one == 0 {
				one = s
			} else if one != s {
				one = -1
				break
			}
		}
		if one > 0 {
			folderSeason = one
		}
	}
	// A folder that is one season decides the season, even over "S01E05" in
	// a file name: names given under a wrong season must be fixable.
	anthology := false // set below: TMDB has one season, the release counts another
	seasonOf := func(s int) int {
		switch {
		case folderSeason > 0:
			return folderSeason
		case anthology && s > 1:
			return 1
		case s > 0:
			return s
		}
		return 1
	}
	// Episode counts turn absolute numbering (S2 starting at 29) into
	// numbering within the season.
	counts := map[int]int{}
	years := map[int]int{}
	last := 0
	if seasons, err := t.Seasons(ctx, subject.ID); err == nil {
		for _, s := range seasons {
			counts[s.Season] = s.Episodes
			years[s.Season] = s.Year
			if s.Season > last {
				last = s.Season
			}
		}
	}
	// A series TMDB has as one season that a release numbers as another: an
	// anthology's seasons as separate series ("Monster.2022.S02E01" is
	// 怪物：梅内德斯兄弟的故事, one season of 9 on TMDB). Its only season,
	// when the episode numbers fit inside it.
	if last == 1 && counts[1] > 0 {
		named, top := 0, 0
		for _, v := range videos {
			s, ep := parse(v)
			if s > named {
				named = s
			}
			if ep > top {
				top = ep
			}
		}
		if top > 0 && top <= counts[1] && (folderSeason > 1 || named > 1) {
			anthology = true
			if folderSeason > 1 {
				folderSeason = 1
			}
		}
	}
	// Nothing names the season, the files do not either, and their numbers
	// fit inside the first season (so they are not counted on from it): with
	// several seasons this could be any of them. Wait for the person —
	// unless the folder holds the whole first season ("001-170全集").
	if folderSeason == 0 && seasonsWithEpisodes(counts) > 1 {
		named, top := false, 0
		seen := map[int]bool{}
		for _, v := range videos {
			s, ep := parse(v)
			if s > 0 {
				named = true
			}
			if ep > top {
				top = ep
			}
			if ep > 0 && ep <= counts[1] {
				seen[ep] = true
			}
		}
		if !named && counts[1] > 0 && top == counts[1] && len(seen)*10 >= counts[1]*9 {
			folderSeason = 1
		} else if !named && top > 0 && top <= counts[1] {
			plan.Need = "season"
			for _, v := range videos {
				plan.Items = append(plan.Items, RenameItem{Old: v, Kind: "video", Reason: "pick-season"})
			}
			return folderSeason, seasonYear
		}
	}
	seasonYear = years[folderSeason]
	titles := map[int]map[int]string{}
	size := map[string]int64{}
	for _, e := range entries {
		size[e.Name] = e.Size
	}
	type episodeFile struct {
		old     string
		s, ep   int
		name    string
		version string
	}
	var found []*episodeFile
	byEpisode := map[[2]int][]*episodeFile{}
	numbered := 0
	for _, v := range videos {
		if _, ep := parse(v); ep > 0 {
			numbered++
		}
	}
	for _, v := range videos {
		s, ep := parse(v)
		if series.PreserveBonus(v) {
			continue
		}
		if category == "variety" && ep == 0 {
			issue := variety.ParseIssue(v)
			if issue.IssueDate != "" {
				name := title + " - " + SafeName(variety.DisplayLabel(issue))
				newBase[VideoStem(v)] = name
				add(RenameItem{Old: v, Kind: "video", New: name + extOf(v), Season: folderSeason})
				continue
			}
		}
		if ep == 0 {
			if numbered > 0 {
				continue // a bonus beside the episodes ("…[特别篇]…"): it stays as it is
			}
			add(RenameItem{Old: v, Kind: "video", Reason: "no-episode"})
			continue
		}
		s, ep = placeEpisode(counts, last, seasonOf(s), ep, s > 0)
		if titles[s] == nil {
			titles[s] = t.episodeTitles(ctx, subject.ID, s)
		}
		name := series.FormatEpisodeFile(title, s, ep, "", "")
		issue := variety.ParsedIssue{}
		if category == "variety" {
			issue = variety.ParseIssue(v)
		}
		et := SafeName(titles[s][ep])
		if placeholderTitle.MatchString(et) {
			et = ""
		}
		if _, start, end := ParseEpisodeRange(v); start > 0 && end > start {
			name += fmt.Sprintf("-E%02d", ep+end-start)
		} else if et != "" && ((issue.PartLabel == "" && issue.IssueDate == "") || variety.DisplayLabel(variety.ParseIssue(et)) == variety.DisplayLabel(issue)) {
			name += " - " + et
		} else if issue.PartLabel != "" || issue.IssueDate != "" {
			name += " - " + SafeName(variety.DisplayLabel(issue))
		} else if lt := localEpisodeTitle(v, s, ep); lt != "" {
			// TMDB has no name for it: the file's own name keeps its title
			// ("…S01E100.100期特辑：诸神之战…" stays "… - 100期特辑：诸神之战").
			name += " - " + lt
		} else if category == "variety" {
			if label := variety.DisplayLabel(variety.ParseIssue(v)); label != "" {
				name += " - " + SafeName(label)
			}
		}
		f := &episodeFile{old: v, s: s, ep: ep, name: name}
		found = append(found, f)
		byEpisode[[2]int{s, ep}] = append(byEpisode[[2]int{s, ep}], f)
	}
	// One episode in several files (a 14 GB remux beside a 2 GB encode):
	// if all files already carry curated title + SxxEyy + release specs, keep them as-is;
	// otherwise the largest takes the plain name, the others a version tag.
	for _, group := range byEpisode {
		if category == "variety" {
			labels := map[string]bool{}
			for _, part := range group {
				labels[part.name] = true
			}
			if len(labels) == len(group) {
				continue
			}
		}
		if len(group) < 2 {
			continue
		}
		allCurated := true
		for _, f := range group {
			if !isCuratedVersionName(f.old, title, 0) {
				allCurated = false
				break
			}
		}
		if allCurated {
			for _, f := range group {
				f.name = strings.TrimSuffix(f.old, stdpath.Ext(f.old))
				f.version = "curated"
			}
			continue
		}
		sort.SliceStable(group, func(i, j int) bool { return size[group[i].old] > size[group[j].old] })
		names := make([]string, len(group))
		existingCount := map[string]int{}
		for i, f := range group {
			names[i] = f.old
			if i > 0 {
				if prev := existingVersionSuffix(f.old, f.name, nil); prev != "" {
					existingCount[strings.ToLower(prev)]++
				}
			}
		}
		for i, f := range group {
			f.version = "main"
			if i > 0 {
				lbl := versionTag(names, i)
				if strings.HasPrefix(lbl, "版本") {
					if prev := existingVersionSuffix(f.old, f.name, nil); prev != "" && existingCount[strings.ToLower(prev)] == 1 {
						lbl = prev
					}
				}
				f.version = lbl
				f.name += " - " + f.version
			}
		}
	}
	// A series' own folder holding one season's episodes at its level ("请回答1988
	// (2015)/请回答1988 - S01E01 - ….mkv"): they go into that season's folder.
	seriesOwnName := titleYear(title, base.Year)
	isSeriesFolder := folder == seriesOwnName || (base.Year == 0 && folder == title)
	seasonFolder := folderSeason > 0 && isSeriesFolder && SeasonOf(folder) == 0 && len(seasonDirs) == 0 && !plan.Inherited
	if seasonFolder {
		for _, v := range videos {
			if s, ep := parse(v); ep > 0 && s > 0 && s != folderSeason {
				seasonFolder = false // episodes of other seasons too: the folder is no season's
				break
			}
		}
	}
	distinctSeasons := map[int]bool{}
	for _, f := range found {
		if f.s > 0 {
			distinctSeasons[f.s] = true
		}
	}
	multiSeasonRoot := folderSeason == 0 && parsedSeason == 0 && !plan.Inherited && len(distinctSeasons) >= 2
	gather := (folderSeason == 0 && len(seasonDirs) > 0) || seasonFolder || multiSeasonRoot
	for _, f := range found {
		stem := strings.TrimSuffix(f.old, stdpath.Ext(f.old))
		newBase[stem] = f.name
		if f.version == "" || f.version == "main" {
			episodeBase[[2]int{f.s, f.ep}] = f.name
		}
		item := RenameItem{Old: f.old, New: f.name + extOf(f.old), Kind: "video", Season: f.s, Episode: f.ep}
		if gather && f.s > 0 {
			// By the name its season's folder takes (整理 renames that folder first, deepest first).
			item.Into = SeasonDirectory(title, f.s, firstYear(years[f.s], base.Year))
			into[stem] = item.Into
		}
		if f.version != "" && f.version != "curated" && (item.New != item.Old || item.Into != "") {
			item.Reason, item.Size = "version", size[f.old]
		}
		add(item)
	}

	return folderSeason, seasonYear
}

func OrganizeIssueLabel(name string) string { return variety.DisplayLabel(variety.ParseIssue(name)) }
