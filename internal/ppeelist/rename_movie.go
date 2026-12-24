package ppeelist

import (
	"context"
	"fmt"
	stdpath "path"
	"sort"
	"strings"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/movie"
)

func (t *TMDB) planMovieVideos(ctx context.Context, b videoBatch, dir string, shelf bool) (multi bool, seriesName string) {
	base, subject, title, plan := b.base, b.subject, b.title, b.plan
	entries, videos := b.entries, b.videos
	newBase, into, add := b.newBase, b.into, b.add
	whole := titleYear(title, base.Year)
	films := map[int]bool{}
	filmTitles := map[int]string{}
	size := map[string]int64{}
	for _, e := range entries {
		size[e.Name] = e.Size
	}
	type placed struct {
		video, name, part, title string
		id                       int
	}
	var list []placed
	var unmatched []string
	for i, v := range videos {
		if len(videos) == 1 && !shelf {
			list = append(list, placed{video: v, name: whole, title: title, id: subject.ID})
			continue
		}
		// Several films in one folder ("大话西游之大圣娶亲 - CD1.iso" next to
		// "唐伯虎点秋香.iso"): each video by its own name, parts by theirs without the part.
		stem := mediaExt.ReplaceAllString(v, "")
		part, look := "", v
		if m := partTag.FindStringSubmatchIndex(stem); m != nil {
			part = " - CD" + stem[m[2]:m[3]]
			look = strings.TrimSpace(strings.Trim(stem[:m[0]]+" "+stem[m[1]:], " -_."))
		}
		var own *Poster
		if i < 80 && !Skip(v) {
			if fp, err := t.resolve(ctx, look, dir); err == nil && !fp.None && fp.Kind == "movie" {
				own = fp
			}
		}
		if own == nil && part != "" && !shelf {
			own = subject // the folder's film in parts
		}
		if own == nil {
			unmatched = append(unmatched, v)
			continue
		}
		p := placed{video: v, name: titleYear(SafeName(own.Title), own.Year), title: SafeName(own.Title), part: part, id: own.ID}
		if own == subject {
			p.name, p.title = whole, title
		}
		list = append(list, p)
	}
	// "魔戒再现2.iso" found nothing (it searches like a sequel) beside a
	// "魔戒再现1.iso" that did: its second disc.
	for _, v := range unmatched {
		stem := mediaExt.ReplaceAllString(v, "")
		found := false
		if strings.HasSuffix(stem, "2") {
			for _, p := range list {
				if mediaExt.ReplaceAllString(p.video, "") == stem[:len(stem)-1]+"1" && p.part == "" {
					list = append(list, placed{video: v, name: p.name, title: p.title, id: p.id})
					found = true
					break
				}
			}
		}
		if !found {
			add(RenameItem{Old: v, Kind: "video", Reason: "several"})
		}
	}
	for _, p := range list {
		films[p.id], filmTitles[p.id] = true, p.title
	}
	// Films in folders of their own beside the videos here, or only
	// folders here: a series' folder ("招魂/招魂3 (2021)/"), not one film's.
	dirs := 0
	for _, e := range entries {
		if e.IsDir && !Skip(e.Name) && SeasonOf(e.Name) == 0 {
			dirs++
		}
	}
	onlyDirs := len(videos) == 0 && dirs > 1
	if dirs > 0 && (len(videos) > 0 || onlyDirs) && !shelf {
		asked := 0
		for _, e := range entries {
			if !e.IsDir || Skip(e.Name) || SeasonOf(e.Name) > 0 || asked >= 12 {
				continue
			}
			asked++
			fp, err := t.resolve(ctx, e.Name, dir)
			if err != nil || fp.None || fp.Kind != "movie" {
				continue
			}
			if !onlyDirs && fp.ID != subject.ID && !t.sameCollection(ctx, subject.ID, fp.ID) {
				continue // "花絮", a film's extras: no film of the series
			}
			films[fp.ID] = true
			filmTitles[fp.ID] = SafeName(fp.Title)
		}
	}
	multi = len(films) > 1 || onlyDirs || shelf
	if multi {
		seriesName, plan.SeriesFirst = t.seriesOf(ctx, filmTitles)
	}
	// One film in several files that are no parts (a 3D and a 4K disc): the
	// largest takes the plain name, the others a version, for the person to confirm.
	byFilm := map[string][]int{}
	for i, p := range list {
		key := fmt.Sprint(p.id, p.part)
		byFilm[key] = append(byFilm[key], i)
	}
	version := make([]string, len(list))
	for _, group := range byFilm {
		if len(group) < 2 {
			continue
		}
		allCurated := true
		for _, at := range group {
			if !isCuratedVersionName(list[at].video, list[at].title, base.Year) {
				allCurated = false
				break
			}
		}
		if allCurated {
			for _, at := range group {
				list[at].name = strings.TrimSuffix(list[at].video, stdpath.Ext(list[at].video))
				list[at].part = ""
				version[at] = "curated"
			}
			continue
		}
		// "魔戒再现1.iso", "魔戒再现2.iso": the two discs of one film, parts.
		if len(group) == 2 && list[group[0]].part == "" {
			a, b := mediaExt.ReplaceAllString(list[group[0]].video, ""), mediaExt.ReplaceAllString(list[group[1]].video, "")
			if a > b {
				a, b = b, a
				group[0], group[1] = group[1], group[0]
			}
			if len(a) == len(b) && strings.HasSuffix(a, "1") && strings.HasSuffix(b, "2") && a[:len(a)-1] == b[:len(b)-1] &&
				!sequelTitle(a[:len(a)-1], list[group[0]].title) {
				list[group[0]].part, list[group[1]].part = " - CD1", " - CD2"
				continue
			}
		}
		sort.SliceStable(group, func(a, b int) bool { return size[list[group[a]].video] > size[list[group[b]].video] })
		names := make([]string, len(group))
		isEdition := func(tag string) bool {
			ev := movie.ExtractVersions(tag)
			return len(ev) > 0 && strings.Join(ev, " ") == tag
		}
		existingCount := map[string]int{}
		for i, at := range group {
			names[i] = list[at].video
			if i > 0 {
				if prev := existingVersionSuffix(list[at].video, list[at].name+list[at].part, isEdition); prev != "" {
					existingCount[strings.ToLower(prev)]++
				}
			}
		}
		for i, at := range group {
			version[at] = "main"
			if i > 0 {
				lbl := movie.VersionLabel(names, i, versionTag(names, i))
				if strings.HasPrefix(lbl, "版本") {
					if prev := existingVersionSuffix(list[at].video, list[at].name+list[at].part, isEdition); prev != "" && existingCount[strings.ToLower(prev)] == 1 {
						lbl = prev
					}
				}
				version[at] = lbl
			}
		}
	}
	for i, p := range list {
		name := p.name + p.part
		if version[i] != "" && version[i] != "main" && version[i] != "curated" {
			name += " - " + version[i]
		}
		item := RenameItem{MediaID: p.id, Old: p.video, New: name + extOf(p.video), Kind: "video"}
		if multi {
			item.Into = p.name // each film of a folder of several in a folder of its own
		}
		if version[i] != "" && version[i] != "curated" && (item.Old != item.New || item.Into != "") {
			item.Reason, item.Size = "version", size[p.video]
		}
		stem := strings.TrimSuffix(p.video, stdpath.Ext(p.video))
		newBase[stem], into[stem] = name, item.Into
		add(item)
	}

	return multi, seriesName
}
