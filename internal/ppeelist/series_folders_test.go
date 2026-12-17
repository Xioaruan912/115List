package ppeelist

import (
	"path"
	"testing"
)

func TestExpandSeasonFolders(t *testing.T) {
	tm := filmsTMDB(t, nil, nil)
	const root = "/lib/美国恐怖故事 (2011)"
	const one = "美国恐怖故事 第一季 (2011)"
	const two = "美国恐怖故事 第二季 (2012)"
	const thirteen = "美国恐怖故事 第十三季 (2026)"
	base := &Poster{ID: 1413, Kind: "tv", Title: "美国恐怖故事", Year: 2011}
	view := &SeriesView{Base: base, Seasons: []SeriesSeason{{SeasonInfo: SeasonInfo{Season: 1}, Folder: one}, {SeasonInfo: SeasonInfo{Season: 2}}, {SeasonInfo: SeasonInfo{Season: 13}, Folder: thirteen}}}
	entries := []RenameEntry{{Name: one, IsDir: true}, {Name: thirteen, IsDir: true}}
	cache := map[string][]NameEntry{
		one:             {{Name: one, Dir: true}, {Name: two, Dir: true}, {Name: "其他剧 第三季", Dir: true}, {Name: "../Season 4", Dir: true}},
		one + "/" + one: {{Name: "美国恐怖故事 - S01E01 - 试播集.mkv"}},
		one + "/" + two: {{Name: "美国恐怖故事 - S02E01.mkv"}},
		thirteen:        {{Name: "美国恐怖故事 - S13E01.mkv"}},
	}
	tm.ExpandSeasonFolders(root, entries, view, func(dir string) []NameEntry {
		key := dir[len(root)+1:]
		if _, ok := cache[key]; !ok {
			t.Errorf("unexpected directory %q", dir)
		}
		return cache[key]
	})
	for i, want := range []string{one + "/" + one, one + "/" + two, thirteen} {
		if view.Seasons[i].Folder != want {
			t.Errorf("want %s got %+v", want, view.Seasons[i])
		}
	}
	// A newly organized direct season always wins.
	entries = append(entries, RenameEntry{Name: two, IsDir: true})
	view.Seasons[1].Folder = two
	tm.ExpandSeasonFolders(root, entries, view, func(dir string) []NameEntry { return cache[dir[len(root)+1:]] })
	if view.Seasons[1].Folder != two {
		t.Fatal("direct season replaced")
	}
}

func TestExpandQualitySeasonFolders(t *testing.T) {
	tm := filmsTMDB(t, nil, nil)
	const root = "/lib/鬼灭之刃 (2019)"
	const top = "鬼灭之刃 (2019) [tmdbid=85937]"
	view := &SeriesView{Base: &Poster{Kind: "tv", ID: 85937, Title: "鬼灭之刃"}, Seasons: []SeriesSeason{{SeasonInfo: SeasonInfo{Season: 1}}}}
	entries := []RenameEntry{{Name: top, IsDir: true}}
	cached := func(dir string) []NameEntry {
		switch path.Base(dir) {
		case top:
			return []NameEntry{{Name: "1080P 多语(LGNB)", Dir: true}, {Name: "4K 日语", Dir: true}}
		case "4K 日语":
			return nil
		case "1080P 多语(LGNB)":
			return []NameEntry{{Name: "Season 1", Dir: true}}
		case "Season 1":
			return []NameEntry{{Name: "S01E01.mkv"}}
		}
		return nil
	}
	tm.ExpandSeasonFolders(root, entries, view, cached)
	if view.Seasons[0].Folder != top+"/1080P 多语(LGNB)/Season 1" {
		t.Fatal(view.Seasons)
	}
}

func TestPlanNestedSeasonWrapper(t *testing.T) {
	tm := planTMDB(t, nil, nil)
	tm.http.Transport = rawTMDB{"tv/1413": `{"id":1413,"name":"美国恐怖故事","first_air_date":"2011-01-01","seasons":[{"season_number":1,"episode_count":12},{"season_number":2,"episode_count":13}]}`}
	const root = "/lib/美国恐怖故事 (2011)"
	const one = "美国恐怖故事 第一季 (2011)"
	const two = "美国恐怖故事 第二季 (2012)"
	tm.Set(one, root, &Poster{ID: 1413, Kind: "tv", Title: "美国恐怖故事", Year: 2011})
	plan, err := tm.PlanRenameIn(t.Context(), root+"/"+one, []RenameEntry{{Name: one, IsDir: true}, {Name: two, IsDir: true}}, 0, &RenameInherit{Kind: "tv", ID: 1413})
	if err != nil {
		t.Fatal(err)
	}
	unwrap := 0
	for _, it := range plan.Items {
		if it.Action == "unwrap" && it.Old == one {
			unwrap++
		}
	}
	if unwrap != 1 || find(plan, one).Action != "unwrap" || find(plan, two).Action != "up" {
		t.Fatalf("unsafe season plan %+v", plan.Items)
	}
}

func TestSeasonRepairIsSelective(t *testing.T) {
	tm := filmsTMDB(t, nil, nil)
	const root = "/lib/Show"
	const one = "Season 1"
	const two = "Season 2"
	tm.storeEntryLocked("/lib", "Show", &Poster{Kind: "tv", Name: "Show", Dir: "/lib", ID: 42, Title: "Show"}, "", "", "", 95, "test")
	tree := map[string][]NameEntry{root: {{Name: one, Dir: true}}, root + "/" + one: {{Name: one, Dir: true}, {Name: two, Dir: true}}}
	get := func(p string) []NameEntry { return tree[p] }
	if !SeasonContainer(one, []string{one, two}) || !tm.NeedsSeasonRepair(root, get) {
		t.Fatal("missed nested seasons")
	}
	tree[root] = append(tree[root], NameEntry{Name: two, Dir: true})
	if tm.NeedsSeasonRepair(root, get) {
		t.Fatal("target collision")
	}
	tree[root] = tree[root][:1]
	tree[root+"/"+one][1].Name = "Spin-off Season 2"
	if tm.NeedsSeasonRepair(root, get) {
		t.Fatal("different series")
	}
	tree[root+"/"+one] = []NameEntry{{Name: "Show.S01E01.mkv"}}
	if tm.NeedsSeasonRepair(root, get) {
		t.Fatal("requeued completed season")
	}
}

func TestExactSeasonWrapper(t *testing.T) {
	tm := filmsTMDB(t, nil, nil)
	const name = "样例 第三季 (2026)"
	const root = "/lib/样例 (2019)"
	dir := path.Join(root, name)
	tm.storeEntryLocked("/lib", path.Base(root), &Poster{Kind: "tv", Name: path.Base(root), Dir: "/lib", ID: 41, Title: "样例", Year: 2019}, "", "", "", 95, "test")
	tm.storeEntryLocked(dir, name, &Poster{Kind: "tv", Name: name, Dir: dir, ID: 41, Season: 3, Title: "样例", Year: 2019}, "", "", "", 95, "test")
	outer := []NameEntry{{Name: name, Dir: true}}
	top := append([]NameEntry{{Name: "S00", Dir: true}}, outer...)
	files := []NameEntry{{Name: "样例 - S03E01 - 启程.mkv", Size: 91}, {Name: "样例 - S03E02 - 归来.mkv", Size: 92}}
	if plan := tm.ExactSeasonWrapper(root, name, top, outer, files); plan == nil || len(plan.Items) != 2 {
		t.Fatal("missed canonical duplicate wrapper")
	}
	for _, bad := range []string{"样例 - S03E01.mkv", "样例 S01E02.mkv", "样例外传 S03E02.mkv", "样例 - S03E02.srt", "OVA.mkv"} {
		if tm.ExactSeasonWrapper(root, name, top, outer, append(files[:1:1], NameEntry{Name: bad, Size: 92})) != nil {
			t.Fatal(bad)
		}
	}
	if tm.ExactSeasonWrapper(root, name, append(top, NameEntry{Name: "Season 3", Dir: true}), outer, files) != nil {
		t.Fatal("ambiguous season")
	}
	if tm.ExactSeasonWrapper(root, name, top, append(outer, files[0]), files) != nil {
		t.Fatal("nonempty destination")
	}
}

func TestRestoreSeasonIdentity(t *testing.T) {
	tm := planTMDB(t, nil, nil)
	tm.http.Transport = rawTMDB{"tv/42/season/3": `{"name":"第三季","air_date":"2026-01-02","poster_path":"/s3.jpg"}`}
	tm.storeEntryLocked("/lib", "样例 (2019)", &Poster{Kind: "tv", Name: "样例 (2019)", Dir: "/lib", ID: 42, Title: "样例", Year: 2019}, "", "", "", 95, "test")
	const dir = "/lib/样例 (2019)"
	const name = "样例 第三季 (2026)"
	files := []NameEntry{{Name: "样例 - S03E01 - 开始.mkv", Size: 234}}
	if !tm.RestoreSeasonIdentity(t.Context(), dir, name, files) {
		t.Fatal("did not restore identity")
	}
	got := tm.entryAt(dir, name)
	if got == nil || got.Season != 3 || got.ID != 42 || got.Poster != "/s3.jpg" || got.Manual {
		t.Fatal(got)
	}
	if tm.RestoreSeasonIdentity(t.Context(), dir, name, files) {
		t.Fatal("overwrote existing record")
	}
}
