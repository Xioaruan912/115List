package ppeelist

import "testing"

func TestCleanName(t *testing.T) {
	cases := []struct {
		in, query  string
		year, tmdb int
		imdb       string
	}{
		{"爱情公寓", "爱情公寓", 0, 0, ""},
		{"东京喰种 (2014)", "东京喰种", 2014, 0, ""},
		{"后室 (2026) {tmdb-1083381}", "后室", 2026, 1083381, ""},
		{"[大话西游之月光宝盒 A Chinese Odyssey Part1 1994][豆瓣电影评分9.0][MT-311364][tt0112778][20.27GB].iso", "大话西游之月光宝盒 A Chinese Odyssey Part1", 1994, 0, "tt0112778"},
		{"Chainsaw.Man.The.Movie.Reze.Arc.2025.2160p.MA.WEB-DL.mkv", "Chainsaw Man The Movie Reze Arc", 2025, 0, ""},
		{"01.mp4", "", 0, 0, ""},
		{"[周星驰] [原盘电影集 国粤语]", "", 0, 0, ""},
		{"Spider-Man： No Way Home (2021) - 2160p UHD BluRay DoVi X265 10bit 2Audios.mkv", "Spider-Man No Way Home", 2021, 0, ""},
		{"01_刃牙 死囚篇", "刃牙 死囚篇", 0, 0, ""},
		{"1917 (2019).mkv", "1917", 2019, 0, ""},
		{"黑袍纠察队 (2019)", "黑袍纠察队", 2019, 0, ""},
		{"葬送的芙莉莲 第二季", "葬送的芙莉莲", 0, 0, ""},
		{"蜘蛛侠系列 (三部曲)", "蜘蛛侠", 0, 0, ""},
		{"Running Man (2010)", "Running Man", 2010, 0, ""},
		{"The.Last.of.Us.S02.2160p.WEB-DL", "The Last of Us", 0, 0, ""},
		{"S********", "", 0, 0, ""},
		{"春", "春", 0, 0, ""},
	}
	for _, c := range cases {
		query, year, tmdb, imdb := CleanName(c.in)
		if query != c.query || year != c.year || tmdb != c.tmdb || imdb != c.imdb {
			t.Errorf("CleanName(%q) = %q %d %d %q, want %q %d %d %q", c.in, query, year, tmdb, imdb, c.query, c.year, c.tmdb, c.imdb)
		}
	}
}

func TestSeasonAndSkip(t *testing.T) {
	seasons := map[string]int{"第一季": 1, "第二季": 2, "第十二季": 12, "Season 01": 1, "season 3": 3, "S02": 2, "葬送的芙莉莲 第二季": 2, "爱情公寓": 0, "The.Last.of.Us.S02.2160p": 2, "阿凡达2009": 0}
	for name, want := range seasons {
		if got := SeasonOf(name); got != want {
			t.Errorf("SeasonOf(%q) = %d, want %d", name, got, want)
		}
	}
	skips := map[string]bool{"Off.Campus.S01E01.2160p.AMZN.WEB-DL.mkv": true, "frieren.beyond.journeys.end.s02e01.shall.we.go.mkv": true, "miaa-354.mp4": true,
		"www.98t.la@snos-309_restored.mp4": true, "ipzz-814【非常好看】": true, "第03集.mp4": true, "刃牙.S1_23.mkv": true, "Baki S3 - 01.mkv": true,
		"_thumbnails": true, "Scans": true, "season.nfo": true, "banner.jpg": true, "S00": true, "[DBD-Raws][黑色五叶草][menu][B10][D1][01].mkv": true,
		"爱情公寓": false, "Avatar.2009.1080p.BluRay.x264.mkv": false, "东京喰种 (2014)": false}
	for name, want := range skips {
		if got := Skip(name); got != want {
			t.Errorf("Skip(%q) = %v, want %v", name, got, want)
		}
	}
}

func TestCleanPaths(t *testing.T) {
	got := CleanPaths([]string{" /115/我要看/ ", "/115/我要看/剧集", "115/读书", "", "/115/读书"})
	if len(got) != 2 || got[0] != "/115/我要看" || got[1] != "/115/读书" {
		t.Fatalf("CleanPaths = %v", got)
	}
	if got := CleanPaths([]string{"/", "/a"}); len(got) != 1 || got[0] != "/" {
		t.Fatalf("root swallows the rest: %v", got)
	}
}

func TestCategoryOf(t *testing.T) {
	cases := []struct {
		kind   string
		genres []int
		want   string
	}{
		{"movie", []int{28, 12}, "movie"},
		{"tv", []int{18}, "tv"},
		{"tv", []int{16, 10759}, "anime"},
		{"movie", []int{16, 10751}, "anime"},
		{"tv", []int{10764}, "variety"},
		{"tv", []int{10767, 35}, "variety"},
		{"movie", []int{99}, "documentary"},
		{"tv", []int{99}, "documentary"},
	}
	for _, c := range cases {
		if got := CategoryOf(c.kind, c.genres); got != c.want {
			t.Errorf("CategoryOf(%s, %v) = %s, want %s", c.kind, c.genres, got, c.want)
		}
	}
}

func TestCleanNameDiscs(t *testing.T) {
	for name, want := range map[string]string{
		"生化危机4 3D.iso":      "生化危机4",
		"新哥斯拉20164K.iso":    "新哥斯拉",
		"暮光之城4上.iso":        "暮光之城4 上",
		"哈利·波特与死亡圣器(下).iso": "哈利 波特与死亡圣器 下",
		"天下.mkv":            "天下",
		"一路向下 (2020).mkv":   "一路向下",
	} {
		if got, _, _, _ := CleanName(name); got != want {
			t.Errorf("CleanName(%q) = %q, want %q", name, got, want)
		}
	}
	if !agrees("暮光之城4 上", "暮光之城4：破晓（上）") || agrees("暮光之城4 上", "暮光之城4：破晓（下）") {
		t.Error("halves")
	}
}

func TestAgreesByWords(t *testing.T) {
	for _, c := range []struct {
		q, title string
		want     bool
	}{
		{"霍比特人 五军之战", "霍比特人3：五军之战", true},
		{"星球大战前传1 幽灵的威胁", "星球大战1：幽灵的威胁", true},
		{"游侠索罗 星球大战外传", "星球大战外传2：游侠索罗", true},
		{"霍比特人 五军之战", "指环王：王者无敌", false},
		{"蝙蝠侠 黑暗骑士", "黑暗骑士崛起", false},
		{"指环王 双塔奇兵1", "指环王2：双塔奇兵", true},
		{"指环王 魔戒再现1", "指环王1：魔戒再现", true},
	} {
		if got := agrees(c.q, c.title); got != c.want {
			t.Errorf("agrees(%q, %q) = %v", c.q, c.title, got)
		}
	}
}

func TestSequelTitle(t *testing.T) {
	if !sequelTitle("灵魂战车", "灵魂战车2：复仇时刻") || sequelTitle("灵魂战车", "灵魂战车") || sequelTitle("指环王：魔戒再现", "指环王1：护戒使者") {
		t.Error("sequelTitle")
	}
}

func TestCleanNameDigitsAndGlued(t *testing.T) {
	if q, y, _, _ := CleanName("2012 (2009)"); q != "2012" || y != 2009 {
		t.Errorf("2012 (2009) -> %q %d", q, y)
	}
	if q, _, _, _ := CleanName("01.mkv"); q != "" {
		t.Errorf("an episode number -> %q", q)
	}
	if g := gluedWhole("终结者2018.iso"); g != "终结者2018" {
		t.Errorf("glued -> %q", g)
	}
	if g := gluedWhole("流浪地球 (2019).mkv"); g != "" {
		t.Errorf("not glued -> %q", g)
	}
}

func TestSampleDiverseBuckets(t *testing.T) {
	b1 := []*Poster{{ID: 1, Title: "SciFi-1"}, {ID: 2, Title: "SciFi-2"}, {ID: 3, Title: "SciFi-3"}}
	b2 := []*Poster{{ID: 10, Title: "Drama-1"}, {ID: 11, Title: "Drama-2"}, {ID: 12, Title: "Drama-3"}}
	b3 := []*Poster{{ID: 20, Title: "Anime-1"}, {ID: 21, Title: "Anime-2"}, {ID: 22, Title: "Anime-3"}}
	owned := map[int]bool{2: true, 11: true}

	got, fresh := sampleDiverseBuckets([][]*Poster{b1, b2, b3}, owned, nil, 6)
	if len(got) != 6 || fresh != 6 {
		t.Fatalf("expected 6 fresh items, got %d (fresh=%d)", len(got), fresh)
	}
	seen := map[int]bool{}
	bucketsHit := map[int]bool{}
	for _, p := range got {
		if owned[p.ID] {
			t.Fatalf("owned item %d should be excluded", p.ID)
		}
		if seen[p.ID] {
			t.Fatalf("duplicate item %d", p.ID)
		}
		seen[p.ID] = true
		bucketsHit[p.ID/10] = true
	}
	if len(bucketsHit) != 3 {
		t.Fatalf("expected all 3 genre buckets represented, got %v", bucketsHit)
	}

	// Second batch excluding everything seen in batch 1 should prioritize unseen items first.
	got2, fresh2 := sampleDiverseBuckets([][]*Poster{b1, b2, b3}, owned, seen, 3)
	if len(got2) != 3 || fresh2 < 1 {
		t.Fatalf("expected 3 items with fresh unseen candidates, got len=%d fresh=%d", len(got2), fresh2)
	}
	for i := 0; i < fresh2; i++ {
		if seen[got2[i].ID] {
			t.Fatalf("fresh item %d should not repeat batch 1", got2[i].ID)
		}
	}
}

func TestCleanNameTruncatedTrailingBrackets(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"[Feibanyama] Black Clover S02E07 [IQIYI WebRip 2160p H2", "Black Clover"},
		{"[Feibanyama] Black Clover S02E08 [CR WebRip 1080p H26", "Black Clover"},
		{"[SubGroup] 某番剧 S01E05 (1080p WEB-DL AAC", "某番剧"},
		{"[Group] Frieren S01E12 【简繁日内封 1080P", "Frieren"},
	}
	for _, tc := range cases {
		got, _, _, _ := CleanName(tc.in)
		if got != tc.want {
			t.Errorf("CleanName(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestSkipDirAllowsMkvNamedTorrentEpisodeFolders(t *testing.T) {
	torrentFolder := "[Feibanyama] Black Clover S02E07 [IQIYI WebRip 2160p H265 10bit DDP 2.0][SC_TC].mkv"
	if SkipDir(torrentFolder) {
		t.Fatalf("expected SkipDir(%q) to be false for torrent folder ending in .mkv", torrentFolder)
	}
	if !Skip(torrentFolder) {
		t.Fatalf("expected Skip(%q) to remain true for episode video file inside season dir", torrentFolder)
	}
	if !SkipDir("_thumbnails") || !SkipDir("Featurettes") {
		t.Fatalf("expected SkipDir to still skip internal and extras folders")
	}
}

func TestGenresOfMappingAndOrder(t *testing.T) {
	item := tmdbItem{
		ID:       101,
		Title:    "异形",
		GenreIDs: []int{27, 878, 53, 27},
	}
	p := item.poster("movie")
	want := []string{"科幻", "恐怖", "惊悚"}
	if len(p.Genres) != len(want) {
		t.Fatalf("got genres %v, want %v", p.Genres, want)
	}
	for i := range want {
		if p.Genres[i] != want[i] {
			t.Fatalf("got genres %v, want %v", p.Genres, want)
		}
	}
	if !p.GenresKnown {
		t.Fatalf("expected GenresKnown=true")
	}

	tvItem := tmdbItem{
		ID:       202,
		Name:     "怪奇物语",
		GenreIDs: []int{10765, 10759, 9648},
	}
	tv := tvItem.poster("tv")
	wantTV := []string{"科幻", "悬疑", "动作", "奇幻", "冒险"}
	if len(tv.Genres) != len(wantTV) {
		t.Fatalf("got tv genres %v, want %v", tv.Genres, wantTV)
	}
	for i := range wantTV {
		if tv.Genres[i] != wantTV[i] {
			t.Fatalf("got tv genres %v, want %v", tv.Genres, wantTV)
		}
	}

	doc := (tmdbItem{ID: 303, Title: "地球脉动", GenreIDs: []int{99}}).poster("tv")
	if doc.Cat != "documentary" || len(doc.Genres) != 0 || !doc.GenresKnown {
		t.Fatalf("unexpected documentary poster: cat=%q genres=%v known=%v", doc.Cat, doc.Genres, doc.GenresKnown)
	}
}

func TestRegionOfClassification(t *testing.T) {
	cases := []struct {
		lang      string
		countries []string
		want      string
	}{
		{"zh", []string{"CN"}, "华语"},
		{"cn", []string{"HK"}, "华语"},
		{"ja", []string{"JP"}, "日韩"},
		{"ko", []string{"KR"}, "日韩"},
		{"en", []string{"US"}, "欧美"},
		{"fr", []string{"FR"}, "欧美"},
		{"hi", []string{"IN"}, "其他"},
		{"", nil, ""},
	}
	for _, tc := range cases {
		if got := RegionOf(tc.lang, tc.countries); got != tc.want {
			t.Fatalf("RegionOf(%q, %v) = %q, want %q", tc.lang, tc.countries, got, tc.want)
		}
	}
}

func TestPickBestTrailerPrefersOfficialChineseTrailer(t *testing.T) {
	videos := []struct {
		Key      string `json:"key"`
		Site     string `json:"site"`
		Name     string `json:"name"`
		Type     string `json:"type"`
		Official bool   `json:"official"`
		ISO639   string `json:"iso_639_1"`
	}{
		{Key: "vimeo1", Site: "Vimeo", Name: "Vimeo Trailer", Type: "Trailer", Official: true, ISO639: "zh"},
		{Key: "en_teaser", Site: "YouTube", Name: "Teaser", Type: "Teaser", Official: true, ISO639: "en"},
		{Key: "zh_trailer", Site: "YouTube", Name: "官方预告", Type: "Trailer", Official: true, ISO639: "zh"},
	}
	got := pickBestTrailer(videos, "en")
	if got == nil || got.Key != "zh_trailer" {
		t.Fatalf("expected zh_trailer, got %#v", got)
	}
}

func TestExtractStudiosAndPriority(t *testing.T) {
	// 1. A24 at index 4 of production_companies must be promoted to #1.
	eeao := ExtractStudios("movie", []RawStudio{
		{ID: 93105, Name: "IAC Films"},
		{ID: 106544, Name: "AGBO", LogoPath: "/agbo.png"},
		{ID: 114130, Name: "Ley Line Entertainment"},
		{ID: 161506, Name: "Year of the Rat"},
		{ID: 41077, Name: "A24", LogoPath: "/1ZXsGaFPgrgS6ZZGS37AqD5uU12.png"},
	}, nil)
	if len(eeao) == 0 || eeao[0].Name != "A24" || !eeao[0].Curated {
		t.Fatalf("expected A24 promoted to #1, got %#v", eeao)
	}
	labels := PosterStudioLabels(eeao)
	if len(labels) != 1 || labels[0] != "A24" {
		t.Fatalf("expected PosterStudioLabels [A24], got %#v", labels)
	}

	// 2. Marvel Studios canonicalizes to 漫威影业 with OriginalName preserved.
	mcu := ExtractStudios("movie", []RawStudio{{ID: 420, Name: "Marvel Studios", LogoPath: "/hUzeosd33nzE5MCNsZxCGEKTXaQ.png"}}, nil)
	if len(mcu) != 1 || mcu[0].Name != "漫威影业" || mcu[0].OriginalName != "Marvel Studios" {
		t.Fatalf("expected 漫威影业, got %#v", mcu)
	}

	// 3. Company ID 174 (Warner Bros.) and Network ID 174 (AMC) must not collide.
	wb := ExtractStudios("movie", []RawStudio{{ID: 174, Name: "Warner Bros. Pictures"}}, nil)
	amc := ExtractStudios("tv", nil, []RawStudio{{ID: 174, Name: "AMC"}})
	if len(wb) != 1 || wb[0].Name != "华纳兄弟" {
		t.Fatalf("expected company 174 -> 华纳兄弟, got %#v", wb)
	}
	if len(amc) != 1 || amc[0].Name != "AMC" || amc[0].Kind != "network" {
		t.Fatalf("expected network 174 -> AMC, got %#v", amc)
	}

	// 4. Anime with many regional Japanese TV stations suppresses them in favor of Madhouse & 东宝.
	var regionalNets []RawStudio
	for i, name := range []string{"YTV", "FBS", "Chukyo TV", "RNB", "HTV", "STV", "KTK", "RKC", "RAB", "TVI", "MMT", "FCT", "TeNY"} {
		regionalNets = append(regionalNets, RawStudio{ID: 1000 + i, Name: name})
	}
	anime := ExtractStudios("tv", []RawStudio{
		{ID: 3464, Name: "Madhouse", LogoPath: "/madhouse.png"},
		{ID: 882, Name: "TOHO", LogoPath: "/toho.png"},
		{ID: 2883, Name: "Aniplex", LogoPath: "/aniplex.png"},
	}, regionalNets)
	if len(anime) != 3 || anime[0].Name != "Madhouse" || anime[1].Name != "东宝" {
		t.Fatalf("expected [Madhouse, 东宝, Aniplex], got %#v", anime)
	}

	// 5. HBO network + HBO company on TV deduplicates to one HBO credit preferring network.
	hbo := ExtractStudios("tv",
		[]RawStudio{{ID: 3268, Name: "HBO", LogoPath: "/hbo_comp.png"}},
		[]RawStudio{{ID: 49, Name: "HBO", LogoPath: "/hbo_net.png"}},
	)
	if len(hbo) != 1 || hbo[0].Kind != "network" || hbo[0].ID != 49 {
		t.Fatalf("expected single network HBO (49), got %#v", hbo)
	}
}
