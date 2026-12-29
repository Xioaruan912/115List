package ppeelist

import (
	"context"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"unicode"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/core"
)

// PersonCredit is a director or cast member attached to a film or series.
type PersonCredit struct {
	ID     int    `json:"id"`
	Name   string `json:"name"`
	Role   string `json:"role,omitempty"`
	Job    string `json:"job,omitempty"`
	Avatar string `json:"avatar,omitempty"`
}

// TrailerVideo is a TMDB-hosted YouTube trailer or teaser for inline playback.
type TrailerVideo struct {
	Key      string `json:"key"`
	Site     string `json:"site"`
	Name     string `json:"name"`
	Type     string `json:"type"`
	Official bool   `json:"official,omitempty"`
	Lang     string `json:"lang,omitempty"`
}

// TitleMeta holds rich detail metadata fetched on demand (cached in tmdb-cache.json).
type TitleMeta struct {
	Kind            string         `json:"kind"`
	ID              int            `json:"id"`
	Runtime         int            `json:"runtime,omitempty"`
	Region          string         `json:"region,omitempty"`
	Tagline         string         `json:"tagline,omitempty"`
	Certification   string         `json:"certification,omitempty"`
	ReleaseDate     string         `json:"release_date,omitempty"`
	IMDbID          string         `json:"imdb_id,omitempty"`
	Aliases         []string       `json:"aliases,omitempty"`
	SeriesStatus    string         `json:"series_status,omitempty"`
	TotalSeasons    int            `json:"total_seasons,omitempty"`
	TotalEpisodes   int            `json:"total_episodes,omitempty"`
	Directors       []PersonCredit `json:"directors,omitempty"`
	Cast            []PersonCredit `json:"cast,omitempty"`
	Studios         []StudioCredit `json:"studios,omitempty"`
	Trailer         *TrailerVideo  `json:"trailer,omitempty"`
	Recommendations []int          `json:"recommendations,omitempty"`
}

// PersonWork is one film or series credit in a person's filmography.
type PersonWork struct {
	Kind       string  `json:"kind"`
	ID         int     `json:"id"`
	Title      string  `json:"title"`
	Original   string  `json:"original,omitempty"`
	Year       int     `json:"year,omitempty"`
	Poster     string  `json:"poster,omitempty"`
	Rating     float64 `json:"rating,omitempty"`
	Role       string  `json:"role,omitempty"`
	VoteCount  int     `json:"vote_count,omitempty"`
	Popularity float64 `json:"popularity,omitempty"`
}

// PersonProfile holds a director/actor's bio and deduplicated filmography.
type PersonProfile struct {
	ID       int          `json:"id"`
	Name     string       `json:"name"`
	Avatar   string       `json:"avatar,omitempty"`
	KnownFor string       `json:"known_for,omitempty"`
	Bio      string       `json:"bio,omitempty"`
	Works    []PersonWork `json:"works,omitempty"`
}

var (
	metaMemo         = newMemo[*TitleMeta]("meta4")
	personMemo       = newMemo[*PersonProfile]("person")
	englishTitleMemo = newMemo[string]("en-title")
)

// SearchIdentity resolves the preferred English/Latin search title and up to 2 clean
// CJK alternative titles for a TMDB work (cached across searches).
func (t *TMDB) SearchIdentity(ctx context.Context, kind string, id int, base *Poster) (enTitle string, cjkAliases []string) {
	if !t.Enabled() || id <= 0 || (kind != "movie" && kind != "tv") {
		return "", nil
	}
	if base == nil {
		if d, err := t.Details(ctx, kind, id); err == nil && d != nil && !d.None {
			base = d
		}
	}
	if base == nil {
		return "", nil
	}
	if IsLatinTitle(base.Original) {
		enTitle = strings.TrimSpace(base.Original)
	}
	// Prefer TMDB's canonical en-US title before falling back to alternative_titles,
	// so Korean/Japanese works select "Happiness" instead of romanized "Haepiniseu".
	if enTitle == "" {
		key := kind + "/" + strconv.Itoa(id)
		if title, err := englishTitleMemo.fetch(ctx, key, func(c context.Context) (string, error) {
			var enItem tmdbItem
			if err := t.getIn(c, "en-US", kind+"/"+strconv.Itoa(id), nil, &enItem); err != nil {
				return "", err
			}
			cand := strings.TrimSpace(enItem.Title)
			if kind == "tv" || cand == "" {
				if strings.TrimSpace(enItem.Name) != "" {
					cand = strings.TrimSpace(enItem.Name)
				}
			}
			return cand, nil
		}); err == nil && IsLatinTitle(title) {
			enTitle = strings.TrimSpace(title)
		}
	}

	rawAliases := append([]string(nil), base.Aliases...)
	if meta, err := t.TitleMeta(ctx, kind, id); err == nil && meta != nil {
		rawAliases = append(rawAliases, meta.Aliases...)
	}
	if enTitle == "" {
		for _, a := range rawAliases {
			if IsLatinTitle(a) {
				enTitle = strings.TrimSpace(a)
				break
			}
		}
	}
	seenCJK := map[string]bool{}
	if f := Fold(base.Title); f != "" {
		seenCJK[f] = true
	}
	for _, a := range rawAliases {
		a = strings.TrimSpace(a)
		if !isCleanCJKAlias(a) {
			continue
		}
		f := Fold(a)
		if f == "" || seenCJK[f] {
			continue
		}
		seenCJK[f] = true
		cjkAliases = append(cjkAliases, a)
		if len(cjkAliases) >= 2 {
			break
		}
	}
	return enTitle, cjkAliases
}

func isCleanCJKAlias(s string) bool {
	runes := []rune(strings.TrimSpace(s))
	if len(runes) < 2 || len(runes) > 16 {
		return false
	}
	han := 0
	for _, r := range runes {
		if unicode.Is(unicode.Han, r) {
			han++
		} else if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') {
			// Skip glued bilingual aliases such as "毒樓Happiness".
			return false
		}
	}
	return han >= 2
}

func pickBestTrailer(videos []struct {
	Key      string `json:"key"`
	Site     string `json:"site"`
	Name     string `json:"name"`
	Type     string `json:"type"`
	Official bool   `json:"official"`
	ISO639   string `json:"iso_639_1"`
}, origLang string) *TrailerVideo {
	var best *TrailerVideo
	bestScore := -1
	for _, v := range videos {
		if !strings.EqualFold(v.Site, "YouTube") || strings.TrimSpace(v.Key) == "" {
			continue
		}
		score := 0
		switch strings.ToLower(v.Type) {
		case "trailer":
			score += 100
		case "teaser":
			score += 60
		default:
			score += 20
		}
		if v.Official {
			score += 30
		}
		lang := strings.ToLower(strings.TrimSpace(v.ISO639))
		switch {
		case lang == "zh":
			score += 40
		case origLang != "" && lang == strings.ToLower(origLang):
			score += 25
		case lang == "en":
			score += 15
		}
		if score > bestScore {
			bestScore = score
			best = &TrailerVideo{
				Key:      v.Key,
				Site:     v.Site,
				Name:     v.Name,
				Type:     v.Type,
				Official: v.Official,
				Lang:     v.ISO639,
			}
		}
	}
	return best
}

// TitleMeta returns credits, trailer, runtime, certification, aliases, and recommendations for a title (cached).
func (t *TMDB) TitleMeta(ctx context.Context, kind string, id int) (*TitleMeta, error) {
	if !t.Enabled() || (kind != "movie" && kind != "tv") || id <= 0 {
		return nil, errNotFound
	}
	lang := t.Config().Language
	key := kind + "/" + strconv.Itoa(id) + "/" + lang
	meta, err := metaMemo.fetch(ctx, key, func(ctx context.Context) (*TitleMeta, error) {
		var raw struct {
			Runtime             int      `json:"runtime"`
			EpisodeRunTime      []int    `json:"episode_run_time"`
			Status              string   `json:"status"`
			Type                string   `json:"type"`
			NumberOfSeasons     int      `json:"number_of_seasons"`
			NumberOfEpisodes    int      `json:"number_of_episodes"`
			Tagline             string   `json:"tagline"`
			ReleaseDate         string   `json:"release_date"`
			FirstAirDate        string   `json:"first_air_date"`
			IMDbID              string   `json:"imdb_id"`
			OriginalLanguage    string   `json:"original_language"`
			OriginCountry       []string `json:"origin_country"`
			ProductionCountries []struct {
				ISO string `json:"iso_3166_1"`
			} `json:"production_countries"`
			ProductionCompanies []RawStudio `json:"production_companies"`
			Networks            []RawStudio `json:"networks"`
			CreatedBy           []struct {
				ID          int    `json:"id"`
				Name        string `json:"name"`
				ProfilePath string `json:"profile_path"`
			} `json:"created_by"`
			ExternalIDs struct {
				IMDbID string `json:"imdb_id"`
			} `json:"external_ids"`
			ReleaseDates struct {
				Results []struct {
					ISO          string `json:"iso_3166_1"`
					ReleaseDates []struct {
						Certification string `json:"certification"`
					} `json:"release_dates"`
				} `json:"results"`
			} `json:"release_dates"`
			ContentRatings struct {
				Results []struct {
					ISO    string `json:"iso_3166_1"`
					Rating string `json:"rating"`
				} `json:"results"`
			} `json:"content_ratings"`
			AlternativeTitles struct {
				Titles []struct {
					ISO   string `json:"iso_3166_1"`
					Title string `json:"title"`
				} `json:"titles"`
				Results []struct {
					ISO   string `json:"iso_3166_1"`
					Title string `json:"title"`
				} `json:"results"`
			} `json:"alternative_titles"`
			Credits struct {
				Cast []struct {
					ID          int    `json:"id"`
					Name        string `json:"name"`
					Character   string `json:"character"`
					ProfilePath string `json:"profile_path"`
				} `json:"cast"`
				Crew []struct {
					ID          int    `json:"id"`
					Name        string `json:"name"`
					Job         string `json:"job"`
					ProfilePath string `json:"profile_path"`
				} `json:"crew"`
			} `json:"credits"`
			Videos struct {
				Results []struct {
					Key      string `json:"key"`
					Site     string `json:"site"`
					Name     string `json:"name"`
					Type     string `json:"type"`
					Official bool   `json:"official"`
					ISO639   string `json:"iso_639_1"`
				} `json:"results"`
			} `json:"videos"`
			Recommendations struct {
				Results []struct {
					ID int `json:"id"`
				} `json:"results"`
			} `json:"recommendations"`
		}
		appendParts := "credits,videos,recommendations,release_dates,alternative_titles,external_ids"
		if kind == "tv" {
			appendParts = "credits,videos,recommendations,content_ratings,alternative_titles,external_ids"
		}
		q := url.Values{
			"append_to_response":     {appendParts},
			"include_video_language": {"zh,zh-CN,zh-TW,en,ja,ko,null"},
		}
		if err := t.getIn(ctx, lang, kind+"/"+strconv.Itoa(id), q, &raw); err != nil {
			return nil, err
		}
		countries := append([]string(nil), raw.OriginCountry...)
		for _, pc := range raw.ProductionCountries {
			if pc.ISO != "" {
				countries = append(countries, pc.ISO)
			}
		}
		runtime := raw.Runtime
		if runtime == 0 && len(raw.EpisodeRunTime) > 0 {
			runtime = raw.EpisodeRunTime[0]
		}
		releaseDate := strings.TrimSpace(raw.ReleaseDate)
		if releaseDate == "" {
			releaseDate = strings.TrimSpace(raw.FirstAirDate)
		}
		imdbID := strings.TrimSpace(raw.IMDbID)
		if imdbID == "" {
			imdbID = strings.TrimSpace(raw.ExternalIDs.IMDbID)
		}
		cert := pickCertification(kind, raw.ReleaseDates.Results, raw.ContentRatings.Results)
		aliases := pickAliases(raw.AlternativeTitles.Titles, raw.AlternativeTitles.Results)
		meta := &TitleMeta{
			Kind:          kind,
			ID:            id,
			Runtime:       runtime,
			Region:        RegionOf(raw.OriginalLanguage, countries),
			Tagline:       strings.TrimSpace(raw.Tagline),
			Certification: cert,
			ReleaseDate:   releaseDate,
			IMDbID:        imdbID,
			Aliases:       aliases,
			Studios:       ExtractStudios(kind, raw.ProductionCompanies, raw.Networks),
			Trailer:       pickBestTrailer(raw.Videos.Results, raw.OriginalLanguage),
		}
		if kind == "tv" {
			meta.SeriesStatus = NormalizeSeriesStatus(raw.Status, raw.Type)
			meta.TotalSeasons = raw.NumberOfSeasons
			meta.TotalEpisodes = raw.NumberOfEpisodes
		}
		seenDir := map[int]bool{}
		for _, c := range raw.Credits.Crew {
			if c.ID <= 0 || seenDir[c.ID] || c.Job != "Director" {
				continue
			}
			seenDir[c.ID] = true
			meta.Directors = append(meta.Directors, PersonCredit{ID: c.ID, Name: c.Name, Job: "导演", Avatar: c.ProfilePath})
			if len(meta.Directors) >= 3 {
				break
			}
		}
		if kind == "tv" && len(meta.Directors) == 0 {
			for _, c := range raw.CreatedBy {
				if c.ID <= 0 || seenDir[c.ID] {
					continue
				}
				seenDir[c.ID] = true
				meta.Directors = append(meta.Directors, PersonCredit{ID: c.ID, Name: c.Name, Job: "主创", Avatar: c.ProfilePath})
				if len(meta.Directors) >= 3 {
					break
				}
			}
		}
		seenCast := map[int]bool{}
		for _, c := range raw.Credits.Cast {
			if c.ID <= 0 || seenCast[c.ID] {
				continue
			}
			seenCast[c.ID] = true
			meta.Cast = append(meta.Cast, PersonCredit{ID: c.ID, Name: c.Name, Role: c.Character, Avatar: c.ProfilePath})
			if len(meta.Cast) >= 12 {
				break
			}
		}
		seenRec := map[int]bool{}
		for _, r := range raw.Recommendations.Results {
			if r.ID > 0 && !seenRec[r.ID] {
				seenRec[r.ID] = true
				meta.Recommendations = append(meta.Recommendations, r.ID)
				if len(meta.Recommendations) >= 24 {
					break
				}
			}
		}
		return meta, nil
	})
	if err == nil && meta != nil {
		t.EnrichPosterFromMeta(kind, id, meta)
	}
	return meta, err
}

func pickCertification(kind string, releases []struct {
	ISO          string `json:"iso_3166_1"`
	ReleaseDates []struct {
		Certification string `json:"certification"`
	} `json:"release_dates"`
}, ratings []struct {
	ISO    string `json:"iso_3166_1"`
	Rating string `json:"rating"`
}) string {
	priority := []string{"CN", "HK", "TW", "US", "GB"}
	if kind == "movie" {
		byISO := map[string]string{}
		first := ""
		for _, r := range releases {
			for _, rd := range r.ReleaseDates {
				c := strings.TrimSpace(rd.Certification)
				if c == "" {
					continue
				}
				if first == "" {
					first = c
				}
				if byISO[r.ISO] == "" {
					byISO[r.ISO] = c
				}
			}
		}
		for _, iso := range priority {
			if c := byISO[iso]; c != "" {
				return c
			}
		}
		return first
	}
	byISO := map[string]string{}
	first := ""
	for _, r := range ratings {
		c := strings.TrimSpace(r.Rating)
		if c == "" {
			continue
		}
		if first == "" {
			first = c
		}
		if byISO[r.ISO] == "" {
			byISO[r.ISO] = c
		}
	}
	for _, iso := range priority {
		if c := byISO[iso]; c != "" {
			return c
		}
	}
	return first
}

func pickAliases(titles []struct {
	ISO   string `json:"iso_3166_1"`
	Title string `json:"title"`
}, results []struct {
	ISO   string `json:"iso_3166_1"`
	Title string `json:"title"`
}) []string {
	priority := map[string]int{"CN": 1, "HK": 2, "TW": 3, "SG": 4, "US": 5, "GB": 6}
	type cand struct {
		rank  int
		title string
	}
	var cands []cand
	add := func(iso, title string) {
		t := strings.TrimSpace(title)
		if t == "" {
			return
		}
		r := priority[strings.ToUpper(strings.TrimSpace(iso))]
		if r == 0 {
			r = 99
		}
		cands = append(cands, cand{rank: r, title: t})
	}
	for _, x := range titles {
		add(x.ISO, x.Title)
	}
	for _, x := range results {
		add(x.ISO, x.Title)
	}
	sort.SliceStable(cands, func(i, j int) bool { return cands[i].rank < cands[j].rank })
	seen := map[string]bool{}
	var out []string
	for _, c := range cands {
		key := strings.ToLower(c.title)
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, c.title)
		if len(out) >= 8 {
			break
		}
	}
	return out
}

// EnrichPosterFromMeta stores runtime, certification, top people, and aliases onto cached posters without extra TMDB calls.
func (t *TMDB) EnrichPosterFromMeta(kind string, id int, meta *TitleMeta) {
	if meta == nil || id <= 0 || (kind != "movie" && kind != "tv") {
		return
	}
	var people []string
	seen := map[string]bool{}
	for _, d := range meta.Directors {
		n := strings.TrimSpace(d.Name)
		if n != "" && !seen[n] {
			seen[n] = true
			people = append(people, n)
		}
	}
	for _, c := range meta.Cast {
		n := strings.TrimSpace(c.Name)
		if n != "" && !seen[n] {
			seen[n] = true
			people = append(people, n)
		}
		if len(people) >= 8 {
			break
		}
	}

	apply := func(entry *Poster) bool {
		if entry == nil || entry.None || entry.Kind != kind || entry.ID != id {
			return false
		}
		changed := false
		if meta.Runtime > 0 && entry.Runtime != meta.Runtime {
			entry.Runtime = meta.Runtime
			changed = true
		}
		if meta.Certification != "" && entry.Certification != meta.Certification {
			entry.Certification = meta.Certification
			changed = true
		}
		if len(people) > 0 && len(entry.People) == 0 {
			entry.People = append([]string(nil), people...)
			changed = true
		}
		if len(meta.Aliases) > 0 && len(entry.Aliases) == 0 {
			entry.Aliases = append([]string(nil), meta.Aliases...)
			changed = true
		}
		if entry.Kind == "tv" {
			if meta.SeriesStatus != "" && entry.SeriesStatus != meta.SeriesStatus {
				entry.SeriesStatus = meta.SeriesStatus
				changed = true
			}
			if meta.TotalSeasons > 0 && entry.TotalSeasons != meta.TotalSeasons {
				entry.TotalSeasons = meta.TotalSeasons
				changed = true
			}
			if meta.TotalEpisodes > 0 && entry.TotalEpisodes != meta.TotalEpisodes {
				entry.TotalEpisodes = meta.TotalEpisodes
				changed = true
			}
		}
		return changed
	}

	t.mu.Lock()
	changed := false
	for _, e := range t.entries {
		if apply(e) {
			changed = true
		}
	}
	for _, e := range t.byPath {
		if apply(e) {
			changed = true
		} else {
			continue
		}
		if t.index != nil {
			if rec := t.index.Get(core.SpaceOrdinary, e.Dir, e.Name); rec != nil {
				rec.Runtime = e.Runtime
				rec.Certification = e.Certification
				rec.People = append([]string(nil), e.People...)
				rec.Aliases = append([]string(nil), e.Aliases...)
				rec.SeriesStatus = e.SeriesStatus
				rec.TotalSeasons = e.TotalSeasons
				rec.TotalEpisodes = e.TotalEpisodes
				t.index.ForcePut(rec)
			}
		}
	}
	t.mu.Unlock()
	if changed {
		t.save()
	}
}

// Person returns a director or actor's profile and combined filmography (cached).
func (t *TMDB) Person(ctx context.Context, id int) (*PersonProfile, error) {
	if !t.Enabled() || id <= 0 {
		return nil, errNotFound
	}
	lang := t.Config().Language
	key := strconv.Itoa(id) + "/" + lang
	return personMemo.fetch(ctx, key, func(ctx context.Context) (*PersonProfile, error) {
		var raw struct {
			ID                 int    `json:"id"`
			Name               string `json:"name"`
			ProfilePath        string `json:"profile_path"`
			KnownForDepartment string `json:"known_for_department"`
			Biography          string `json:"biography"`
			CombinedCredits    struct {
				Cast []struct {
					ID            int     `json:"id"`
					MediaType     string  `json:"media_type"`
					Title         string  `json:"title"`
					Name          string  `json:"name"`
					OriginalTitle string  `json:"original_title"`
					OriginalName  string  `json:"original_name"`
					ReleaseDate   string  `json:"release_date"`
					FirstAirDate  string  `json:"first_air_date"`
					PosterPath    string  `json:"poster_path"`
					VoteAverage   float64 `json:"vote_average"`
					VoteCount     int     `json:"vote_count"`
					Popularity    float64 `json:"popularity"`
					Character     string  `json:"character"`
				} `json:"cast"`
				Crew []struct {
					ID            int     `json:"id"`
					MediaType     string  `json:"media_type"`
					Title         string  `json:"title"`
					Name          string  `json:"name"`
					OriginalTitle string  `json:"original_title"`
					OriginalName  string  `json:"original_name"`
					ReleaseDate   string  `json:"release_date"`
					FirstAirDate  string  `json:"first_air_date"`
					PosterPath    string  `json:"poster_path"`
					VoteAverage   float64 `json:"vote_average"`
					VoteCount     int     `json:"vote_count"`
					Popularity    float64 `json:"popularity"`
					Job           string  `json:"job"`
				} `json:"crew"`
			} `json:"combined_credits"`
		}
		q := url.Values{"append_to_response": {"combined_credits"}}
		if err := t.getIn(ctx, lang, "person/"+strconv.Itoa(id), q, &raw); err != nil {
			return nil, err
		}
		worksMap := map[string]PersonWork{}
		addWork := func(kind string, wid int, title, orig, date, poster string, rating float64, votes int, pop float64, role string) {
			if (kind != "movie" && kind != "tv") || wid <= 0 {
				return
			}
			if title == "" {
				return
			}
			year := 0
			if len(date) >= 4 {
				year, _ = strconv.Atoi(date[:4])
			}
			if orig == title {
				orig = ""
			}
			wkey := kind + "/" + strconv.Itoa(wid)
			if existing, ok := worksMap[wkey]; ok {
				if role != "" && existing.Role == "" {
					existing.Role = role
					worksMap[wkey] = existing
				}
				return
			}
			worksMap[wkey] = PersonWork{
				Kind:       kind,
				ID:         wid,
				Title:      title,
				Original:   orig,
				Year:       year,
				Poster:     poster,
				Rating:     rating,
				Role:       role,
				VoteCount:  votes,
				Popularity: pop,
			}
		}
		for _, c := range raw.CombinedCredits.Crew {
			if c.Job != "Director" {
				continue
			}
			title, orig, date := c.Title, c.OriginalTitle, c.ReleaseDate
			if c.MediaType == "tv" {
				title, orig, date = c.Name, c.OriginalName, c.FirstAirDate
			}
			addWork(c.MediaType, c.ID, title, orig, date, c.PosterPath, c.VoteAverage, c.VoteCount, c.Popularity, "导演")
		}
		for _, c := range raw.CombinedCredits.Cast {
			title, orig, date := c.Title, c.OriginalTitle, c.ReleaseDate
			if c.MediaType == "tv" {
				title, orig, date = c.Name, c.OriginalName, c.FirstAirDate
			}
			addWork(c.MediaType, c.ID, title, orig, date, c.PosterPath, c.VoteAverage, c.VoteCount, c.Popularity, c.Character)
		}
		works := make([]PersonWork, 0, len(worksMap))
		for _, w := range worksMap {
			works = append(works, w)
		}
		sort.SliceStable(works, func(i, j int) bool {
			if works[i].VoteCount != works[j].VoteCount {
				return works[i].VoteCount > works[j].VoteCount
			}
			if works[i].Popularity != works[j].Popularity {
				return works[i].Popularity > works[j].Popularity
			}
			return works[i].Year > works[j].Year
		})
		if len(works) > 60 {
			works = works[:60]
		}
		return &PersonProfile{
			ID:       raw.ID,
			Name:     raw.Name,
			Avatar:   raw.ProfilePath,
			KnownFor: raw.KnownForDepartment,
			Bio:      strings.TrimSpace(raw.Biography),
			Works:    works,
		}, nil
	})
}
