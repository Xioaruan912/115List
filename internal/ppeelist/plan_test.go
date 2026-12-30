package ppeelist

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"golang.org/x/time/rate"
)

// fakeTMDB answers film details from films (by id) and finds nothing in searches.
type fakeTMDB map[string]tmdbItem

func (f fakeTMDB) RoundTrip(r *http.Request) (*http.Response, error) {
	rec := httptest.NewRecorder()
	path := strings.TrimPrefix(r.URL.Path, "/3/")
	if item, ok := f[path]; ok {
		_ = json.NewEncoder(rec).Encode(item)
	} else {
		_, _ = io.WriteString(rec, `{"results":[]}`)
	}
	return rec.Result(), nil
}

func film(id int, title, date string, collection int, collectionName string) tmdbItem {
	item := tmdbItem{ID: id, Title: title, ReleaseDate: date}
	if collection > 0 {
		item.BelongsToCollection = &struct {
			ID   int    `json:"id"`
			Name string `json:"name"`
		}{collection, collectionName}
	}
	return item
}

func planTMDB(t *testing.T, films []tmdbItem, names map[string]int) *TMDB {
	detailsMemo.clear() // ids mean other films in each test
	seasonsMemo.clear()
	collectionMemo.clear()
	episodesMemo.clear()
	orderMemo.clear()
	fake := fakeTMDB{}
	byID := map[int]tmdbItem{}
	for _, f := range films {
		fake["movie/"+itoa(f.ID)] = f
		byID[f.ID] = f
	}
	tm := &TMDB{dir: t.TempDir(), token: "x", http: &http.Client{Transport: fake}, limiter: rate.NewLimiter(rate.Inf, 1),
		entries: map[string]*Poster{}, queue: make(chan lookupJob, 16), queued: map[string]bool{},
		enrich: make(chan [2]string, 16), enriched: map[string]bool{}}
	for name, id := range names {
		p := byID[id].poster("movie")
		p.Name = name
		tm.entries[Key(name)] = p
	}
	return tm
}

func itoa(n int) string { b, _ := json.Marshal(n); return string(b) }

func find(plan *RenamePlan, old string) RenameItem {
	for _, item := range plan.Items {
		if item.Old == old {
			return item
		}
	}
	return RenameItem{}
}

const conjuring = "招魂（系列）"

func TestPlanReleaseFolderInsideFilmOfSeries(t *testing.T) {
	// 潜伏 (2011)/潜伏3 (2015)/[DBD-Raws][潜伏3]…/ is 潜伏3, not the series' first film.
	tm := planTMDB(t, []tmdbItem{film(1, "潜伏", "2011-01-01", 9, ""), film(3, "潜伏3", "2015-01-01", 9, "")},
		map[string]int{"潜伏 (2011)": 1, "潜伏3 (2015)": 3})
	dir := "/lib/潜伏 (2011)/潜伏3 (2015)/[DBD-Raws][潜伏3][1080P][BDRip][HEVC-10bit][中英外挂][FLAC][MKV]"
	plan, err := tm.PlanRenameIn(context.Background(), dir, []RenameEntry{{Name: "潜伏 (2011).mkv"}, {Name: "潜伏 (2011).ass"}}, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := find(plan, "潜伏 (2011).mkv").New; got != "潜伏3 (2015).mkv" {
		t.Fatalf("video -> %q", got)
	}
	if got := find(plan, "潜伏 (2011).ass").New; got != "潜伏3 (2015).ass" {
		t.Fatalf("subtitle -> %q", got)
	}
}

func TestPlanReleaseFolderFindingFirstFilm(t *testing.T) {
	// The folder's own lookup found 潜伏 (2011); the folder above is 潜伏3, and its name says so.
	dbd := "[DBD-Raws][潜伏3][1080P][BDRip][HEVC-10bit][中英外挂][FLAC][MKV]"
	tm := planTMDB(t, []tmdbItem{film(1, "潜伏", "2011-01-01", 9, ""), film(3, "潜伏3", "2015-01-01", 9, "")},
		map[string]int{dbd: 1, "潜伏3 (2015)": 3})
	plan, err := tm.PlanRenameIn(context.Background(), "/lib/潜伏 (2011)/潜伏3 (2015)/"+dbd, []RenameEntry{{Name: "潜伏 (2011).mkv"}}, 0,
		&RenameInherit{Kind: "movie", ID: 3, Film: true})
	if err != nil {
		t.Fatal(err)
	}
	if got := find(plan, "潜伏 (2011).mkv").New; got != "潜伏3 (2015).mkv" {
		t.Fatalf("video -> %q", got)
	}
	// ... and the folder above opens it up although its name found the first film.
	plan, err = tm.PlanRenameIn(context.Background(), "/lib/潜伏 (2011)/潜伏3 (2015)", []RenameEntry{{Name: dbd, IsDir: true}}, 0,
		&RenameInherit{Kind: "movie", ID: 1})
	if err != nil {
		t.Fatal(err)
	}
	if got := find(plan, dbd); got.Action != "unwrap" {
		t.Fatalf("release folder -> %+v (subject %+v)", got, plan.Subject)
	}
	// The other way round, a sequel's folder in the series' folder keeps its own film.
	tm = planTMDB(t, []tmdbItem{film(1, "潜伏", "2011-01-01", 9, ""), film(3, "潜伏3", "2015-01-01", 9, "")},
		map[string]int{"潜伏3 (2015)": 3})
	plan, err = tm.PlanRenameIn(context.Background(), "/lib/潜伏 (2011)/潜伏3 (2015)", []RenameEntry{{Name: "x.mkv"}}, 0,
		&RenameInherit{Kind: "movie", ID: 1})
	if err != nil {
		t.Fatal(err)
	}
	if plan.Subject == nil || plan.Subject.ID != 3 {
		t.Fatalf("subject -> %+v", plan.Subject)
	}
}

func TestPlanBelowShelfInheritsNothing(t *testing.T) {
	// 蜘蛛侠 (2002) is a shelf: a film below it found nothing of its own and stays so.
	tm := planTMDB(t, []tmdbItem{film(1, "蜘蛛侠", "2002-05-01", 1, "")}, nil)
	plan, err := tm.PlanRenameIn(context.Background(), "/lib/蜘蛛侠 (2002)/原盘ISO/蜘蛛侠：英雄无归 (2021)",
		[]RenameEntry{{Name: "Spider-Man No Way Home (2021).iso"}}, 0, &RenameInherit{Kind: "movie", ID: 1})
	if err != nil {
		t.Fatal(err)
	}
	if plan.Reason != "no-match" {
		t.Fatalf("plan -> %+v", plan)
	}
	// Below one film's folder, a release folder named like another film is still that film.
	tm = planTMDB(t, []tmdbItem{film(1, "潜伏", "2011-01-01", 9, ""), film(2, "潜伏2", "2013-01-01", 9, "")},
		map[string]int{"q伏2.2013.BD1080p.中英双字.mp4": 1})
	plan, err = tm.PlanRenameIn(context.Background(), "/lib/潜伏/潜伏2 (2013)/q伏2.2013.BD1080p.中英双字.mp4",
		[]RenameEntry{{Name: "潜伏 (2011).mp4"}}, 0, &RenameInherit{Kind: "movie", ID: 2, Film: true})
	if err != nil {
		t.Fatal(err)
	}
	if got := find(plan, "潜伏 (2011).mp4").New; got != "潜伏2 (2013).mp4" {
		t.Fatalf("video -> %q", got)
	}
	// ... and 潜伏2 (2013) opens it up, although its name found 潜伏.
	tm = planTMDB(t, []tmdbItem{film(1, "潜伏", "2011-01-01", 9, ""), film(2, "潜伏2", "2013-01-01", 9, "")},
		map[string]int{"q伏2.2013.BD1080p.中英双字.mp4": 1, "潜伏2 (2013)": 2})
	plan, err = tm.PlanRenameIn(context.Background(), "/lib/潜伏/潜伏2 (2013)",
		[]RenameEntry{{Name: "q伏2.2013.BD1080p.中英双字.mp4", IsDir: true}}, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := find(plan, "q伏2.2013.BD1080p.中英双字.mp4"); got.Action != "unwrap" {
		t.Fatalf("wrapper -> %+v", got)
	}
}

func TestPlanSeriesFolderKeepsSeriesName(t *testing.T) {
	tm := planTMDB(t, []tmdbItem{film(1, "招魂", "2013-07-18", 100, conjuring), film(3, "招魂3", "2021-06-02", 100, conjuring),
		film(4, "招魂4：终章", "2025-09-03", 100, conjuring)},
		map[string]int{"招魂 (2013)": 1, "招魂 (2013).mkv": 1, "招魂4：终章 (2025).mkv": 4, "招魂3 (2021)": 3})
	plan, err := tm.PlanRenameIn(context.Background(), "/lib/招魂 (2013)", []RenameEntry{
		{Name: "招魂 (2013).mkv"}, {Name: "招魂4：终章 (2025).mkv"}, {Name: "招魂3 (2021)", IsDir: true}}, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := find(plan, "招魂 (2013)"); got.New != "招魂" {
		t.Fatalf("folder -> %+v", got)
	}
	// One film and its sequel in a folder: also the series, not the first film.
	plan, err = tm.PlanRenameIn(context.Background(), "/lib/招魂 (2013)", []RenameEntry{
		{Name: "招魂 (2013).mkv"}, {Name: "招魂3 (2021)", IsDir: true}}, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := find(plan, "招魂 (2013)"); got.New != "招魂" {
		t.Fatalf("folder with a sequel folder -> %+v", got)
	}
}

func TestPlanShelfOfFoldersKeepsName(t *testing.T) {
	// Only folders, of films of different series: a shelf, named by its owner.
	tm := planTMDB(t, []tmdbItem{film(1, "蜘蛛侠", "2002-05-01", 1, "蜘蛛侠（系列）"), film(2, "超凡蜘蛛侠", "2012-07-03", 2, "超凡蜘蛛侠（系列）")},
		map[string]int{"蜘蛛侠 2002": 1, "超凡蜘蛛侠 (2012)": 2})
	plan, err := tm.PlanRenameIn(context.Background(), "/lib/蜘蛛侠 2002", []RenameEntry{
		{Name: "原盘ISO", IsDir: true}, {Name: "蜘蛛侠 (2002)", IsDir: true}, {Name: "超凡蜘蛛侠 (2012)", IsDir: true}}, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	// The folder that shares its parent's name is that download's wrapper and
	// opens up; the other films of the shelf stay folders to pick from.
	if got := find(plan, "蜘蛛侠 2002"); got.Kind != "folder" || got.New != "" || got.Reason != "several" {
		t.Fatalf("shelf folder -> %+v", got)
	}
}

func TestPlanUnwrapAndJunk(t *testing.T) {
	tm := planTMDB(t, []tmdbItem{film(7, "瘴气营地的青春性事与死亡", "2026-01-01", 0, "")},
		map[string]int{"瘴气营地的青春性事与死亡 (2026)": 7})
	wrapper := "瘴气营地的青春性事与死亡.6v电影 地址发布页 www.6v123.net 收藏不迷路"
	plan, err := tm.PlanRenameIn(context.Background(), "/lib/瘴气营地的青春性事与死亡 (2026)", []RenameEntry{
		{Name: wrapper, IsDir: true}, {Name: "6v电影 地址发布页 www.6v123.net 收藏不迷路.txt", Size: 300},
		{Name: ".a.mkv.baiduyun.uploading.cfg", Size: 900}}, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := find(plan, wrapper); got.Action != "unwrap" {
		t.Fatalf("wrapper -> %+v", got)
	}
	if got := find(plan, "6v电影 地址发布页 www.6v123.net 收藏不迷路.txt"); got.Action != "delete" {
		t.Fatalf("ad -> %+v", got)
	}
	if got := find(plan, ".a.mkv.baiduyun.uploading.cfg"); got.Action != "delete" {
		t.Fatalf("leftover -> %+v", got)
	}
	// A folder of another film is no wrapper.
	tm = planTMDB(t, []tmdbItem{film(1, "招魂", "2013-07-18", 100, conjuring), film(3, "招魂3", "2021-06-02", 100, conjuring)},
		map[string]int{"招魂": 1, "招魂3 (2021)": 3})
	plan, err = tm.PlanRenameIn(context.Background(), "/lib/招魂", []RenameEntry{{Name: "招魂3 (2021)", IsDir: true}}, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := find(plan, "招魂3 (2021)"); got.Action != "" {
		t.Fatalf("other film's folder -> %+v", got)
	}
}

func TestIsJunkAndSeriesFolder(t *testing.T) {
	for _, c := range []struct {
		e    RenameEntry
		junk bool
	}{
		{RenameEntry{Name: "PSArips.com.txt", Size: 120}, true},
		{RenameEntry{Name: "访问网址.url", Size: 80}, true},
		{RenameEntry{Name: "_____padding_file_0_如果您看到此文件", Size: 5 << 20}, true},
		{RenameEntry{Name: "剧本.txt", Size: 200 << 10}, false},
		{RenameEntry{Name: "潜伏.mkv", Size: 100}, false},
		{RenameEntry{Name: "notes.txt", IsDir: true}, false},
	} {
		if got := IsJunk(c.e); got != c.junk {
			t.Errorf("IsJunk(%q) = %v", c.e.Name, got)
		}
	}
	if got := seriesFolder([]string{"招魂", "招魂2", "招魂3"}, conjuring); got != "招魂" {
		t.Errorf("series = %q", got)
	}
	if got := seriesFolder([]string{"复仇者联盟", "复仇者联盟2：奥创纪元"}, ""); got != "复仇者联盟" {
		t.Errorf("series = %q", got)
	}
	if got := seriesFolder([]string{"哈利·波特与魔法石", "哈利·波特与密室"}, ""); got != "哈利·波特" {
		t.Errorf("series = %q", got)
	}
	if got := seriesFolder([]string{"蜘蛛侠", "超凡蜘蛛侠"}, "蜘蛛侠（系列）"); got != "蜘蛛侠" {
		t.Errorf("series from collection = %q", got)
	}
}

func TestPlanFilmsOfSeveralGetFolders(t *testing.T) {
	tm := planTMDB(t, []tmdbItem{film(1, "流浪地球", "2019-02-05", 5, "流浪地球（系列）"), film(2, "流浪地球2", "2023-01-22", 5, "流浪地球（系列）")},
		map[string]int{"流浪地球": 1, "流浪地球 (2019).mkv": 1, "流浪地球2 (2023).mkv": 2})
	plan, err := tm.PlanRenameIn(context.Background(), "/lib/流浪地球", []RenameEntry{
		{Name: "流浪地球 (2019).mkv"}, {Name: "流浪地球 (2019).chs.ass"}, {Name: "流浪地球2 (2023).mkv"}}, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := find(plan, "流浪地球 (2019).mkv"); got.New != "流浪地球 (2019).mkv" || got.Into != "流浪地球 (2019)" {
		t.Fatalf("first film -> %+v", got)
	}
	if got := find(plan, "流浪地球 (2019).chs.ass"); got.Into != "流浪地球 (2019)" {
		t.Fatalf("its subtitle -> %+v", got)
	}
	if got := find(plan, "流浪地球2 (2023).mkv"); got.Into != "流浪地球2 (2023)" {
		t.Fatalf("second film -> %+v", got)
	}
	if plan.Film {
		t.Fatal("a folder of two films is no one film's")
	}
}

func TestPlanShelfOfSomeonesFilms(t *testing.T) {
	// "[周星驰] [原盘电影集 国粤语]" is no film: each film by its own name, parts and versions kept apart.
	tm := planTMDB(t, []tmdbItem{film(10, "功夫", "2004-12-23", 0, ""), film(11, "大话西游之大圣娶亲", "1995-02-04", 0, ""),
		film(12, "生化危机4：战神再生", "2010-09-10", 0, "")},
		map[string]int{"[功夫 Kung Fu Hustle 2004][tt0373074].iso": 10, "大话西游之大圣娶亲 (1995)": 11,
			"生化危机4.iso": 12, "生化危机4 3D.iso": 12})
	plan, err := tm.PlanRenameIn(context.Background(), "/lib/[周星驰] [原盘电影集 国粤语]", []RenameEntry{
		{Name: "[功夫 Kung Fu Hustle 2004][tt0373074].iso", Size: 20},
		{Name: "大话西游之大圣娶亲 (1995) - CD1.iso", Size: 10}, {Name: "大话西游之大圣娶亲 (1995) - CD2.iso", Size: 10},
		{Name: "生化危机4.iso", Size: 30}, {Name: "生化危机4 3D.iso", Size: 40}, {Name: "[大话西游][1-2集]", IsDir: true}}, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !plan.Shelf || plan.Reason != "" {
		t.Fatalf("plan -> shelf %v reason %q", plan.Shelf, plan.Reason)
	}
	if got := find(plan, "[功夫 Kung Fu Hustle 2004][tt0373074].iso"); got.New != "功夫 (2004).iso" || got.Into != "功夫 (2004)" {
		t.Fatalf("film -> %+v", got)
	}
	if got := find(plan, "大话西游之大圣娶亲 (1995) - CD2.iso"); got.New != "大话西游之大圣娶亲 (1995) - CD2.iso" || got.Into != "大话西游之大圣娶亲 (1995)" {
		t.Fatalf("part -> %+v", got)
	}
	if got := find(plan, "生化危机4 3D.iso"); got.New != "生化危机4：战神再生 (2010).iso" || got.Reason != "version" {
		t.Fatalf("largest version -> %+v", got)
	}
	if got := find(plan, "生化危机4.iso"); got.Reason != "version" || got.New == "生化危机4：战神再生 (2010).iso" {
		t.Fatalf("other version -> %+v", got)
	}
	spill := false
	for _, item := range plan.Items {
		if item.Action == "spill" {
			spill = true
		}
		if item.Kind == "folder" && item.New != "" {
			t.Fatalf("a shelf keeps its name: %+v", item)
		}
	}
	if !spill {
		t.Fatal("no spill row")
	}
}

func TestRunsOn(t *testing.T) {
	for _, c := range []struct {
		q, title string
		want     bool
	}{
		{"生化危机4", "生化危机4D：执行者", true},
		{"生化危机4", "生化危机4：战神再生", false},
		{"终结者2", "终结者2018", true},
		{"终结者2", "终结者2：审判日", false},
		{"功夫", "功夫熊猫", false},
	} {
		if got := runsOn(c.q, c.title); got != c.want {
			t.Errorf("runsOn(%q, %q) = %v", c.q, c.title, got)
		}
	}
}

func TestDiscTags(t *testing.T) {
	if got := discTags([]string{"生化危机4 4K.iso", "生化危机4 3D.iso", "生化危机4.iso"}); strings.Join(got, ",") != "4K,3D,标准" {
		t.Errorf("tags = %v", got)
	}
	if got := discTags([]string{"指环王：魔戒再现1.iso", "指环王：魔戒再现2.iso"}); got != nil {
		t.Errorf("tags = %v", got)
	}
}

func TestPlanTwoDiscsAreParts(t *testing.T) {
	tm := planTMDB(t, []tmdbItem{film(120, "指环王1：护戒使者", "2001-12-18", 1, ""), film(121, "指环王2：双塔奇兵", "2002-12-18", 1, "")},
		map[string]int{"指环王：魔戒再现1.iso": 120, "指环王：双塔奇兵1.iso": 121})
	plan, err := tm.PlanRenameIn(context.Background(), "/lib/指环王合集", []RenameEntry{
		{Name: "指环王：魔戒再现1.iso"}, {Name: "指环王：魔戒再现2.iso"}, {Name: "指环王：双塔奇兵1.iso"}}, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := find(plan, "指环王：魔戒再现2.iso"); got.New != "指环王1：护戒使者 (2001) - CD2.iso" || got.Reason != "" {
		t.Fatalf("disc 2 -> %+v", got)
	}
	if got := find(plan, "指环王：魔戒再现1.iso"); got.New != "指环王1：护戒使者 (2001) - CD1.iso" {
		t.Fatalf("disc 1 -> %+v", got)
	}
}

func TestPlanSequelIsNoSecondDisc(t *testing.T) {
	tm := planTMDB(t, []tmdbItem{film(2, "灵魂战车2：复仇时刻", "2011-12-11", 1, "")},
		map[string]int{"灵魂战车1.iso": 2, "灵魂战车2.iso": 2})
	plan, err := tm.PlanRenameIn(context.Background(), "/lib/灵魂战车合集", []RenameEntry{{Name: "灵魂战车1.iso"}, {Name: "灵魂战车2.iso"}}, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := find(plan, "灵魂战车1.iso"); strings.Contains(got.New, "CD") {
		t.Fatalf("sequel taken for a disc -> %+v", got)
	}
}

// A folder named exactly like its parent is the download's own wrapper: its
// contents move up, whatever else the folder holds.
func TestPlanUnwrapSameName(t *testing.T) {
	tm := planTMDB(t, []tmdbItem{film(9, "瘴气营地的青春性事与死亡", "2026-01-01", 0, "")},
		map[string]int{"瘴气营地的青春性事与死亡 (2026)": 9})
	plan, err := tm.PlanRenameIn(context.Background(), "/lib/瘴气营地的青春性事与死亡 (2026)", []RenameEntry{
		{Name: "瘴气营地的青春性事与死亡 (2026)", IsDir: true},
		{Name: "瘴气营地的青春性事与死亡.2026.1080p.mkv", Size: 800 << 20},
	}, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	got := find(plan, "瘴气营地的青春性事与死亡 (2026)")
	if got.Action != "unwrap" {
		t.Fatalf("same-named wrapper -> %+v", got)
	}
}

func TestSeriesKeepsItsOwnFilmInFolder(t *testing.T) {
	// 黑色五叶草/黑色五叶草：魔法帝之剑 (2023): the film's folder is that film,
	// although its parent folder is planned as the series.
	tm := planTMDB(t, nil, nil)
	tm.http.Transport = rawTMDB{
		"tv/1": `{"id":1,"name":"黑色五叶草","first_air_date":"2017-10-03","seasons":[
			{"season_number":1,"name":"第 1 季","episode_count":170,"air_date":"2017-10-03"},
			{"season_number":2,"name":"第 2 季","episode_count":5,"air_date":"2026-01-10"}]}`,
		"movie/2": `{"id":2,"title":"黑色五叶草：魔法帝之剑","release_date":"2023-06-16"}`,
	}
	series := "黑色五叶草"
	tm.entries[Key(series)] = &Poster{Kind: "tv", ID: 1, Title: series, Year: 2017, Name: series, Rev: cleanerRev}
	filmFolder := "黑色五叶草：魔法帝之剑 (2023)"
	tm.entries[Key(filmFolder)] = &Poster{Kind: "movie", ID: 2, Title: "黑色五叶草：魔法帝之剑", Year: 2023, Name: filmFolder, Rev: cleanerRev}
	plan, err := tm.PlanRenameIn(context.Background(), "/lib/"+series+"/"+filmFolder,
		[]RenameEntry{{Name: filmFolder + ".mkv", Size: 1 << 30}}, 0, &RenameInherit{Kind: "tv", ID: 1})
	if err != nil {
		t.Fatal(err)
	}
	if plan.Subject == nil || plan.Subject.ID != 2 || !plan.Film {
		t.Fatalf("the series' film -> %+v", plan.Subject)
	}
	for _, item := range plan.Items {
		if item.Reason == "no-episode" {
			t.Fatalf("named as an episode -> %+v", plan.Items)
		}
		if item.Kind == "video" && item.New != "" {
			t.Fatalf("video already right -> %+v", item)
		}
	}
}

func TestPlanAbsoluteEpisodeNumbers(t *testing.T) {
	// "[ANi] … Season 2 - 171": the 171st episode overall is season 2's first
	// (season 1 has 170), and it must take that episode's name, not stay 171.
	tm := planTMDB(t, nil, nil)
	tm.http.Transport = rawTMDB{
		"tv/1": `{"id":1,"name":"黑色五叶草","first_air_date":"2017-10-03","seasons":[
			{"season_number":1,"name":"第 1 季","episode_count":170,"air_date":"2017-10-03"},
			{"season_number":2,"name":"第 2 季","episode_count":26,"air_date":"2026-10-03"}]}`,
		"tv/1/season/2": `{"episodes":[{"episode_number":1,"name":"开战"},{"episode_number":2,"name":"地狱之门"}]}`,
	}
	folder := "黑色五叶草 第二季 (2026)"
	tm.entries[Key(folder)] = &Poster{Kind: "tv", ID: 1, Title: "黑色五叶草", Year: 2017, Name: folder, Season: 2, Rev: cleanerRev}
	name171 := "[ANi] 黑色五葉草 Season 2 - 171 [1080P][Baha][WEB-DL][AAC AVC][CHT].mp4"
	name172 := "[ANi] 黑色五葉草 Season 2 - 172 [1080P][Baha][WEB-DL][AAC AVC][CHT].mp4"
	plan, err := tm.PlanRenameIn(context.Background(), "/lib/"+folder,
		[]RenameEntry{{Name: name171, Size: 1 << 30}, {Name: name172, Size: 1 << 30}}, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := find(plan, name171); got.New != "黑色五叶草 - S02E01 - 开战.mp4" || got.Episode != 1 {
		t.Fatalf("episode 171 -> %+v", got)
	}
	if got := find(plan, name172); got.New != "黑色五叶草 - S02E02 - 地狱之门.mp4" || got.Episode != 2 {
		t.Fatalf("episode 172 -> %+v", got)
	}
}

func TestPlanExtrasFolderLeftAlone(t *testing.T) {
	// A release's "PV" folder: previews are no episodes of the series.
	tm := planTMDB(t, nil, nil)
	tm.http.Transport = rawTMDB{
		"tv/1": `{"id":1,"name":"黑色五叶草","first_air_date":"2017-10-03","seasons":[
			{"season_number":1,"name":"第 1 季","episode_count":170,"air_date":"2017-10-03"}]}`,
	}
	tm.entries[Key("黑色五叶草 (2017)")] = &Poster{Kind: "tv", ID: 1, Title: "黑色五叶草", Year: 2017, Name: "黑色五叶草 (2017)", Rev: cleanerRev}
	plan, err := tm.PlanRenameIn(context.Background(), "/lib/黑色五叶草 (2017)/PV",
		[]RenameEntry{{Name: "PV01.mkv", Size: 1 << 20}, {Name: "PV02.mkv", Size: 1 << 20}}, 0,
		&RenameInherit{Kind: "tv", ID: 1})
	if err != nil {
		t.Fatal(err)
	}
	if len(plan.Items) != 0 || plan.Need != "" || plan.Reason != "" {
		t.Fatalf("extras -> %+v", plan)
	}
}

func TestPlanWholeFirstSeasonIsSeasonOne(t *testing.T) {
	// "001-012 全集" of a two-season series: the whole first season is no guess.
	tm := planTMDB(t, nil, nil)
	tm.http.Transport = rawTMDB{
		"tv/7": `{"id":7,"name":"某剧","first_air_date":"2020-01-01","seasons":[
			{"season_number":1,"name":"第 1 季","episode_count":12,"air_date":"2020-01-01"},
			{"season_number":2,"name":"第 2 季","episode_count":12,"air_date":"2022-01-01"}]}`,
		"tv/7/season/1": `{"episodes":[{"episode_number":1,"name":"第一集"}]}`,
	}
	folder := "某剧 (2020)"
	tm.entries[Key(folder)] = &Poster{Kind: "tv", ID: 7, Title: "某剧", Year: 2020, Name: folder, Rev: cleanerRev}
	entries := []RenameEntry{}
	for i := 1; i <= 12; i++ {
		entries = append(entries, RenameEntry{Name: fmt.Sprintf("[Group] 某剧 - %02d [1080p].mkv", i), Size: 1 << 30})
	}
	plan, err := tm.PlanRenameIn(context.Background(), "/lib/"+folder, entries, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if plan.Need == "season" {
		t.Fatalf("whole first season -> %+v", plan)
	}
	if got := find(plan, "[Group] 某剧 - 01 [1080p].mkv"); got.Season != 1 || got.Episode != 1 {
		t.Fatalf("episode 01 -> %+v", got)
	}
}

func TestPlanReleasePackFolder(t *testing.T) {
	// "[DBD-Raws][黑色五叶草][001-012全集+特别篇]…": the title is in a bracket,
	// the whole first season is here, and the special is no episode to name.
	tm := planTMDB(t, nil, nil)
	tm.http.Transport = rawTMDB{
		"tv/1": `{"id":1,"name":"黑色五叶草","first_air_date":"2017-10-03","seasons":[
			{"season_number":1,"name":"第 1 季","episode_count":12,"air_date":"2017-10-03"},
			{"season_number":2,"name":"第 2 季","episode_count":12,"air_date":"2026-01-01"}]}`,
		"tv/1/season/1": `{"episodes":[{"episode_number":1,"name":"开战"}]}`,
		"search/multi":  `{"results":[{"id":1,"media_type":"tv","name":"黑色五叶草","original_name":"ブラッククローバー","first_air_date":"2017-10-03","poster_path":"/p.jpg"}]}`,
	}
	folder := "[DBD-Raws][黑色五叶草][001-012TV全集+特别篇][1080P][BDRip][HEVC-10bit][简繁外挂][FLAC][MKV]"
	entries := []RenameEntry{}
	for i := 1; i <= 12; i++ {
		entries = append(entries, RenameEntry{Name: fmt.Sprintf("[DBD-Raws][黑色五叶草][%03d][1080P][BDRip][HEVC-10bit][FLAC].mkv", i), Size: 1 << 30})
	}
	special := "[DBD-Raws][黑色五叶草][特别篇][1080P][BDRip][HEVC-10bit][FLAC].mkv"
	entries = append(entries, RenameEntry{Name: special, Size: 1 << 30})
	plan, err := tm.PlanRenameIn(context.Background(), "/lib/"+folder, entries, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if plan.Subject == nil || plan.Subject.ID != 1 {
		t.Fatalf("subject -> %+v", plan.Subject)
	}
	if plan.Need != "" || plan.Reason != "" {
		t.Fatalf("need %q reason %q", plan.Need, plan.Reason)
	}
	if got := find(plan, "[DBD-Raws][黑色五叶草][001][1080P][BDRip][HEVC-10bit][FLAC].mkv"); got.New != "黑色五叶草 - S01E01 - 开战.mkv" || got.Episode != 1 {
		t.Fatalf("episode 001 -> %+v", got)
	}
	if got := find(plan, special); got.New != "" || got.Reason == "no-episode" {
		t.Fatalf("special -> %+v", got)
	}
	if got := find(plan, folder); got.New != "黑色五叶草 第一季 (2017)" && got.New != "黑色五叶草 (2017)/黑色五叶草 第一季 (2017)" {
		t.Fatalf("folder -> %+v", got)
	}
}

func TestPlanFolderOfNamedEpisodesIsThatSeason(t *testing.T) {
	// A folder whose videos already say S01E… is that season's folder, whatever
	// its own name says: it is named and filed as one, not as the series' folder.
	tm := planTMDB(t, nil, nil)
	tm.http.Transport = rawTMDB{
		"tv/8": `{"id":8,"name":"某剧","first_air_date":"2020-01-01","seasons":[
			{"season_number":1,"name":"第 1 季","episode_count":2,"air_date":"2020-01-01"},
			{"season_number":2,"name":"第 2 季","episode_count":2,"air_date":"2022-01-01"}]}`,
		"tv/8/season/1": `{"episodes":[{"episode_number":1,"name":"第一集"}]}`,
	}
	folder := "某剧 全集"
	tm.entries[Key(folder)] = &Poster{Kind: "tv", ID: 8, Title: "某剧", Year: 2020, Name: folder, Rev: cleanerRev}
	entries := []RenameEntry{
		{Name: "某剧 - S01E01 - 第一集.mkv", Size: 1 << 30},
		{Name: "某剧 - S01E02 - 第二集.mkv", Size: 1 << 30},
	}
	plan, err := tm.PlanRenameIn(context.Background(), "/lib/"+folder, entries, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if plan.Season != 1 {
		t.Fatalf("season -> %d", plan.Season)
	}
	if got := find(plan, folder); got.New != "某剧 第一季 (2020)" {
		t.Fatalf("folder -> %+v", got)
	}
}

func TestPlanSeriesFolderGathersEpisodesIntoSeason(t *testing.T) {
	// A one-season series keeps its episodes in the series' folder today; asked
	// to, they go into the season's folder instead, subtitles with them.
	tm := filmsTMDB(t, nil, nil)
	tm.http.Transport = rawTMDB{
		"tv/9": `{"id":9,"name":"请回答1988","first_air_date":"2015-11-06","seasons":[
			{"season_number":1,"name":"第 1 季","episode_count":2,"air_date":"2015-11-06"}]}`,
		"tv/9/season/1": `{"episodes":[{"episode_number":1,"name":"手拉手"}]}`,
	}
	folder := "请回答1988 (2015)"
	tm.entries[Key(folder)] = &Poster{Kind: "tv", ID: 9, Title: "请回答1988", Year: 2015, Name: folder, Rev: cleanerRev}
	ep1 := "请回答1988 - S01E01 - 手拉手.mkv"
	ep1s := "请回答1988 - S01E01 - 手拉手.ass"
	ep2 := "请回答1988 - S01E02 - 你对我的一个误解.mkv"
	plan, err := tm.PlanRenameIn(context.Background(), "/lib/"+folder,
		[]RenameEntry{{Name: ep1, Size: 1 << 30}, {Name: ep1s, Size: 1 << 20}, {Name: ep2, Size: 1 << 30}}, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	want := "请回答1988 第一季 (2015)"
	if got := find(plan, ep1); got.Into != want {
		t.Fatalf("episode 1 -> %+v", got)
	}
	if got := find(plan, ep1s); got.Into != want {
		t.Fatalf("subtitle -> %+v", got)
	}
	if got := find(plan, folder); got.New != "" {
		t.Fatalf("series folder -> %+v", got)
	}
}

func TestPlanSeriesFolderOfTwoSeasonsKeepsItsName(t *testing.T) {
	// The series' own folder (two regular seasons on TMDB) holding one season's
	// episodes: it keeps its name and the season folder goes inside it, never
	// "某剧 (2020)/某剧 (2020)/…".
	tm := filmsTMDB(t, nil, nil)
	tm.http.Transport = rawTMDB{
		"tv/11": `{"id":11,"name":"某剧","first_air_date":"2020-01-01","seasons":[
			{"season_number":1,"name":"第 1 季","episode_count":2,"air_date":"2020-01-01"},
			{"season_number":2,"name":"第 2 季","episode_count":2,"air_date":"2022-01-01"}]}`,
		"tv/11/season/1": `{"episodes":[{"episode_number":1,"name":"第一集"}]}`,
	}
	folder := "某剧 (2020)"
	tm.entries[Key(folder)] = &Poster{Kind: "tv", ID: 11, Title: "某剧", Year: 2020, Name: folder, Dir: "/lib", Rev: cleanerRev}
	ep := "某剧 - S01E01 - 第一集.mkv"
	plan, err := tm.PlanRenameIn(context.Background(), "/lib/"+folder,
		[]RenameEntry{{Name: ep, Size: 1 << 30}, {Name: "某剧 - S01E02 - 第二集.mkv", Size: 1 << 30}}, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := find(plan, folder); got.New != "" {
		t.Fatalf("series folder -> %+v", got)
	}
	if got := find(plan, ep); got.Into != "某剧 第一季 (2020)" {
		t.Fatalf("episode -> %+v", got)
	}
}

func TestCollectionFolderName(t *testing.T) {
	// The collection's own name when the titles are only its short form.
	if got := CollectionFolderName(328, "侏罗纪公园（系列）", []string{"侏罗纪世界", "侏罗纪公园", "侏罗纪世界2"}); got != "侏罗纪公园" {
		t.Fatalf("jurassic -> %q", got)
	}
	// Its own name when that decides it ("英雄联盟" would be a game).
	if got := CollectionFolderName(747874, "英雄联盟（动画系列）", []string{"钢铁侠与浩克", "钢铁侠与美国队长"}); got != "漫威动画" {
		t.Fatalf("heroes united -> %q", got)
	}
	// Else what the titles share.
	if got := CollectionFolderName(0, "", []string{"哥斯拉", "哥斯拉2：怪兽之王"}); got != "哥斯拉" {
		t.Fatalf("godzilla -> %q", got)
	}
}

func TestPlanKeepsLocalEpisodeTitle(t *testing.T) {
	// TMDB has no episode names for Running Man; the file's own title stays.
	if got := localEpisodeTitle("Running Man (2010) S01E100.100期特辑：诸神之战.{tmdbid-33238}.mp4", 1, 100); got != "100期特辑：诸神之战" {
		t.Fatalf("emby name -> %q", got)
	}
	if got := localEpisodeTitle("Running Man - S01E101 - 寻找真金Ⅰ.mp4", 1, 101); got != "寻找真金Ⅰ" {
		t.Fatalf("plain name -> %q", got)
	}
	if got := localEpisodeTitle("[Group] Show.S01E05.1080p.WEB-DL.mkv", 1, 5); got != "" {
		t.Fatalf("release detail -> %q", got)
	}
	if got := localEpisodeTitle("Running Man - S01E100.mp4", 1, 100); got != "" {
		t.Fatalf("no title -> %q", got)
	}

	tm := planTMDB(t, nil, nil)
	tm.http.Transport = rawTMDB{
		"tv/12": `{"id":12,"name":"Running Man","first_air_date":"2010-07-11","seasons":[
			{"season_number":1,"name":"第 1 季","episode_count":2,"air_date":"2010-07-11"}]}`,
		"tv/12/season/1": `{"episodes":[{"episode_number":1,"name":""},{"episode_number":2,"name":""}]}`,
	}
	folder := "Running Man (2010)"
	tm.entries[Key(folder)] = &Poster{Kind: "tv", ID: 12, Title: "Running Man", Year: 2010, Name: folder, Dir: "/lib", Rev: cleanerRev}
	old := "Running Man (2010) S01E01.寻找密码.{tmdbid-33238}.mp4"
	plan, err := tm.PlanRenameIn(context.Background(), "/lib/"+folder, []RenameEntry{{Name: old, Size: 1 << 30}}, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := find(plan, old).New; got != "Running Man - S01E01 - 寻找密码.mp4" {
		t.Fatalf("episode -> %q", got)
	}
}

func TestPlanSeasonZeroFolderStaysSpecials(t *testing.T) {
	tm := planTMDB(t, nil, nil)
	tm.http.Transport = rawTMDB{
		"tv/4327": `{"id":4327,"name":"憨豆先生","first_air_date":"1990-01-01","seasons":[
			{"season_number":1,"name":"第 1 季","episode_count":14,"air_date":"1990-01-01"}]}`,
	}
	tm.entries[Key("憨豆先生 (1990)")] = &Poster{Kind: "tv", ID: 4327, Title: "憨豆先生", Year: 1990, Name: "憨豆先生 (1990)", Dir: "/lib", Rev: cleanerRev}
	plan, err := tm.PlanRenameIn(context.Background(), "/lib/憨豆先生 (1990)/Season 0", []RenameEntry{
		{Name: "憨豆先生 - S01E01 - 憨豆先生.mkv", Size: 500 << 20},
		{Name: "推广www.bad.com.url", Size: 128},
	}, 0, &RenameInherit{Kind: "tv", ID: 4327})
	if err != nil {
		t.Fatal(err)
	}
	if item := find(plan, "Season 0"); item.Old != "" && item.New != "" {
		t.Fatalf("Season 0 should never be renamed, got %+v", item)
	}
	if item := find(plan, "推广www.bad.com.url"); item.Old == "" || item.Action != "delete" {
		t.Fatalf("junk inside Season 0 should still be swept, got %+v", item)
	}
}

func TestPlanCuratedMultiVersionStaysIntact(t *testing.T) {
	tm := planTMDB(t, []tmdbItem{film(9486, "憨豆特工", "2003-04-06", 86117, "憨豆特工（系列）")}, map[string]int{"憨豆特工 (2003) {tmdb-9486}": 9486})
	f1 := "憨豆特工 (2003) {tmdb-9486} - BluRay - 1080p - X265 10bit - DDP 5.1 - MNHD-FRDS.mkv"
	f2 := "憨豆特工 (2003) {tmdb-9486} - BluRay Remux - 1080p - VC1 - DTS-HD MA 5.1-ADE.mkv"
	plan, err := tm.PlanRenameIn(context.Background(), "/lib/憨豆特工/憨豆特工 (2003) {tmdb-9486}", []RenameEntry{
		{Name: f1, Size: 6 << 30},
		{Name: f2, Size: 20 << 30},
	}, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{f1, f2} {
		it := find(plan, f)
		if it.Old == "" || it.Reason != "same" || it.New != "" {
			t.Fatalf("curated file %s should stay intact as 'same', got %+v", f, it)
		}
	}
}

func TestPlanSeriesWrapperLiftsSeasonsUp(t *testing.T) {
	tm := planTMDB(t, nil, nil)
	tm.http.Transport = rawTMDB{
		"tv/85937": `{"id":85937,"name":"鬼灭之刃","first_air_date":"2019-04-06","seasons":[
			{"season_number":1,"name":"第 1 季","episode_count":26,"air_date":"2019-04-06"},
			{"season_number":2,"name":"第 2 季","episode_count":18,"air_date":"2021-10-10"}]}`,
	}
	tm.entries[Key("鬼灭之刃 (2019)")] = &Poster{Kind: "tv", ID: 85937, Title: "鬼灭之刃", Year: 2019, Name: "鬼灭之刃 (2019)", Dir: "/lib", Rev: cleanerRev}
	plan, err := tm.PlanRenameIn(context.Background(), "/lib/鬼灭之刃 (2019)/1080P 多语(LGNB)", []RenameEntry{
		{Name: "鬼灭之刃 第一季 (2019)", IsDir: true},
		{Name: "鬼灭之刃 第二季 (2021)", IsDir: true},
	}, 0, &RenameInherit{Kind: "tv", ID: 85937})
	if err != nil {
		t.Fatal(err)
	}
	for _, sName := range []string{"鬼灭之刃 第一季 (2019)", "鬼灭之刃 第二季 (2021)"} {
		it := find(plan, sName)
		if it.Action != "up" || it.Kind != "up" {
			t.Fatalf("expected season folder %s inside quality wrapper to lift up, got %+v", sName, it)
		}
	}
	if it := find(plan, "1080P 多语(LGNB)"); it.Reason != "inner" || it.New != "" {
		t.Fatalf("wrapper folder should stay inner (empty-removed after up), got %+v", it)
	}
}

func TestPlanSeriesMultiVersionPreservesSameAndTagsOther(t *testing.T) {
	tm := planTMDB(t, nil, nil)
	tm.http.Transport = rawTMDB{
		"tv/1413": `{"id":1413,"name":"美国恐怖故事","first_air_date":"2011-10-05","seasons":[
			{"season_number":9,"name":"第 9 季","episode_count":9,"air_date":"2019-09-18"}]}`,
		"tv/1413/season/9": `{"episodes":[
			{"episode_number":5,"name":"红色黎明"}]}`,
	}
	tm.entries[Key("美国恐怖故事 (2011)")] = &Poster{Kind: "tv", ID: 1413, Title: "美国恐怖故事", Year: 2011, Name: "美国恐怖故事 (2011)", Dir: "/lib", Rev: cleanerRev}
	mainFile := "美国恐怖故事 - S09E05 - 红色黎明.mp4"
	subFile := "美国恐怖故事.American.Horror.Story.S09E05.中英字幕.WEBrip.720P-人人影视.mp4"
	plan, err := tm.PlanRenameIn(context.Background(), "/lib/美国恐怖故事 (2011)/美国恐怖故事 第九季 (2019)", []RenameEntry{
		{Name: mainFile, Size: 2 << 30},
		{Name: subFile, Size: 700 << 20},
	}, 0, &RenameInherit{Kind: "tv", ID: 1413})
	if err != nil {
		t.Fatal(err)
	}
	if got := find(plan, mainFile); got.Reason != "same" || got.New != "" {
		t.Fatalf("already-named main version should be 'same' without New, got %+v", got)
	}
	if got := find(plan, subFile); got.Reason != "version" || got.New != "美国恐怖故事 - S09E05 - 红色黎明 - 版本2.mp4" {
		t.Fatalf("secondary version should get distinct versioned filename, got %+v", got)
	}
}

func TestExtractSeasonIgnoresMultiSeasonPacks(t *testing.T) {
	for _, c := range []struct {
		name string
		want int
	}{
		{"【美剧】美国恐怖故事.全9季1080P中文字幕收藏版", 0},
		{"Demon.Slayer.S01-S05.1080p.WEB-DL", 0},
		{"鬼灭之刃 第1-5季 合集", 0},
		{"Season 1-4", 0},
		{"美国恐怖故事 第九季 (2019)", 9},
		{"Demon.Slayer.S02E01.1080p.mkv", 2},
	} {
		if got := SeasonOf(c.name); got != c.want {
			t.Errorf("SeasonOf(%q) = %d, want %d", c.name, got, c.want)
		}
	}
}

func TestPlanMultiSeasonPackNeverRenamesToSeasonOne(t *testing.T) {
	tm := planTMDB(t, nil, nil)
	tm.http.Transport = rawTMDB{
		"tv/1413": `{"id":1413,"name":"美国恐怖故事","first_air_date":"2011-10-05","seasons":[
			{"season_number":1,"name":"第 1 季","episode_count":12,"air_date":"2011-10-05"},
			{"season_number":2,"name":"第 2 季","episode_count":13,"air_date":"2012-10-17"}]}`,
	}
	tm.entries[Key("美国恐怖故事.S01-S02.1080p")] = &Poster{Kind: "tv", ID: 1413, Season: 1, Title: "美国恐怖故事", Year: 2011, Name: "美国恐怖故事.S01-S02.1080p", Dir: "/lib", Rev: cleanerRev}
	plan, err := tm.PlanRenameIn(context.Background(), "/lib/美国恐怖故事.S01-S02.1080p", []RenameEntry{
		{Name: "Season 1", IsDir: true},
		{Name: "Season 2", IsDir: true},
	}, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if plan.Season != 0 {
		t.Fatalf("expected multi-season pack plan.Season = 0, got %d", plan.Season)
	}
	if got := find(plan, "美国恐怖故事.S01-S02.1080p"); got.New != "美国恐怖故事 (2011)" {
		t.Fatalf("expected series folder name '美国恐怖故事 (2011)', got %+v", got)
	}
}

func TestPlanFlatMultiSeasonFolderGathersIntoSeasonDirs(t *testing.T) {
	tm := planTMDB(t, nil, nil)
	tm.http.Transport = rawTMDB{
		"tv/66732": `{"id":66732,"name":"怪奇物语","first_air_date":"2016-07-15","seasons":[
			{"season_number":1,"name":"第 1 季","episode_count":8,"air_date":"2016-07-15"},
			{"season_number":2,"name":"第 2 季","episode_count":9,"air_date":"2017-10-27"}]}`,
		"tv/66732/season/1": `{"episodes":[{"episode_number":1,"name":"威尔失踪"}]}`,
		"tv/66732/season/2": `{"episodes":[{"episode_number":1,"name":"疯女麦克斯"}]}`,
	}
	tm.entries[Key("怪奇物语.S01-S02.1080p")] = &Poster{Kind: "tv", ID: 66732, Title: "怪奇物语", Year: 2016, Name: "怪奇物语.S01-S02.1080p", Dir: "/lib", Rev: cleanerRev}
	plan, err := tm.PlanRenameIn(context.Background(), "/lib/怪奇物语.S01-S02.1080p", []RenameEntry{
		{Name: "Stranger.Things.S01E01.1080p.mkv", Size: 1 << 30},
		{Name: "Stranger.Things.S02E01.1080p.mkv", Size: 1 << 30},
	}, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if plan.Season != 0 {
		t.Fatalf("expected plan.Season = 0, got %d", plan.Season)
	}
	if got := find(plan, "怪奇物语.S01-S02.1080p"); got.New != "怪奇物语 (2016)" {
		t.Fatalf("series folder -> %+v", got)
	}
	if got := find(plan, "Stranger.Things.S01E01.1080p.mkv"); got.Into != "怪奇物语 第一季 (2016)" {
		t.Fatalf("S01E01 should gather into season 1, got %+v", got)
	}
	if got := find(plan, "Stranger.Things.S02E01.1080p.mkv"); got.Into != "怪奇物语 第二季 (2017)" {
		t.Fatalf("S02E01 should gather into season 2, got %+v", got)
	}
}

func TestPlanSingleSeasonCanonicalFolderDoesNotPingPong(t *testing.T) {
	tm := filmsTMDB(t, nil, nil)
	tm.http.Transport = rawTMDB{
		"tv/338938": `{"id":338938,"name":"后会友期","first_air_date":"2026-01-01","seasons":[
			{"season_number":1,"name":"第 1 季","episode_count":16,"air_date":"2026-01-01"}]}`,
		"tv/338938/season/1": `{"episodes":[
			{"episode_number":1,"name":"第1期：再见朋友"},
			{"episode_number":3,"name":"第2期：新的出发"}]}`,
	}
	root := "后会友期 (2026)"
	seasonDir := "后会友期 第一季 (2026)"
	tm.entries[Key(root)] = &Poster{Kind: "tv", Cat: "variety", ID: 338938, Title: "后会友期", Year: 2026, Name: root, Dir: "/lib", Rev: cleanerRev}

	// Canonical season 1 subfolder inside a 1-season series root must never unwrap.
	plan, err := tm.PlanRenameIn(context.Background(), "/lib/"+root, []RenameEntry{
		{Name: seasonDir, IsDir: true},
	}, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, it := range plan.Items {
		if it.Action == "unwrap" || (it.Kind == "folder" && it.New != "") {
			t.Fatalf("canonical single-season tree must stay stable, got %+v", plan.Items)
		}
	}

	// Loose episode beside existing canonical season 1 folder moves into that season folder without renaming series root.
	plan, err = tm.PlanRenameIn(context.Background(), "/lib/"+root, []RenameEntry{
		{Name: seasonDir, IsDir: true},
		{Name: "后会友期.2026.S01E03.1080p.mkv", Size: 1 << 30},
	}, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := find(plan, "后会友期.2026.S01E03.1080p.mkv"); got.Into != seasonDir || got.New != "后会友期 - S01E03 - 第2期：新的出发.mkv" {
		t.Fatalf("loose episode beside season folder -> %+v", got)
	}
	if got := find(plan, root); got.New != "" {
		t.Fatalf("series root must keep its name, got %+v", got)
	}

	// A release pack folder (not yet named as the series root) must never emit Into and a season folder rename together.
	pack := "后会友期.S01.全集.2160p"
	tm.entries[Key(pack)] = &Poster{Kind: "tv", Cat: "variety", ID: 338938, Title: "后会友期", Year: 2026, Name: pack, Dir: "/lib/incoming", Rev: cleanerRev}
	plan, err = tm.PlanRenameIn(context.Background(), "/lib/incoming/"+pack, []RenameEntry{
		{Name: "后会友期.2026.S01E01.2160p.mkv", Size: 1 << 30},
	}, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := find(plan, "后会友期.2026.S01E01.2160p.mkv"); got.Into != "" {
		t.Fatalf("pack folder renamed as season must not also nest episodes Into %q", got.Into)
	}
	if got := find(plan, pack); got.New != seasonDir {
		t.Fatalf("pack folder -> %+v", got)
	}
}

func TestPlanVarietyEpisodeTitleIdempotentPreservesSubtitle(t *testing.T) {
	tm := filmsTMDB(t, nil, nil)
	tm.http.Transport = rawTMDB{
		"tv/338938": `{"id":338938,"name":"后会友期","first_air_date":"2026-01-01","seasons":[
			{"season_number":1,"name":"第 1 季","episode_count":16,"air_date":"2026-01-01"}]}`,
		"tv/338938/season/1": `{"episodes":[
			{"episode_number":5,"name":"第五期：海边露营"},
			{"episode_number":15,"name":"第9期上：我们都想往前走"}]}`,
	}
	seasonDir := "后会友期 第一季 (2026)"
	tm.entries[Key(seasonDir)] = &Poster{Kind: "tv", Cat: "variety", ID: 338938, Season: 1, Title: "后会友期", Year: 2026, Name: seasonDir, Dir: "/lib/后会友期 (2026)", Rev: cleanerRev}

	// Pass 0: raw release acquires full TMDB episode title with subtitle.
	raw := "后会友期.2026.S01E15.第15集.2160p.WEB-DL.mkv"
	want := "后会友期 - S01E15 - 第9期上：我们都想往前走.mkv"
	plan0, err := tm.PlanRenameIn(context.Background(), "/lib/后会友期 (2026)/"+seasonDir, []RenameEntry{{Name: raw, Size: 1 << 30}}, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := find(plan0, raw); got.New != want {
		t.Fatalf("pass 0 variety rename = %q, want %q", got.New, want)
	}

	// Pass 1: re-planning the renamed file must be 100% idempotent and never strip TMDB subtitle.
	plan1, err := tm.PlanRenameIn(context.Background(), "/lib/后会友期 (2026)/"+seasonDir, []RenameEntry{{Name: want, Size: 1 << 30}}, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := find(plan1, want); got.Reason != "same" || got.New != "" {
		t.Fatalf("pass 1 variety re-plan must be idempotent 'same', got %+v", got)
	}

	// Distinct upper/lower parts sharing one TMDB episode number without part in TMDB title keep distinct part labels.
	upRaw := "后会友期.S01E05.第5期（上）.mkv"
	downRaw := "后会友期.S01E05.第5期（下）.mkv"
	planParts, err := tm.PlanRenameIn(context.Background(), "/lib/后会友期 (2026)/"+seasonDir, []RenameEntry{
		{Name: upRaw, Size: 1 << 30},
		{Name: downRaw, Size: 1 << 30},
	}, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := find(planParts, upRaw).New; got != "后会友期 - S01E05 - 第 5 期 · 上期.mkv" {
		t.Fatalf("upper part -> %q", got)
	}
	if got := find(planParts, downRaw).New; got != "后会友期 - S01E05 - 第 5 期 · 下期.mkv" {
		t.Fatalf("lower part -> %q", got)
	}
}

func TestWantsPreservesRootSeriesFolder(t *testing.T) {
	tm := filmsTMDB(t, nil, nil)
	tm.http.Transport = rawTMDB{
		"tv/1413": `{"id":1413,"name":"美国恐怖故事","first_air_date":"2011-10-05","seasons":[
			{"season_number":1,"name":"第 1 季","episode_count":12,"air_date":"2011-10-05"}]}`,
	}
	folder := "美国恐怖故事 (2011)"
	tm.entries[Key(folder)] = &Poster{Kind: "tv", ID: 1413, Season: 1, Title: "美国恐怖故事", Year: 2011, Name: folder, Dir: "/lib", Rev: cleanerRev}
	wants := tm.Wants(context.Background(), "/lib", []string{folder}, nil)
	if wants[folder] != folder {
		t.Fatalf("root series folder want = %q, want %q", wants[folder], folder)
	}
}

func TestPlanMultiVersionIdempotentAcrossPasses(t *testing.T) {
	// Movie Pass 0 -> Pass 1 must preserve "- 1080p" instead of overwriting with "- 版本2".
	tmMovie := planTMDB(t, []tmdbItem{film(27205, "盗梦空间", "2010-07-15", 0, "")}, map[string]int{
		"盗梦空间 (2010)":                               27205,
		"Inception.2010.2160p.UHD.BluRay.Remux.mkv": 27205,
		"Inception.2010.1080p.BluRay.x264.mkv":      27205,
		"盗梦空间 (2010).mkv":                           27205,
		"盗梦空间 (2010) - 1080p.mkv":                   27205,
	})
	p0, err := tmMovie.PlanRenameIn(context.Background(), "/lib/盗梦空间 (2010)", []RenameEntry{
		{Name: "Inception.2010.2160p.UHD.BluRay.Remux.mkv", Size: 8 << 30},
		{Name: "Inception.2010.1080p.BluRay.x264.mkv", Size: 4 << 30},
	}, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := find(p0, "Inception.2010.2160p.UHD.BluRay.Remux.mkv").New; got != "盗梦空间 (2010).mkv" {
		t.Fatalf("movie pass 0 main = %q", got)
	}
	if got := find(p0, "Inception.2010.1080p.BluRay.x264.mkv").New; got != "盗梦空间 (2010) - 1080p.mkv" {
		t.Fatalf("movie pass 0 secondary = %q", got)
	}
	p1, err := tmMovie.PlanRenameIn(context.Background(), "/lib/盗梦空间 (2010)", []RenameEntry{
		{Name: "盗梦空间 (2010).mkv", Size: 8 << 30},
		{Name: "盗梦空间 (2010) - 1080p.mkv", Size: 4 << 30},
	}, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{"盗梦空间 (2010).mkv", "盗梦空间 (2010) - 1080p.mkv"} {
		if got := find(p1, f); got.Reason != "same" || got.New != "" {
			t.Fatalf("movie pass 1 %s must stay 'same', got %+v", f, got)
		}
	}

	// Series Pass 0 -> Pass 1 must preserve "- 1080p" instead of overwriting with "- 版本2".
	tmTV := filmsTMDB(t, nil, nil)
	tmTV.http.Transport = rawTMDB{
		"tv/60625": `{"id":60625,"name":"瑞克和莫蒂","first_air_date":"2013-12-02","seasons":[
			{"season_number":1,"name":"第 1 季","episode_count":3,"air_date":"2013-12-02"}]}`,
		"tv/60625/season/1": `{"episodes":[{"episode_number":1,"name":"试播集"}]}`,
	}
	sDir := "瑞克和莫蒂 第一季 (2013)"
	tmTV.entries[Key(sDir)] = &Poster{Kind: "tv", ID: 60625, Season: 1, Title: "瑞克和莫蒂", Year: 2013, Name: sDir, Dir: "/lib/瑞克和莫蒂 (2013)", Rev: cleanerRev}
	sp0, err := tmTV.PlanRenameIn(context.Background(), "/lib/瑞克和莫蒂 (2013)/"+sDir, []RenameEntry{
		{Name: "Rick.and.Morty.S01E01.2160p.mkv", Size: 4 << 30},
		{Name: "Rick.and.Morty.S01E01.1080p.mkv", Size: 1 << 30},
	}, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := find(sp0, "Rick.and.Morty.S01E01.1080p.mkv").New; got != "瑞克和莫蒂 - S01E01 - 试播集 - 1080p.mkv" {
		t.Fatalf("tv pass 0 secondary = %q", got)
	}
	sp1, err := tmTV.PlanRenameIn(context.Background(), "/lib/瑞克和莫蒂 (2013)/"+sDir, []RenameEntry{
		{Name: "瑞克和莫蒂 - S01E01 - 试播集.mkv", Size: 4 << 30},
		{Name: "瑞克和莫蒂 - S01E01 - 试播集 - 1080p.mkv", Size: 1 << 30},
	}, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{"瑞克和莫蒂 - S01E01 - 试播集.mkv", "瑞克和莫蒂 - S01E01 - 试播集 - 1080p.mkv"} {
		if got := find(sp1, f); got.Reason != "same" || got.New != "" {
			t.Fatalf("tv pass 1 %s must stay 'same', got %+v", f, got)
		}
	}
}

func TestNestedSeasonWrapperInheritsSeriesAndUnwraps(t *testing.T) {
	tm := filmsTMDB(t, nil, nil)
	tm.http.Transport = rawTMDB{
		"tv/95557": `{"id":95557,"name":"无敌少侠","original_name":"INVINCIBLE","first_air_date":"2021-03-26","seasons":[
			{"season_number":1,"name":"第 1 季","episode_count":8,"air_date":"2021-03-26"},
			{"season_number":2,"name":"第 2 季","episode_count":8,"air_date":"2023-11-03"},
			{"season_number":3,"name":"第 3 季","episode_count":8,"air_date":"2025-02-06"}]}`,
		"tv/95557/season/3": `{"season_number":3,"name":"第 3 季","air_date":"2025-02-06","episodes":[{"episode_number":1,"name":"你现在笑不出来了"}]}`,
		"search/multi":      `{"results":[{"media_type":"movie","id":844251,"title":"Invincible","release_date":"2021-01-01","poster_path":"/movie.jpg"}]}`,
	}
	root := "/lib/无敌少侠 (2021)"
	s3Dir := root + "/无敌少侠 第三季 (2025)"
	tm.entries[Key("无敌少侠 (2021)")] = &Poster{Kind: "tv", ID: 95557, Title: "无敌少侠", Original: "INVINCIBLE", Year: 2021, Name: "无敌少侠 (2021)", Dir: "/lib", Rev: cleanerRev}
	tm.entries[Key("无敌少侠 第三季 (2025)")] = &Poster{Kind: "tv", ID: 95557, Season: 3, Title: "无敌少侠", Original: "INVINCIBLE", Year: 2025, Name: "无敌少侠 第三季 (2025)", Dir: root, Rev: cleanerRev}
	// Poisoned movie cache entry for a season-marked child folder must be detected as stray.
	poison := &Poster{Kind: "movie", ID: 844251, Title: "Invincible", Year: 2021, Name: "Invincible - Season 3", Dir: s3Dir, Rev: cleanerRev}
	tm.entries[Key("Invincible - Season 3")] = poison
	if !tm.strayLocked(s3Dir, "Invincible - Season 3", poison) {
		t.Fatal("expected season-marked folder cached as movie to be stray")
	}
	// Season-marked lookup must never return a movie.
	gotBase, err := tm.lookupBase(context.Background(), "Invincible - Season 3")
	if err != nil {
		t.Fatal(err)
	}
	if !gotBase.None && gotBase.Kind == "movie" {
		t.Fatalf("season-marked lookup must not match movie, got %+v", gotBase)
	}
	// Planning the parent season folder must inherit tv:95557 onto the nested wrapper and propose unwrap.
	plan, err := tm.PlanRenameIn(context.Background(), s3Dir, []RenameEntry{
		{Name: "Invincible - Season 3", IsDir: true},
	}, 0, &RenameInherit{Kind: "tv", ID: 95557})
	if err != nil {
		t.Fatal(err)
	}
	var unwrapped bool
	for _, it := range plan.Items {
		if it.Old == "Invincible - Season 3" && it.Action == "unwrap" {
			unwrapped = true
		}
	}
	if !unwrapped {
		t.Fatalf("expected unwrap for nested season wrapper, got items: %+v", plan.Items)
	}
}

func TestLocalEpisodeTitleStripsReleaseSpecTails(t *testing.T) {
	cases := []struct {
		name   string
		season int
		ep     int
		want   string
	}{
		{"Happiness S01E01 VOSTFR 1080p WEB x264 AAC -Tsundere-Raws (NF).mkv", 1, 1, ""},
		{"Happiness S01E02 VOSTFR 1080p WEB x264 AAC -Tsundere-Raws (NF.mkv", 1, 2, ""},
		{"Running.Man.S01E100.100期特辑：诸神之战.1080p.WEB-DL.H264-Group.mp4", 1, 100, "100期特辑：诸神之战"},
		{"Running Man - S01E100 - 100期特辑：诸神之战.{tmdbid-33238}.mp4", 1, 100, "100期特辑：诸神之战"},
		{"Show.S01E03.Pilot.Part.1.2160p.HEVC.DDP5.1.HDR10+.mkv", 1, 3, "Pilot.Part.1"},
	}
	for _, tc := range cases {
		if got := localEpisodeTitle(tc.name, tc.season, tc.ep); got != tc.want {
			t.Errorf("localEpisodeTitle(%q) = %q, want %q", tc.name, got, tc.want)
		}
	}
}

