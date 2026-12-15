package ppeelist

import (
	"context"
	"net/url"
	"sort"
	"strconv"
	"strings"
)

// RawStudio represents a company or network entry in TMDB's movie/tv payloads.
type RawStudio struct {
	ID            int    `json:"id"`
	Name          string `json:"name"`
	LogoPath      string `json:"logo_path"`
	OriginCountry string `json:"origin_country"`
}

// StudioCredit is a canonicalized production studio, distributor, or streaming network.
type StudioCredit struct {
	Kind         string `json:"kind"` // "company" or "network"
	ID           int    `json:"id"`
	Name         string `json:"name"`
	OriginalName string `json:"original_name,omitempty"`
	Logo         string `json:"logo,omitempty"`
	Curated      bool   `json:"curated,omitempty"`
}

// StudioProfile holds a studio/network's metadata and top TMDB works.
type StudioProfile struct {
	Kind          string       `json:"kind"` // "company" or "network"
	ID            int          `json:"id"`
	Name          string       `json:"name"`
	OriginalName  string       `json:"original_name,omitempty"`
	Logo          string       `json:"logo,omitempty"`
	OriginCountry string       `json:"origin_country,omitempty"`
	Headquarters  string       `json:"headquarters,omitempty"`
	Works         []PersonWork `json:"works,omitempty"`
}

var studioMemo = newMemo[*StudioProfile]("studio")

type studioSpec struct {
	label    string
	priority int
	aliases  []string
	compIDs  []int
	netIDs   []int
}

var curatedStudios = []studioSpec{
	// Indie / Prestige / Horror
	{label: "A24", priority: 100, aliases: []string{"A24"}, compIDs: []int{41077}},
	{label: "NEON", priority: 96, aliases: []string{"NEON"}, compIDs: []int{90733}},
	{label: "布伦屋", priority: 93, aliases: []string{"Blumhouse Productions", "Blumhouse Television", "Blumhouse International"}, compIDs: []int{3172, 68884, 314048}},
	{label: "探照灯影业", priority: 92, aliases: []string{"Searchlight Pictures", "Fox Searchlight Pictures"}, compIDs: []int{43, 127929}},
	{label: "焦点影业", priority: 90, aliases: []string{"Focus Features"}, compIDs: []int{10146}},
	{label: "安纳布尔纳", priority: 88, aliases: []string{"Annapurna Pictures"}, compIDs: []int{13184}},
	{label: "米拉麦克斯", priority: 86, aliases: []string{"Miramax", "Miramax Films"}, compIDs: []int{14}},

	// Hollywood Majors & Franchises
	{label: "漫威影业", priority: 100, aliases: []string{"Marvel Studios", "Marvel Entertainment", "Marvel Enterprises"}, compIDs: []int{420, 7505, 19551}},
	{label: "DC 影业", priority: 98, aliases: []string{"DC Studios", "DC Films", "DC Entertainment", "DC Comics"}, compIDs: []int{128064, 9993, 429, 184898}},
	{label: "皮克斯", priority: 100, aliases: []string{"Pixar", "Pixar Animation Studios"}, compIDs: []int{3}},
	{label: "吉卜力", priority: 100, aliases: []string{"Studio Ghibli"}, compIDs: []int{10342}},
	{label: "卢卡斯影业", priority: 95, aliases: []string{"Lucasfilm", "Lucasfilm Ltd."}, compIDs: []int{1}},
	{label: "迪士尼", priority: 94, aliases: []string{"Walt Disney Pictures", "Walt Disney Animation Studios", "Walt Disney Productions"}, compIDs: []int{2, 6125}},
	{label: "华纳兄弟", priority: 91, aliases: []string{"Warner Bros. Pictures", "Warner Bros. Television", "Warner Bros. Animation"}, compIDs: []int{174, 1957, 2785}},
	{label: "环球影业", priority: 91, aliases: []string{"Universal Pictures", "Universal Television"}, compIDs: []int{33, 26727}},
	{label: "派拉蒙", priority: 91, aliases: []string{"Paramount", "Paramount Pictures", "Paramount Television"}, compIDs: []int{4, 9064}},
	{label: "索尼影业", priority: 91, aliases: []string{"Columbia Pictures", "Sony Pictures", "Sony Pictures Animation", "TriStar Pictures"}, compIDs: []int{5, 34, 2251, 559}},
	{label: "二十世纪影业", priority: 90, aliases: []string{"20th Century Fox", "20th Century Studios", "20th Television"}, compIDs: []int{25, 127928, 1556, 21659}},
	{label: "传奇影业", priority: 91, aliases: []string{"Legendary Pictures", "Legendary Entertainment"}, compIDs: []int{923}},
	{label: "梦工厂", priority: 92, aliases: []string{"DreamWorks Animation", "DreamWorks Pictures"}, compIDs: []int{521, 7}},
	{label: "照明娱乐", priority: 92, aliases: []string{"Illumination", "Illumination Entertainment"}, compIDs: []int{6704}},
	{label: "狮门影业", priority: 89, aliases: []string{"Lionsgate", "Summit Entertainment"}, compIDs: []int{1632, 35, 491}},
	{label: "米高梅", priority: 88, aliases: []string{"Metro-Goldwyn-Mayer", "MGM"}, compIDs: []int{21}},
	{label: "新线影业", priority: 87, aliases: []string{"New Line Cinema"}, compIDs: []int{12}},

	// Streaming & Prestige Networks
	{label: "HBO", priority: 99, aliases: []string{"HBO", "HBO Max", "Max"}, compIDs: []int{3268}, netIDs: []int{49, 3186, 6783}},
	{label: "Netflix", priority: 99, aliases: []string{"Netflix"}, compIDs: []int{178464}, netIDs: []int{213}},
	{label: "Apple TV+", priority: 99, aliases: []string{"Apple TV+", "Apple TV", "Apple Original Films"}, compIDs: []int{194232}, netIDs: []int{2552}},
	{label: "Disney+", priority: 96, aliases: []string{"Disney+"}, netIDs: []int{2739}},
	{label: "Prime Video", priority: 96, aliases: []string{"Prime Video", "Amazon Prime Video", "Amazon Studios", "Amazon MGM Studios"}, compIDs: []int{20580, 210099}, netIDs: []int{1024}},
	{label: "Hulu", priority: 94, aliases: []string{"Hulu"}, netIDs: []int{453}},
	{label: "FX", priority: 94, aliases: []string{"FX", "FX Productions"}, netIDs: []int{88}},
	{label: "AMC", priority: 93, aliases: []string{"AMC", "AMC Studios"}, netIDs: []int{174}},
	{label: "Showtime", priority: 92, aliases: []string{"Showtime"}, netIDs: []int{67}},
	{label: "Paramount+", priority: 92, aliases: []string{"Paramount+"}, netIDs: []int{4330}},
	{label: "Peacock", priority: 90, aliases: []string{"Peacock"}, netIDs: []int{3353}},
	{label: "BBC", priority: 92, aliases: []string{"BBC One", "BBC Two", "BBC", "BBC Films", "BBC Studios"}, compIDs: []int{3324}, netIDs: []int{4, 332, 3}},

	// Anime & Japanese Film Studios
	{label: "MAPPA", priority: 98, aliases: []string{"MAPPA"}, compIDs: []int{21444}},
	{label: "飞碟社", priority: 98, aliases: []string{"ufotable"}, compIDs: []int{5887, 280276}},
	{label: "京都动画", priority: 98, aliases: []string{"Kyoto Animation"}, compIDs: []int{5438}},
	{label: "Madhouse", priority: 97, aliases: []string{"Madhouse"}, compIDs: []int{3464}},
	{label: "骨头社", priority: 96, aliases: []string{"BONES"}, compIDs: []int{2849}},
	{label: "WIT Studio", priority: 96, aliases: []string{"WIT STUDIO"}, compIDs: []int{31058}},
	{label: "CloverWorks", priority: 96, aliases: []string{"CloverWorks"}, compIDs: []int{121589}},
	{label: "CoMix Wave", priority: 96, aliases: []string{"CoMix Wave Films"}, compIDs: []int{3756}},
	{label: "A-1 Pictures", priority: 95, aliases: []string{"A-1 Pictures"}, compIDs: []int{13113}},
	{label: "Production I.G", priority: 95, aliases: []string{"Production I.G"}, compIDs: []int{529}},
	{label: "TRIGGER", priority: 95, aliases: []string{"TRIGGER"}, compIDs: []int{50908}},
	{label: "Science SARU", priority: 94, aliases: []string{"Science SARU"}, compIDs: []int{99494}},
	{label: "SHAFT", priority: 94, aliases: []string{"SHAFT"}, compIDs: []int{6689}},
	{label: "SUNRISE", priority: 94, aliases: []string{"SUNRISE"}, compIDs: []int{3153}},
	{label: "东映动画", priority: 94, aliases: []string{"Toei Animation"}, compIDs: []int{5542}},
	{label: "J.C.STAFF", priority: 93, aliases: []string{"J.C.STAFF"}, compIDs: []int{11884}},
	{label: "Pierrot", priority: 93, aliases: []string{"Pierrot", "PIERROT FILMS"}, compIDs: []int{3234, 238533}},
	{label: "东宝", priority: 91, aliases: []string{"TOHO"}, compIDs: []int{882}},
	{label: "Aniplex", priority: 90, aliases: []string{"Aniplex"}, compIDs: []int{2883}},

	// Chinese / HK / Korean Studios & Platforms
	{label: "Bilibili", priority: 96, aliases: []string{"Bilibili", "bilibili"}, compIDs: []int{103919, 124381}, netIDs: []int{1605}},
	{label: "正午阳光", priority: 96, aliases: []string{"Daylight Entertainment", "正午阳光"}, compIDs: []int{148869, 90202}},
	{label: "追光动画", priority: 96, aliases: []string{"Light Chaser Animation Studios"}, compIDs: []int{67089}},
	{label: "银河映像", priority: 95, aliases: []string{"Milkyway Image"}, compIDs: []int{2135}},
	{label: "腾讯视频", priority: 95, aliases: []string{"Tencent Video", "Tencent Penguin Pictures", "Tencent Pictures"}, compIDs: []int{86839, 84041}, netIDs: []int{2007}},
	{label: "爱奇艺", priority: 95, aliases: []string{"iQiyi"}, compIDs: []int{100516}, netIDs: []int{1330}},
	{label: "tvN", priority: 95, aliases: []string{"tvN"}, netIDs: []int{866}},
	{label: "优酷", priority: 94, aliases: []string{"Youku"}, netIDs: []int{1419}},
	{label: "邵氏兄弟", priority: 94, aliases: []string{"Shaw Brothers"}, compIDs: []int{5798}},
	{label: "芒果TV", priority: 93, aliases: []string{"Mango TV", "Hunan Television"}, netIDs: []int{1631, 1092}},
	{label: "嘉禾", priority: 93, aliases: []string{"Golden Harvest Productions", "Orange Sky Golden Harvest"}, compIDs: []int{39985, 2521}},
	{label: "JTBC", priority: 93, aliases: []string{"JTBC"}, netIDs: []int{885}},
	{label: "光线影业", priority: 92, aliases: []string{"Beijing Enlight Pictures"}, compIDs: []int{17818}},
	{label: "CJ 娱乐", priority: 92, aliases: []string{"CJ Entertainment", "CJ ENM"}, compIDs: []int{7036, 139414}},
}

var (
	knownCompanyByID = map[int]studioSpec{}
	knownNetworkByID = map[int]studioSpec{}
	knownStudioByNorm = map[string]studioSpec{}
	studioSpecByLabel = map[string]studioSpec{}
)

func init() {
	for _, spec := range curatedStudios {
		studioSpecByLabel[spec.label] = spec
		for _, id := range spec.compIDs {
			knownCompanyByID[id] = spec
		}
		for _, id := range spec.netIDs {
			knownNetworkByID[id] = spec
		}
		for _, alias := range spec.aliases {
			if n := normalizeTitle(alias); n != "" {
				knownStudioByNorm[n] = spec
			}
		}
		if n := normalizeTitle(spec.label); n != "" {
			knownStudioByNorm[n] = spec
		}
	}
}

func matchCuratedStudio(kind string, id int, name string) (studioSpec, bool) {
	if kind == "network" {
		if spec, ok := knownNetworkByID[id]; ok {
			return spec, true
		}
	} else {
		if spec, ok := knownCompanyByID[id]; ok {
			return spec, true
		}
	}
	if n := normalizeTitle(name); n != "" {
		if spec, ok := knownStudioByNorm[n]; ok {
			return spec, true
		}
	}
	return studioSpec{}, false
}

// ExtractStudios ranks, canonicalizes, and deduplicates TMDB companies and networks.
// Curated prestige/major brands are scored before truncation so late-indexed studios
// (e.g. A24 at index 4) are never dropped, while uncurated regional TV stations on
// anime series are suppressed when production companies are present.
func ExtractStudios(titleKind string, companies, networks []RawStudio) []StudioCredit {
	type candidate struct {
		credit   StudioCredit
		priority int
		order    int
	}
	byKey := map[string]*candidate{}
	order := 0

	add := func(kind string, raw RawStudio, requireCurated bool) {
		name := strings.TrimSpace(raw.Name)
		if raw.ID <= 0 || name == "" {
			return
		}
		spec, curated := matchCuratedStudio(kind, raw.ID, name)
		if requireCurated && !curated {
			return
		}
		canonical := name
		orig := ""
		prio := 0
		if curated {
			canonical = spec.label
			prio = spec.priority
			if name != canonical {
				orig = name
			}
		} else if raw.LogoPath != "" {
			prio = 10
		} else {
			prio = 1
		}
		if kind == "network" && titleKind == "tv" && curated {
			prio += 2
		}

		dedupKey := strings.ToLower(canonical)
		c := candidate{
			credit: StudioCredit{
				Kind:         kind,
				ID:           raw.ID,
				Name:         canonical,
				OriginalName: orig,
				Logo:         raw.LogoPath,
				Curated:      curated,
			},
			priority: prio,
			order:    order,
		}
		order++

		existing, seen := byKey[dedupKey]
		if !seen {
			byKey[dedupKey] = &c
			return
		}
		preferIncoming := c.priority > existing.priority ||
			(c.priority == existing.priority && ((titleKind == "tv" && c.credit.Kind == "network" && existing.credit.Kind != "network") || (titleKind != "tv" && c.credit.Kind == "company" && existing.credit.Kind != "company")))
		if preferIncoming {
			if c.credit.Logo == "" {
				c.credit.Logo = existing.credit.Logo
			}
			c.order = existing.order
			*existing = c
		} else if existing.credit.Logo == "" && c.credit.Logo != "" {
			existing.credit.Logo = c.credit.Logo
		}
	}

	for _, net := range networks {
		add("network", net, true)
	}
	for _, comp := range companies {
		add("company", comp, false)
	}
	// Fallback when a TV show has zero curated networks and zero companies: keep primary network.
	if len(byKey) == 0 && len(networks) > 0 {
		add("network", networks[0], false)
	}
	if len(byKey) == 0 {
		return nil
	}

	ranked := make([]candidate, 0, len(byKey))
	for _, c := range byKey {
		ranked = append(ranked, *c)
	}
	sort.Slice(ranked, func(i, j int) bool {
		if ranked[i].priority != ranked[j].priority {
			return ranked[i].priority > ranked[j].priority
		}
		return ranked[i].order < ranked[j].order
	})
	if len(ranked) > 6 {
		ranked = ranked[:6]
	}
	out := make([]StudioCredit, len(ranked))
	for i, c := range ranked {
		out[i] = c.credit
	}
	return out
}

// PosterStudioLabels returns up to 4 canonical studio/network labels for library filtering.
func PosterStudioLabels(credits []StudioCredit) []string {
	if len(credits) == 0 {
		return nil
	}
	var out []string
	for _, c := range credits {
		if c.Curated {
			out = append(out, c.Name)
			if len(out) >= 4 {
				return out
			}
		}
	}
	if len(out) > 0 {
		return out
	}
	limit := 2
	if len(credits) < limit {
		limit = len(credits)
	}
	for i := 0; i < limit; i++ {
		out = append(out, credits[i].Name)
	}
	return out
}

func studioDiscoverIDs(kind string, id int, spec studioSpec, hasSpec bool) string {
	if !hasSpec {
		return strconv.Itoa(id)
	}
	var ids []int
	if kind == "network" {
		ids = spec.netIDs
	} else {
		ids = spec.compIDs
	}
	if len(ids) == 0 {
		return strconv.Itoa(id)
	}
	out := []string{strconv.Itoa(id)}
	for _, alt := range ids {
		if alt == id || alt <= 0 {
			continue
		}
		out = append(out, strconv.Itoa(alt))
		if len(out) >= 4 {
			break
		}
	}
	return strings.Join(out, "|")
}

// Studio returns a production company or TV network's metadata and top TMDB works (cached).
func (t *TMDB) Studio(ctx context.Context, kind string, id int) (*StudioProfile, error) {
	if !t.Enabled() || (kind != "company" && kind != "network") || id <= 0 {
		return nil, errNotFound
	}
	lang := t.Config().Language
	key := kind + "/" + strconv.Itoa(id) + "/" + lang
	return studioMemo.fetch(ctx, key, func(ctx context.Context) (*StudioProfile, error) {
		var raw struct {
			ID            int    `json:"id"`
			Name          string `json:"name"`
			LogoPath      string `json:"logo_path"`
			OriginCountry string `json:"origin_country"`
			Headquarters  string `json:"headquarters"`
		}
		if err := t.getIn(ctx, lang, kind+"/"+strconv.Itoa(id), nil, &raw); err != nil {
			return nil, err
		}
		spec, curated := matchCuratedStudio(kind, id, raw.Name)
		displayName := strings.TrimSpace(raw.Name)
		origName := ""
		if curated {
			displayName = spec.label
			if raw.Name != "" && raw.Name != displayName {
				origName = raw.Name
			}
		}
		if displayName == "" {
			displayName = "#" + strconv.Itoa(id)
		}

		idQuery := studioDiscoverIDs(kind, id, spec, curated)
		worksMap := map[string]PersonWork{}
		addList := func(wKind string, items []tmdbItem) {
			for _, it := range items {
				if it.ID <= 0 {
					continue
				}
				title := it.Title
				orig := it.OriginalTitle
				date := it.ReleaseDate
				if wKind == "tv" {
					title = it.Name
					orig = it.OriginalName
					date = it.FirstAirDate
				}
				if title == "" {
					title = orig
				}
				if title == "" {
					continue
				}
				if orig == title {
					orig = ""
				}
				year := 0
				if len(date) >= 4 {
					year, _ = strconv.Atoi(date[:4])
				}
				wk := wKind + "/" + strconv.Itoa(it.ID)
				if _, exists := worksMap[wk]; !exists {
					worksMap[wk] = PersonWork{
						Kind:       wKind,
						ID:         it.ID,
						Title:      title,
						Original:   orig,
						Year:       year,
						Poster:     it.PosterPath,
						Rating:     it.VoteAverage,
						VoteCount:  it.VoteCount,
						Popularity: it.Popularity,
					}
				}
			}
		}

		if kind == "company" {
			var mr searchResult
			if err := t.getIn(ctx, lang, "discover/movie", url.Values{
				"with_companies": {idQuery},
				"include_adult":  {"false"},
				"sort_by":        {"vote_count.desc"},
				"page":           {"1"},
			}, &mr); err == nil {
				addList("movie", mr.Results)
			}
			var tr searchResult
			if err := t.getIn(ctx, lang, "discover/tv", url.Values{
				"with_companies": {idQuery},
				"include_adult":  {"false"},
				"sort_by":        {"vote_count.desc"},
				"page":           {"1"},
			}, &tr); err == nil {
				addList("tv", tr.Results)
			}
		} else {
			var tr searchResult
			if err := t.getIn(ctx, lang, "discover/tv", url.Values{
				"with_networks": {idQuery},
				"include_adult": {"false"},
				"sort_by":       {"vote_count.desc"},
				"page":          {"1"},
			}, &tr); err == nil {
				addList("tv", tr.Results)
			}
		}

		works := make([]PersonWork, 0, len(worksMap))
		for _, w := range worksMap {
			works = append(works, w)
		}
		sort.Slice(works, func(i, j int) bool {
			si := float64(works[i].VoteCount) + works[i].Popularity*8 + works[i].Rating*15
			sj := float64(works[j].VoteCount) + works[j].Popularity*8 + works[j].Rating*15
			return si > sj
		})
		if len(works) > 40 {
			works = works[:40]
		}
		return &StudioProfile{
			Kind:          kind,
			ID:            id,
			Name:          displayName,
			OriginalName:  origName,
			Logo:          raw.LogoPath,
			OriginCountry: raw.OriginCountry,
			Headquarters:  raw.Headquarters,
			Works:         works,
		}, nil
	})
}
