package ppeelist

import (
	"context"
	"net/url"
	"sort"
	"strconv"
	"strings"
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
	metaMemo   = newMemo[*TitleMeta]("meta2")
	personMemo = newMemo[*PersonProfile]("person")
)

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

// TitleMeta returns credits, trailer, runtime, and recommendations for a title (cached).
func (t *TMDB) TitleMeta(ctx context.Context, kind string, id int) (*TitleMeta, error) {
	if !t.Enabled() || (kind != "movie" && kind != "tv") || id <= 0 {
		return nil, errNotFound
	}
	lang := t.Config().Language
	key := kind + "/" + strconv.Itoa(id) + "/" + lang
	return metaMemo.fetch(ctx, key, func(ctx context.Context) (*TitleMeta, error) {
		var raw struct {
			Runtime             int      `json:"runtime"`
			EpisodeRunTime      []int    `json:"episode_run_time"`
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
		q := url.Values{
			"append_to_response":     {"credits,videos,recommendations"},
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
		meta := &TitleMeta{
			Kind:    kind,
			ID:      id,
			Runtime: runtime,
			Region:  RegionOf(raw.OriginalLanguage, countries),
			Studios: ExtractStudios(kind, raw.ProductionCompanies, raw.Networks),
			Trailer: pickBestTrailer(raw.Videos.Results, raw.OriginalLanguage),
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
