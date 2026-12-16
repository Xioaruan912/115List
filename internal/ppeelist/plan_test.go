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
