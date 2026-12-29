package ppeelist

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"math/rand/v2"
	"net/http"
	"net/url"
	"os"
	stdpath "path"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"golang.org/x/time/rate"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/artwork"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/classifier"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/core"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/repository"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/service"
)

// Posters from TMDB for folders and videos named after films and series.
//
// A name is cleaned ("[周星驰] 大话西游 (1995) [tt0112778][20.27GB].iso" becomes
// an IMDb lookup; "Chainsaw.Man.Reze.Arc.2025.2160p.WEB-DL" becomes the query
// "Chainsaw Man Reze Arc", 2025), looked up once in the background and kept in
// <data>/ppeelist/posters.json; images are fetched once into <data>/ppeelist/posters/.
// Nothing here talks to the drive. The read token lives in <data>/ppeelist/tmdb_token
// (or PPEELIST_TMDB_TOKEN) and never leaves the server.

// Poster is what the front end gets for one name.
type Poster struct {
	Kind     string  `json:"kind"` // "movie" or "tv"
	ID       int     `json:"id"`
	Title    string  `json:"title"`
	Original string  `json:"original,omitempty"`
	Year     int     `json:"year,omitempty"`
	Poster   string  `json:"poster,omitempty"`   // TMDB file name, e.g. "/abc.jpg"
	Backdrop string  `json:"backdrop,omitempty"` // TMDB file name
	Overview string  `json:"overview,omitempty"`
	Rating   float64 `json:"rating,omitempty"`
	Manual   bool    `json:"manual,omitempty"`
	Name     string  `json:"name,omitempty"` // the folder or file name it was found for
	Rev      int     `json:"rev,omitempty"`  // name-cleaning revision that produced a "none"
	Dir      string  `json:"dir,omitempty"`  // the folder the name was seen in (real path)
	Season   int     `json:"season,omitempty"`
	// Cat is what it is for browsing: "movie", "tv", "anime", "variety" (综艺)
	// or "documentary", from TMDB's genres. Empty for entries made before it
	// existed; those are filled in in the background.
	Cat string `json:"cat,omitempty"`
	// Genres holds concise Chinese thematic genre tags (e.g. 科幻, 恐怖, 惊悚)
	// mapped from TMDB genre IDs. GenresKnown marks entries whose genres have
	// already been resolved so documentaries/reality shows with empty thematic
	// genres are not re-fetched repeatedly.
	Genres      []string `json:"genres,omitempty"`
	GenresKnown bool     `json:"genres_known,omitempty"`
	// Region groups titles into broad cultural/language regions ("华语", "欧美",
	// "日韩", "其他") from TMDB original_language and origin/production countries.
	Region      string `json:"region,omitempty"`
	RegionKnown bool   `json:"region_known,omitempty"`
	// Studios holds canonical production studio / distributor / network labels
	// (e.g. A24, 漫威影业, HBO, Netflix) for library filtering and similarity.
	Studios      []string `json:"studios,omitempty"`
	StudiosKnown bool     `json:"studios_known,omitempty"`
	// Collection: the film's TMDB series (from its details only; 0 in search results).
	Collection     int    `json:"collection,omitempty"`
	CollectionName string `json:"collection_name,omitempty"`
	Runtime        int      `json:"runtime,omitempty"`
	Certification  string   `json:"certification,omitempty"`
	People         []string `json:"people,omitempty"`
	Aliases        []string `json:"aliases,omitempty"`
	SeriesStatus   string   `json:"series_status,omitempty"`
	TotalSeasons   int      `json:"total_seasons,omitempty"`
	TotalEpisodes  int      `json:"total_episodes,omitempty"`
	None           bool     `json:"none,omitempty"` // looked up, nothing fits (or the user said no poster)
	At             int64  `json:"at"`
}

// ---------------------------------------------------------------- names

var (
	tmdbTag     = regexp.MustCompile(`(?i)[{\[(]?\btmdb(?:id)?[-=_: ]?(\d{2,9})\b[}\])]?`)
	imdbTag     = regexp.MustCompile(`\btt(\d{6,9})\b`)
	yearTag     = regexp.MustCompile(`(?:^|[\s.\-_(\[（【])((?:19|20)\d{2})(?:$|[\s.\-_)\]）】])`)
	brackets    = regexp.MustCompile(`[\[【{][^\]】}]*[\]】}]`)
	parens      = regexp.MustCompile(`[(（][^)）]*[)）]`)
	unclosedTag = regexp.MustCompile(`[\[【{(（][^\]】})）]*$`)
	extension   = regexp.MustCompile(`(?i)\.(mp4|mkv|avi|mov|wmv|flv|ts|m2ts|rmvb|webm|iso|m4v)$`)
	releaseJunk = regexp.MustCompile(`(?i)\b(2160p|1080p|720p|480p|4k|uhd|hdr10?\+?|hdr|dv|dolby ?vision|web-?dl|web-?rip|webrip|blu-?ray|bdrip|remux|x26[45]|h\.?26[45]|hevc|avc|aac|ddp?\d?\.?\d?|atmos|truehd|dts(-hd)?|10bit|ma|hmax|nf|amzn|dsnp|repack|proper|complete|s\d{1,2}(e\d{1,3})?|season ?\d{1,2})\b`)
	// Chinese has no word boundaries: season and series markers go without \b.
	cjkSeason = regexp.MustCompile(`第[0-9一二三四五六七八九十百]{1,3}[季部集辑期]|[一二三四五六七八九十]部曲|系列|全[0-9一二三四五六七八九十]+[季部集]`)
	cjkJunk   = regexp.MustCompile(`(国粤语|国语|粤语|中字|中英字幕|简繁|双语|原盘|全集|合集|特效字幕|蓝光|高清|超清|完结|更新至.*|全\d+集|\d+\s*-\s*\d+\s*[集部])`)
	spaces    = regexp.MustCompile(`\s+`)
	// Disc names in boxes of films: "生化危机4 3D", "新哥斯拉20164K" (a year and 4K run together).
	discFormat = regexp.MustCompile(`(?i)[\s._-]*(?:3d|imax)$`)
	glued4K    = regexp.MustCompile(`(?i)((?:19|20)\d{2})4k$`)
	gluedYear  = regexp.MustCompile(`(\p{Han})((?:19|20)\d{2})$`)
	// "哈利·波特与死亡圣器(上)", "暮光之城4上": two films on TMDB, not two parts of one.
	parenYear = regexp.MustCompile(`[(（]((?:19|20)\d{2})[)）]`)
	// orderPrefix: "01_", "02、" before the parts of a box (a number with a space stays: "1917 xxx").
	orderPrefix = regexp.MustCompile(`^\d{1,2}[_、]\s*`)
	halfTag     = regexp.MustCompile(`(?:[(（]([上下])[)）]|\d([上下]))$`)
	// A folder of several films ("[周星驰] [原盘电影集 国粤语]") names no one film.
	collection = regexp.MustCompile(`电影集|作品集|合集|全集|系列|collection`)
)

// cleanerRev changes whenever CleanName or matching gets better: names that
// found nothing under an older revision are looked up again, and matches found
// by older rules are checked again when a folder is planned (never a choice made by hand).
const cleanerRev = 12

// CleanName reads a file or folder name for what a film database can search.
func CleanName(name string) (query string, year int, tmdbID int, imdbID string) {
	name = extension.ReplaceAllString(strings.TrimSpace(name), "")
	name = discFormat.ReplaceAllString(name, "")
	name = glued4K.ReplaceAllString(name, "$1")
	name = gluedYear.ReplaceAllString(name, "$1 $2")
	half := ""
	if m := halfTag.FindStringSubmatchIndex(name); m != nil && m[0] > 0 {
		if m[2] >= 0 { // "(上)"
			half, name = name[m[2]:m[3]], strings.TrimSpace(name[:m[0]])
		} else { // "4上": the number stays
			half, name = name[m[4]:m[5]], name[:m[4]]
		}
	}
	defer func() {
		if query != "" && half != "" {
			query += " " + half
		}
	}()
	if m := tmdbTag.FindStringSubmatch(name); m != nil {
		tmdbID, _ = strconv.Atoi(m[1])
		name = strings.Replace(name, m[0], " ", 1)
	}
	if m := imdbTag.FindStringSubmatch(name); m != nil {
		imdbID = "tt" + m[1]
	}
	// "01_刃牙 死囚篇": the number a box puts before each part is no title.
	name = orderPrefix.ReplaceAllString(name, "")
	if m := parenYear.FindStringSubmatchIndex(name); m != nil {
		year, _ = strconv.Atoi(name[m[2]:m[3]]) // "2012 (2009)": the year in brackets is the year
		// "Spider-Man： No Way Home (2021) - 2160p UHD …": what follows is release detail.
		name = name[:m[1]]
	} else if m := yearTag.FindStringSubmatch(name); m != nil {
		year, _ = strconv.Atoi(m[1])
	}
	cut := brackets.ReplaceAllString(name, " ")
	cut = parens.ReplaceAllString(cut, " ")
	cut = unclosedTag.ReplaceAllString(cut, " ")
	if strings.Count(cut, ".") >= 2 && !strings.Contains(cut, " ") {
		cut = strings.ReplaceAll(cut, ".", " ") // Release.Name.2025.2160p
	}
	cut = strings.NewReplacer("_", " ", "·", " ", "：", " ", ":", " ").Replace(cut)
	// A scene-style name stops at its year: what follows is release detail.
	if year > 0 {
		if i := strings.Index(cut, strconv.Itoa(year)); i > 0 {
			cut = cut[:i]
		}
	}
	numeric := ""
	if year > 0 && parenYear.MatchString(name) {
		numeric = strings.TrimSpace(cut) // "2012", "1917": a title of digits, kept when a year in brackets says so
	}
	cut = releaseJunk.ReplaceAllString(cut, " ")
	cut = cjkSeason.ReplaceAllString(cut, " ")
	cut = cjkJunk.ReplaceAllString(cut, " ")
	cut = strings.Trim(spaces.ReplaceAllString(cut, " "), " .-_")
	// A name made only of tags ("[大话西游][1-2集][1994-1995][国粤双语]") keeps
	// its title in the first tag that still says something once cleaned.
	if !hasLetter(cut) && !collection.MatchString(name) {
		cut = ""
		for _, tag := range brackets.FindAllString(name, -1) {
			inner := strings.Trim(tag, "[]【】{}")
			if year > 0 {
				if i := strings.Index(inner, strconv.Itoa(year)); i > 0 {
					inner = inner[:i]
				}
			}
			inner = releaseJunk.ReplaceAllString(inner, " ")
			inner = cjkSeason.ReplaceAllString(inner, " ")
			inner = cjkJunk.ReplaceAllString(inner, " ")
			inner = strings.Trim(spaces.ReplaceAllString(inner, " "), " .-_")
			if hasLetter(inner) && !strings.Contains(inner, "@") {
				cut = inner
				break
			}
		}
	}
	// Episode files ("01", "E05"), bare numbers, and single-ASCII-char corrupt names ("S", "S********") name nothing.
	if !hasLetter(cut) {
		cut = ""
		if len(numeric) >= 3 && strings.Trim(numeric, "0123456789 ") == "" {
			cut = numeric
		}
	}
	if cut != "" && tmdbID == 0 && imdbID == "" && isSingleASCIIChar(cut) {
		cut = ""
	}
	return cut, year, tmdbID, imdbID
}

func isSingleASCIIChar(s string) bool {
	alnum := 0
	var only rune
	for _, r := range s {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			alnum++
			only = r
			if alnum > 1 {
				return false
			}
		}
	}
	return alnum == 1 && only < 128
}

func hasLetter(s string) bool {
	return strings.IndexFunc(s, func(r rune) bool { return unicode.IsLetter(r) }) >= 0
}

var (
	episodeTag = classifier.SingleEpisodeRe
	adultCode  = classifier.AdultCodeRe
	videoExt   = classifier.VideoExtRe
	auxExt     = regexp.MustCompile(`(?i)\.(nfo|srt|ass|ssa|vtt|sub|idx|sup|jpg|jpeg|png|webp|gif|bmp|svg|txt|url|html|htm|torrent|bdmv|mpls|clpi)$`)
	bdMenuTag  = classifier.BDMenuTagRe
	specialS0  = classifier.SpecialS0Re
)

func cnNumber(s string) int    { return classifier.ParseCNNumber(s) }
func SeasonOf(name string) int { return classifier.ExtractSeason(name) }

// SkipDir reports directory names not worth asking a film database about or
// organizing: adult codes, internal cache folders, extras/bonus/subtitle folders, and
// non-media sidecar names. Unlike Skip, it never skips a directory whose name
// happens to end with .mkv/.mp4 (115 names single-file torrent folders after
// the video filename, e.g. "[SubGroup] Show S02E07 [1080p].mkv/").
func SkipDir(name string) bool {
	trimmed := strings.TrimSpace(name)
	if IsInternalName(trimmed) || classifier.AuxDirExactRe.MatchString(trimmed) || specialS0.MatchString(trimmed) || auxExt.MatchString(trimmed) {
		return true
	}
	return adultCode.MatchString(name) || bdMenuTag.MatchString(name)
}

// Skip reports names not worth asking a film database about: episode files,
// adult codes, internal cache folders, extras/bonus/subtitle folders, and non-media sidecars.
func Skip(name string) bool {
	if SkipDir(name) {
		return true
	}
	return videoExt.MatchString(name) && episodeTag.MatchString(extension.ReplaceAllString(name, ""))
}

func hasExtrasOrInternalDir(dir string) bool {
	return classifier.HasAuxAncestor(dir)
}

// Key is how a name is stored: case and spacing do not make a new entry.
func Key(name string) string {
	return strings.ToLower(spaces.ReplaceAllString(strings.TrimSpace(name), " "))
}

func normalizeTitle(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(s) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// ---------------------------------------------------------------- client

type TMDB struct {
	changes chan struct{}
	dir     string
	token   string
	http    *http.Client
	limiter *rate.Limiter

	mu      sync.Mutex
	baseDir string
	entries map[string]*Poster
	byPath  map[string]*Poster // path-scoped Poster cache keyed by core.InstanceKey
	index   *repository.Index
	cfgOnce sync.Once
	cfgMu   sync.RWMutex
	cfg     PosterConfig
	saveAt  *time.Timer
	queue   chan lookupJob
	queued  map[string]bool
	// Entries without a category, filled in from TMDB's details one at a time.
	enrich   chan [2]string // kind, id
	enriched map[string]bool
}

var (
	tmdbOnce     sync.Once
	tmdbInstance *TMDB
)

// Posters returns the process-wide poster service rooted in the data directory.
func Posters(dataDir string) *TMDB {
	tmdbOnce.Do(func() {
		dir := DataDir(dataDir)
		token := strings.TrimSpace(Env("TMDB_TOKEN"))
		if token == "" {
			if raw, err := os.ReadFile(filepath.Join(dir, "tmdb_token")); err == nil {
				token = strings.TrimSpace(string(raw))
			}
		}
		t := &TMDB{
			dir:      dir,
			baseDir:  dataDir,
			token:    token,
			http:     &http.Client{Timeout: 20 * time.Second},
			limiter:  rate.NewLimiter(4, 4),
			entries:  map[string]*Poster{},
			byPath:   map[string]*Poster{},
			queue:    make(chan lookupJob, 4096),
			queued:   map[string]bool{},
			enrich:   make(chan [2]string, 4096),
			enriched: map[string]bool{},
		}
		openMemos(dir)
		_ = repository.EnsureV1Backup(dir)
		idx, idxExisted := repository.OpenIndex(dir)
		t.index = idx
		if raw, err := os.ReadFile(filepath.Join(dir, "posters.json")); err == nil {
			if json.Unmarshal(raw, &t.entries) != nil || t.entries == nil {
				t.entries = map[string]*Poster{}
			}
			// "Nothing found" entries from before folders were recorded can never
			// be pruned when their folder goes away: forget them, they come back
			// (with their folder) the next time they are seen.
			pruned := false
			for key, entry := range t.entries {
				if entry == nil || !entry.Manual && (entry.Dir == "" || entry.None && (Skip(entry.Name) || hasExtrasOrInternalDir(entry.Dir))) {
					delete(t.entries, key)
					pruned = true
				} else if !entry.None && !entry.Manual && entry.ID > 0 {
					if q, _, tid, iid := CleanName(entry.Name); q == "" && tid == 0 && iid == "" && !collection.MatchString(entry.Name) {
						delete(t.entries, key)
						pruned = true
					}
				}
			}
			if !idxExisted && len(t.entries) > 0 {
				v1 := make(map[string]repository.V1Entry, len(t.entries))
				for k, e := range t.entries {
					v1[k] = repository.V1Entry{
						Kind: e.Kind, ID: e.ID, Title: e.Title, Original: e.Original, Year: e.Year,
						Poster: e.Poster, Backdrop: e.Backdrop, Overview: e.Overview, Rating: e.Rating,
						Rev: e.Rev, Cat: e.Cat, Genres: e.Genres, GenresKnown: e.GenresKnown,
						Region: e.Region, RegionKnown: e.RegionKnown, Studios: e.Studios, StudiosKnown: e.StudiosKnown,
						Collection: e.Collection, CollectionName: e.CollectionName,
						Runtime: e.Runtime, Certification: e.Certification, People: e.People, Aliases: e.Aliases,
						SeriesStatus: e.SeriesStatus, TotalSeasons: e.TotalSeasons, TotalEpisodes: e.TotalEpisodes,
						Season: e.Season,
						Name: e.Name, Dir: e.Dir, Manual: e.Manual, None: e.None, At: e.At,
					}
				}
				if repository.MigrateV1Entries(idx, v1) > 0 {
					idx.Save()
				}
			}
			if pruned {
				defer t.save()
			}
		}
		t.hydratePathIndex()
		go t.work()
		go t.enrichWork()
		if needsStartupReconcile(filepath.Join(dir, "reconcile_report.json")) {
			_, _ = t.Reconcile(false)
		}
		if t.Enabled() {
			go func() {
				time.Sleep(1 * time.Second)
				_ = t.Library()
			}()
			go func() {
				time.Sleep(15 * time.Second)
				_, _, _ = t.News()
			}()
		}
		tmdbInstance = t
	})
	return tmdbInstance
}

func (t *TMDB) Enabled() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.token != ""
}

func (t *TMDB) get(ctx context.Context, path string, query url.Values, out any) error {
	return t.getIn(ctx, t.Config().Language, path, query, out)
}

func (t *TMDB) getIn(ctx context.Context, language, path string, query url.Values, out any) error {
	if err := t.limiter.Wait(ctx); err != nil {
		return err
	}
	if query == nil {
		query = url.Values{}
	}
	query.Set("language", language)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://api.themoviedb.org/3/"+path+"?"+query.Encode(), nil)
	if err != nil {
		return err
	}
	t.mu.Lock()
	token := t.token
	t.mu.Unlock()
	// A v4 read token goes in the header; a v3 API key (32 hex) in the query.
	if len(token) == 32 && !strings.Contains(token, ".") {
		q := req.URL.Query()
		q.Set("api_key", token)
		req.URL.RawQuery = q.Encode()
	} else {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	req.Header.Set("Accept", "application/json")
	Inc("tmdb_api")
	resp, err := t.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return errNotFound
	}
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("tmdb: HTTP %d", resp.StatusCode)
	}
	return json.NewDecoder(resp.Body).Decode(out)
}

var errNotFound = errors.New("not found")

type tmdbItem struct {
	MediaType           string   `json:"media_type"`
	ID                  int      `json:"id"`
	Title               string   `json:"title"`
	Name                string   `json:"name"`
	OriginalTitle       string   `json:"original_title"`
	OriginalName        string   `json:"original_name"`
	ReleaseDate         string   `json:"release_date"`
	FirstAirDate        string   `json:"first_air_date"`
	PosterPath          string   `json:"poster_path"`
	BackdropPath        string   `json:"backdrop_path"`
	Overview            string   `json:"overview"`
	VoteAverage         float64  `json:"vote_average"`
	VoteCount           int      `json:"vote_count"`
	Popularity          float64  `json:"popularity"`
	OriginalLanguage    string   `json:"original_language"`
	OriginCountry       []string `json:"origin_country"`
	ProductionCountries []struct {
		ISO string `json:"iso_3166_1"`
	} `json:"production_countries"`
	ProductionCompanies []RawStudio `json:"production_companies"`
	Networks            []RawStudio `json:"networks"`
	GenreIDs            []int       `json:"genre_ids"` // in search results
	Genres              []struct {
		ID int `json:"id"`
	} `json:"genres"` // in details
	// The film's series (复仇者联盟（系列）), in a film's details.
	BelongsToCollection *struct {
		ID   int    `json:"id"`
		Name string `json:"name"`
	} `json:"belongs_to_collection"`
	Status           string `json:"status"`
	Type             string `json:"type"`
	NumberOfSeasons  int    `json:"number_of_seasons"`
	NumberOfEpisodes int    `json:"number_of_episodes"`
}

// NormalizeSeriesStatus maps TMDB TV status and type into "ended", "returning", or "miniseries".
func NormalizeSeriesStatus(status, tvType string) string {
	if strings.EqualFold(strings.TrimSpace(tvType), "Miniseries") {
		return "miniseries"
	}
	switch strings.ToLower(strings.TrimSpace(status)) {
	case "ended", "canceled":
		return "ended"
	case "returning series", "in production", "planned", "pilot":
		return "returning"
	default:
		return ""
	}
}

// TMDB genre ids that decide a category.
const (
	genreAnimation   = 16
	genreDocumentary = 99
	genreNews        = 10763
	genreReality     = 10764
	genreTalk        = 10767
)

// CategoryOf names what a film or series is for browsing (see Poster.Cat).
func CategoryOf(kind string, genres []int) string {
	has := map[int]bool{}
	for _, g := range genres {
		has[g] = true
	}
	switch {
	case has[genreAnimation]:
		return "anime"
	case kind == "tv" && (has[genreReality] || has[genreTalk] || has[genreNews]):
		return "variety"
	case has[genreDocumentary]:
		return "documentary"
	case kind == "tv":
		return "tv"
	}
	return "movie"
}

var genreSpecs = []struct {
	label string
	ids   []int
}{
	{"科幻", []int{878, 10765}},
	{"恐怖", []int{27}},
	{"惊悚", []int{53}},
	{"悬疑", []int{9648}},
	{"动作", []int{28, 10759}},
	{"犯罪", []int{80}},
	{"奇幻", []int{14, 10765}},
	{"冒险", []int{12, 10759}},
	{"喜剧", []int{35}},
	{"爱情", []int{10749}},
	{"剧情", []int{18}},
	{"战争", []int{10752, 10768}},
	{"历史", []int{36}},
	{"家庭", []int{10751, 10762}},
	{"音乐", []int{10402}},
	{"西部", []int{37}},
}

// GenresOf maps TMDB movie and TV genre IDs to deduplicated Chinese genre tags
// in curated browsing order.
func GenresOf(genres []int) []string {
	if len(genres) == 0 {
		return nil
	}
	has := make(map[int]bool, len(genres))
	for _, g := range genres {
		has[g] = true
	}
	var out []string
	for _, spec := range genreSpecs {
		for _, id := range spec.ids {
			if has[id] {
				out = append(out, spec.label)
				break
			}
		}
	}
	return out
}

// RegionOf classifies a TMDB title into "华语", "欧美", "日韩", or "其他"
// using its original language and origin/production country codes.
func RegionOf(lang string, countries []string) string {
	l := strings.ToLower(strings.TrimSpace(lang))
	cset := make(map[string]bool, len(countries))
	for _, c := range countries {
		if code := strings.ToUpper(strings.TrimSpace(c)); code != "" {
			cset[code] = true
		}
	}
	if l == "zh" || l == "cn" || l == "yue" || l == "bo" || l == "za" || cset["CN"] || cset["HK"] || cset["TW"] || cset["MO"] {
		return "华语"
	}
	if cset["SG"] && (l == "" || l == "zh" || l == "cn") {
		return "华语"
	}
	if l == "ja" || l == "ko" || cset["JP"] || cset["KR"] {
		return "日韩"
	}
	switch l {
	case "en", "fr", "de", "es", "it", "ru", "pt", "sv", "da", "nl", "no", "pl":
		return "欧美"
	}
	for _, code := range []string{"US", "GB", "FR", "DE", "CA", "AU", "ES", "IT", "SE", "DK", "NO", "NL", "BE", "IE", "NZ", "RU", "PL", "CH", "AT"} {
		if cset[code] {
			return "欧美"
		}
	}
	if l == "" && len(cset) == 0 {
		return ""
	}
	return "其他"
}

func (i tmdbItem) poster(kind string) *Poster {
	if kind == "" {
		kind = i.MediaType
	}
	title, original, date := i.Title, i.OriginalTitle, i.ReleaseDate
	if kind == "tv" {
		title, original, date = i.Name, i.OriginalName, i.FirstAirDate
	}
	year := 0
	if len(date) >= 4 {
		year, _ = strconv.Atoi(date[:4])
	}
	if original == title {
		original = ""
	}
	genres := i.GenreIDs
	for _, g := range i.Genres {
		genres = append(genres, g.ID)
	}
	countries := append([]string(nil), i.OriginCountry...)
	for _, pc := range i.ProductionCountries {
		if pc.ISO != "" {
			countries = append(countries, pc.ISO)
		}
	}
	region := RegionOf(i.OriginalLanguage, countries)
	studios := PosterStudioLabels(ExtractStudios(kind, i.ProductionCompanies, i.Networks))
	p := &Poster{Kind: kind, ID: i.ID, Title: title, Original: original, Year: year, Poster: i.PosterPath,
		Backdrop: i.BackdropPath, Overview: i.Overview, Rating: i.VoteAverage, Cat: CategoryOf(kind, genres),
		Genres: GenresOf(genres), GenresKnown: true, Region: region, RegionKnown: region != "",
		Studios: studios, StudiosKnown: len(studios) > 0, At: time.Now().Unix(), Rev: cleanerRev}
	if i.BelongsToCollection != nil && i.BelongsToCollection.ID > 0 {
		p.Collection, p.CollectionName = i.BelongsToCollection.ID, i.BelongsToCollection.Name
	}
	if kind == "tv" {
		p.SeriesStatus = NormalizeSeriesStatus(i.Status, i.Type)
		p.TotalSeasons = i.NumberOfSeasons
		p.TotalEpisodes = i.NumberOfEpisodes
	}
	return p
}

type searchResult struct {
	Results []tmdbItem `json:"results"`
}

// Search asks TMDB for films and series matching a query, best first.
func (t *TMDB) Search(ctx context.Context, query string, year int) ([]*Poster, error) {
	if !t.Enabled() {
		return nil, errors.New("TMDB is not configured")
	}
	var items []tmdbItem
	if year > 0 {
		for _, kind := range []string{"tv", "movie"} {
			var r searchResult
			q := url.Values{"query": {query}, "include_adult": {"false"}}
			if kind == "tv" {
				q.Set("first_air_date_year", strconv.Itoa(year))
			} else {
				q.Set("year", strconv.Itoa(year))
			}
			if err := t.get(ctx, "search/"+kind, q, &r); err != nil {
				return nil, err
			}
			for _, item := range r.Results {
				item.MediaType = kind
				items = append(items, item)
			}
		}
	}
	if len(items) == 0 {
		var r searchResult
		if err := t.get(ctx, "search/multi", url.Values{"query": {query}, "include_adult": {"false"}}, &r); err != nil {
			return nil, err
		}
		items = r.Results
	}
	want := normalizeTitle(query)
	type scored struct {
		p     *Poster
		score float64
	}
	var ranked []scored
	for _, item := range items {
		if item.MediaType != "movie" && item.MediaType != "tv" {
			continue
		}
		p := item.poster("")
		// Among titles that agree as well, the film people know ("生化危机4" is
		// 战神再生, not the animated 孵化); capped, so it never beats a name or a year.
		score := math.Min(float64(item.VoteCount), 5000) / 250
		if runsOn(query, p.Title) {
			score -= 60
		}
		for _, title := range []string{p.Title, p.Original, item.Title, item.Name} {
			got := normalizeTitle(title)
			switch {
			case got == "" || want == "":
			case got == want:
				score += 100
			case strings.Contains(got, want) || strings.Contains(want, got):
				score += 40
			}
		}
		if year > 0 && p.Year == year {
			score += 30
		} else if year > 0 && p.Year > 0 && p.Year-year >= -1 && p.Year-year <= 1 {
			score += 20 // "[1994-1995]" names the first year of a pair
		} else if year > 0 && p.Year > 0 && (p.Year-year > 3 || year-p.Year > 3) {
			score -= 25 // a sequel or remake decades apart
		}
		if p.Poster == "" {
			score -= 50
		}
		ranked = append(ranked, scored{p, score})
	}
	sort.SliceStable(ranked, func(i, j int) bool { return ranked[i].score > ranked[j].score })
	out := make([]*Poster, 0, len(ranked))
	for _, r := range ranked {
		out = append(out, r.p)
	}
	return out, nil
}

// FilmCollection reads a film's TMDB series (cached): its id and name, or 0
// when the film stands alone.
func (t *TMDB) FilmCollection(ctx context.Context, id int) (int, string) {
	p, err := t.cachedDetails(ctx, "movie", id)
	if err != nil || p == nil || p.None {
		return 0, ""
	}
	return p.Collection, p.CollectionName
}

// CachedFilmCollection returns the film's TMDB collection from the in-memory details
// cache without triggering any network request.
func (t *TMDB) CachedFilmCollection(id int) (int, string) {
	if id <= 0 {
		return 0, ""
	}
	key := "movie/" + strconv.Itoa(id) + "/" + t.Config().Language
	p, _, ok := detailsMemo.get(key)
	if !ok || p == nil || p.None {
		return 0, ""
	}
	return p.Collection, p.CollectionName
}

// DiscoverShelf holds high-rated, multi-genre movies, TV shows, and variety shows
// for the empty-state discovery shelf in ResourceFinder.
type DiscoverShelf struct {
	Movies  []*Poster `json:"movies"`
	TV      []*Poster `json:"tv"`
	Variety []*Poster `json:"variety"`
}

type discoverPool struct {
	movieBuckets   [][]*Poster
	tvBuckets      [][]*Poster
	varietyBuckets [][]*Poster
	at             time.Time
	lastExpandAt   time.Time
}

var (
	discoverMu    sync.Mutex
	discoverCache discoverPool
)

// sampleDiverseBuckets picks up to n distinct posters by shuffling bucket order
// and items within each bucket, round-robining across genres while strictly
// excluding items already in the user's library (`owned`) and preferring items
// not in `exclude` (previously shown to the user). Returns the picked items and
// how many of them were strictly unseen (not in `exclude`).
func sampleDiverseBuckets(buckets [][]*Poster, owned, exclude map[int]bool, n int) ([]*Poster, int) {
	if len(buckets) == 0 || n <= 0 {
		return nil, 0
	}
	bOrder := rand.Perm(len(buckets))
	shuffled := make([][]*Poster, 0, len(buckets))
	for _, bi := range bOrder {
		src := buckets[bi]
		if len(src) == 0 {
			continue
		}
		cp := make([]*Poster, len(src))
		copy(cp, src)
		rand.Shuffle(len(cp), func(i, j int) { cp[i], cp[j] = cp[j], cp[i] })
		shuffled = append(shuffled, cp)
	}
	out := make([]*Poster, 0, n)
	seen := map[int]bool{}

	runPass := func(skipExcluded bool) {
		cursors := make([]int, len(shuffled))
		for len(out) < n {
			progressed := false
			for i, bucket := range shuffled {
				for cursors[i] < len(bucket) {
					p := bucket[cursors[i]]
					cursors[i]++
					if p == nil || p.ID <= 0 || seen[p.ID] || owned[p.ID] {
						continue
					}
					if skipExcluded && exclude[p.ID] {
						continue
					}
					seen[p.ID] = true
					out = append(out, p)
					progressed = true
					break
				}
				if len(out) >= n {
					break
				}
			}
			if !progressed {
				break
			}
		}
	}

	// Pass 1: strictly unseen items.
	runPass(true)
	freshCount := len(out)
	// Pass 2: top up from previously-seen pool items only if unseen candidates ran out.
	if len(out) < n && len(exclude) > 0 {
		runPass(false)
	}
	return out, freshCount
}

func mergeBucketUnique(existing, added []*Poster, limit int) []*Poster {
	seen := make(map[int]bool, len(existing)+len(added))
	out := make([]*Poster, 0, len(existing)+len(added))
	// Put freshly fetched items first so newer random pages surface immediately.
	for _, p := range added {
		if p == nil || p.ID <= 0 || seen[p.ID] {
			continue
		}
		seen[p.ID] = true
		out = append(out, p)
	}
	for _, p := range existing {
		if p == nil || p.ID <= 0 || seen[p.ID] {
			continue
		}
		seen[p.ID] = true
		out = append(out, p)
		if limit > 0 && len(out) >= limit {
			break
		}
	}
	return out
}

// Discover returns a fresh, multi-genre sample of movies, TV shows, and variety shows.
func (t *TMDB) Discover(ctx context.Context) (DiscoverShelf, error) {
	return t.DiscoverWithExclude(ctx, nil, nil, false)
}

// DiscoverWithExclude returns a diverse batch of movies, TV shows, and variety shows,
// strictly avoiding library items and previously shown IDs. When the cached pool
// runs low on unseen candidates (or forceRefresh is requested past a short cooldown),
// new random TMDB pages are fetched and merged into the pool automatically.
func (t *TMDB) DiscoverWithExclude(ctx context.Context, excludeMovies, excludeTV map[int]bool, forceRefresh bool) (DiscoverShelf, error) {
	if !t.Enabled() {
		return DiscoverShelf{}, errors.New("TMDB is not configured")
	}

	ownedMovies := map[int]bool{}
	ownedTV := map[int]bool{}
	for _, entry := range t.Library() {
		if entry.Kind == "movie" {
			ownedMovies[entry.ID] = true
		} else if entry.Kind == "tv" {
			ownedTV[entry.ID] = true
		}
	}

	discoverMu.Lock()
	pool := discoverCache
	poolValid := time.Since(pool.at) < 6*time.Hour && (len(pool.movieBuckets) > 0 || len(pool.tvBuckets) > 0)
	canExpand := time.Since(pool.lastExpandAt) >= 8*time.Second
	discoverMu.Unlock()

	needFetch := !poolValid
	if poolValid && canExpand {
		if forceRefresh {
			needFetch = true
		} else {
			_, fm := sampleDiverseBuckets(pool.movieBuckets, ownedMovies, excludeMovies, 12)
			_, ft := sampleDiverseBuckets(pool.tvBuckets, ownedTV, excludeTV, 12)
			_, fv := sampleDiverseBuckets(pool.varietyBuckets, ownedTV, excludeTV, 12)
			if fm < 12 || ft < 10 || fv < 8 {
				needFetch = true
			}
		}
	}

	if needFetch {
		fetch := func(endpoint, kind string, params url.Values) []*Poster {
			var r searchResult
			if err := t.get(ctx, endpoint, params, &r); err != nil {
				return nil
			}
			out := make([]*Poster, 0, len(r.Results))
			seen := map[int]bool{}
			for _, item := range r.Results {
				if item.ID <= 0 || seen[item.ID] || item.PosterPath == "" {
					continue
				}
				item.MediaType = kind
				p := item.poster("")
				if p.Title == "" {
					continue
				}
				seen[item.ID] = true
				out = append(out, p)
			}
			return out
		}

		// 8 diverse movie buckets mixing trending, popular, modern high-rated genres, and deep top-rated pages.
		movieSpecs := []struct {
			ep     string
			params url.Values
		}{
			{"trending/movie/week", url.Values{"page": {strconv.Itoa(1 + rand.IntN(3))}}},
			{"movie/popular", url.Values{"page": {strconv.Itoa(1 + rand.IntN(8))}}},
			{"discover/movie", url.Values{"include_adult": {"false"}, "with_genres": {"878|9648|53"}, "primary_release_date.gte": {"2000-01-01"}, "vote_average.gte": {"7.2"}, "vote_count.gte": {"600"}, "sort_by": {"popularity.desc"}, "page": {strconv.Itoa(1 + rand.IntN(8))}}},
			{"discover/movie", url.Values{"include_adult": {"false"}, "with_genres": {"18|80"}, "primary_release_date.gte": {"1995-01-01"}, "vote_average.gte": {"7.4"}, "vote_count.gte": {"700"}, "sort_by": {"popularity.desc"}, "page": {strconv.Itoa(1 + rand.IntN(8))}}},
			{"discover/movie", url.Values{"include_adult": {"false"}, "with_genres": {"16|14|12"}, "primary_release_date.gte": {"1995-01-01"}, "vote_average.gte": {"7.3"}, "vote_count.gte": {"500"}, "sort_by": {"popularity.desc"}, "page": {strconv.Itoa(1 + rand.IntN(8))}}},
			{"discover/movie", url.Values{"include_adult": {"false"}, "with_genres": {"35|10749"}, "primary_release_date.gte": {"2000-01-01"}, "vote_average.gte": {"7.1"}, "vote_count.gte": {"450"}, "sort_by": {"popularity.desc"}, "page": {strconv.Itoa(1 + rand.IntN(8))}}},
			{"discover/movie", url.Values{"include_adult": {"false"}, "with_genres": {"28|10752"}, "primary_release_date.gte": {"2000-01-01"}, "vote_average.gte": {"7.1"}, "vote_count.gte": {"600"}, "sort_by": {"popularity.desc"}, "page": {strconv.Itoa(1 + rand.IntN(8))}}},
			{"movie/top_rated", url.Values{"page": {strconv.Itoa(2 + rand.IntN(12))}}},
		}
		tvSpecs := []struct {
			ep     string
			params url.Values
		}{
			{"trending/tv/week", url.Values{"page": {strconv.Itoa(1 + rand.IntN(3))}}},
			{"discover/tv", url.Values{"include_adult": {"false"}, "with_genres": {"18|9648|10765|80"}, "vote_average.gte": {"7.5"}, "vote_count.gte": {"150"}, "sort_by": {"popularity.desc"}, "page": {strconv.Itoa(1 + rand.IntN(8))}}},
			{"discover/tv", url.Values{"include_adult": {"false"}, "with_genres": {"16"}, "vote_average.gte": {"7.6"}, "vote_count.gte": {"150"}, "sort_by": {"popularity.desc"}, "page": {strconv.Itoa(1 + rand.IntN(6))}}},
			{"tv/top_rated", url.Values{"page": {strconv.Itoa(1 + rand.IntN(10))}}},
		}
		varietySpecs := []struct {
			ep     string
			params url.Values
		}{
			{"discover/tv", url.Values{"include_adult": {"false"}, "with_genres": {"10764|10767"}, "sort_by": {"popularity.desc"}, "page": {strconv.Itoa(1 + rand.IntN(5))}}},
			{"discover/tv", url.Values{"include_adult": {"false"}, "with_genres": {"10764|10767"}, "with_original_language": {"zh|ko|ja"}, "sort_by": {"popularity.desc"}, "page": {strconv.Itoa(1 + rand.IntN(5))}}},
			{"discover/tv", url.Values{"include_adult": {"false"}, "with_genres": {"10764|10767"}, "vote_average.gte": {"6.8"}, "vote_count.gte": {"15"}, "sort_by": {"vote_count.desc"}, "page": {strconv.Itoa(1 + rand.IntN(4))}}},
		}

		fetchedMovies := make([][]*Poster, len(movieSpecs))
		fetchedTV := make([][]*Poster, len(tvSpecs))
		fetchedVariety := make([][]*Poster, len(varietySpecs))

		var wg sync.WaitGroup
		for i, sp := range movieSpecs {
			wg.Add(1)
			go func(idx int, ep string, prm url.Values) {
				defer wg.Done()
				fetchedMovies[idx] = fetch(ep, "movie", prm)
			}(i, sp.ep, sp.params)
		}
		for i, sp := range tvSpecs {
			wg.Add(1)
			go func(idx int, ep string, prm url.Values) {
				defer wg.Done()
				fetchedTV[idx] = fetch(ep, "tv", prm)
			}(i, sp.ep, sp.params)
		}
		for i, sp := range varietySpecs {
			wg.Add(1)
			go func(idx int, ep string, prm url.Values) {
				defer wg.Done()
				fetchedVariety[idx] = fetch(ep, "tv", prm)
			}(i, sp.ep, sp.params)
		}
		wg.Wait()

		hasAny := false
		for _, b := range fetchedMovies {
			if len(b) > 0 {
				hasAny = true
				break
			}
		}
		if hasAny {
			now := time.Now()
			discoverMu.Lock()
			if !poolValid || len(discoverCache.movieBuckets) != len(movieSpecs) {
				discoverCache = discoverPool{
					movieBuckets:   fetchedMovies,
					tvBuckets:      fetchedTV,
					varietyBuckets: fetchedVariety,
					at:             now,
					lastExpandAt:   now,
				}
			} else {
				for i := range fetchedMovies {
					discoverCache.movieBuckets[i] = mergeBucketUnique(discoverCache.movieBuckets[i], fetchedMovies[i], 80)
				}
				for i := range fetchedTV {
					if i < len(discoverCache.tvBuckets) {
						discoverCache.tvBuckets[i] = mergeBucketUnique(discoverCache.tvBuckets[i], fetchedTV[i], 80)
					}
				}
				if len(discoverCache.varietyBuckets) != len(varietySpecs) {
					discoverCache.varietyBuckets = fetchedVariety
				} else {
					for i := range fetchedVariety {
						discoverCache.varietyBuckets[i] = mergeBucketUnique(discoverCache.varietyBuckets[i], fetchedVariety[i], 60)
					}
				}
				discoverCache.lastExpandAt = now
			}
			pool = discoverCache
			discoverMu.Unlock()
		}
	}

	movies, _ := sampleDiverseBuckets(pool.movieBuckets, ownedMovies, excludeMovies, 12)
	tv, _ := sampleDiverseBuckets(pool.tvBuckets, ownedTV, excludeTV, 12)
	variety, _ := sampleDiverseBuckets(pool.varietyBuckets, ownedTV, excludeTV, 12)
	return DiscoverShelf{
		Movies:  movies,
		TV:      tv,
		Variety: variety,
	}, nil
}

// Details reads one film or series by its TMDB id.
func (t *TMDB) Details(ctx context.Context, kind string, id int) (*Poster, error) {
	var item tmdbItem
	if err := t.get(ctx, kind+"/"+strconv.Itoa(id), nil, &item); err != nil {
		return nil, err
	}
	p := item.poster(kind)
	p.RegionKnown = true
	p.StudiosKnown = true
	return p, nil
}

// lookup finds the best poster for a name (its season's, for a season), or a "none" entry.
func (t *TMDB) lookup(ctx context.Context, name string) (*Poster, error) {
	p, err := t.lookupBase(ctx, name)
	if err != nil || p.None || p.Kind != "tv" {
		return p, err
	}
	if season := SeasonOf(name); season > 0 {
		t.ApplySeason(ctx, p, season)
	}
	return p, nil
}

type tmdbSeason struct {
	SeasonNumber int    `json:"season_number"`
	Name         string `json:"name"`
	PosterPath   string `json:"poster_path"`
	AirDate      string `json:"air_date"`
	Overview     string `json:"overview"`
	EpisodeCount int    `json:"episode_count"`
}

// ApplySeason turns a series' poster into one season's, when TMDB has it.
func (t *TMDB) ApplySeason(ctx context.Context, p *Poster, season int) {
	var s tmdbSeason
	if err := t.get(ctx, "tv/"+strconv.Itoa(p.ID)+"/season/"+strconv.Itoa(season), nil, &s); err != nil {
		return
	}
	p.Season = season
	if s.PosterPath != "" {
		p.Poster = s.PosterPath
	}
	if s.Name != "" && !strings.Contains(p.Title, s.Name) {
		p.Title = p.Title + " " + s.Name
	}
	if len(s.AirDate) >= 4 {
		p.Year, _ = strconv.Atoi(s.AirDate[:4])
	}
	if s.Overview != "" {
		p.Overview = s.Overview
	}
}

// SeasonInfo is one season of a series, for choosing by hand.
type SeasonInfo struct {
	Season   int    `json:"season"`
	Name     string `json:"name"`
	Poster   string `json:"poster,omitempty"`
	Year     int    `json:"year,omitempty"`
	Episodes int    `json:"episodes"`
	Air      string `json:"air,omitempty"` // first air date, "2026-03-01"
}

// Seasons lists a series' seasons.
func (t *TMDB) Seasons(ctx context.Context, id int) ([]SeasonInfo, error) {
	var show struct {
		Seasons []tmdbSeason `json:"seasons"`
	}
	if err := t.get(ctx, "tv/"+strconv.Itoa(id), nil, &show); err != nil {
		return nil, err
	}
	out := []SeasonInfo{}
	for _, s := range show.Seasons {
		year := 0
		if len(s.AirDate) >= 4 {
			year, _ = strconv.Atoi(s.AirDate[:4])
		}
		out = append(out, SeasonInfo{Season: s.SeasonNumber, Name: s.Name, Poster: s.PosterPath, Year: year, Episodes: s.EpisodeCount, Air: s.AirDate})
	}
	// Regular seasons in order; specials (season 0) last.
	sort.SliceStable(out, func(i, j int) bool {
		if (out[i].Season == 0) != (out[j].Season == 0) {
			return out[j].Season == 0
		}
		return out[i].Season < out[j].Season
	})
	// Seasons TMDB keeps only in an episode group ("Seasons") count as the series' own.
	if o := t.order(ctx, id, out); o.Applies {
		return o.Seasons, nil
	}
	return out, nil
}

func (t *TMDB) lookupBase(ctx context.Context, name string) (*Poster, error) {
	wantTV := SeasonOf(name) > 0
	// "终结者2018" is a title (终结者4 in mainland China), not 终结者 of 2018:
	// the whole name first, and only an exact title of it counts.
	if whole := gluedWhole(name); whole != "" {
		if results, err := t.Search(ctx, whole, 0); err == nil {
			for i, r := range results {
				if i >= 3 {
					break
				}
				if wantTV && r.Kind != "tv" {
					continue
				}
				if r.Poster != "" && (exact(whole, r.Title, r.Original) || !isLatin(whole) && exact(whole, t.otherTitles(ctx, r.Kind, r.ID)...)) {
					return r, nil
				}
			}
		}
	}
	query, year, tmdbID, imdbID := CleanName(name)
	none := &Poster{None: true, Rev: cleanerRev, At: time.Now().Unix()}
	if imdbID != "" {
		var r struct {
			Movies []tmdbItem `json:"movie_results"`
			Shows  []tmdbItem `json:"tv_results"`
		}
		if err := t.get(ctx, "find/"+imdbID, url.Values{"external_source": {"imdb_id"}}, &r); err == nil {
			if !wantTV && len(r.Movies) > 0 {
				return r.Movies[0].poster("movie"), nil
			}
			if len(r.Shows) > 0 {
				return r.Shows[0].poster("tv"), nil
			}
		}
	}
	if tmdbID > 0 {
		var candidates []*Poster
		kinds := []string{"movie", "tv"}
		if wantTV {
			kinds = []string{"tv"}
		}
		for _, kind := range kinds {
			if p, err := t.Details(ctx, kind, tmdbID); err == nil {
				candidates = append(candidates, p)
			} else if !errors.Is(err, errNotFound) {
				return nil, err
			}
		}
		// The same id exists as both a film and a series: the title decides.
		want := normalizeTitle(query)
		for _, p := range candidates {
			if want != "" && (strings.Contains(normalizeTitle(p.Title), want) || strings.Contains(normalizeTitle(p.Original), want)) {
				return p, nil
			}
		}
		if len(candidates) > 0 {
			return candidates[0], nil
		}
	}
	if query == "" {
		return none, nil
	}
	results, err := t.Search(ctx, query, year)
	if err != nil {
		return nil, err
	}
	if wantTV {
		tvOnly := make([]*Poster, 0, len(results))
		for _, r := range results {
			if r != nil && r.Kind == "tv" {
				tvOnly = append(tvOnly, r)
			}
		}
		results = tvOnly
	}
	// "雷神1", "蚁人1": the first film, which TMDB names without the 1.
	firstFilm := func() (*Poster, error) {
		if wantTV {
			return none, nil
		}
		if q := []rune(query); len(q) > 2 && q[len(q)-1] == '1' && unicode.Is(unicode.Han, q[len(q)-2]) {
			base := string(q[:len(q)-1])
			p, err := t.lookupBase(ctx, base+yearSuffix(year))
			if err != nil || p.None || !sequelTitle(base, p.Title) {
				return p, err
			}
		}
		return none, nil
	}
	if len(results) == 0 || results[0].Poster == "" {
		return firstFilm()
	}
	best := results[0]
	// Require some agreement between the name and the title found. A numbered
	// name ("生化危机4") skips titles whose number runs on ("生化危机4D：执行者").
	for i, r := range results {
		if i >= 5 {
			break
		}
		if r.Poster != "" && agrees(query, r.Title, r.Original) && !runsOn(query, r.Title) {
			return r, nil
		}
	}
	if runsOn(query, best.Title) {
		return firstFilm()
	}
	// A Chinese name against a title TMDB has not translated for this language
	// ("蜘蛛侠：英雄无归" finds "Spider-Man: No Way Home"): its Chinese titles
	// from the other regions, and the titles it is also known by.
	if !isLatin(query) && (year == 0 || best.Year == year) {
		for _, title := range t.otherTitles(ctx, best.Kind, best.ID) {
			if agrees(query, title) {
				return best, nil
			}
		}
	}
	// An English release name against Chinese and Japanese titles: compare with
	// the English title of the same entry instead.
	if isLatin(query) {
		var english tmdbItem
		if err := t.getIn(ctx, "en-US", best.Kind+"/"+strconv.Itoa(best.ID), nil, &english); err == nil {
			if agrees(query, english.Title, english.Name) {
				return best, nil
			}
		}
	}
	return firstFilm()
}

// gluedWhole is a name whose end runs a year into the title ("终结者2018"), cleaned but not split.
func gluedWhole(name string) string {
	base := strings.TrimSpace(discFormat.ReplaceAllString(extension.ReplaceAllString(strings.TrimSpace(name), ""), ""))
	if !gluedYear.MatchString(base) || brackets.MatchString(base) || parens.MatchString(base) {
		return ""
	}
	return strings.NewReplacer("_", " ", "·", " ", "：", " ", ":", " ").Replace(base)
}

// exact: a title is the name itself, give or take punctuation.
func exact(name string, titles ...string) bool {
	want := normalizeTitle(name)
	for _, title := range titles {
		if want != "" && normalizeTitle(title) == want {
			return true
		}
	}
	return false
}

// otherTitles are a film's or series' Chinese translations and alternative titles.
func (t *TMDB) otherTitles(ctx context.Context, kind string, id int) []string {
	var out []string
	var tr struct {
		Translations []struct {
			Lang string `json:"iso_639_1"`
			Data struct {
				Title string `json:"title"`
				Name  string `json:"name"`
			} `json:"data"`
		} `json:"translations"`
	}
	if err := t.get(ctx, kind+"/"+strconv.Itoa(id)+"/translations", nil, &tr); err == nil {
		for _, x := range tr.Translations {
			if x.Lang == "zh" {
				out = append(out, x.Data.Title, x.Data.Name)
			}
		}
	}
	var alt struct {
		Titles  []struct{ Title string } `json:"titles"`
		Results []struct{ Title string } `json:"results"` // series
	}
	if err := t.get(ctx, kind+"/"+strconv.Itoa(id)+"/alternative_titles", nil, &alt); err == nil {
		for _, x := range append(alt.Titles, alt.Results...) {
			out = append(out, x.Title)
		}
	}
	return out
}

// sequelTitle: title is a numbered sequel of base ("灵魂战车2：复仇时刻" of 灵魂战车).
func sequelTitle(base, title string) bool {
	b, got := normalizeTitle(base), normalizeTitle(title)
	at := strings.Index(got, b)
	if at < 0 || at+len(b) >= len(got) {
		return false
	}
	next := got[at+len(b)]
	return next >= '2' && next <= '9'
}

// runsOn: query ends with a number that title carries on with letters or
// digits ("生化危机4" in "生化危机4D", "终结者2" in "终结者2018").
func runsOn(query, title string) bool {
	q := []rune(strings.TrimSpace(query))
	if len(q) == 0 || !unicode.IsDigit(q[len(q)-1]) {
		return false
	}
	at := strings.Index(title, string(q))
	if at < 0 {
		return false
	}
	rest := []rune(title[at+len(string(q)):])
	return len(rest) > 0 && rest[0] < unicode.MaxASCII && (unicode.IsLetter(rest[0]) || unicode.IsDigit(rest[0]))
}

func agrees(query string, titles ...string) bool {
	want := normalizeTitle(query)
	if want == "" {
		return false
	}
	// "暮光之城4 上" is "暮光之城4：破晓（上）": the title has the rest and ends in 上.
	if half := []rune(want); len(half) > 1 && (half[len(half)-1] == '上' || half[len(half)-1] == '下') {
		rest, end := string(half[:len(half)-1]), string(half[len(half)-1])
		for _, title := range titles {
			if got := normalizeTitle(title); strings.Contains(got, rest) && strings.HasSuffix(got, end) {
				return true
			}
		}
		return false
	}
	for _, title := range titles {
		got := normalizeTitle(title)
		if got != "" && (strings.Contains(got, want) || strings.Contains(want, got)) {
			return true
		}
	}
	// A title and subtitle worded a little differently ("霍比特人 五军之战" is
	// "霍比特人3：五军之战", "星球大战前传1 幽灵的威胁" is "星球大战1：幽灵的威胁"):
	// every word in it, or its subtitle in it and the same start.
	words := strings.Fields(query)
	if len(words) < 2 {
		return false
	}
	for _, title := range titles {
		got := normalizeTitle(title)
		all, sub := true, false
		for _, w := range words {
			n := strings.TrimRight(normalizeTitle(w), "0123456789") // "魔戒再现1": a disc of it
			if n == "" {
				continue
			}
			if !strings.Contains(got, n) {
				all = false
			} else if len([]rune(n)) >= 4 {
				sub = true
			}
		}
		head := []rune(normalizeTitle(words[0]))
		if all || sub && len(head) >= 2 && strings.HasPrefix(got, string(head[:2])) {
			return true
		}
	}
	return false
}

// yearSuffix gives back a name's year for a second lookup.
func yearSuffix(year int) string {
	if year > 0 {
		return " (" + strconv.Itoa(year) + ")"
	}
	return ""
}

func isLatin(s string) bool {
	for _, r := range s {
		if r > unicode.MaxLatin1 {
			return false
		}
	}
	return true
}

// ---------------------------------------------------------------- store

type lookupJob struct {
	name, rawName, dir string
	solo               bool // the folder's only video: its film is the folder's too
}

// PosterEntryInput carries optional structural metadata for one directory child.
type PosterEntryInput struct {
	Name  string `json:"name"`
	IsDir *bool  `json:"is_dir,omitempty"`
	Size  int64  `json:"size,omitempty"`
}

// LookupOptions controls lookup pruning behavior.
type LookupOptions struct {
	FullListing bool
}

func (t *TMDB) ensureIndexLocked() {
	if t.byPath == nil {
		t.byPath = map[string]*Poster{}
	}
	if t.index == nil {
		dir := t.dir
		if dir == "" {
			dir = os.TempDir()
		}
		t.index, _ = repository.OpenIndex(dir)
	}
}

func needsStartupReconcile(reportPath string) bool {
	raw, err := os.ReadFile(reportPath)
	if err != nil {
		return true
	}
	var hdr struct {
		Version int `json:"version"`
	}
	if json.Unmarshal(raw, &hdr) != nil {
		return true
	}
	return hdr.Version < service.ReconcileVersion
}

// ResolveNodeArtwork delegates cover priority decisions to media/artwork.
func ResolveNodeArtwork(mediaType core.MediaType, role core.NodeRole, c artwork.Candidates) artwork.Decision {
	return artwork.Resolve(mediaType, role, c)
}

// hydratePathIndex runs before workers start. The index owns all scoped
// records after migration. A stale compatibility snapshot cannot revive a
// removed, ignored or reclassified poster on the next restart.
func (t *TMDB) hydratePathIndex() {
	t.byPath = map[string]*Poster{}
	for key, p := range t.entries {
		if p.Dir != "" && t.index.Get(core.SpaceOrdinary, p.Dir, p.Name) == nil && !p.Manual {
			delete(t.entries, key)
		}
	}
	for _, r := range t.index.All() {
		if r.Space != core.SpaceOrdinary || r.Name == "" || r.Dir == "" {
			continue
		}
		if r.Dir == "/" && r.Reason == "manual-sync" {
			if old := t.entries[Key(r.Name)]; old != nil && old.Manual && old.Dir == "" {
				continue
			}
		}
		if r.Ignored || (r.ID <= 0 || !r.Manual) && (r.Role == core.RoleCollectionDir || r.Role == core.RoleCategoryDir || r.Role == core.RoleAuxDir || r.Role == core.RoleAuxFile) {
			t.removePosterLocked(r.Dir, r.Name)
			continue
		}
		if r.ID <= 0 && !r.None {
			continue
		}
		p := posterFromRecord(r)
		t.byPath[r.Key] = p
		if prev := t.entries[Key(r.Name)]; prev != nil && prev.Dir == r.Dir {
			t.entries[Key(r.Name)] = p
		}
	}
}

func (t *TMDB) blockedLocked(dir, name string) bool {
	return t.index != nil && t.index.Blocked(core.SpaceOrdinary, dir, name)
}

// Legacy entries are a compatibility mirror, never a wildcard manual override.
func (t *TMDB) entryAtLocked(dir, name string) *Poster {
	t.ensureIndexLocked()
	if t.blockedLocked(dir, name) {
		return nil
	}
	if p := t.byPath[core.InstanceKey(core.SpaceOrdinary, dir, name)]; p != nil {
		return p
	}
	if e := t.entries[Key(name)]; e != nil && ((e.Dir != "" && core.CleanRealPath(e.Dir) == core.CleanRealPath(dir)) || (e.Dir == "" && !e.Manual && t.baseDir == "")) {
		return e
	}
	return nil
}

func (t *TMDB) removePosterLocked(dir, name string) {
	delete(t.byPath, core.InstanceKey(core.SpaceOrdinary, dir, name))
	if e := t.entries[Key(name)]; e != nil && e.Dir == dir {
		delete(t.entries, Key(name))
	}
}

func (t *TMDB) entryAt(dir, name string) *Poster {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.entryAtLocked(dir, name)
}

func posterFromRecord(rec *repository.InstanceRecord) *Poster {
	return &Poster{
		Kind:           rec.Kind,
		ID:             rec.ID,
		Title:          rec.Title,
		Original:       rec.Original,
		Year:           rec.Year,
		Poster:         rec.Poster,
		Backdrop:       rec.Backdrop,
		Overview:       rec.Overview,
		Rating:         rec.Rating,
		Manual:         rec.Manual,
		Name:           rec.Name,
		Rev:            rec.Rev,
		Dir:            rec.Dir,
		Season:         rec.Season,
		Cat:            rec.Cat,
		Genres:         append([]string(nil), rec.Genres...),
		GenresKnown:    rec.GenresKnown,
		Region:         rec.Region,
		RegionKnown:    rec.RegionKnown,
		Studios:        append([]string(nil), rec.Studios...),
		StudiosKnown:   rec.StudiosKnown,
		Collection:     rec.Collection,
		CollectionName: rec.CollectionName,
		Runtime:        rec.Runtime,
		Certification:  rec.Certification,
		People:         append([]string(nil), rec.People...),
		Aliases:        append([]string(nil), rec.Aliases...),
		SeriesStatus:   rec.SeriesStatus,
		TotalSeasons:   rec.TotalSeasons,
		TotalEpisodes:  rec.TotalEpisodes,
		None:           rec.None,
		At:             rec.At,
	}
}

func (t *TMDB) storeEntryLocked(dir, name string, p *Poster, role core.NodeRole, mType core.MediaType, src core.MatchSource, conf int, reason string) {
	t.ensureIndexLocked()
	cleanDir := core.CleanRealPath(dir)
	if dir == "" {
		cleanDir = ""
	}
	pk := core.InstanceKey(core.SpaceOrdinary, cleanDir, name)
	if cur := t.byPath[pk]; cur != nil && cur.Manual && !p.Manual {
		return
	}
	if !p.Manual && t.blockedLocked(dir, name) {
		return
	}
	if role == "" {
		role = t.recognition(dir, name).Classification.Role
		if p.Manual && p.ID > 0 {
			role = core.RoleWork
		}
		if role == core.RoleWork && p.Season > 0 {
			role = core.RoleSeason
		}
	}
	if mType == "" || mType == core.TypeUnknown {
		mType = core.WorkType(p.Kind, p.Cat, core.TypeUnknown)
	}
	if src == "" {
		if p.Manual {
			src = core.SourceManual
		} else {
			src = core.SourceAuto
		}
	}
	issue := ""
	if p.None && !p.Manual && core.PolicyFor(role, conf).ReportUnmatchedWork {
		issue = "unmatched_work"
	}
	if !t.index.Put(&repository.InstanceRecord{
		Space:          core.SpaceOrdinary,
		Dir:            cleanDir,
		Name:           name,
		Role:           role,
		MediaType:      mType,
		Source:         src,
		Confidence:     conf,
		Kind:           p.Kind,
		ID:             p.ID,
		Season:         p.Season,
		Title:          p.Title,
		Original:       p.Original,
		Year:           p.Year,
		Poster:         p.Poster,
		Backdrop:       p.Backdrop,
		Overview:       p.Overview,
		Rating:         p.Rating,
		Rev:            p.Rev,
		Cat:            p.Cat,
		Genres:         append([]string(nil), p.Genres...),
		GenresKnown:    p.GenresKnown,
		Region:         p.Region,
		RegionKnown:    p.RegionKnown,
		Studios:        append([]string(nil), p.Studios...),
		StudiosKnown:   p.StudiosKnown,
		Collection:     p.Collection,
		CollectionName: p.CollectionName,
		Runtime:        p.Runtime,
		Certification:  p.Certification,
		People:         append([]string(nil), p.People...),
		Aliases:        append([]string(nil), p.Aliases...),
		SeriesStatus:   p.SeriesStatus,
		TotalSeasons:   p.TotalSeasons,
		TotalEpisodes:  p.TotalEpisodes,
		None:           p.None,
		Manual:         p.Manual,
		IssueKind:      issue,
		Reason:         reason,
		At:             p.At,
	}) {
		return
	}
	t.byPath[pk] = p
	key := Key(name)
	if cur := t.entries[key]; cur == nil || !cur.Manual || cur.Dir == cleanDir {
		t.entries[key] = p
	}
}

// Lookup answers for the names in one folder (dir is its real path) from the
// store, and queues unknown names for the background worker. Partial callers
// never prune sibling records; pass LookupOptions{FullListing: true} for full
// directory listings.
var notTitle = regexp.MustCompile(`(?i)\.(jpe?g|png|webp|gif|bmp|srt|ass|ssa|vtt|sub|idx|sup|nfo|url|txt|html?|torrent|xml|json|lrc|log|db)$`)

func (t *TMDB) Lookup(dir string, names []string) (map[string]*Poster, int) {
	entries := make([]PosterEntryInput, len(names))
	for i, n := range names {
		entries[i] = PosterEntryInput{Name: n}
	}
	return t.LookupWithOptions(dir, entries, LookupOptions{FullListing: false})
}

// LookupWithOptions classifies each entry in dir via media/classifier before
// querying or returning poster metadata. Zero storage list calls are made.
func (t *TMDB) LookupWithOptions(dir string, entries []PosterEntryInput, opts LookupOptions) (map[string]*Poster, int) {
	out := make(map[string]*Poster, len(entries))
	pending := 0
	if !t.Config().Enabled || !t.Covers(dir) {
		return out, 0
	}

	// Enrich missing IsDir/Size from passive Names index if available (zero drive request).
	var nameIndexByKey map[string]NameEntry
	if t.baseDir != "" {
		if cached := Names(t.baseDir).Entries(dir); len(cached) > 0 {
			nameIndexByKey = make(map[string]NameEntry, len(cached))
			for _, ce := range cached {
				nameIndexByKey[Key(ce.Name)] = ce
			}
		}
	}

	siblings := make([]core.EntryInput, 0, len(entries))
	for _, e := range entries {
		in := core.EntryInput{Name: e.Name, Size: e.Size}
		if e.IsDir != nil {
			in.IsDir = *e.IsDir
			in.IsDirKnown = true
		} else if ce, ok := nameIndexByKey[Key(e.Name)]; ok {
			in.IsDir = ce.Dir
			in.IsDirKnown = true
			if in.Size == 0 {
				in.Size = ce.Size
			}
		}
		siblings = append(siblings, in)
	}

	atRoot := t.isRoot(dir)
	t.mu.Lock()
	t.ensureIndexLocked()
	var parentCtx core.ClassifyContext
	parentCtx.Space = core.SpaceOrdinary
	parentCtx.Dir = dir
	parentCtx.IsLibraryRoot = atRoot
	parentCtx.Siblings = siblings
	if parent := t.parentSeriesLocked(dir); parent != nil {
		parentCtx.ParentRole = core.RoleWork
		parentCtx.ParentMediaType = core.TypeSeries
		parentCtx.ParentID = parent.ID
		parentCtx.ParentTitle = parent.Title
		parentCtx.ParentOriginal = parent.Original
		parentCtx.ParentYear = parent.Year
	} else if anc := t.ancestorSeriesLocked(dir); anc != nil && SeasonOf(pathBase(dir)) > 0 {
		parentCtx.ParentRole = core.RoleSeason
		parentCtx.ParentMediaType = core.TypeSeries
		parentCtx.ParentID = anc.ID
		parentCtx.ParentTitle = anc.Title
		parentCtx.ParentOriginal = anc.Original
		parentCtx.ParentYear = anc.Year
	}
	t.mu.Unlock()

	solo := ""
	for _, s := range siblings {
		if !s.IsDir && mediaExt.MatchString(s.Name) {
			if solo == "" {
				solo = s.Name
			} else {
				solo = "\x00"
			}
		}
	}

	type effectiveItem struct {
		rawName string
		look    string
	}
	effective := make([]effectiveItem, 0, len(siblings))
	present := make(map[string]bool, len(siblings))

	for _, s := range siblings {
		present[Key(s.Name)] = true
		if t.index.Blocked(core.SpaceOrdinary, dir, s.Name) {
			continue
		}
		plan := service.PlanRecognition(parentCtx, s)
		cls := plan.Classification
		if cls.Role == core.RoleAuxDir || cls.Role == core.RoleAuxFile {
			continue
		}
		if cls.Role == core.RoleCollectionDir || cls.Role == core.RoleCategoryDir {
			// Record collection/category role in index; never match as single movie.
			t.mu.Lock()
			t.ensureIndexLocked()
			if cur := t.entryAtLocked(dir, s.Name); cur != nil && cur.Manual && !cur.None {
				out[s.Name] = cur
			} else {
				t.index.Put(&repository.InstanceRecord{
					Space:      core.SpaceOrdinary,
					Dir:        dir,
					Name:       s.Name,
					Role:       cls.Role,
					MediaType:  core.TypeCollection,
					Source:     core.SourceExplicitTag,
					Confidence: cls.Confidence,
					Reason:     cls.Reason,
					At:         time.Now().Unix(),
				})
			}
			t.mu.Unlock()
			present[Key(s.Name)] = true
			continue
		}
		policy := plan.Policy
		if !policy.AllowWorkPosterLookup {
			// Still surface manual override if user explicitly set one.
			t.mu.Lock()
			if cur := t.entryAtLocked(dir, s.Name); cur != nil && cur.Manual && !cur.None {
				out[s.Name] = cur
			}
			t.mu.Unlock()
			present[Key(s.Name)] = true
			continue
		}
		if atRoot {
			if SkipDir(s.Name) || notTitle.MatchString(s.Name) {
				continue
			}
		} else if Skip(s.Name) || notTitle.MatchString(s.Name) {
			continue
		}
		look := s.Name
		if query, _, _, _ := CleanName(s.Name); query == "" && SeasonOf(s.Name) > 0 && dir != "/" {
			look = pathBase(dir) + " " + s.Name
		}
		effective = append(effective, effectiveItem{rawName: s.Name, look: look})
		present[Key(look)] = true
		present[Key(s.Name)] = true
	}

	t.mu.Lock()
	t.ensureIndexLocked()
	pruned := false
	cleanDir := core.CleanRealPath(dir)
	for key, entry := range t.entries {
		if (entry.Dir == dir || entry.Dir == cleanDir) && !entry.Manual && (SkipDir(entry.Name) || (opts.FullListing && !present[key])) {
			delete(t.entries, key)
			pruned = true
		}
	}
	for pk, entry := range t.byPath {
		if (entry.Dir == dir || entry.Dir == cleanDir) && !entry.Manual && (SkipDir(entry.Name) || (opts.FullListing && !present[Key(entry.Name)])) {
			delete(t.byPath, pk)
			pruned = true
		}
	}
	if opts.FullListing {
		if t.index.ForgetMissing(core.SpaceOrdinary, dir, func() []string {
			all := make([]string, 0, len(present))
			for k := range present {
				all = append(all, k)
			}
			return all
		}()) {
			pruned = true
		}
	}

	now := time.Now().Unix()
	for _, item := range effective {
		name, look := item.rawName, item.look
		if t.blockedLocked(dir, name) {
			continue
		}
		qKey := core.InstanceKey(core.SpaceOrdinary, dir, name)
		entry := t.entryAtLocked(dir, name)

		ok := entry != nil
		if ok && t.strayLocked(dir, look, entry) {
			ok = false
		}
		if ok && (!entry.None || entry.Manual || (now-entry.At < 7*24*3600 && entry.Rev >= cleanerRev)) {

			out[name] = entry
			if t.wantCategoryLocked(entry) {
				pending++
			}
			if opts.FullListing && name == solo && t.inheritLocked(dir, entry) {
				pruned = true
			}
			continue
		}
		if t.token == "" {
			continue
		}
		pending++
		if !t.queued[qKey] {
			select {
			case t.queue <- lookupJob{name: look, rawName: name, dir: dir, solo: opts.FullListing && name == solo}:
				t.queued[qKey] = true
			default:
			}
		}
	}
	t.mu.Unlock()
	if pruned {
		t.save()
	}
	return out, pending
}

// inheritLocked gives a folder that found nothing under its own name ("最后孤岛"
// holding "最后孤屋 (2026).mkv") the film of its only video. t.mu is held.
func (t *TMDB) inheritLocked(dir string, p *Poster) bool {
	if p == nil || p.None || p.Kind != "movie" || dir == "/" || t.isRoot(dir) || !libraryNode(stdpath.Dir(dir), pathBase(dir)) || t.blockedLocked(stdpath.Dir(dir), pathBase(dir)) {
		return false
	}
	folder := pathBase(dir)
	parentDir := stdpath.Dir(dir)
	cur := t.entryAtLocked(parentDir, folder)
	if cur != nil && (!cur.None || cur.Manual) {
		return false
	}
	inherited := *p
	inherited.Name = folder
	inherited.Dir = parentDir
	inherited.Manual = false
	t.storeEntryLocked(parentDir, folder, &inherited, core.RoleWork, core.TypeMovie, core.SourceInheritedVerified, 80, "solo-video-inherit")
	return true
}

// RenamedDir follows a renamed folder: entries seen inside it keep their poster.
func (t *TMDB) RenamedDir(oldPath, newPath string) {
	t.mu.Lock()
	t.ensureIndexLocked()
	oldPath, newPath = core.CleanRealPath(oldPath), core.CleanRealPath(newPath)
	for key := range t.queued {
		if strings.HasPrefix(key, string(core.SpaceOrdinary)+":"+oldPath+"/") {
			delete(t.queued, key)
		}
	}
	changed := false
	for key, entry := range t.entries {
		if entry.Dir == oldPath || strings.HasPrefix(entry.Dir, oldPath+"/") {
			cp := *entry
			cp.Dir = newPath + strings.TrimPrefix(entry.Dir, oldPath)
			t.entries[key] = &cp
			changed = true
		}
	}
	movedPath := make([]*Poster, 0)
	for pk, entry := range t.byPath {
		if entry.Dir == oldPath || strings.HasPrefix(entry.Dir, oldPath+"/") {
			delete(t.byPath, pk)
			cp := *entry
			cp.Dir = newPath + strings.TrimPrefix(cp.Dir, oldPath)
			movedPath = append(movedPath, &cp)
			changed = true
		}
	}
	for _, cp := range movedPath {
		t.byPath[core.InstanceKey(core.SpaceOrdinary, cp.Dir, cp.Name)] = cp
	}
	if t.index.RenameDir(core.SpaceOrdinary, oldPath, newPath) {
		changed = true
	}
	t.mu.Unlock()
	if changed {
		t.save()
	}
}

func pathBase(p string) string {
	p = strings.TrimRight(p, "/")
	if i := strings.LastIndex(p, "/"); i >= 0 {
		return p[i+1:]
	}
	return p
}

// Moved follows an object moved from one folder into another, keeping its
// name: its record, and the records of everything below it.
func (t *TMDB) Moved(fromDir, toDir, name string) {
	t.Renamed(fromDir, name, name, toDir)
	t.RenamedDir(stdpath.Join(fromDir, name), stdpath.Join(toDir, name))
}

// Forget drops the poster records of a folder (or file) that is gone: the
// title itself and everything seen inside it.
func (t *TMDB) Forget(path string) {
	if path == "" || path == "/" {
		return
	}
	parent, name := stdpath.Dir(path), stdpath.Base(path)
	t.mu.Lock()
	t.ensureIndexLocked()
	changed := false
	if e, ok := t.entries[Key(name)]; ok && e.Dir == parent {
		delete(t.entries, Key(name))
		changed = true
	}
	prefix := path + "/"
	for k, e := range t.entries {
		if e.Dir == path || strings.HasPrefix(e.Dir, prefix) {
			delete(t.entries, k)
			changed = true
		}
	}
	delete(t.byPath, core.InstanceKey(core.SpaceOrdinary, parent, name))
	for pk, e := range t.byPath {
		if e.Dir == path || strings.HasPrefix(e.Dir, prefix) {
			delete(t.byPath, pk)
			changed = true
		}
	}
	if t.index.ForgetUnder(core.SpaceOrdinary, path) {
		changed = true
	}
	t.mu.Unlock()
	if changed {
		t.save()
	}
}

// ForgetMissing drops the records of a folder's children that are no longer
// there (a title deleted in the 115 app, never looked at again). A poster
// chosen by hand stays.
func (t *TMDB) ForgetMissing(dir string, names []string) {
	if dir == "" || dir == "/" {
		return
	}
	present := make(map[string]bool, len(names))
	for _, name := range names {
		present[Key(name)] = true
	}
	t.mu.Lock()
	t.ensureIndexLocked()
	changed := false
	for k, e := range t.entries {
		if e.Dir != dir || e.Manual {
			continue
		}
		if !present[Key(e.Name)] {
			delete(t.entries, k)
			changed = true
		}
	}
	for pk, e := range t.byPath {
		if e.Dir != dir || e.Manual {
			continue
		}
		if !present[Key(e.Name)] {
			delete(t.byPath, pk)
			changed = true
		}
	}
	if t.index.ForgetMissing(core.SpaceOrdinary, dir, names) {
		changed = true
	}
	t.mu.Unlock()
	if changed {
		t.save()
	}
}

// NameFolderAs gives a new folder made for a file (a film of a folder of
// several put in a folder of its own) the file's film, when the folder has
// no record yet: the library shows the folder, not the file.
func (t *TMDB) NameFolderAs(dir, folder, file string) {
	t.mu.Lock()
	from := t.entryAtLocked(dir, file)
	cur := t.entryAtLocked(dir, folder)
	if from == nil || from.None || cur != nil && (cur.Manual || !cur.None) {
		t.mu.Unlock()
		return
	}
	named := *from
	named.Name, named.Dir, named.Manual = folder, dir, false
	t.storeEntryLocked(dir, folder, &named, core.RoleWork, "", core.SourceInheritedVerified, 80, "name-folder-as")
	t.mu.Unlock()
	t.save()
}

// Covers reports whether posters are wanted in this folder (a real path).
// InLibrary reports whether the media-library features (posters, series pages,
// TMDB renaming, the library page, title search, video thumbnails) apply to a
// folder: switched on, with a token, and inside one of the library paths.
func (t *TMDB) InLibrary(dir string) bool {
	return t.Enabled() && t.Config().Enabled && t.Covers(dir)
}

func (t *TMDB) Covers(dir string) bool {
	for _, root := range t.Config().Paths {
		if root == "/" || dir == root || strings.HasPrefix(dir, root+"/") {
			return true
		}
	}
	return false
}

// UniquePosterDir supports legacy clients which omitted the parent directory.
func (t *TMDB) UniquePosterDir(name string) string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.uniqueDirLocked(name)
}
func (t *TMDB) uniqueDirLocked(name string) string {
	found := ""
	for _, p := range t.byPath {
		if p.Dir == "" || Key(p.Name) != Key(name) {
			continue
		}
		if found != "" && found != p.Dir {
			return ""
		}
		found = p.Dir
	}
	return found
}

// Set stores a choice made by a person; it wins over any lookup.
// dir is the folder the object is in (real path), "" when not known: the
// folder recorded before stays.
func (t *TMDB) Set(name, dir string, p *Poster) {
	p.Manual = true
	p.Name = name
	p.At = time.Now().Unix()
	t.mu.Lock()
	if dir == "" {
		dir = t.uniqueDirLocked(name)
		if dir == "" {
			t.mu.Unlock()
			return
		}
	}
	p.Dir = dir
	t.storeEntryLocked(dir, name, p, "", "", core.SourceManual, 100, "manual-set")
	t.mu.Unlock()
	t.save()
}

func libraryNode(dir, name string) bool {
	plan := service.PlanRecognition(core.ClassifyContext{Space: core.SpaceOrdinary, Dir: dir}, core.EntryInput{Name: name})
	return plan.Policy.EnterLibrary
}

// Library returns copies of the entries that found something and know the
// folder they were seen in: the material for a library page.
func (t *TMDB) Library() []Poster {
	t.mu.Lock()
	t.ensureIndexLocked()
	seen := make(map[string]bool, len(t.byPath)+len(t.entries))
	out := make([]Poster, 0, len(t.byPath)+len(t.entries))
	changed := false
	collect := func(entry *Poster) {
		if entry == nil || entry.None || entry.Dir == "" || entry.ID <= 0 || entry.Name == "" || t.blockedLocked(entry.Dir, entry.Name) || !t.coversLocked(entry.Dir) {
			return
		}
		pk := core.InstanceKey(core.SpaceOrdinary, entry.Dir, entry.Name)
		if seen[pk] || (!entry.Manual && !libraryNode(entry.Dir, entry.Name)) {
			return
		}
		seen[pk] = true
		wasKnown := entry.Cat != "" && entry.GenresKnown && entry.RegionKnown && entry.StudiosKnown
		pending := t.wantCategoryLocked(entry)
		if !wasKnown && !pending && entry.StudiosKnown {
			changed = true
		}
		out = append(out, *entry)
	}
	for _, entry := range t.byPath {
		collect(entry)
	}
	for _, entry := range t.entries {
		collect(entry)
	}
	t.mu.Unlock()
	if changed {
		t.save()
	}
	return out
}

func isGenericLibraryContainerName(name string) bool {
	n := strings.ToLower(strings.TrimSpace(name))
	switch n {
	case "", "/", ".", "115", "影视库", "电影", "电视剧", "剧集", "美剧", "日剧", "韩剧", "国剧", "动漫", "番剧", "综艺", "纪录片", "合集", "电影合集", "视频", "资源", "media", "library", "movies", "movie", "tv", "series", "shows", "anime", "videos", "video", "collections", "collection":
		return true
	}
	return false
}

// CachedPosterForPath returns a copy of the cached TMDB poster matching realPath
// or its parent/grandparent series folder without initiating any network or storage calls.
func (t *TMDB) CachedPosterForPath(realPath string) *Poster {
	clean := stdpath.Clean(realPath)
	candidates := []string{clean}
	cur := clean
	for i := 0; i < 3; i++ {
		parent := stdpath.Dir(cur)
		if parent == "/" || parent == "." || parent == cur {
			break
		}
		if isGenericLibraryContainerName(stdpath.Base(parent)) {
			break
		}
		candidates = append(candidates, parent)
		cur = parent
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	for _, cand := range candidates {
		dir := stdpath.Dir(cand)
		base := stdpath.Base(cand)
		if isGenericLibraryContainerName(base) {
			continue
		}
		if entry := t.entryAtLocked(dir, base); entry != nil && !entry.None && entry.ID > 0 {
			cp := *entry
			return &cp
		}
		for _, entry := range t.entries {
			if !entry.None && entry.ID > 0 && entry.Dir == dir && entry.Name == base && !t.blockedLocked(dir, base) {
				cp := *entry
				return &cp
			}
		}
	}
	return nil
}

// IsMediaFile reports whether a name is a video (or disc image) rather than a folder.
func IsMediaFile(name string) bool { return mediaExt.MatchString(name) }

// wantCategoryLocked queues an entry missing its category, genres, region, or studios
// for a details call (or fills it immediately from detailsMemo), reporting whether
// enrichment is still pending.
func (t *TMDB) wantCategoryLocked(entry *Poster) bool {
	if entry.None || (entry.Cat != "" && entry.GenresKnown && entry.RegionKnown && entry.StudiosKnown) || entry.ID == 0 || (entry.Kind != "movie" && entry.Kind != "tv") {
		return false
	}
	key := entry.Kind + "/" + strconv.Itoa(entry.ID)
	if cached, _, ok := detailsMemo.get(key + "/" + t.Config().Language); ok && cached != nil && !cached.None && cached.GenresKnown && cached.RegionKnown && cached.StudiosKnown {
		if entry.Cat == "" {
			entry.Cat = cached.Cat
		}
		if len(cached.Genres) > 0 {
			entry.Genres = append([]string(nil), cached.Genres...)
		}
		entry.GenresKnown = true
		if cached.Region != "" {
			entry.Region = cached.Region
		}
		entry.RegionKnown = true
		if len(cached.Studios) > 0 {
			entry.Studios = append([]string(nil), cached.Studios...)
		}
		entry.StudiosKnown = true
		if entry.Collection == 0 && cached.Collection > 0 {
			entry.Collection = cached.Collection
			entry.CollectionName = cached.CollectionName
		}
		return false
	}
	if t.enriched[key] {
		return true
	}
	select {
	case t.enrich <- [2]string{entry.Kind, strconv.Itoa(entry.ID)}:
		t.enriched[key] = true
		return true
	default:
		return false
	}
}

func (t *TMDB) enrichWork() {
	for job := range t.enrich {
		id, _ := strconv.Atoi(job[1])
		ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
		p, err := t.Details(ctx, job[0], id)
		cancel()
		if err != nil || p == nil {
			t.mu.Lock()
			delete(t.enriched, job[0]+"/"+job[1]) // asked again next time it is seen
			t.mu.Unlock()
			time.Sleep(5 * time.Second)
			continue
		}
		p.RegionKnown = true
		p.StudiosKnown = true
		detailsMemo.put(job[0]+"/"+job[1]+"/"+t.Config().Language, p)
		t.mu.Lock()
		t.ensureIndexLocked()
		fillEntry := func(entry *Poster) *Poster {
			filled := *entry
			if filled.Cat == "" {
				filled.Cat = p.Cat
			}
			if len(p.Genres) > 0 {
				filled.Genres = append([]string(nil), p.Genres...)
			}
			filled.GenresKnown = true
			if p.Region != "" {
				filled.Region = p.Region
			}
			filled.RegionKnown = true
			if len(p.Studios) > 0 {
				filled.Studios = append([]string(nil), p.Studios...)
			}
			filled.StudiosKnown = true
			if filled.Collection == 0 && p.Collection > 0 {
				filled.Collection = p.Collection
				filled.CollectionName = p.CollectionName
			}
			if p.SeriesStatus != "" {
				filled.SeriesStatus = p.SeriesStatus
			}
			if p.TotalSeasons > 0 {
				filled.TotalSeasons = p.TotalSeasons
			}
			if p.TotalEpisodes > 0 {
				filled.TotalEpisodes = p.TotalEpisodes
			}
			return &filled
		}
		for key, entry := range t.entries {
			if entry.Kind == job[0] && entry.ID == id && (entry.Cat == "" || !entry.GenresKnown || !entry.RegionKnown || !entry.StudiosKnown || (entry.Kind == "tv" && entry.SeriesStatus == "")) {
				t.entries[key] = fillEntry(entry)
			}
		}
		for pk, entry := range t.byPath {
			if entry.Kind == job[0] && entry.ID == id && (entry.Cat == "" || !entry.GenresKnown || !entry.RegionKnown || !entry.StudiosKnown || (entry.Kind == "tv" && entry.SeriesStatus == "")) {
				filled := fillEntry(entry)
				t.byPath[pk] = filled
				if rec := t.index.Get(core.SpaceOrdinary, filled.Dir, filled.Name); rec != nil {
					rec.Cat = filled.Cat
					rec.MediaType = core.WorkType(filled.Kind, filled.Cat, rec.MediaType)
					rec.Genres = append([]string(nil), filled.Genres...)
					rec.GenresKnown = filled.GenresKnown
					rec.Region = filled.Region
					rec.RegionKnown = filled.RegionKnown
					rec.Studios = append([]string(nil), filled.Studios...)
					rec.StudiosKnown = filled.StudiosKnown
					rec.Collection = filled.Collection
					rec.CollectionName = filled.CollectionName
					rec.SeriesStatus = filled.SeriesStatus
					rec.TotalSeasons = filled.TotalSeasons
					rec.TotalEpisodes = filled.TotalEpisodes
					t.index.ForcePut(rec)
				}
			}
		}
		t.mu.Unlock()
		t.save()
	}
}

func (t *TMDB) work() {
	for job := range t.queue {
		name := job.rawName
		if name == "" {
			name = job.name
		}
		qKey := core.InstanceKey(core.SpaceOrdinary, job.dir, name)
		t.mu.Lock()
		skip := !t.queued[qKey] || t.blockedLocked(job.dir, name)
		if skip {
			delete(t.queued, qKey)
		}
		t.mu.Unlock()
		if skip {
			continue
		}
		ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
		p, err := t.lookupIn(ctx, job.name, job.dir)
		cancel()
		t.mu.Lock()
		active := t.queued[qKey]
		delete(t.queued, qKey)
		if !active || t.blockedLocked(job.dir, name) {
			t.mu.Unlock()
			continue
		}
		if err == nil {
			p.Name = name
			p.Dir = job.dir
			t.storeEntryLocked(job.dir, name, p, "", "", core.SourceAuto, 80, "bg-lookup")
			if job.solo && t.entryAtLocked(job.dir, name) == p {
				t.inheritLocked(job.dir, p)
			}
		}
		t.mu.Unlock()
		if err == nil {
			Inc("tmdb_lookup")
			t.save()
		} else {
			Inc("tmdb_lookup_error")
			time.Sleep(5 * time.Second) // TMDB or the network is unhappy: slow down
		}
	}
}

// Changes is an invalidation signal only. Subscribers must refresh through the
// normal filtered catalogue endpoint. No paths or card data are broadcast.
func (t *TMDB) Changes() <-chan struct{} {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.changes == nil {
		t.changes = make(chan struct{})
	}
	return t.changes
}
func (t *TMDB) save() {
	t.mu.Lock()
	if t.changes != nil {
		close(t.changes)
		t.changes = nil
	}
	idx := t.index
	defer t.mu.Unlock()
	if idx != nil {
		idx.Save()
	}
	if t.saveAt != nil {
		t.saveAt.Stop()
	}
	t.saveAt = time.AfterFunc(2*time.Second, func() {
		t.mu.Lock()
		raw, err := json.Marshal(t.entries)
		t.mu.Unlock()
		if err != nil {
			return
		}
		_ = os.MkdirAll(t.dir, 0o700)
		tmp := filepath.Join(t.dir, "posters.json.tmp")
		if os.WriteFile(tmp, raw, 0o600) == nil {
			_ = os.Rename(tmp, filepath.Join(t.dir, "posters.json"))
		}
	})
}

// ---------------------------------------------------------------- images

var (
	imageName  = regexp.MustCompile(`^[A-Za-z0-9_-]{6,64}\.(jpg|png)$`)
	imageSizes = map[string]bool{"w300": true, "w185": true, "w342": true, "w500": true, "w780": true, "w1280": true}
	imageLocks sync.Map
)

// CachedImage returns a locally cached poster path and byte size without any network request.
func (t *TMDB) CachedImage(file string) (string, int64) {
	clean := filepath.Base(strings.TrimSpace(strings.TrimPrefix(file, "/")))
	if !imageName.MatchString(clean) {
		return "", 0
	}
	for _, size := range []string{"w500", "w342", "w185"} {
		p := filepath.Join(t.dir, "posters", size, clean)
		if fi, err := os.Stat(p); err == nil && !fi.IsDir() && fi.Size() > 0 {
			return p, fi.Size()
		}
	}
	return "", 0
}

// Image returns a local copy of a TMDB image, fetching it the first time.
func (t *TMDB) Image(ctx context.Context, size, file string) (string, error) {
	if !imageSizes[size] || !imageName.MatchString(file) {
		return "", errNotFound
	}
	path := filepath.Join(t.dir, "posters", size, file)
	if _, err := os.Stat(path); err == nil {
		return path, nil
	}
	lock, _ := imageLocks.LoadOrStore(size+"/"+file, &sync.Mutex{})
	lock.(*sync.Mutex).Lock()
	defer lock.(*sync.Mutex).Unlock()
	if _, err := os.Stat(path); err == nil {
		return path, nil
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://image.tmdb.org/t/p/"+size+"/"+file, nil)
	if err != nil {
		return "", err
	}
	Inc("tmdb_image")
	resp, err := t.http.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("tmdb image: HTTP %d", resp.StatusCode)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return "", err
	}
	tmp := path + ".tmp"
	out, err := os.Create(tmp)
	if err != nil {
		return "", err
	}
	if _, err := io.Copy(out, io.LimitReader(resp.Body, 8<<20)); err != nil {
		out.Close()
		os.Remove(tmp)
		return "", err
	}
	out.Close()
	return path, os.Rename(tmp, path)
}

// ---------------------------------------------------------------- settings

// PosterConfig is what an admin sets in the web UI; it lives in <data>/ppeelist/tmdb.json.
type PosterConfig struct {
	Enabled  bool   `json:"enabled"`
	Language string `json:"language"`
	Blur     bool   `json:"blur"` // posters follow the cover blur like drive pictures do
	// Folders (real paths) where posters are looked up, subfolders included.
	Paths []string `json:"paths"`
}

var posterLanguages = map[string]bool{"zh-CN": true, "zh-TW": true, "zh-HK": true, "en-US": true, "ja-JP": true, "ko-KR": true}

func (t *TMDB) Config() PosterConfig {
	t.cfgOnce.Do(func() {
		t.cfg = PosterConfig{Enabled: true, Language: "zh-CN"}
		if raw, err := os.ReadFile(filepath.Join(t.dir, "tmdb.json")); err == nil {
			_ = json.Unmarshal(raw, &t.cfg)
			if !strings.Contains(string(raw), `"paths"`) {
				t.cfg.Paths = []string{"/"} // set before paths existed: keep posters everywhere
			}
		} else {
			t.cfg.Paths = []string{"/"}
		}
		if !posterLanguages[t.cfg.Language] {
			t.cfg.Language = "zh-CN"
		}
	})
	t.cfgMu.RLock()
	defer t.cfgMu.RUnlock()
	return t.cfg
}

func (t *TMDB) SetConfig(cfg PosterConfig) error {
	if !posterLanguages[cfg.Language] {
		return fmt.Errorf("unsupported language %q", cfg.Language)
	}
	cfg.Paths = CleanPaths(cfg.Paths)
	t.Config()
	t.cfgMu.Lock()
	changedLanguage := t.cfg.Language != cfg.Language
	t.cfg = cfg
	t.cfgMu.Unlock()
	raw, _ := json.Marshal(cfg)
	if err := os.MkdirAll(t.dir, 0o700); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(t.dir, "tmdb.json"), raw, 0o600); err != nil {
		return err
	}
	if changedLanguage {
		t.Reset("auto") // titles and overviews come in the new language
	}
	return nil
}

// TokenHint shows that a token is set without revealing it.
func (t *TMDB) TokenHint() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	if len(t.token) < 8 {
		return ""
	}
	return "…" + t.token[len(t.token)-4:]
}

// SetToken stores a new read token (or API key) in <data>/ppeelist/tmdb_token, mode 0600.
func (t *TMDB) SetToken(token string) error {
	token = strings.TrimSpace(token)
	if err := os.MkdirAll(t.dir, 0o700); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(t.dir, "tmdb_token"), []byte(token), 0o600); err != nil {
		return err
	}
	t.mu.Lock()
	t.token = token
	t.mu.Unlock()
	return nil
}

// Test checks the token against TMDB.
func (t *TMDB) Test(ctx context.Context) error {
	if !t.Enabled() {
		return errors.New("no TMDB token")
	}
	var out map[string]any
	return t.get(ctx, "configuration", nil, &out)
}

type PosterStats struct {
	Matched    int           `json:"matched"`
	None       int           `json:"none"`
	Manual     int           `json:"manual"`
	Pending    int           `json:"pending"`
	Images     int           `json:"images"`
	ImageBytes int64         `json:"image_bytes"`
	Unmatched  []string      `json:"unmatched"`
	Review     ReviewSummary `json:"review"`
}

func (t *TMDB) Stats() PosterStats {
	st := PosterStats{Unmatched: []string{}}
	t.mu.Lock()
	t.ensureIndexLocked()
	seen := map[string]bool{}
	for _, rec := range t.index.All() {
		if rec.Space != core.SpaceOrdinary {
			continue
		}
		seen[rec.Key] = true
		if rec.Ignored || !t.coversLocked(rec.Dir) || !rec.Manual && rec.None && !core.PolicyFor(rec.Role, rec.Confidence).ReportUnmatchedWork {
			continue
		}
		if rec.Role == core.RoleAuxDir || rec.Role == core.RoleAuxFile ||
			rec.Role == core.RoleEpisode || rec.Role == core.RoleIssue ||
			rec.Role == core.RoleCollectionDir || rec.Role == core.RoleCategoryDir {
			continue
		}
		switch {
		case rec.Manual:
			st.Manual++
		case rec.None:
			st.None++
			if len(st.Unmatched) < 200 && rec.Name != "" {
				st.Unmatched = append(st.Unmatched, rec.Name)
			}
		default:
			st.Matched++
		}
	}
	for key, entry := range t.entries {
		if entry == nil || entry.Dir == "" || !t.coversLocked(entry.Dir) {
			continue
		}
		pk := core.InstanceKey(core.SpaceOrdinary, entry.Dir, entry.Name)
		if seen[pk] {
			continue
		}
		cls := classifier.Classify(core.ClassifyContext{
			Space:         core.SpaceOrdinary,
			Dir:           entry.Dir,
			IsLibraryRoot: t.isRoot(entry.Dir),
		}, core.EntryInput{Name: entry.Name})
		if cls.Role == core.RoleAuxDir || cls.Role == core.RoleAuxFile ||
			cls.Role == core.RoleEpisode || cls.Role == core.RoleIssue ||
			cls.Role == core.RoleCollectionDir || cls.Role == core.RoleCategoryDir {
			continue
		}
		switch {
		case entry.Manual:
			st.Manual++
		case entry.None:
			if !t.coversLocked(entry.Dir) {
				continue
			}
			st.None++
			if len(st.Unmatched) < 200 {
				name := entry.Name
				if name == "" {
					name = key
				}
				st.Unmatched = append(st.Unmatched, name)
			}
		default:
			st.Matched++
		}
	}
	st.Pending = len(t.queued)
	st.Review = t.buildReviewLocked()
	t.mu.Unlock()
	sort.Strings(st.Unmatched)
	_ = filepath.Walk(filepath.Join(t.dir, "posters"), func(_ string, info os.FileInfo, err error) error {
		if err == nil && !info.IsDir() {
			st.Images++
			st.ImageBytes += info.Size()
		}
		return nil
	})
	return st
}

// Reset forgets matches: "none" the names that found nothing, "auto" every
// automatic match (manual choices stay), "images" the downloaded images.
func (t *TMDB) Reset(scope string) int {
	n := 0
	switch scope {
	case "images":
		_ = filepath.Walk(filepath.Join(t.dir, "posters"), func(path string, info os.FileInfo, err error) error {
			if err == nil && !info.IsDir() && os.Remove(path) == nil {
				n++
			}
			return nil
		})
		return n
	case "none", "auto":
		t.mu.Lock()
		t.ensureIndexLocked()
		for key, entry := range t.entries {
			if !entry.Manual && (scope == "auto" || entry.None) {
				delete(t.entries, key)
				n++
			}
		}
		for pk, entry := range t.byPath {
			if !entry.Manual && (scope == "auto" || entry.None) {
				delete(t.byPath, pk)
			}
		}
		for _, rec := range t.index.All() {
			if rec.Space == core.SpaceOrdinary && !rec.Manual && !rec.Ignored && (scope == "auto" || rec.None) {
				t.index.Delete(rec.Space, rec.Dir, rec.Name, true)
			}
		}
		t.mu.Unlock()
		t.save()
	}
	return n
}

// CleanPaths normalises a list of folder paths: absolute, no trailing slash,
// no duplicates, none inside another one of the list.
func CleanPaths(paths []string) []string {
	seen := map[string]bool{}
	var list []string
	for _, p := range paths {
		p = strings.TrimSpace(p)
		if p == "" {
			continue
		}
		p = "/" + strings.Trim(stdpath.Clean("/"+p), "/")
		if !seen[p] {
			seen[p] = true
			list = append(list, p)
		}
	}
	sort.Strings(list)
	out := []string{}
	for _, p := range list {
		inside := false
		for _, q := range out {
			if q == "/" || strings.HasPrefix(p, q+"/") {
				inside = true
				break
			}
		}
		if !inside {
			out = append(out, p)
		}
	}
	return out
}

func (t *TMDB) coversLocked(dir string) bool {
	t.cfgMu.RLock()
	defer t.cfgMu.RUnlock()
	for _, root := range t.cfg.Paths {
		if root == "/" || dir == root || strings.HasPrefix(dir, root+"/") {
			return true
		}
	}
	return false
}
