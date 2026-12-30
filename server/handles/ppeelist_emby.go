package handles

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	stdpath "path"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/internal/setting"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	"github.com/pkg/errors"
)

const (
	embyTicksPerSecond = 10_000_000
	embyServerVersion  = "4.8.10.0"
	embyTokenMaxCount  = 256
)

// ------------------------------------------------------------------ deterministic IDs & token store

func embyHashID(raw string) string {
	sum := sha256.Sum256([]byte("ppeelist-emby-v1:" + raw))
	return hex.EncodeToString(sum[:16])
}

func embyServerID() string {
	_, tok := libraryStrm().secrets()
	if tok != "" {
		return embyHashID("server:" + tok[:min(8, len(tok))])
	}
	return embyHashID("server:" + flags.DataDir)
}

func embySecretEpoch() string {
	secret, tok := libraryStrm().secrets()
	sum := sha256.Sum256([]byte(secret + "|" + tok))
	return hex.EncodeToString(sum[:8])
}

type embyTokenRecord struct {
	UserID     uint   `json:"user_id"`
	Username   string `json:"username"`
	Client     string `json:"client"`
	Device     string `json:"device"`
	DeviceID   string `json:"device_id"`
	Epoch      string `json:"epoch"`
	CreatedAt  int64  `json:"created_at"`
	LastUsedAt int64  `json:"last_used_at"`
}

type embyTokenStore struct {
	mu     sync.Mutex
	path   string
	tokens map[string]embyTokenRecord
}

var (
	embyTokenOnce sync.Once
	embyTokenInst *embyTokenStore
)

func embyTokens() *embyTokenStore {
	embyTokenOnce.Do(func() {
		s := &embyTokenStore{
			path:   ppeelist.DataDir(flags.DataDir, "emby_tokens.json"),
			tokens: map[string]embyTokenRecord{},
		}
		if raw, err := os.ReadFile(s.path); err == nil {
			_ = json.Unmarshal(raw, &s.tokens)
		}
		embyTokenInst = s
	})
	return embyTokenInst
}

func (s *embyTokenStore) saveLocked() {
	_ = os.MkdirAll(filepath.Dir(s.path), 0o700)
	if raw, err := json.Marshal(s.tokens); err == nil {
		tmp := s.path + ".tmp"
		if os.WriteFile(tmp, raw, 0o600) == nil {
			_ = os.Rename(tmp, s.path)
		}
	}
}

func (s *embyTokenStore) issue(user *model.User, client, device, deviceID string) string {
	b := make([]byte, 24)
	_, _ = rand.Read(b)
	tok := hex.EncodeToString(b)
	now := time.Now().Unix()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.tokens == nil {
		s.tokens = map[string]embyTokenRecord{}
	}
	if len(s.tokens) >= embyTokenMaxCount {
		var oldestKey string
		var oldestAt int64 = now + 1
		for k, v := range s.tokens {
			if v.LastUsedAt < oldestAt {
				oldestAt = v.LastUsedAt
				oldestKey = k
			}
		}
		if oldestKey != "" {
			delete(s.tokens, oldestKey)
		}
	}
	s.tokens[tok] = embyTokenRecord{
		UserID:     user.ID,
		Username:   user.Username,
		Client:     client,
		Device:     device,
		DeviceID:   deviceID,
		Epoch:      embySecretEpoch(),
		CreatedAt:  now,
		LastUsedAt: now,
	}
	s.saveLocked()
	return tok
}

func (s *embyTokenStore) verify(tok string) (embyTokenRecord, bool) {
	tok = strings.TrimSpace(tok)
	if tok == "" {
		return embyTokenRecord{}, false
	}
	epoch := embySecretEpoch()
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.tokens[tok]
	if !ok {
		return embyTokenRecord{}, false
	}
	if rec.Epoch != epoch {
		delete(s.tokens, tok)
		s.saveLocked()
		return embyTokenRecord{}, false
	}
	return rec, true
}

// ------------------------------------------------------------------ auth header parsing

type embyClientMeta struct {
	Client   string
	Device   string
	DeviceID string
	Version  string
	Token    string
}

func parseEmbyAuthHeader(raw string) embyClientMeta {
	var out embyClientMeta
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return out
	}
	for _, prefix := range []string{"MediaBrowser ", "Emby "} {
		if len(raw) >= len(prefix) && strings.EqualFold(raw[:len(prefix)], prefix) {
			raw = raw[len(prefix):]
			break
		}
	}
	for _, part := range strings.Split(raw, ",") {
		part = strings.TrimSpace(part)
		eq := strings.IndexByte(part, '=')
		if eq <= 0 {
			continue
		}
		k := strings.ToLower(strings.TrimSpace(part[:eq]))
		v := strings.Trim(strings.TrimSpace(part[eq+1:]), `"`)
		switch k {
		case "client":
			out.Client = v
		case "device":
			out.Device = v
		case "deviceid":
			out.DeviceID = v
		case "version":
			out.Version = v
		case "token":
			out.Token = v
		}
	}
	return out
}

func extractEmbyClient(c *gin.Context) embyClientMeta {
	meta := parseEmbyAuthHeader(c.GetHeader("X-Emby-Authorization"))
	if meta.Client == "" && meta.Token == "" {
		meta = parseEmbyAuthHeader(c.GetHeader("Authorization"))
	}
	if meta.Token == "" {
		if t := strings.TrimSpace(c.GetHeader("X-Emby-Token")); t != "" {
			meta.Token = t
		} else if t := strings.TrimSpace(c.GetHeader("X-MediaBrowser-Token")); t != "" {
			meta.Token = t
		} else if t := strings.TrimSpace(c.Query("api_key")); t != "" {
			meta.Token = t
		} else if t := strings.TrimSpace(c.Query("X-Emby-Token")); t != "" {
			meta.Token = t
		} else if t := strings.TrimSpace(c.Query("ApiKey")); t != "" {
			meta.Token = t
		}
	}
	if meta.Client == "" {
		meta.Client = ppeelist.ClassifyExternalPlayer(c.Request.UserAgent(), "", false)
		if meta.Client == "" {
			meta.Client = "Emby"
		}
	}
	if meta.Device == "" {
		meta.Device = meta.Client
	}
	if meta.DeviceID == "" {
		meta.DeviceID = embyHashID(meta.Client + "|" + c.ClientIP())[:16]
	}
	return meta
}

func hasEmbyAuthHeader(c *gin.Context) bool {
	if c.GetHeader("X-Emby-Authorization") != "" || c.GetHeader("X-Emby-Token") != "" || c.GetHeader("X-MediaBrowser-Token") != "" {
		return true
	}
	auth := strings.ToLower(strings.TrimSpace(c.GetHeader("Authorization")))
	return strings.HasPrefix(auth, "mediabrowser ") || strings.HasPrefix(auth, "emby ")
}

func normalizeEmbyPath(rawPath string) string {
	base := ""
	if conf.URL != nil {
		base = strings.TrimSuffix(conf.URL.Path, "/")
	}
	p := rawPath
	if base != "" && strings.HasPrefix(p, base) {
		p = strings.TrimPrefix(p, base)
	}
	p = "/" + strings.TrimLeft(p, "/")
	for {
		low := strings.ToLower(p)
		if low == "/emby" {
			p = "/"
			break
		}
		if strings.HasPrefix(low, "/emby/") {
			p = p[len("/emby"):]
			continue
		}
		break
	}
	if len(p) > 1 {
		p = strings.TrimRight(p, "/")
	}
	return p
}

// IsRootEmbyRequest reports whether a NoRoute request (configured without /emby
// prefix in VidHub/SenPlayer/Infuse) targets the lightweight Emby API layer.
func IsRootEmbyRequest(c *gin.Context) bool {
	p := strings.ToLower(normalizeEmbyPath(c.Request.URL.Path))
	switch p {
	case "/system/info/public", "/users/authenticatebyname", "/users/public", "/system/ping":
		return true
	}
	if hasEmbyAuthHeader(c) {
		for _, prefix := range []string{"/system/", "/users/", "/userviews", "/items", "/shows/", "/videos/", "/sessions", "/search/", "/branding/", "/displaypreferences/"} {
			if strings.HasPrefix(p, prefix) || p == strings.TrimSuffix(prefix, "/") {
				return true
			}
		}
	}
	if c.Query("api_key") != "" || c.Query("X-Emby-Token") != "" || c.Query("ApiKey") != "" {
		for _, prefix := range []string{"/videos/", "/items/", "/users/", "/shows/", "/sessions"} {
			if strings.HasPrefix(p, prefix) {
				return true
			}
		}
	}
	return false
}

// ------------------------------------------------------------------ catalog snapshot (zero 115 requests)

type embySubtitle struct {
	Index    int
	RealPath string
	Name     string
	Lang     string
	Codec    string
	Title    string
}

type embyMediaSource struct {
	ID        string
	ItemID    string
	RealPath  string
	ShownPath string
	Name      string
	Container string
	Size      int64
	Subtitles []embySubtitle
}

type embyItem struct {
	ID                string
	Type              string // "CollectionFolder", "Movie", "Series", "Season", "Episode"
	CollectionType    string // "movies", "tvshows"
	Name              string
	SortName          string
	OriginalTitle     string
	Overview          string
	Year              int
	Rating            float64
	Genres            []string
	Studios           []string
	TMDBID            int
	PosterFile        string
	BackdropFile      string
	DateCreated       time.Time
	ParentID          string
	SeriesID          string
	SeriesName        string
	SeasonID          string
	SeasonName        string
	IndexNumber       int // Episode or Season number
	ParentIndexNumber int // Season number for Episode
	RunTimeTicks      int64
	MediaSources      []embyMediaSource
}

type embyCatalog struct {
	builtAt       time.Time
	views         []*embyItem
	byID          map[string]*embyItem
	bySourceID    map[string]embyMediaSource
	childrenByID  map[string][]*embyItem
	movies        []*embyItem
	series        []*embyItem
	seasonsByShow map[string][]*embyItem
	epsByShow     map[string][]*embyItem
	epsBySeason   map[string][]*embyItem
}

var (
	embyCatMu sync.Mutex
	embyCache = map[string]*embyCatalog{}
)

func embySiteTitle() string {
	t := strings.TrimSpace(setting.GetStr(conf.SiteTitle))
	if t == "" {
		return "ppeelist"
	}
	return t
}

func embySubtitleMeta(name string) (lang, title, codec string) {
	ext := strings.TrimPrefix(strings.ToLower(stdpath.Ext(name)), ".")
	codec = ext
	if codec == "ssa" {
		codec = "ass"
	}
	low := strings.ToLower(name)
	switch {
	case strings.Contains(low, "chs&eng") || strings.Contains(low, "中英") || strings.Contains(low, "双语"):
		return "chi", "中英双语", codec
	case strings.Contains(low, ".sc.") || strings.Contains(low, ".chs") || strings.Contains(low, ".zh-cn") || strings.Contains(low, "简"):
		return "chi", "简体中文", codec
	case strings.Contains(low, ".tc.") || strings.Contains(low, ".cht") || strings.Contains(low, ".zh-tw") || strings.Contains(low, "繁"):
		return "chi", "繁体中文", codec
	case strings.Contains(low, ".eng") || strings.Contains(low, ".en."):
		return "eng", "English", codec
	case strings.Contains(low, ".jpn") || strings.Contains(low, ".ja."):
		return "jpn", "日本語", codec
	default:
		return "und", strings.TrimSuffix(name, stdpath.Ext(name)), codec
	}
}

func collectSubtitlesForVideo(dir, videoName string, entries []ppeelist.NameEntry) []embySubtitle {
	prefix := strings.ToLower(strings.TrimSuffix(videoName, stdpath.Ext(videoName))) + "."
	var out []embySubtitle
	single := true
	for _, e := range entries {
		if !e.Dir && ppeelist.IsVideo(e.Name) && !strings.EqualFold(e.Name, videoName) {
			single = false
			break
		}
	}
	idx := 1
	for _, e := range entries {
		if e.Dir || !isLibrarySubExt(e.Name) {
			continue
		}
		if !single && !strings.HasPrefix(strings.ToLower(e.Name), prefix) {
			continue
		}
		lang, title, codec := embySubtitleMeta(e.Name)
		out = append(out, embySubtitle{
			Index:    idx,
			RealPath: stdpath.Join(dir, e.Name),
			Name:     e.Name,
			Lang:     lang,
			Codec:    codec,
			Title:    title,
		})
		idx++
	}
	return out
}

func cleanEpisodeTitleFromFile(fileName string, epNum int) string {
	stem := strings.TrimSuffix(fileName, stdpath.Ext(fileName))
	parts := strings.Split(stem, " - ")
	if len(parts) >= 3 {
		title := strings.TrimSpace(strings.Join(parts[2:], " - "))
		if title != "" {
			return title
		}
	}
	return fmt.Sprintf("第 %d 集", epNum)
}

func getOrBuildEmbyCatalog(user *model.User) *embyCatalog {
	st := posters().Stats()
	lib := posters().Library()
	cacheKey := fmt.Sprintf("%d|%d|%d|%d", user.ID, st.Matched, st.Manual, len(lib))
	embyCatMu.Lock()
	if cat, ok := embyCache[cacheKey]; ok && time.Since(cat.builtAt) < 30*time.Second {
		embyCatMu.Unlock()
		return cat
	}
	embyCatMu.Unlock()

	cat := buildEmbyCatalog(user, lib)
	embyCatMu.Lock()
	if len(embyCache) >= 16 {
		embyCache = map[string]*embyCatalog{}
	}
	embyCache[cacheKey] = cat
	embyCatMu.Unlock()
	return cat
}

func buildEmbyCatalog(user *model.User, lib []ppeelist.Poster) *embyCatalog {
	moviesViewID := embyHashID("view:movies")
	tvViewID := embyHashID("view:tvshows")
	moviesView := &embyItem{
		ID:             moviesViewID,
		Type:           "CollectionFolder",
		CollectionType: "movies",
		Name:           "电影",
		SortName:       "01-movies",
		DateCreated:    time.Now(),
	}
	tvView := &embyItem{
		ID:             tvViewID,
		Type:           "CollectionFolder",
		CollectionType: "tvshows",
		Name:           "剧集",
		SortName:       "02-tvshows",
		DateCreated:    time.Now(),
	}
	cat := &embyCatalog{
		builtAt:       time.Now(),
		views:         []*embyItem{moviesView, tvView},
		byID:          map[string]*embyItem{moviesViewID: moviesView, tvViewID: tvView},
		bySourceID:    map[string]embyMediaSource{},
		childrenByID:  map[string][]*embyItem{},
		seasonsByShow: map[string][]*embyItem{},
		epsByShow:     map[string][]*embyItem{},
		epsBySeason:   map[string][]*embyItem{},
	}

	allowed := map[string]bool{}
	mayOpen := func(dir string) bool {
		if ok, seen := allowed[dir]; seen {
			return ok
		}
		meta, err := op.GetNearestMeta(dir)
		ok := (err == nil || errors.Is(errors.Cause(err), errs.MetaNotFound)) && webCanAccess(user, meta, dir, "")
		allowed[dir] = ok
		return ok
	}

	nameIdx := ppeelist.Names(flags.DataDir)
	addSource := func(item *embyItem, realFile, name, dir string, size int64, entries []ppeelist.NameEntry) {
		if isPrivateOrLockedRealPath(realFile) {
			return
		}
		shown, ok := user.ShowPath(realFile)
		if !ok || shown == "" {
			return
		}
		msID := embyHashID("ms:" + realFile)
		if _, exists := cat.bySourceID[msID]; exists {
			return
		}
		ms := embyMediaSource{
			ID:        msID,
			ItemID:    item.ID,
			RealPath:  realFile,
			ShownPath: shown,
			Name:      name,
			Container: strings.TrimPrefix(strings.ToLower(stdpath.Ext(name)), "."),
			Size:      size,
			Subtitles: collectSubtitlesForVideo(dir, name, entries),
		}
		item.MediaSources = append(item.MediaSources, ms)
		cat.bySourceID[msID] = ms
	}

	movieMap := map[string]*embyItem{}
	type epBucket struct {
		showID string
		season int
		ep     int
		item   *embyItem
	}
	showMap := map[string]*embyItem{}
	seasonMap := map[string]*embyItem{}
	epMap := map[string]*epBucket{}

	ensureShow := func(entry ppeelist.Poster) *embyItem {
		key := fmt.Sprintf("tv:%d", entry.ID)
		if s, ok := showMap[key]; ok {
			if entry.At > 0 && time.Unix(entry.At, 0).After(s.DateCreated) {
				s.DateCreated = time.Unix(entry.At, 0)
			}
			if s.PosterFile == "" && entry.Poster != "" {
				s.PosterFile = entry.Poster
			}
			if s.BackdropFile == "" && entry.Backdrop != "" {
				s.BackdropFile = entry.Backdrop
			}
			if s.Overview == "" && entry.Overview != "" {
				s.Overview = entry.Overview
			}
			return s
		}
		title := entry.Title
		if entry.Season > 0 {
			if base := strings.TrimSpace(strings.SplitN(title, " 第", 2)[0]); base != "" {
				title = base
			}
		}
		created := time.Now()
		if entry.At > 0 {
			created = time.Unix(entry.At, 0)
		}
		durMin := 45
		if entry.Cat == "anime" {
			durMin = 24
		}
		s := &embyItem{
			ID:            embyHashID("tv:" + strconv.Itoa(entry.ID)),
			Type:          "Series",
			Name:          title,
			SortName:      strings.ToLower(title),
			OriginalTitle: entry.Original,
			Overview:      entry.Overview,
			Year:          entry.Year,
			Rating:        entry.Rating,
			Genres:        entry.Genres,
			Studios:       entry.Studios,
			TMDBID:        entry.ID,
			PosterFile:    entry.Poster,
			BackdropFile:  entry.Backdrop,
			DateCreated:   created,
			ParentID:      tvViewID,
			RunTimeTicks:  int64(durMin * 60 * embyTicksPerSecond),
		}
		showMap[key] = s
		cat.byID[s.ID] = s
		cat.series = append(cat.series, s)
		cat.childrenByID[tvViewID] = append(cat.childrenByID[tvViewID], s)
		return s
	}

	ensureSeason := func(show *embyItem, seasonNum int, created time.Time) *embyItem {
		sKey := fmt.Sprintf("%s:s%d", show.ID, seasonNum)
		if se, ok := seasonMap[sKey]; ok {
			return se
		}
		name := fmt.Sprintf("第 %d 季", seasonNum)
		if seasonNum == 0 {
			name = "特别篇"
		}
		se := &embyItem{
			ID:           embyHashID(sKey),
			Type:         "Season",
			Name:         name,
			SortName:     fmt.Sprintf("%03d", seasonNum),
			ParentID:     show.ID,
			SeriesID:     show.ID,
			SeriesName:   show.Name,
			IndexNumber:  seasonNum,
			PosterFile:   show.PosterFile,
			BackdropFile: show.BackdropFile,
			DateCreated:  created,
		}
		seasonMap[sKey] = se
		cat.byID[se.ID] = se
		cat.seasonsByShow[show.ID] = append(cat.seasonsByShow[show.ID], se)
		cat.childrenByID[show.ID] = append(cat.childrenByID[show.ID], se)
		return se
	}

	addEpisodesFromDir := func(show *embyItem, dirPath string, hintSeason int, modTime time.Time, depth int) {
		var walk func(d string, hs, dp int)
		walk = func(d string, hs, dp int) {
			if isPrivateOrLockedRealPath(d) || !mayOpen(d) {
				return
			}
			entries := nameIdx.Entries(d)
			for _, ne := range entries {
				if ne.Dir {
					if dp < 1 {
						low := strings.ToLower(strings.TrimSpace(ne.Name))
						if low == "subs" || low == "subtitles" || low == "字幕" || low == "extras" || low == "sample" || low == "bonus" {
							continue
						}
						subS := hs
						if s := ppeelist.SeasonOf(ne.Name); s > 0 {
							subS = s
						}
						walk(stdpath.Join(d, ne.Name), subS, dp+1)
					}
					continue
				}
				if !ppeelist.IsVideo(ne.Name) {
					continue
				}
				sNum, eNum := ppeelist.ParseEpisode(ne.Name)
				if sNum == 0 {
					sNum = hs
				}
				if eNum <= 0 {
					continue
				}
				if sNum <= 0 {
					sNum = 1
				}
				se := ensureSeason(show, sNum, modTime)
				epKey := fmt.Sprintf("%s:s%de%d", show.ID, sNum, eNum)
				bucket := epMap[epKey]
				if bucket == nil {
					ep := &embyItem{
						ID:                embyHashID(epKey),
						Type:              "Episode",
						Name:              cleanEpisodeTitleFromFile(ne.Name, eNum),
						SortName:          fmt.Sprintf("%03d-%04d", sNum, eNum),
						ParentID:          se.ID,
						SeriesID:          show.ID,
						SeriesName:        show.Name,
						SeasonID:          se.ID,
						SeasonName:        se.Name,
						IndexNumber:       eNum,
						ParentIndexNumber: sNum,
						PosterFile:        show.PosterFile,
						BackdropFile:      show.BackdropFile,
						DateCreated:       modTime,
						RunTimeTicks:      show.RunTimeTicks,
					}
					bucket = &epBucket{showID: show.ID, season: sNum, ep: eNum, item: ep}
					epMap[epKey] = bucket
					cat.byID[ep.ID] = ep
					cat.epsByShow[show.ID] = append(cat.epsByShow[show.ID], ep)
					cat.epsBySeason[se.ID] = append(cat.epsBySeason[se.ID], ep)
					cat.childrenByID[se.ID] = append(cat.childrenByID[se.ID], ep)
				}
				addSource(bucket.item, stdpath.Join(d, ne.Name), ne.Name, d, ne.Size, entries)
			}
		}
		walk(dirPath, hintSeason, depth)
	}

	for _, entry := range lib {
		if adultStore().Covers(entry.Dir) || shortsStore().Covers(entry.Dir) {
			continue
		}
		if !posters().InLibrary(entry.Dir) {
			continue
		}
		realPath := stdpath.Join(entry.Dir, entry.Name)
		if isPrivateOrLockedRealPath(realPath) || !mayOpen(entry.Dir) {
			continue
		}
		shown, ok := user.ShowPath(realPath)
		if !ok || !ppeelist.ShouldShowInLibrary(entry.Dir, entry.Name, shown, entry.Manual) {
			continue
		}
		if entry.Kind == "movie" {
			key := fmt.Sprintf("movie:%d", entry.ID)
			m := movieMap[key]
			if m == nil {
				created := time.Now()
				if entry.At > 0 {
					created = time.Unix(entry.At, 0)
				}
				m = &embyItem{
					ID:            embyHashID(key),
					Type:          "Movie",
					Name:          entry.Title,
					SortName:      strings.ToLower(entry.Title),
					OriginalTitle: entry.Original,
					Overview:      entry.Overview,
					Year:          entry.Year,
					Rating:        entry.Rating,
					Genres:        entry.Genres,
					Studios:       entry.Studios,
					TMDBID:        entry.ID,
					PosterFile:    entry.Poster,
					BackdropFile:  entry.Backdrop,
					DateCreated:   created,
					ParentID:      moviesViewID,
					RunTimeTicks:  int64(90 * 60 * embyTicksPerSecond),
				}
				movieMap[key] = m
				cat.byID[m.ID] = m
				cat.movies = append(cat.movies, m)
				cat.childrenByID[moviesViewID] = append(cat.childrenByID[moviesViewID], m)
			}
			if ppeelist.IsVideo(entry.Name) {
				entries := nameIdx.Entries(entry.Dir)
				var sz int64
				for _, ne := range entries {
					if ne.Name == entry.Name {
						sz = ne.Size
						break
					}
				}
				addSource(m, realPath, entry.Name, entry.Dir, sz, entries)
			} else {
				entries := nameIdx.Entries(realPath)
				for _, ne := range entries {
					if !ne.Dir && ppeelist.IsVideo(ne.Name) {
						addSource(m, stdpath.Join(realPath, ne.Name), ne.Name, realPath, ne.Size, entries)
					}
				}
			}
			continue
		}
		if entry.Kind == "tv" {
			show := ensureShow(entry)
			sNum := entry.Season
			if sNum == 0 {
				sNum = ppeelist.SeasonOf(entry.Name)
			}
			mt := time.Now()
			if entry.At > 0 {
				mt = time.Unix(entry.At, 0)
			}
			addEpisodesFromDir(show, realPath, sNum, mt, 0)
		}
	}

	sort.Slice(cat.movies, func(i, j int) bool { return cat.movies[i].DateCreated.After(cat.movies[j].DateCreated) })
	sort.Slice(cat.series, func(i, j int) bool { return cat.series[i].DateCreated.After(cat.series[j].DateCreated) })
	for showID := range cat.seasonsByShow {
		sort.Slice(cat.seasonsByShow[showID], func(i, j int) bool {
			return cat.seasonsByShow[showID][i].IndexNumber < cat.seasonsByShow[showID][j].IndexNumber
		})
	}
	for sid := range cat.epsBySeason {
		sort.Slice(cat.epsBySeason[sid], func(i, j int) bool {
			return cat.epsBySeason[sid][i].IndexNumber < cat.epsBySeason[sid][j].IndexNumber
		})
	}
	for showID := range cat.epsByShow {
		sort.Slice(cat.epsByShow[showID], func(i, j int) bool {
			a, b := cat.epsByShow[showID][i], cat.epsByShow[showID][j]
			if a.ParentIndexNumber != b.ParentIndexNumber {
				return a.ParentIndexNumber < b.ParentIndexNumber
			}
			return a.IndexNumber < b.IndexNumber
		})
	}
	return cat
}

// ------------------------------------------------------------------ DTO serialization with live UserData

type embyUserData struct {
	PlaybackPositionTicks int64   `json:"PlaybackPositionTicks"`
	PlayedPercentage      float64 `json:"PlayedPercentage,omitempty"`
	PlayCount             int     `json:"PlayCount"`
	IsFavorite            bool    `json:"IsFavorite"`
	Played                bool    `json:"Played"`
	UnplayedItemCount     *int    `json:"UnplayedItemCount,omitempty"`
	LastPlayedDate        string  `json:"LastPlayedDate,omitempty"`
}

func computeItemWatch(item *embyItem, watchMap map[string]ppeelist.WatchEntry) (entry ppeelist.WatchEntry, found bool) {
	for _, ms := range item.MediaSources {
		if e, ok := watchMap[ms.ShownPath]; ok {
			if !found || e.At > entry.At {
				entry = e
				found = true
			}
		}
	}
	return entry, found
}

func isEmbyEntryPlayed(e ppeelist.WatchEntry) bool {
	if e.Done {
		return true
	}
	return e.Duration >= 60 && e.Time/e.Duration >= 0.9
}

func buildUserData(item *embyItem, cat *embyCatalog, watchMap map[string]ppeelist.WatchEntry) embyUserData {
	if item.Type == "Series" || item.Type == "Season" {
		var eps []*embyItem
		if item.Type == "Series" {
			eps = cat.epsByShow[item.ID]
		} else {
			eps = cat.epsBySeason[item.ID]
		}
		unplayed := 0
		var lastAt int64
		for _, ep := range eps {
			e, ok := computeItemWatch(ep, watchMap)
			if ok && e.At > lastAt {
				lastAt = e.At
			}
			if !ok || !isEmbyEntryPlayed(e) {
				unplayed++
			}
		}
		ud := embyUserData{
			Played:            len(eps) > 0 && unplayed == 0,
			UnplayedItemCount: &unplayed,
		}
		if lastAt > 0 {
			ud.LastPlayedDate = time.UnixMilli(lastAt).UTC().Format(time.RFC3339)
		}
		return ud
	}

	e, ok := computeItemWatch(item, watchMap)
	if !ok {
		return embyUserData{}
	}
	played := isEmbyEntryPlayed(e)
	ud := embyUserData{
		Played: played,
	}
	if e.At > 0 {
		ud.LastPlayedDate = time.UnixMilli(e.At).UTC().Format(time.RFC3339)
	}
	if played {
		ud.PlayCount = 1
		ud.PlayedPercentage = 100
		ud.PlaybackPositionTicks = 0
		return ud
	}
	if e.Time >= 15 && e.Duration > 0 {
		ud.PlaybackPositionTicks = int64(e.Time * embyTicksPerSecond)
		ud.PlayedPercentage = (e.Time / e.Duration) * 100
	}
	return ud
}

func buildMediaSourceDTOs(item *embyItem, base, token string) []gin.H {
	out := make([]gin.H, 0, len(item.MediaSources))
	for _, ms := range item.MediaSources {
		streams := []gin.H{
			{"Type": "Video", "Index": 0, "IsDefault": true},
		}
		for _, sub := range ms.Subtitles {
			subURL := fmt.Sprintf("/emby/Videos/%s/%s/Subtitles/%d/Stream.%s?api_key=%s",
				item.ID, ms.ID, sub.Index, sub.Codec, url.QueryEscape(token))
			streams = append(streams, gin.H{
				"Type":                  "Subtitle",
				"Index":                 sub.Index,
				"Codec":                 sub.Codec,
				"Language":              sub.Lang,
				"DisplayTitle":          sub.Title,
				"IsExternal":            true,
				"IsTextSubtitleStream":  true,
				"SupportsExternalStream": true,
				"DeliveryMethod":        "External",
				"DeliveryUrl":           subURL,
			})
		}
		streamURL := fmt.Sprintf("/emby/Videos/%s/stream?static=true&MediaSourceId=%s&api_key=%s",
			item.ID, ms.ID, url.QueryEscape(token))
		out = append(out, gin.H{
			"Id":                      ms.ID,
			"Name":                    ms.Name,
			"Path":                    ms.ShownPath,
			"Container":               ms.Container,
			"Size":                    ms.Size,
			"Protocol":                "Http",
			"Type":                    "Default",
			"SupportsDirectPlay":      true,
			"SupportsDirectStream":    true,
			"SupportsTranscoding":     false,
			"DirectStreamUrl":         streamURL,
			"IsInfiniteStream":        false,
			"RequiresOpening":         false,
			"RequiresClosing":         false,
			"RunTimeTicks":            item.RunTimeTicks,
			"MediaStreams":            streams,
			"DefaultAudioStreamIndex": 0,
		})
		_ = base
	}
	return out
}

func serializeEmbyItem(item *embyItem, cat *embyCatalog, watchMap map[string]ppeelist.WatchEntry, base, token string, includeSources bool) gin.H {
	sid := embyServerID()
	isFolder := item.Type == "CollectionFolder" || item.Type == "Series" || item.Type == "Season"
	mediaType := "Video"
	if isFolder {
		mediaType = ""
	}
	imageTags := gin.H{}
	if item.PosterFile != "" {
		imageTags["Primary"] = embyHashID("img:" + item.PosterFile)[:12]
	}
	backdropTags := []string{}
	if item.BackdropFile != "" {
		backdropTags = append(backdropTags, embyHashID("bd:"+item.BackdropFile)[:12])
	}
	dto := gin.H{
		"Id":                item.ID,
		"Name":              item.Name,
		"SortName":          item.SortName,
		"ServerId":          sid,
		"Type":              item.Type,
		"IsFolder":          isFolder,
		"MediaType":         mediaType,
		"Overview":          item.Overview,
		"OriginalTitle":     item.OriginalTitle,
		"ProductionYear":    item.Year,
		"CommunityRating":   item.Rating,
		"Genres":            item.Genres,
		"DateCreated":       item.DateCreated.UTC().Format(time.RFC3339),
		"RunTimeTicks":      item.RunTimeTicks,
		"ImageTags":         imageTags,
		"BackdropImageTags": backdropTags,
		"UserData":          buildUserData(item, cat, watchMap),
		"CanDownload":       !isFolder,
	}
	if item.CollectionType != "" {
		dto["CollectionType"] = item.CollectionType
	}
	if item.ParentID != "" {
		dto["ParentId"] = item.ParentID
	}
	if item.SeriesID != "" {
		dto["SeriesId"] = item.SeriesID
		dto["SeriesName"] = item.SeriesName
	}
	if item.SeasonID != "" {
		dto["SeasonId"] = item.SeasonID
		dto["SeasonName"] = item.SeasonName
	}
	if item.IndexNumber > 0 {
		dto["IndexNumber"] = item.IndexNumber
	}
	if item.ParentIndexNumber > 0 {
		dto["ParentIndexNumber"] = item.ParentIndexNumber
	}
	if item.TMDBID > 0 {
		dto["ProviderIds"] = gin.H{"Tmdb": strconv.Itoa(item.TMDBID)}
	}
	if includeSources && len(item.MediaSources) > 0 {
		dto["MediaSources"] = buildMediaSourceDTOs(item, base, token)
	}
	if item.Type == "Episode" && len(item.MediaSources) > 0 {
		if ch := embyChaptersForEpisode(context.Background(), item, includeSources); len(ch) > 0 {
			dto["Chapters"] = ch
		}
	}
	return dto
}

func embyChaptersForEpisode(parent context.Context, item *embyItem, allowCloud bool) []gin.H {
	if item == nil || len(item.MediaSources) == 0 {
		return nil
	}
	realPath := item.MediaSources[0].RealPath
	if realPath == "" || isPrivateOrLockedRealPath(realPath) {
		return nil
	}
	durSec := float64(item.RunTimeTicks) / embyTicksPerSecond
	store := ppeelist.Segments(flags.DataDir)
	seg := store.ResolveForScope("", realPath, durSec)
	if allowCloud && seg.Intro == nil && item.TMDBID > 0 {
		poster := posters().CachedPosterForPath(realPath)
		if poster != nil && poster.ID > 0 {
			cCtx, cancel := context.WithTimeout(parent, 2500*time.Millisecond)
			q := buildCloudSegmentQuery(cCtx, realPath, poster, durSec)
			store.ResolveAndCacheCloud(cCtx, realPath, q)
			cancel()
			seg = store.ResolveForScope("", realPath, durSec)
		}
	}
	return buildEmbyChapterDTOs(seg)
}

func buildEmbyChapterDTOs(seg ppeelist.MediaSegments) []gin.H {
	type mark struct {
		ticks int64
		name  string
		kind  string
	}
	var raw []mark
	add := func(sec float64, name, kind string) {
		if sec < 0 {
			sec = 0
		}
		raw = append(raw, mark{ticks: int64(sec * embyTicksPerSecond), name: name, kind: kind})
	}
	if seg.Intro != nil && seg.Intro.End > seg.Intro.Start+8 {
		add(seg.Intro.Start, "Intro", "IntroStart")
		add(seg.Intro.End, "Main", "IntroEnd")
	}
	if seg.Outro != nil && seg.Outro.Start > 60 {
		add(seg.Outro.Start, "Credits", "CreditsStart")
	}
	if len(raw) == 0 && len(seg.Chapters) > 0 {
		for _, ch := range seg.Chapters {
			name := ch.Title
			if name == "" {
				name = "Chapter"
			}
			marker := "Chapter"
			switch ch.Kind {
			case "intro":
				marker = "IntroStart"
			case "outro":
				marker = "CreditsStart"
			}
			add(ch.Start, name, marker)
		}
	}
	if len(raw) == 0 {
		return nil
	}
	sort.SliceStable(raw, func(i, j int) bool { return raw[i].ticks < raw[j].ticks })
	out := make([]gin.H, 0, len(raw))
	for _, m := range raw {
		out = append(out, gin.H{
			"StartPositionTicks": m.ticks,
			"Name":               m.name,
			"MarkerType":         m.kind,
		})
	}
	return out
}

// ------------------------------------------------------------------ active Emby sessions

type embySessionState struct {
	SessionID    string
	UserID       uint
	Client       string
	Device       string
	DeviceID     string
	ItemID       string
	RealPath     string
	ShownPath    string
	DurationSec  float64
	LastSec      float64
	LastTraktAt  int64
	LastTraktPct float64
	UpdatedAt    time.Time
}

var (
	embySessMu sync.Mutex
	embySess   = map[string]*embySessionState{}
)

func embyRecordExactProgress(user *model.User, item *embyItem, source embyMediaSource, client embyClientMeta, posTicks int64, isStop bool) ppeelist.WatchEntry {
	durSec := float64(item.RunTimeTicks) / embyTicksPerSecond
	if cur, ok := watching().All(user.ID)[source.ShownPath]; ok && cur.Duration >= 60 {
		durSec = cur.Duration
	}
	if durSec < 60 {
		durSec = 5400
	}
	sec := float64(posTicks) / embyTicksPerSecond
	if sec < 0 {
		sec = 0
	}
	sessKey := fmt.Sprintf("%d:%s", user.ID, client.DeviceID)
	now := time.Now()
	nowMs := now.UnixMilli()

	embySessMu.Lock()
	st := embySess[sessKey]
	if isStop && sec < 15 && st != nil && st.ItemID == item.ID {
		if st.LastSec >= 0.88*durSec {
			sec = durSec
		} else if st.LastSec >= 15 {
			sec = st.LastSec
		}
	}
	if isStop {
		delete(embySess, sessKey)
	} else {
		if st == nil || st.ItemID != item.ID {
			st = &embySessionState{
				SessionID: embyHashID("sess:" + sessKey),
				UserID:    user.ID,
				Client:    client.Client,
				Device:    client.Device,
				DeviceID:  client.DeviceID,
				ItemID:    item.ID,
				RealPath:  source.RealPath,
				ShownPath: source.ShownPath,
			}
			embySess[sessKey] = st
		}
		st.DurationSec = durSec
		if sec > 0 {
			st.LastSec = sec
		}
		st.UpdatedAt = now
	}
	shouldTrakt := isStop
	if !shouldTrakt && st != nil {
		pct := 0.0
		if durSec > 0 {
			pct = sec / durSec
		}
		if now.Unix()-st.LastTraktAt >= 45 || pct-st.LastTraktPct >= 0.03 || st.LastTraktPct-pct >= 0.03 {
			st.LastTraktAt = now.Unix()
			st.LastTraktPct = pct
			shouldTrakt = true
		}
	}
	embySessMu.Unlock()

	extWatch().SuppressPassive(user.ID, source.RealPath, 2*time.Hour)
	done := durSec > 0 && (durSec-sec < 25 || (durSec >= 300 && sec/durSec >= 0.9))
	if !done && sec < 15 {
		return ppeelist.WatchEntry{Time: sec, Duration: durSec, At: nowMs, Via: client.Client, Approx: false}
	}
	entry := ppeelist.WatchEntry{
		Time:     sec,
		Duration: durSec,
		At:       nowMs,
		Done:     done,
		Via:      client.Client,
		Approx:   false,
	}
	if done {
		entry.Time = durSec
	}
	_, accepted := watching().MergeForProfileAccepted(user.ID, "", map[string]ppeelist.WatchEntry{source.ShownPath: entry})
	if len(accepted) > 0 {
		notifyProgress(progressScope{user.ID, ""})
		lastStream.Store(now.Unix())
		if shouldTrakt && user.IsAdmin() {
			if owner, err := op.GetAdmin(); err == nil && owner != nil && owner.ID == user.ID {
				go traktOnProgress(context.Background(), map[string]ppeelist.WatchEntry{source.RealPath: accepted[source.ShownPath]})
			}
		}
	}
	return entry
}

// ------------------------------------------------------------------ main HTTP dispatcher

func setEmbyCORS(c *gin.Context) {
	c.Header("Access-Control-Allow-Origin", "*")
	c.Header("Access-Control-Allow-Headers", "Authorization, X-Emby-Authorization, X-Emby-Token, X-MediaBrowser-Token, Content-Type, Accept, Range")
	c.Header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, HEAD, OPTIONS")
}

func resolveEmbyAuth(c *gin.Context) (*model.User, embyClientMeta, bool) {
	meta := extractEmbyClient(c)
	rec, ok := embyTokens().verify(meta.Token)
	if !ok {
		c.Status(http.StatusUnauthorized)
		return nil, meta, false
	}
	user, err := op.GetUserById(rec.UserID)
	if err != nil || user == nil || user.Disabled || user.IsGuest() {
		c.Status(http.StatusUnauthorized)
		return nil, meta, false
	}
	return user, meta, true
}

func embyParseTypesSet(raw string) map[string]bool {
	out := map[string]bool{}
	for _, t := range strings.Split(raw, ",") {
		t = strings.ToLower(strings.TrimSpace(t))
		if t != "" {
			out[t] = true
		}
	}
	return out
}

func embyApplyPagination(items []*embyItem, startIndex, limit int) []*embyItem {
	if startIndex < 0 {
		startIndex = 0
	}
	if startIndex >= len(items) {
		return []*embyItem{}
	}
	end := len(items)
	if limit > 0 && startIndex+limit < end {
		end = startIndex + limit
	}
	return items[startIndex:end]
}

// ServeEmby handles /emby, /emby/*, and header-identified root Emby requests.
func ServeEmby(c *gin.Context) {
	setEmbyCORS(c)
	if c.Request.Method == http.MethodOptions {
		c.Status(http.StatusNoContent)
		return
	}

	p := normalizeEmbyPath(c.Request.URL.Path)
	low := strings.ToLower(p)
	segs := strings.Split(strings.TrimPrefix(p, "/"), "/")
	lowSegs := strings.Split(strings.TrimPrefix(low, "/"), "/")
	base := requestExternalBase(c)
	method := c.Request.Method

	// ---------------- Public discovery & authentication ----------------
	switch {
	case low == "/system/ping":
		c.String(http.StatusOK, "Emby Server")
		return
	case low == "/branding/configuration":
		c.JSON(http.StatusOK, gin.H{"LoginDisclaimer": "", "CustomCss": ""})
		return
	case low == "/system/info/public":
		c.JSON(http.StatusOK, gin.H{
			"LocalAddress":    base,
			"ServerName":      embySiteTitle(),
			"Version":         embyServerVersion,
			"ProductName":     "Emby Server",
			"OperatingSystem": "Linux",
			"Id":              embyServerID(),
		})
		return
	case low == "/users/public":
		c.JSON(http.StatusOK, []gin.H{})
		return
	case low == "/users/authenticatebyname" && method == http.MethodPost:
		handleEmbyLogin(c, base)
		return
	}

	// ---------------- Authenticated endpoints ----------------
	user, client, ok := resolveEmbyAuth(c)
	if !ok {
		return
	}
	cat := getOrBuildEmbyCatalog(user)
	watchMap := watching().All(user.ID)
	uidStr := strconv.FormatUint(uint64(user.ID), 10)
	sid := embyServerID()

	switch {
	case low == "/system/info":
		c.JSON(http.StatusOK, gin.H{
			"LocalAddress":        base,
			"ServerName":          embySiteTitle(),
			"Version":             embyServerVersion,
			"ProductName":         "Emby Server",
			"OperatingSystem":     "Linux",
			"Id":                  sid,
			"CanSelfRestart":      false,
			"CanSelfUpdate":       false,
			"SupportsLibraryMonitor": false,
		})
		return

	case (low == "/users/me" || (len(lowSegs) == 2 && lowSegs[0] == "users")) && method == http.MethodGet:
		c.JSON(http.StatusOK, embyUserDTO(user, sid))
		return

	case len(lowSegs) >= 1 && lowSegs[0] == "displaypreferences":
		if method == http.MethodGet {
			c.JSON(http.StatusOK, gin.H{"Id": "usersettings", "CustomPrefs": gin.H{}})
		} else {
			c.Status(http.StatusNoContent)
		}
		return

	case low == "/userviews" || (len(lowSegs) == 3 && lowSegs[0] == "users" && lowSegs[2] == "views"):
		items := make([]gin.H, 0, len(cat.views))
		for _, v := range cat.views {
			items = append(items, serializeEmbyItem(v, cat, watchMap, base, client.Token, false))
		}
		c.JSON(http.StatusOK, gin.H{"Items": items, "TotalRecordCount": len(items), "StartIndex": 0})
		return

	case low == "/items/resume" || (len(lowSegs) == 4 && lowSegs[0] == "users" && lowSegs[2] == "items" && lowSegs[3] == "resume"):
		handleEmbyResume(c, cat, watchMap, base, client.Token)
		return

	case low == "/items/latest" || (len(lowSegs) == 4 && lowSegs[0] == "users" && lowSegs[2] == "items" && lowSegs[3] == "latest"):
		handleEmbyLatest(c, cat, watchMap, base, client.Token)
		return

	case low == "/items" || (len(lowSegs) == 3 && lowSegs[0] == "users" && lowSegs[2] == "items"):
		handleEmbyItems(c, cat, watchMap, base, client.Token)
		return

	case len(lowSegs) == 2 && lowSegs[0] == "items":
		if it := cat.byID[segs[1]]; it != nil {
			c.JSON(http.StatusOK, serializeEmbyItem(it, cat, watchMap, base, client.Token, true))
		} else {
			c.Status(http.StatusNotFound)
		}
		return

	case len(lowSegs) == 4 && lowSegs[0] == "users" && lowSegs[2] == "items":
		if it := cat.byID[segs[3]]; it != nil {
			c.JSON(http.StatusOK, serializeEmbyItem(it, cat, watchMap, base, client.Token, true))
		} else {
			c.Status(http.StatusNotFound)
		}
		return

	case len(lowSegs) == 3 && lowSegs[0] == "items" && lowSegs[2] == "playbackinfo":
		if it := cat.byID[segs[1]]; it != nil && len(it.MediaSources) > 0 {
			c.JSON(http.StatusOK, gin.H{
				"MediaSources":  buildMediaSourceDTOs(it, base, client.Token),
				"PlaySessionId": randomHexBytes(8),
			})
		} else {
			c.Status(http.StatusNotFound)
		}
		return

	case low == "/shows/nextup":
		handleEmbyNextUp(c, cat, watchMap, base, client.Token)
		return

	case len(lowSegs) == 3 && lowSegs[0] == "shows" && lowSegs[2] == "seasons":
		list := cat.seasonsByShow[segs[1]]
		out := make([]gin.H, 0, len(list))
		for _, se := range list {
			out = append(out, serializeEmbyItem(se, cat, watchMap, base, client.Token, false))
		}
		c.JSON(http.StatusOK, gin.H{"Items": out, "TotalRecordCount": len(out), "StartIndex": 0})
		return

	case len(lowSegs) == 3 && lowSegs[0] == "shows" && lowSegs[2] == "episodes":
		handleEmbyEpisodes(c, segs[1], cat, watchMap, base, client.Token)
		return

	case low == "/search/hints":
		handleEmbySearchHints(c, cat)
		return

	case len(lowSegs) >= 4 && lowSegs[0] == "items" && lowSegs[2] == "images":
		handleEmbyImage(c, segs[1], lowSegs[3], cat)
		return

	case len(lowSegs) >= 2 && lowSegs[0] == "videos":
		handleEmbyVideoOrSub(c, user, segs, lowSegs, cat)
		return

	case low == "/sessions" && method == http.MethodGet:
		handleEmbySessionsList(c, user, uidStr)
		return

	case low == "/sessions/capabilities" || low == "/sessions/capabilities/full":
		c.Status(http.StatusNoContent)
		return

	case low == "/sessions/playing" && method == http.MethodPost:
		handleEmbySessionReport(c, user, client, cat, false, false)
		return

	case low == "/sessions/playing/progress" && method == http.MethodPost:
		handleEmbySessionReport(c, user, client, cat, false, true)
		return

	case low == "/sessions/playing/stopped" && method == http.MethodPost:
		handleEmbySessionReport(c, user, client, cat, true, false)
		return

	case len(lowSegs) >= 4 && lowSegs[0] == "users" && lowSegs[2] == "playingitems":
		itemID := segs[3]
		isStop := method == http.MethodDelete
		isProg := len(lowSegs) >= 5 && lowSegs[4] == "progress"
		posTicks, _ := strconv.ParseInt(c.Query("PositionTicks"), 10, 64)
		handleEmbyLegacyPlaying(c, user, client, cat, itemID, posTicks, isStop, isProg)
		return

	case len(lowSegs) == 4 && lowSegs[0] == "users" && lowSegs[2] == "playeditems":
		handleEmbyPlayedToggle(c, user, client, cat, segs[3], method != http.MethodDelete)
		return
	}

	c.JSON(http.StatusOK, gin.H{"Items": []gin.H{}, "TotalRecordCount": 0, "StartIndex": 0})
}

func embyUserDTO(user *model.User, serverID string) gin.H {
	return gin.H{
		"Name":                  user.Username,
		"Id":                    strconv.FormatUint(uint64(user.ID), 10),
		"ServerId":              serverID,
		"HasPassword":           true,
		"HasConfiguredPassword": true,
		"Policy": gin.H{
			"IsAdministrator":          user.IsAdmin(),
			"EnableAllFolders":         true,
			"EnableMediaPlayback":      true,
			"EnableVideoPlaybackTranscoding": false,
			"EnableAudioPlaybackTranscoding": false,
			"EnableContentDownloading": true,
		},
	}
}

func handleEmbyLogin(c *gin.Context, base string) {
	_ = base
	ip := c.ClientIP()
	if count, ok := model.LoginCache.Get(ip); ok && count >= model.DefaultMaxAuthRetries {
		model.LoginCache.Expire(ip, model.DefaultLockDuration)
		c.Status(http.StatusTooManyRequests)
		return
	}
	var req struct {
		Username string `json:"Username" form:"Username"`
		Pw       string `json:"Pw" form:"Pw"`
		Password string `json:"Password" form:"Password"`
	}
	_ = c.ShouldBind(&req)
	username := strings.TrimSpace(req.Username)
	password := req.Pw
	if password == "" {
		password = req.Password
	}
	user, err := op.GetUserByName(username)
	if err == nil {
		err = user.ValidateRawPassword(password)
		if err != nil && setting.GetBool(conf.LdapLoginEnabled) && user.AllowLdap {
			err = common.HandleLdapLogin(username, password)
		}
	}
	if err != nil || user == nil || user.Disabled || user.IsGuest() {
		count, _ := model.LoginCache.Get(ip)
		model.LoginCache.Set(ip, count+1)
		c.Status(http.StatusUnauthorized)
		return
	}
	model.LoginCache.Del(ip)
	client := extractEmbyClient(c)
	tok := embyTokens().issue(user, client.Client, client.Device, client.DeviceID)
	sid := embyServerID()
	uidStr := strconv.FormatUint(uint64(user.ID), 10)
	c.JSON(http.StatusOK, gin.H{
		"User":        embyUserDTO(user, sid),
		"AccessToken": tok,
		"ServerId":    sid,
		"SessionInfo": gin.H{
			"Id":                 embyHashID("sess:" + uidStr + ":" + client.DeviceID),
			"UserId":             uidStr,
			"UserName":           user.Username,
			"Client":             client.Client,
			"DeviceName":         client.Device,
			"DeviceId":           client.DeviceID,
			"ApplicationVersion": client.Version,
			"IsActive":           true,
		},
	})
}

func handleEmbyItems(c *gin.Context, cat *embyCatalog, watchMap map[string]ppeelist.WatchEntry, base, token string) {
	if rawIDs := strings.TrimSpace(c.Query("Ids")); rawIDs != "" {
		var list []*embyItem
		for _, id := range strings.Split(rawIDs, ",") {
			if it := cat.byID[strings.TrimSpace(id)]; it != nil {
				list = append(list, it)
			}
		}
		out := make([]gin.H, 0, len(list))
		for _, it := range list {
			out = append(out, serializeEmbyItem(it, cat, watchMap, base, token, true))
		}
		c.JSON(http.StatusOK, gin.H{"Items": out, "TotalRecordCount": len(out), "StartIndex": 0})
		return
	}

	parentID := strings.TrimSpace(c.Query("ParentId"))
	recursive := strings.EqualFold(c.Query("Recursive"), "true")
	typesSet := embyParseTypesSet(c.Query("IncludeItemTypes"))
	filtersSet := embyParseTypesSet(c.Query("Filters"))
	search := strings.ToLower(strings.TrimSpace(c.Query("SearchTerm")))
	startIdx, _ := strconv.Atoi(c.Query("StartIndex"))
	limit, _ := strconv.Atoi(c.Query("Limit"))

	var pool []*embyItem
	switch {
	case parentID != "" && !recursive:
		pool = cat.childrenByID[parentID]
	case parentID != "" && recursive:
		if parent := cat.byID[parentID]; parent != nil {
			switch parent.Type {
			case "CollectionFolder":
				if parent.CollectionType == "movies" {
					pool = cat.movies
				} else {
					if typesSet["episode"] && !typesSet["series"] {
						for _, sh := range cat.series {
							pool = append(pool, cat.epsByShow[sh.ID]...)
						}
					} else {
						pool = cat.series
					}
				}
			case "Series":
				pool = append(pool, cat.seasonsByShow[parent.ID]...)
				pool = append(pool, cat.epsByShow[parent.ID]...)
			case "Season":
				pool = cat.epsBySeason[parent.ID]
			}
		}
	default:
		pool = append(pool, cat.movies...)
		pool = append(pool, cat.series...)
		if typesSet["episode"] {
			for _, sh := range cat.series {
				pool = append(pool, cat.epsByShow[sh.ID]...)
			}
		}
		if typesSet["season"] {
			for _, sh := range cat.series {
				pool = append(pool, cat.seasonsByShow[sh.ID]...)
			}
		}
	}

	filtered := make([]*embyItem, 0, len(pool))
	for _, it := range pool {
		if len(typesSet) > 0 && !typesSet[strings.ToLower(it.Type)] {
			continue
		}
		if search != "" && !strings.Contains(strings.ToLower(it.Name+" "+it.OriginalTitle), search) {
			continue
		}
		if len(filtersSet) > 0 {
			ud := buildUserData(it, cat, watchMap)
			if filtersSet["isresumable"] && (ud.Played || ud.PlaybackPositionTicks <= 0) {
				continue
			}
			if filtersSet["isplayed"] && !ud.Played {
				continue
			}
			if filtersSet["isunplayed"] && ud.Played {
				continue
			}
		}
		filtered = append(filtered, it)
	}

	sortBy := strings.ToLower(c.Query("SortBy"))
	desc := strings.EqualFold(c.Query("SortOrder"), "Descending")
	if strings.Contains(sortBy, "sortname") || strings.Contains(sortBy, "name") {
		sort.SliceStable(filtered, func(i, j int) bool {
			if desc {
				return filtered[i].SortName > filtered[j].SortName
			}
			return filtered[i].SortName < filtered[j].SortName
		})
	} else if strings.Contains(sortBy, "rating") {
		sort.SliceStable(filtered, func(i, j int) bool {
			if desc {
				return filtered[i].Rating > filtered[j].Rating
			}
			return filtered[i].Rating < filtered[j].Rating
		})
	} else if strings.Contains(sortBy, "year") || strings.Contains(sortBy, "premieredate") {
		sort.SliceStable(filtered, func(i, j int) bool {
			if desc {
				return filtered[i].Year > filtered[j].Year
			}
			return filtered[i].Year < filtered[j].Year
		})
	} else if strings.Contains(sortBy, "datecreated") {
		sort.SliceStable(filtered, func(i, j int) bool {
			if desc {
				return filtered[i].DateCreated.After(filtered[j].DateCreated)
			}
			return filtered[i].DateCreated.Before(filtered[j].DateCreated)
		})
	}

	total := len(filtered)
	page := embyApplyPagination(filtered, startIdx, limit)
	out := make([]gin.H, 0, len(page))
	for _, it := range page {
		out = append(out, serializeEmbyItem(it, cat, watchMap, base, token, it.Type == "Movie" || it.Type == "Episode"))
	}
	c.JSON(http.StatusOK, gin.H{"Items": out, "TotalRecordCount": total, "StartIndex": startIdx})
}

func handleEmbyResume(c *gin.Context, cat *embyCatalog, watchMap map[string]ppeelist.WatchEntry, base, token string) {
	type resumable struct {
		it *embyItem
		at int64
	}
	var list []resumable
	for _, it := range cat.byID {
		if it.Type != "Movie" && it.Type != "Episode" {
			continue
		}
		e, ok := computeItemWatch(it, watchMap)
		if !ok || isEmbyEntryPlayed(e) || e.Time < 15 {
			continue
		}
		list = append(list, resumable{it: it, at: e.At})
	}
	sort.Slice(list, func(i, j int) bool { return list[i].at > list[j].at })
	limit, _ := strconv.Atoi(c.Query("Limit"))
	if limit > 0 && len(list) > limit {
		list = list[:limit]
	}
	out := make([]gin.H, 0, len(list))
	for _, r := range list {
		out = append(out, serializeEmbyItem(r.it, cat, watchMap, base, token, true))
	}
	c.JSON(http.StatusOK, gin.H{"Items": out, "TotalRecordCount": len(out), "StartIndex": 0})
}

func handleEmbyLatest(c *gin.Context, cat *embyCatalog, watchMap map[string]ppeelist.WatchEntry, base, token string) {
	parentID := strings.TrimSpace(c.Query("ParentId"))
	var pool []*embyItem
	if parent := cat.byID[parentID]; parent != nil && parent.Type == "CollectionFolder" {
		if parent.CollectionType == "movies" {
			pool = cat.movies
		} else {
			pool = cat.series
		}
	} else {
		pool = append(pool, cat.movies...)
		pool = append(pool, cat.series...)
		sort.Slice(pool, func(i, j int) bool { return pool[i].DateCreated.After(pool[j].DateCreated) })
	}
	limit, _ := strconv.Atoi(c.Query("Limit"))
	if limit <= 0 {
		limit = 20
	}
	if len(pool) > limit {
		pool = pool[:limit]
	}
	out := make([]gin.H, 0, len(pool))
	for _, it := range pool {
		out = append(out, serializeEmbyItem(it, cat, watchMap, base, token, false))
	}
	// Emby /Items/Latest returns a bare JSON array, not {Items: []}.
	c.JSON(http.StatusOK, out)
}

func handleEmbyEpisodes(c *gin.Context, showID string, cat *embyCatalog, watchMap map[string]ppeelist.WatchEntry, base, token string) {
	seasonID := strings.TrimSpace(c.Query("SeasonId"))
	seasonNum, hasSeasonNum := 0, false
	if raw := strings.TrimSpace(c.Query("Season")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil {
			seasonNum, hasSeasonNum = n, true
		}
	}
	var list []*embyItem
	if seasonID != "" {
		list = cat.epsBySeason[seasonID]
	} else {
		for _, ep := range cat.epsByShow[showID] {
			if hasSeasonNum && ep.ParentIndexNumber != seasonNum {
				continue
			}
			list = append(list, ep)
		}
	}
	out := make([]gin.H, 0, len(list))
	for _, ep := range list {
		out = append(out, serializeEmbyItem(ep, cat, watchMap, base, token, true))
	}
	c.JSON(http.StatusOK, gin.H{"Items": out, "TotalRecordCount": len(out), "StartIndex": 0})
}

func handleEmbyNextUp(c *gin.Context, cat *embyCatalog, watchMap map[string]ppeelist.WatchEntry, base, token string) {
	seriesFilter := strings.TrimSpace(c.Query("SeriesId"))
	type nextEntry struct {
		ep *embyItem
		at int64
	}
	var list []nextEntry
	for _, sh := range cat.series {
		if seriesFilter != "" && sh.ID != seriesFilter {
			continue
		}
		eps := cat.epsByShow[sh.ID]
		if len(eps) == 0 {
			continue
		}
		highestPlayedIdx := -1
		var latestAt int64
		for i, ep := range eps {
			e, ok := computeItemWatch(ep, watchMap)
			if !ok {
				continue
			}
			if e.At > latestAt {
				latestAt = e.At
			}
			if isEmbyEntryPlayed(e) {
				highestPlayedIdx = i
			}
		}
		if highestPlayedIdx < 0 || highestPlayedIdx+1 >= len(eps) {
			continue
		}
		next := eps[highestPlayedIdx+1]
		if e, ok := computeItemWatch(next, watchMap); ok && isEmbyEntryPlayed(e) {
			continue
		}
		list = append(list, nextEntry{ep: next, at: latestAt})
	}
	sort.Slice(list, func(i, j int) bool { return list[i].at > list[j].at })
	limit, _ := strconv.Atoi(c.Query("Limit"))
	if limit > 0 && len(list) > limit {
		list = list[:limit]
	}
	out := make([]gin.H, 0, len(list))
	for _, ne := range list {
		out = append(out, serializeEmbyItem(ne.ep, cat, watchMap, base, token, true))
	}
	c.JSON(http.StatusOK, gin.H{"Items": out, "TotalRecordCount": len(out), "StartIndex": 0})
}

func handleEmbySearchHints(c *gin.Context, cat *embyCatalog) {
	q := strings.ToLower(strings.TrimSpace(c.Query("SearchTerm")))
	var hints []gin.H
	if q != "" {
		for _, it := range append(append([]*embyItem{}, cat.movies...), cat.series...) {
			if strings.Contains(strings.ToLower(it.Name+" "+it.OriginalTitle), q) {
				hints = append(hints, gin.H{
					"ItemId":         it.ID,
					"Id":             it.ID,
					"Name":           it.Name,
					"Type":           it.Type,
					"ProductionYear": it.Year,
				})
			}
		}
	}
	c.JSON(http.StatusOK, gin.H{"SearchHints": hints, "TotalRecordCount": len(hints)})
}

func handleEmbyImage(c *gin.Context, itemID, imgKind string, cat *embyCatalog) {
	it := cat.byID[itemID]
	if it == nil {
		c.Status(http.StatusNotFound)
		return
	}
	file := it.PosterFile
	size := "w500"
	if imgKind == "backdrop" && it.BackdropFile != "" {
		file = it.BackdropFile
		size = "w1280"
	}
	if file == "" {
		c.Status(http.StatusNotFound)
		return
	}
	if imgPath, _ := posters().CachedImage(file); imgPath != "" {
		c.Header("Cache-Control", "public, max-age=86400")
		c.File(imgPath)
		return
	}
	c.Redirect(http.StatusFound, posterURL(size, file))
}

func handleEmbyVideoOrSub(c *gin.Context, user *model.User, segs, lowSegs []string, cat *embyCatalog) {
	itemID := segs[1]
	it := cat.byID[itemID]
	if it == nil || len(it.MediaSources) == 0 {
		c.Status(http.StatusNotFound)
		return
	}
	// Subtitle route: /Videos/{id}/{msid}/Subtitles/{idx}/[0/]Stream.{ext}
	if len(lowSegs) >= 6 && lowSegs[3] == "subtitles" {
		msID := segs[2]
		subIdx, err := strconv.Atoi(segs[4])
		if err != nil {
			c.Status(http.StatusNotFound)
			return
		}
		var ms *embyMediaSource
		for i := range it.MediaSources {
			if it.MediaSources[i].ID == msID {
				ms = &it.MediaSources[i]
				break
			}
		}
		if ms == nil {
			c.Status(http.StatusNotFound)
			return
		}
		for _, sub := range ms.Subtitles {
			if sub.Index == subIdx {
				if isPrivateOrLockedRealPath(sub.RealPath) {
					c.Status(http.StatusForbidden)
					return
				}
				raw, err := fetchNormalizedSubBytes(c.Request.Context(), sub.RealPath)
				if err != nil {
					c.Status(http.StatusBadGateway)
					return
				}
				c.Header("Content-Type", "text/plain; charset=utf-8")
				c.Header("Cache-Control", "no-store")
				c.Data(http.StatusOK, "text/plain; charset=utf-8", raw)
				return
			}
		}
		c.Status(http.StatusNotFound)
		return
	}

	// Video 302 direct play route: /Videos/{id}/stream* | /original* | /{msid}/stream*
	msID := strings.TrimSpace(c.Query("MediaSourceId"))
	if msID == "" && len(lowSegs) >= 4 && strings.HasPrefix(lowSegs[3], "stream") {
		msID = segs[2]
	}
	ms := it.MediaSources[0]
	if msID != "" {
		for _, cand := range it.MediaSources {
			if cand.ID == msID {
				ms = cand
				break
			}
		}
	}
	if isPrivateOrLockedRealPath(ms.RealPath) {
		c.Status(http.StatusForbidden)
		return
	}
	meta, err := op.GetNearestMeta(ms.RealPath)
	if (err != nil && !errors.Is(errors.Cause(err), errs.MetaNotFound)) || !webCanAccess(user, meta, ms.RealPath, "") {
		c.Status(http.StatusForbidden)
		return
	}
	link, _, err := fs.Link(c.Request.Context(), ms.RealPath, model.LinkArgs{
		IP:       c.ClientIP(),
		Header:   c.Request.Header,
		Redirect: true,
	})
	if err != nil || link == nil || link.URL == "" {
		c.Status(http.StatusBadGateway)
		return
	}
	defer link.Close()
	extWatch().SuppressPassive(user.ID, ms.RealPath, 2*time.Hour)
	lastStream.Store(time.Now().Unix())
	c.Header("Cache-Control", "no-store")
	c.Redirect(http.StatusFound, link.URL)
}

func handleEmbySessionsList(c *gin.Context, user *model.User, uidStr string) {
	embySessMu.Lock()
	defer embySessMu.Unlock()
	out := make([]gin.H, 0)
	for _, s := range embySess {
		if s.UserID != user.ID && !user.IsAdmin() {
			continue
		}
		out = append(out, gin.H{
			"Id":           s.SessionID,
			"UserId":       uidStr,
			"UserName":     user.Username,
			"Client":       s.Client,
			"DeviceName":   s.Device,
			"DeviceId":     s.DeviceID,
			"IsActive":     true,
			"LastActivityDate": s.UpdatedAt.UTC().Format(time.RFC3339),
			"PlayState": gin.H{
				"PositionTicks": int64(s.LastSec * embyTicksPerSecond),
				"PlayMethod":    "DirectStream",
			},
		})
	}
	c.JSON(http.StatusOK, out)
}

func findEmbyItemAndSource(cat *embyCatalog, itemID, msID string) (*embyItem, embyMediaSource, bool) {
	it := cat.byID[itemID]
	if it == nil || len(it.MediaSources) == 0 {
		return nil, embyMediaSource{}, false
	}
	if msID != "" {
		for _, ms := range it.MediaSources {
			if ms.ID == msID {
				return it, ms, true
			}
		}
	}
	return it, it.MediaSources[0], true
}

func handleEmbySessionReport(c *gin.Context, user *model.User, client embyClientMeta, cat *embyCatalog, isStop, isProgress bool) {
	_ = isProgress
	var req struct {
		ItemID        string `json:"ItemId"`
		MediaSourceID string `json:"MediaSourceId"`
		PositionTicks int64  `json:"PositionTicks"`
	}
	_ = c.ShouldBindJSON(&req)
	it, ms, ok := findEmbyItemAndSource(cat, strings.TrimSpace(req.ItemID), strings.TrimSpace(req.MediaSourceID))
	if !ok {
		c.Status(http.StatusNoContent)
		return
	}
	if isPrivateOrLockedRealPath(ms.RealPath) {
		c.Status(http.StatusForbidden)
		return
	}
	embyRecordExactProgress(user, it, ms, client, req.PositionTicks, isStop)
	c.Status(http.StatusNoContent)
}

func handleEmbyLegacyPlaying(c *gin.Context, user *model.User, client embyClientMeta, cat *embyCatalog, itemID string, posTicks int64, isStop, isProgress bool) {
	_ = isProgress
	it, ms, ok := findEmbyItemAndSource(cat, itemID, strings.TrimSpace(c.Query("MediaSourceId")))
	if !ok {
		c.Status(http.StatusNoContent)
		return
	}
	if isPrivateOrLockedRealPath(ms.RealPath) {
		c.Status(http.StatusForbidden)
		return
	}
	embyRecordExactProgress(user, it, ms, client, posTicks, isStop)
	c.Status(http.StatusNoContent)
}

func handleEmbyPlayedToggle(c *gin.Context, user *model.User, client embyClientMeta, cat *embyCatalog, itemID string, played bool) {
	it := cat.byID[itemID]
	if it == nil {
		c.Status(http.StatusNotFound)
		return
	}
	now := time.Now()
	nowMs := now.UnixMilli()
	var targets []embyMediaSource
	switch it.Type {
	case "Movie", "Episode":
		targets = append(targets, it.MediaSources...)
	case "Season":
		for _, ep := range cat.epsBySeason[it.ID] {
			targets = append(targets, ep.MediaSources...)
		}
	case "Series":
		for _, ep := range cat.epsByShow[it.ID] {
			targets = append(targets, ep.MediaSources...)
		}
	}
	traktBatch := map[string]ppeelist.WatchEntry{}
	changed := false
	for _, ms := range targets {
		if isPrivateOrLockedRealPath(ms.RealPath) {
			continue
		}
		dur := float64(it.RunTimeTicks) / embyTicksPerSecond
		if cur, ok := watching().All(user.ID)[ms.ShownPath]; ok && cur.Duration >= 60 {
			dur = cur.Duration
		}
		if dur < 60 {
			dur = 2700
		}
		entry := ppeelist.WatchEntry{
			Time:     0,
			Duration: dur,
			At:       nowMs,
			Done:     false,
			Via:      client.Client,
			Approx:   false,
		}
		if played {
			entry.Time = dur
			entry.Done = true
		}
		if saved, ok := watching().ForceSetForProfile(user.ID, "", ms.ShownPath, entry); ok {
			changed = true
			if played {
				traktBatch[ms.RealPath] = saved
			}
		}
	}
	if changed {
		notifyProgress(progressScope{user.ID, ""})
		if len(traktBatch) > 0 && user.IsAdmin() {
			if owner, err := op.GetAdmin(); err == nil && owner != nil && owner.ID == user.ID {
				go traktOnProgress(context.Background(), traktBatch)
			}
		}
	}
	watchMap := watching().All(user.ID)
	c.JSON(http.StatusOK, buildUserData(it, cat, watchMap))
}
