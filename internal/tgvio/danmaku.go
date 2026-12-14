package tgvio

import (
	"bytes"
	"compress/flate"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net"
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
	"unicode/utf8"
)

const (
	danmakuCacheTTL      = 12 * time.Hour
	danmakuMaxExternal   = 15000
	danmakuMaxRoomItems  = 2000
	danmakuMaxTextRunes  = 100
	danmakuDefaultUA     = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
	dandanOfficialBase   = "https://api.dandanplay.net"
)

// DanmakuConfig stores danmaku provider configuration (write-only secrets).
type DanmakuConfig struct {
	Enabled         bool   `json:"enabled"`
	BilibiliEnabled bool   `json:"bilibili_enabled"`
	CustomAPIURL    string `json:"custom_api_url,omitempty"`
	DandanAppID     string `json:"dandan_app_id,omitempty"`
	DandanAppSecret string `json:"dandan_app_secret,omitempty"`
	ChConvert       int    `json:"ch_convert"`
}

// DanmakuAdminStatus is the safe view returned to admin settings UI.
type DanmakuAdminStatus struct {
	Enabled          bool   `json:"enabled"`
	BilibiliEnabled  bool   `json:"bilibili_enabled"`
	CustomAPIURL     string `json:"custom_api_url,omitempty"`
	DandanAppID      string `json:"dandan_app_id,omitempty"`
	DandanSecretSet  bool   `json:"dandan_secret_set"`
	DandanSecretHint string `json:"dandan_secret_hint,omitempty"`
	ChConvert        int    `json:"ch_convert"`
}

// DanmakuPatch updates DanmakuConfig fields; nil pointers keep existing values.
type DanmakuPatch struct {
	Enabled         *bool   `json:"enabled"`
	BilibiliEnabled *bool   `json:"bilibili_enabled"`
	CustomAPIURL    *string `json:"custom_api_url"`
	DandanAppID     *string `json:"dandan_app_id"`
	DandanAppSecret *string `json:"dandan_app_secret"`
	ChConvert       *int    `json:"ch_convert"`
}

// DanmakuItem is a single弹幕 comment.
type DanmakuItem struct {
	Time   float64 `json:"t"`
	Mode   int     `json:"m,omitempty"`
	Color  int     `json:"c,omitempty"`
	Text   string  `json:"text"`
	Source string  `json:"src,omitempty"`
	Author string  `json:"u,omitempty"`
}

// DanmakuEpisode is one selectable episode returned by a provider search.
type DanmakuEpisode struct {
	Key     string `json:"key"`
	Title   string `json:"title"`
	Episode int    `json:"episode,omitempty"`
}

// DanmakuAnime is a title match with its episodes.
type DanmakuAnime struct {
	Title    string           `json:"title"`
	Source   string           `json:"source"`
	Episodes []DanmakuEpisode `json:"episodes"`
}

// DanmakuMatch describes the active matched source for a video.
type DanmakuMatch struct {
	Key          string `json:"key"`
	Anime        string `json:"anime"`
	EpisodeTitle string `json:"episode_title"`
	Source       string `json:"source"`
	Count        int    `json:"count"`
}

// DanmakuIdentity describes the media inferred from path + cached TMDB poster.
type DanmakuIdentity struct {
	Title    string
	AltTitle string
	TMDBID   int
	IsMovie  bool
	Season   int
	Episode  int
}

type danmakuBinding struct {
	Key          string `json:"key"`
	Anime        string `json:"anime"`
	EpisodeTitle string `json:"episode_title"`
	Source       string `json:"source"`
	UpdatedAt    int64  `json:"at"`
}

type danmakuDiskCache struct {
	At           int64         `json:"at"`
	Anime        string        `json:"anime"`
	EpisodeTitle string        `json:"episode_title"`
	Source       string        `json:"source"`
	Items        []DanmakuItem `json:"items"`
}

type DanmakuStore struct {
	dir         string
	cfgPath     string
	bindPath    string
	cacheDir    string
	roomDir     string
	mu          sync.Mutex
	cfg         DanmakuConfig
	bindings    map[string]danmakuBinding
	http        *http.Client
	biliBase    string
	dandanBase  string
	buvid3      string
	buvid3At    time.Time
}

var (
	danmakuOnce sync.Once
	danmakuInst *DanmakuStore
)

// Danmaku returns the process-wide danmaku store rooted in <dataDir>/tgvio/danmaku.
func Danmaku(dataDir string) *DanmakuStore {
	danmakuOnce.Do(func() {
		danmakuInst = NewDanmakuStore(filepath.Join(dataDir, "tgvio", "danmaku"), nil)
	})
	return danmakuInst
}

// NewDanmakuStore creates an isolated danmaku store (used in tests and singleton init).
func NewDanmakuStore(dir string, client *http.Client) *DanmakuStore {
	if client == nil {
		client = newSafeNotifyClient()
		client.Timeout = 12 * time.Second
	}
	s := &DanmakuStore{
		dir:        dir,
		cfgPath:    filepath.Join(dir, "config.json"),
		bindPath:   filepath.Join(dir, "bindings.json"),
		cacheDir:   filepath.Join(dir, "cache"),
		roomDir:    filepath.Join(dir, "rooms"),
		cfg:        DanmakuConfig{Enabled: true, BilibiliEnabled: true, ChConvert: 1},
		bindings:   map[string]danmakuBinding{},
		http:       client,
		biliBase:   "https://api.bilibili.com",
		dandanBase: dandanOfficialBase,
	}
	if alt := strings.TrimSpace(Env("TGVIO_BILI_BASE", "")); alt != "" {
		s.biliBase = strings.TrimRight(alt, "/")
	}
	if alt := strings.TrimSpace(Env("TGVIO_DANDAN_BASE", "")); alt != "" {
		s.dandanBase = strings.TrimRight(alt, "/")
	}
	if raw, err := os.ReadFile(s.cfgPath); err == nil {
		_ = json.Unmarshal(raw, &s.cfg)
	}
	if raw, err := os.ReadFile(s.bindPath); err == nil {
		_ = json.Unmarshal(raw, &s.bindings)
	}
	return s
}

func (s *DanmakuStore) Config() DanmakuConfig {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.cfg
}

func (s *DanmakuStore) Status() DanmakuAdminStatus {
	s.mu.Lock()
	defer s.mu.Unlock()
	return DanmakuAdminStatus{
		Enabled:          s.cfg.Enabled,
		BilibiliEnabled:  s.cfg.BilibiliEnabled,
		CustomAPIURL:     s.cfg.CustomAPIURL,
		DandanAppID:      s.cfg.DandanAppID,
		DandanSecretSet:  s.cfg.DandanAppSecret != "",
		DandanSecretHint: maskDanmakuSecret(s.cfg.DandanAppSecret),
		ChConvert:        s.cfg.ChConvert,
	}
}

func (s *DanmakuStore) UpdateConfig(p DanmakuPatch) (DanmakuAdminStatus, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	next := s.cfg
	if p.Enabled != nil {
		next.Enabled = *p.Enabled
	}
	if p.BilibiliEnabled != nil {
		next.BilibiliEnabled = *p.BilibiliEnabled
	}
	if p.CustomAPIURL != nil {
		u := strings.TrimRight(strings.TrimSpace(*p.CustomAPIURL), "/")
		if u != "" {
			if err := validateExternalHTTPURL(u); err != nil {
				return DanmakuAdminStatus{}, err
			}
		}
		next.CustomAPIURL = u
	}
	if p.DandanAppID != nil {
		next.DandanAppID = strings.TrimSpace(*p.DandanAppID)
	}
	if p.DandanAppSecret != nil {
		next.DandanAppSecret = strings.TrimSpace(*p.DandanAppSecret)
	}
	if p.ChConvert != nil {
		c := *p.ChConvert
		if c < 0 || c > 2 {
			c = 1
		}
		next.ChConvert = c
	}
	if err := os.MkdirAll(s.dir, 0o700); err != nil {
		return DanmakuAdminStatus{}, err
	}
	raw, err := json.MarshalIndent(next, "", "  ")
	if err != nil {
		return DanmakuAdminStatus{}, err
	}
	if err := writeAtomic(s.cfgPath, raw); err != nil {
		return DanmakuAdminStatus{}, err
	}
	s.cfg = next
	return DanmakuAdminStatus{
		Enabled:          s.cfg.Enabled,
		BilibiliEnabled:  s.cfg.BilibiliEnabled,
		CustomAPIURL:     s.cfg.CustomAPIURL,
		DandanAppID:      s.cfg.DandanAppID,
		DandanSecretSet:  s.cfg.DandanAppSecret != "",
		DandanSecretHint: maskDanmakuSecret(s.cfg.DandanAppSecret),
		ChConvert:        s.cfg.ChConvert,
	}, nil
}

func maskDanmakuSecret(s string) string {
	if len(s) < 6 {
		return ""
	}
	return "…" + s[len(s)-4:]
}

func validateExternalHTTPURL(raw string) error {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return errors.New("请输入有效的 http:// 或 https:// 地址")
	}
	host := strings.ToLower(parsed.Hostname())
	if host == "localhost" || strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".internal") {
		return errors.New("出于安全限制，不允许配置本机或内网地址")
	}
	if ip := net.ParseIP(host); ip != nil && isBlockedNotifyIP(ip) {
		return errors.New("出于安全限制，不允许配置本机或内网地址")
	}
	return nil
}

func writeAtomic(target string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
		return err
	}
	tmp := target + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, target)
}

var (
	reBiliBV   = regexp.MustCompile(`(?i)\b(BV[0-9A-Za-z]{10})\b`)
	reBiliEP   = regexp.MustCompile(`(?i)\bep(\d{4,12})\b`)
	reBiliSS   = regexp.MustCompile(`(?i)\bss(\d{3,12})\b`)
	reBiliCID  = regexp.MustCompile(`(?i)\bcid[:=](\d{4,14})\b`)
	reStripTag = regexp.MustCompile(`<[^>]+>`)
)

// ParseDanmakuIdentity infers title, season, and episode from realPath + optional cached TMDB poster.
func ParseDanmakuIdentity(realPath string, poster *Poster) DanmakuIdentity {
	fileBase := strings.TrimSuffix(stdpath.Base(realPath), stdpath.Ext(realPath))
	parentBase := stdpath.Base(stdpath.Dir(realPath))
	id := DanmakuIdentity{Season: 1, Episode: 1}
	if poster != nil {
		id.Title = strings.TrimSpace(poster.Title)
		id.AltTitle = strings.TrimSpace(poster.Original)
		id.TMDBID = poster.ID
		id.IsMovie = poster.Kind == "movie"
		if poster.Season > 0 {
			id.Season = poster.Season
		}
	}
	if id.Title == "" {
		q, _, _, _ := CleanName(fileBase)
		if q == "" && parentBase != "" && parentBase != "/" {
			q, _, _, _ = CleanName(parentBase)
		}
		id.Title = strings.TrimSpace(q)
	}
	if s := SeasonOf(parentBase); s > 0 {
		id.Season = s
	}
	if m := epSxxEyy.FindStringSubmatch(fileBase); m != nil {
		if sv, err := strconv.Atoi(m[1]); err == nil && sv >= 0 {
			id.Season = sv
		}
		if ev, err := strconv.Atoi(m[2]); err == nil && ev > 0 {
			id.Episode = ev
		}
		return id
	}
	if m := epSeasonNum.FindStringSubmatch(fileBase); m != nil {
		if sv, err := strconv.Atoi(m[1]); err == nil && sv >= 0 {
			id.Season = sv
		}
		if ev, err := strconv.Atoi(m[2]); err == nil && ev > 0 {
			id.Episode = ev
		}
		return id
	}
	for _, re := range []*regexp.Regexp{epCN, epTag, epBracket, epDash} {
		if m := re.FindStringSubmatch(fileBase); m != nil {
			if ev, err := strconv.Atoi(m[1]); err == nil && ev > 0 {
				id.Episode = ev
				return id
			}
		}
	}
	return id
}

// Match resolves danmaku for realPath using bindings, enabled providers, and local room comments.
func (s *DanmakuStore) Match(ctx context.Context, realPath string, poster *Poster) (DanmakuMatch, []DanmakuItem, error) {
	room := s.LoadRoom(realPath)
	cfg := s.Config()
	if !cfg.Enabled {
		return DanmakuMatch{Count: len(room)}, room, nil
	}

	// 1. Check saved manual binding first.
	s.mu.Lock()
	bound, hasBinding := s.bindings[realPath]
	s.mu.Unlock()
	if hasBinding && bound.Key != "" {
		items, meta, err := s.CommentsByKey(ctx, realPath, bound.Key, false)
		if err == nil {
			if meta.Anime == "" {
				meta.Anime = bound.Anime
			}
			if meta.EpisodeTitle == "" {
				meta.EpisodeTitle = bound.EpisodeTitle
			}
			return meta, items, nil
		}
	}

	// 2. Auto-match from identity.
	id := ParseDanmakuIdentity(realPath, poster)
	if id.Title == "" {
		return DanmakuMatch{Count: len(room)}, room, nil
	}
	animes, err := s.Search(ctx, id.Title, id.TMDBID)
	if err != nil && len(animes) == 0 && id.AltTitle != "" && id.AltTitle != id.Title {
		animes, err = s.Search(ctx, id.AltTitle, id.TMDBID)
	}
	if len(animes) == 0 {
		return DanmakuMatch{Count: len(room)}, room, err
	}

	pickedAnime, pickedEp := pickBestDanmakuEpisode(animes, id)
	if pickedEp.Key == "" {
		return DanmakuMatch{Count: len(room)}, room, nil
	}
	items, meta, err := s.CommentsByKey(ctx, realPath, pickedEp.Key, false)
	if err != nil {
		return DanmakuMatch{Count: len(room)}, room, err
	}
	if meta.Anime == "" {
		meta.Anime = pickedAnime.Title
	}
	if meta.EpisodeTitle == "" {
		meta.EpisodeTitle = pickedEp.Title
	}
	return meta, items, nil
}

func pickBestDanmakuEpisode(animes []DanmakuAnime, id DanmakuIdentity) (DanmakuAnime, DanmakuEpisode) {
	bestScore := -1
	var bestAnime DanmakuAnime
	var bestEp DanmakuEpisode
	normTarget := strings.ToLower(strings.TrimSpace(id.Title))
	for _, anime := range animes {
		if len(anime.Episodes) == 0 {
			continue
		}
		score := 0
		normTitle := strings.ToLower(anime.Title)
		if normTitle == normTarget {
			score += 50
		} else if strings.Contains(normTitle, normTarget) || strings.Contains(normTarget, normTitle) {
			score += 25
		}
		if !id.IsMovie && id.Season > 1 {
			if strings.Contains(anime.Title, fmt.Sprintf("第%d季", id.Season)) ||
				strings.Contains(anime.Title, fmt.Sprintf("第%s季", cnSeasonLabel(id.Season))) ||
				strings.Contains(normTitle, fmt.Sprintf("season %d", id.Season)) ||
				strings.Contains(normTitle, fmt.Sprintf("s%d", id.Season)) {
				score += 30
			}
		} else if !id.IsMovie && id.Season == 1 {
			if !strings.Contains(anime.Title, "第2季") && !strings.Contains(anime.Title, "第二季") {
				score += 10
			}
		}
		var epMatch DanmakuEpisode
		for _, ep := range anime.Episodes {
			if ep.Episode == id.Episode {
				epMatch = ep
				score += 40
				break
			}
		}
		if epMatch.Key == "" && (id.IsMovie || len(anime.Episodes) == 1) {
			epMatch = anime.Episodes[0]
			score += 15
		}
		if epMatch.Key == "" && id.Episode > 0 && id.Episode <= len(anime.Episodes) {
			epMatch = anime.Episodes[id.Episode-1]
			score += 10
		}
		if epMatch.Key != "" && score > bestScore {
			bestScore = score
			bestAnime = anime
			bestEp = epMatch
		}
	}
	return bestAnime, bestEp
}

// Search queries configured danmaku providers (or resolves direct Bilibili BV/ep/ss links).
func (s *DanmakuStore) Search(ctx context.Context, query string, tmdbID int) ([]DanmakuAnime, error) {
	q := strings.TrimSpace(query)
	if q == "" {
		return nil, nil
	}
	cfg := s.Config()
	if !cfg.Enabled {
		return nil, nil
	}
	// Direct Bilibili URL / BV / ep / ss / cid input always resolves directly.
	if direct, ok, err := s.searchBiliDirect(ctx, q); ok {
		return direct, err
	}

	var out []DanmakuAnime
	var firstErr error
	if cfg.CustomAPIURL != "" {
		list, err := s.searchDanDanV2(ctx, cfg.CustomAPIURL, "custom", q, tmdbID, false)
		if err != nil && firstErr == nil {
			firstErr = err
		}
		out = append(out, list...)
	}
	if cfg.DandanAppID != "" && cfg.DandanAppSecret != "" {
		list, err := s.searchDanDanV2(ctx, s.dandanBase, "dandan", q, tmdbID, true)
		if err != nil && firstErr == nil {
			firstErr = err
		}
		out = append(out, list...)
	}
	if cfg.BilibiliEnabled && len(out) == 0 {
		list, err := s.searchBiliKeyword(ctx, q)
		if err != nil && firstErr == nil {
			firstErr = err
		}
		out = append(out, list...)
	}
	return out, firstErr
}

// CommentsByKey fetches external comments for key (cached on disk), optionally binds realPath,
// and merges local family room comments.
func (s *DanmakuStore) CommentsByKey(ctx context.Context, realPath, key string, bind bool) ([]DanmakuItem, DanmakuMatch, error) {
	room := s.LoadRoom(realPath)
	provider, rawID, animeHint, epHint := splitDanmakuKey(key)
	if provider == "" || rawID == "" {
		return room, DanmakuMatch{Count: len(room)}, errors.New("无效的弹幕源标识")
	}
	canonicalKey := provider + ":" + rawID

	var ext []DanmakuItem
	animeTitle, epTitle := animeHint, epHint
	if cached, ok := s.readCache(canonicalKey); ok {
		ext = cached.Items
		if animeTitle == "" {
			animeTitle = cached.Anime
		}
		if epTitle == "" {
			epTitle = cached.EpisodeTitle
		}
	} else {
		var err error
		switch provider {
		case "custom":
			cfg := s.Config()
			if cfg.CustomAPIURL == "" {
				return room, DanmakuMatch{Count: len(room)}, errors.New("未配置自定义弹幕服务地址")
			}
			ext, err = s.fetchDanDanV2Comments(ctx, cfg.CustomAPIURL, rawID, cfg.ChConvert, false)
		case "dandan":
			cfg := s.Config()
			if cfg.DandanAppID == "" || cfg.DandanAppSecret == "" {
				return room, DanmakuMatch{Count: len(room)}, errors.New("未配置弹弹play凭证")
			}
			ext, err = s.fetchDanDanV2Comments(ctx, s.dandanBase, rawID, cfg.ChConvert, true)
		case "bili":
			ext, err = s.fetchBiliComments(ctx, rawID)
		default:
			return room, DanmakuMatch{Count: len(room)}, fmt.Errorf("不支持的弹幕源: %s", provider)
		}
		if err != nil {
			return room, DanmakuMatch{Count: len(room)}, err
		}
		if len(ext) > danmakuMaxExternal {
			ext = ext[:danmakuMaxExternal]
		}
		s.writeCache(canonicalKey, danmakuDiskCache{
			At:           time.Now().Unix(),
			Anime:        animeTitle,
			EpisodeTitle: epTitle,
			Source:       provider,
			Items:        ext,
		})
	}

	if bind && realPath != "" {
		s.mu.Lock()
		s.bindings[realPath] = danmakuBinding{
			Key:          canonicalKey,
			Anime:        animeTitle,
			EpisodeTitle: epTitle,
			Source:       provider,
			UpdatedAt:    time.Now().Unix(),
		}
		raw, _ := json.MarshalIndent(s.bindings, "", "  ")
		s.mu.Unlock()
		_ = writeAtomic(s.bindPath, raw)
	}

	merged := make([]DanmakuItem, 0, len(ext)+len(room))
	merged = append(merged, ext...)
	merged = append(merged, room...)
	sort.Slice(merged, func(i, j int) bool { return merged[i].Time < merged[j].Time })
	return merged, DanmakuMatch{
		Key:          canonicalKey,
		Anime:        animeTitle,
		EpisodeTitle: epTitle,
		Source:       provider,
		Count:        len(merged),
	}, nil
}

func splitDanmakuKey(key string) (provider, id, anime, ep string) {
	parts := strings.Split(key, "|")
	head := parts[0]
	idx := strings.IndexByte(head, ':')
	if idx <= 0 {
		return "", "", "", ""
	}
	provider = head[:idx]
	id = head[idx+1:]
	if len(parts) > 1 {
		anime = parts[1]
	}
	if len(parts) > 2 {
		ep = parts[2]
	}
	return
}

func (s *DanmakuStore) cachePath(key string) string {
	sum := sha256.Sum256([]byte(key))
	return filepath.Join(s.cacheDir, hex.EncodeToString(sum[:])+".json.gz")
}

func (s *DanmakuStore) readCache(key string) (danmakuDiskCache, bool) {
	f, err := os.Open(s.cachePath(key))
	if err != nil {
		return danmakuDiskCache{}, false
	}
	defer f.Close()
	zr, err := gzip.NewReader(f)
	if err != nil {
		return danmakuDiskCache{}, false
	}
	defer zr.Close()
	var c danmakuDiskCache
	if err := json.NewDecoder(zr).Decode(&c); err != nil {
		return danmakuDiskCache{}, false
	}
	if time.Since(time.Unix(c.At, 0)) > danmakuCacheTTL {
		return danmakuDiskCache{}, false
	}
	return c, true
}

func (s *DanmakuStore) writeCache(key string, c danmakuDiskCache) {
	if err := os.MkdirAll(s.cacheDir, 0o700); err != nil {
		return
	}
	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	if err := json.NewEncoder(zw).Encode(c); err != nil {
		return
	}
	_ = zw.Close()
	_ = writeAtomic(s.cachePath(key), buf.Bytes())
}

func (s *DanmakuStore) roomPath(realPath string) string {
	sum := sha256.Sum256([]byte(stdpath.Clean(realPath)))
	return filepath.Join(s.roomDir, hex.EncodeToString(sum[:])+".json")
}

// LoadRoom reads locally sent family/user danmaku for realPath.
func (s *DanmakuStore) LoadRoom(realPath string) []DanmakuItem {
	if realPath == "" {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	raw, err := os.ReadFile(s.roomPath(realPath))
	if err != nil {
		return nil
	}
	var out []DanmakuItem
	_ = json.Unmarshal(raw, &out)
	return out
}

// AppendRoom validates and persists a user-submitted danmaku to the local room file.
func (s *DanmakuStore) AppendRoom(realPath string, item DanmakuItem) (DanmakuItem, error) {
	text := strings.TrimSpace(strings.Map(func(r rune) rune {
		if r < 32 && r != '\t' {
			return -1
		}
		return r
	}, item.Text))
	if text == "" {
		return DanmakuItem{}, errors.New("弹幕内容不能为空")
	}
	if utf8.RuneCountInString(text) > danmakuMaxTextRunes {
		runes := []rune(text)
		text = string(runes[:danmakuMaxTextRunes])
	}
	if item.Time < 0 || item.Time > 86400 {
		return DanmakuItem{}, errors.New("弹幕时间超出有效范围")
	}
	mode := item.Mode
	if mode != 1 && mode != 4 && mode != 5 {
		mode = 1
	}
	color := item.Color
	if color <= 0 || color > 0xFFFFFF {
		color = 0xFFFFFF
	}
	clean := DanmakuItem{
		Time:   float64(int(item.Time*10)) / 10,
		Mode:   mode,
		Color:  color,
		Text:   text,
		Source: "room",
		Author: strings.TrimSpace(item.Author),
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	p := s.roomPath(realPath)
	var list []DanmakuItem
	if raw, err := os.ReadFile(p); err == nil {
		_ = json.Unmarshal(raw, &list)
	}
	list = append(list, clean)
	if len(list) > danmakuMaxRoomItems {
		list = list[len(list)-danmakuMaxRoomItems:]
	}
	sort.Slice(list, func(i, j int) bool { return list[i].Time < list[j].Time })
	raw, err := json.Marshal(list)
	if err != nil {
		return DanmakuItem{}, err
	}
	if err := writeAtomic(p, raw); err != nil {
		return DanmakuItem{}, err
	}
	return clean, nil
}

// TestConnection verifies configured upstream danmaku sources.
func (s *DanmakuStore) TestConnection(ctx context.Context) (string, error) {
	cfg := s.Config()
	if cfg.CustomAPIURL != "" {
		list, err := s.searchDanDanV2(ctx, cfg.CustomAPIURL, "custom", "葬送的芙莉莲", 0, false)
		if err != nil {
			return "", fmt.Errorf("自定义弹幕源连接失败: %w", err)
		}
		return fmt.Sprintf("自定义弹幕源正常（返回 %d 条结果）", len(list)), nil
	}
	if cfg.DandanAppID != "" && cfg.DandanAppSecret != "" {
		list, err := s.searchDanDanV2(ctx, s.dandanBase, "dandan", "葬送的芙莉莲", 0, true)
		if err != nil {
			return "", fmt.Errorf("弹弹play官方接口连接失败: %w", err)
		}
		return fmt.Sprintf("弹弹play官方接口正常（返回 %d 条结果）", len(list)), nil
	}
	if cfg.BilibiliEnabled {
		list, err := s.searchBiliKeyword(ctx, "葬送的芙莉莲")
		if err != nil {
			return "", fmt.Errorf("B 站内置弹幕源连接失败: %w", err)
		}
		return fmt.Sprintf("B 站内置弹幕源正常（返回 %d 条结果）", len(list)), nil
	}
	return "当前未启用任何外网弹幕源（仅使用本地/家庭弹幕）", nil
}

// --- DanDanPlay v2 / danmu_api Client ---

func dandanSignature(appID, appSecret, apiPath string, ts int64) string {
	raw := appID + strconv.FormatInt(ts, 10) + apiPath + appSecret
	sum := sha256.Sum256([]byte(raw))
	return base64.StdEncoding.EncodeToString(sum[:])
}

func (s *DanmakuStore) doDanDanGet(ctx context.Context, base, apiPath, rawQuery string, sign bool) ([]byte, error) {
	target := strings.TrimRight(base, "/") + apiPath
	if rawQuery != "" {
		target += "?" + rawQuery
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", danmakuDefaultUA)
	req.Header.Set("Accept", "application/json")
	if sign {
		cfg := s.Config()
		ts := time.Now().Unix()
		req.Header.Set("X-AppId", cfg.DandanAppID)
		req.Header.Set("X-Timestamp", strconv.FormatInt(ts, 10))
		req.Header.Set("X-Signature", dandanSignature(cfg.DandanAppID, cfg.DandanAppSecret, apiPath, ts))
	}
	resp, err := s.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 400 {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return body, nil
}

func (s *DanmakuStore) searchDanDanV2(ctx context.Context, base, srcName, query string, tmdbID int, sign bool) ([]DanmakuAnime, error) {
	v := url.Values{}
	v.Set("anime", query)
	if tmdbID > 0 && srcName == "dandan" {
		v.Set("tmdbId", strconv.Itoa(tmdbID))
	}
	body, err := s.doDanDanGet(ctx, base, "/api/v2/search/episodes", v.Encode(), sign)
	if err != nil {
		return nil, err
	}
	var parsed struct {
		Animes []struct {
			AnimeTitle string `json:"animeTitle"`
			Episodes   []struct {
				EpisodeID    json.Number `json:"episodeId"`
				EpisodeTitle string      `json:"episodeTitle"`
			} `json:"episodes"`
		} `json:"animes"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, err
	}
	out := make([]DanmakuAnime, 0, len(parsed.Animes))
	for _, a := range parsed.Animes {
		eps := make([]DanmakuEpisode, 0, len(a.Episodes))
		for idx, ep := range a.Episodes {
			idStr := ep.EpisodeID.String()
			if idStr == "" {
				continue
			}
			epNum := extractEpisodeNum(ep.EpisodeTitle, idx+1)
			eps = append(eps, DanmakuEpisode{
				Key:     fmt.Sprintf("%s:%s|%s|%s", srcName, idStr, sanitizePipe(a.AnimeTitle), sanitizePipe(ep.EpisodeTitle)),
				Title:   ep.EpisodeTitle,
				Episode: epNum,
			})
		}
		if len(eps) > 0 {
			out = append(out, DanmakuAnime{Title: a.AnimeTitle, Source: srcName, Episodes: eps})
		}
	}
	return out, nil
}

func (s *DanmakuStore) fetchDanDanV2Comments(ctx context.Context, base, episodeID string, chConvert int, sign bool) ([]DanmakuItem, error) {
	apiPath := "/api/v2/comment/" + url.PathEscape(episodeID)
	v := url.Values{}
	v.Set("withRelated", "true")
	if chConvert > 0 {
		v.Set("chConvert", strconv.Itoa(chConvert))
	}
	body, err := s.doDanDanGet(ctx, base, apiPath, v.Encode(), sign)
	if err != nil {
		return nil, err
	}
	trimmed := bytes.TrimSpace(body)
	if len(trimmed) > 0 && trimmed[0] == '<' {
		return parseBilibiliXML(trimmed, "custom")
	}
	var parsed struct {
		Comments []struct {
			P string `json:"p"`
			M string `json:"m"`
		} `json:"comments"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, err
	}
	out := make([]DanmakuItem, 0, len(parsed.Comments))
	for _, c := range parsed.Comments {
		item, ok := parseDanmakuP(c.P, c.M, "dandan")
		if ok {
			out = append(out, item)
		}
	}
	return out, nil
}

// --- Bilibili Client ---

func (s *DanmakuStore) getBuvid3(ctx context.Context) string {
	s.mu.Lock()
	if s.buvid3 != "" && time.Since(s.buvid3At) < 6*time.Hour {
		v := s.buvid3
		s.mu.Unlock()
		return v
	}
	s.mu.Unlock()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.biliBase+"/x/frontend/finger/spi", nil)
	if err != nil {
		return ""
	}
	req.Header.Set("User-Agent", danmakuDefaultUA)
	resp, err := s.http.Do(req)
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	var parsed struct {
		Data struct {
			B3 string `json:"b_3"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&parsed); err == nil && parsed.Data.B3 != "" {
		s.mu.Lock()
		s.buvid3 = parsed.Data.B3
		s.buvid3At = time.Now()
		s.mu.Unlock()
		return parsed.Data.B3
	}
	return ""
}

func (s *DanmakuStore) biliGet(ctx context.Context, rawURL, referer string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", danmakuDefaultUA)
	if referer != "" {
		req.Header.Set("Referer", referer)
	}
	if b3 := s.getBuvid3(ctx); b3 != "" {
		req.Header.Set("Cookie", "buvid3="+b3)
	}
	resp, err := s.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 400 {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return body, nil
}

func (s *DanmakuStore) searchBiliDirect(ctx context.Context, q string) ([]DanmakuAnime, bool, error) {
	if m := reBiliCID.FindStringSubmatch(q); m != nil {
		cid := m[1]
		return []DanmakuAnime{{
			Title:    "B 站直连弹幕",
			Source:   "bili",
			Episodes: []DanmakuEpisode{{Key: fmt.Sprintf("bili:%s|B站弹幕|CID %s", cid, cid), Title: "CID " + cid, Episode: 1}},
		}}, true, nil
	}
	if m := reBiliBV.FindStringSubmatch(q); m != nil {
		bvid := m[1]
		body, err := s.biliGet(ctx, s.biliBase+"/x/player/pagelist?bvid="+url.QueryEscape(bvid), "https://www.bilibili.com/")
		if err != nil {
			return nil, true, err
		}
		var parsed struct {
			Data []struct {
				CID  int64  `json:"cid"`
				Page int    `json:"page"`
				Part string `json:"part"`
			} `json:"data"`
		}
		if err := json.Unmarshal(body, &parsed); err != nil {
			return nil, true, err
		}
		eps := make([]DanmakuEpisode, 0, len(parsed.Data))
		for _, p := range parsed.Data {
			if p.CID <= 0 {
				continue
			}
			title := strings.TrimSpace(fmt.Sprintf("P%d %s", p.Page, p.Part))
			eps = append(eps, DanmakuEpisode{
				Key:     fmt.Sprintf("bili:%d|%s|%s", p.CID, bvid, sanitizePipe(title)),
				Title:   title,
				Episode: p.Page,
			})
		}
		if len(eps) == 0 {
			return nil, true, nil
		}
		return []DanmakuAnime{{Title: bvid, Source: "bili", Episodes: eps}}, true, nil
	}
	var seasonURL string
	if m := reBiliEP.FindStringSubmatch(q); m != nil {
		seasonURL = s.biliBase + "/pgc/view/web/season?ep_id=" + m[1]
	} else if m := reBiliSS.FindStringSubmatch(q); m != nil {
		seasonURL = s.biliBase + "/pgc/view/web/season?season_id=" + m[1]
	}
	if seasonURL == "" {
		return nil, false, nil
	}
	anime, err := s.fetchBiliSeason(ctx, seasonURL)
	if err != nil {
		return nil, true, err
	}
	if len(anime.Episodes) == 0 {
		return nil, true, nil
	}
	return []DanmakuAnime{anime}, true, nil
}

func (s *DanmakuStore) fetchBiliSeason(ctx context.Context, seasonURL string) (DanmakuAnime, error) {
	body, err := s.biliGet(ctx, seasonURL, "https://www.bilibili.com/")
	if err != nil {
		return DanmakuAnime{}, err
	}
	var parsed struct {
		Result struct {
			SeasonTitle string `json:"season_title"`
			Title       string `json:"title"`
			Episodes    []struct {
				ID        int64  `json:"id"`
				CID       int64  `json:"cid"`
				Title     string `json:"title"`
				LongTitle string `json:"long_title"`
			} `json:"episodes"`
		} `json:"result"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return DanmakuAnime{}, err
	}
	showTitle := strings.TrimSpace(parsed.Result.Title)
	if showTitle == "" {
		showTitle = strings.TrimSpace(parsed.Result.SeasonTitle)
	}
	eps := make([]DanmakuEpisode, 0, len(parsed.Result.Episodes))
	for i, ep := range parsed.Result.Episodes {
		if ep.CID <= 0 {
			continue
		}
		epTitle := strings.TrimSpace(ep.Title + " " + ep.LongTitle)
		if epTitle == "" {
			epTitle = fmt.Sprintf("第 %d 集", i+1)
		}
		epNum := extractEpisodeNum(ep.Title, i+1)
		eps = append(eps, DanmakuEpisode{
			Key:     fmt.Sprintf("bili:%d|%s|%s", ep.CID, sanitizePipe(showTitle), sanitizePipe(epTitle)),
			Title:   epTitle,
			Episode: epNum,
		})
	}
	return DanmakuAnime{Title: showTitle, Source: "bili", Episodes: eps}, nil
}

func (s *DanmakuStore) searchBiliKeyword(ctx context.Context, query string) ([]DanmakuAnime, error) {
	var out []DanmakuAnime
	var firstErr error
	for _, st := range []string{"media_bangumi", "media_ft"} {
		u := fmt.Sprintf("%s/x/web-interface/search/type?search_type=%s&keyword=%s",
			s.biliBase, st, url.QueryEscape(query))
		body, err := s.biliGet(ctx, u, "https://search.bilibili.com/")
		if err != nil {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		var parsed struct {
			Data struct {
				Result []struct {
					SeasonID int64  `json:"season_id"`
					Title    string `json:"title"`
				} `json:"result"`
			} `json:"data"`
		}
		if err := json.Unmarshal(body, &parsed); err != nil {
			continue
		}
		for i, item := range parsed.Data.Result {
			if i >= 3 || item.SeasonID <= 0 {
				break
			}
			anime, err := s.fetchBiliSeason(ctx, fmt.Sprintf("%s/pgc/view/web/season?season_id=%d", s.biliBase, item.SeasonID))
			if err == nil && len(anime.Episodes) > 0 {
				if anime.Title == "" {
					anime.Title = strings.TrimSpace(reStripTag.ReplaceAllString(item.Title, ""))
				}
				out = append(out, anime)
			}
		}
		if len(out) > 0 {
			break
		}
	}
	return out, firstErr
}

func (s *DanmakuStore) fetchBiliComments(ctx context.Context, cid string) ([]DanmakuItem, error) {
	raw, err := s.biliGet(ctx, s.biliBase+"/x/v1/dm/list.so?oid="+url.QueryEscape(cid), "https://www.bilibili.com/")
	if err != nil {
		return nil, err
	}
	xmlBytes := decompressDanmakuBytes(raw)
	return parseBilibiliXML(xmlBytes, "bili")
}

func decompressDanmakuBytes(raw []byte) []byte {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return nil
	}
	if trimmed[0] == '<' {
		return trimmed
	}
	if len(raw) >= 2 && raw[0] == 0x1f && raw[1] == 0x8b {
		if zr, err := gzip.NewReader(bytes.NewReader(raw)); err == nil {
			defer zr.Close()
			if out, err := io.ReadAll(io.LimitReader(zr, 12<<20)); err == nil {
				return out
			}
		}
	}
	fr := flate.NewReader(bytes.NewReader(raw))
	defer fr.Close()
	if out, err := io.ReadAll(io.LimitReader(fr, 12<<20)); err == nil && len(out) > 0 {
		return out
	}
	return raw
}

func parseBilibiliXML(raw []byte, src string) ([]DanmakuItem, error) {
	dec := xml.NewDecoder(bytes.NewReader(raw))
	dec.Strict = false
	var out []DanmakuItem
	for {
		tok, err := dec.Token()
		if err != nil {
			if errors.Is(err, io.EOF) {
				break
			}
			if len(out) > 0 {
				break
			}
			return nil, err
		}
		se, ok := tok.(xml.StartElement)
		if !ok || se.Name.Local != "d" {
			continue
		}
		var pVal string
		for _, attr := range se.Attr {
			if attr.Name.Local == "p" {
				pVal = attr.Value
				break
			}
		}
		var text string
		if err := dec.DecodeElement(&text, &se); err != nil {
			continue
		}
		if item, ok := parseDanmakuP(pVal, text, src); ok {
			out = append(out, item)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Time < out[j].Time })
	return out, nil
}

func parseDanmakuP(pStr, text, src string) (DanmakuItem, bool) {
	clean := strings.TrimSpace(text)
	if clean == "" {
		return DanmakuItem{}, false
	}
	parts := strings.Split(pStr, ",")
	if len(parts) < 3 {
		return DanmakuItem{}, false
	}
	t, err := strconv.ParseFloat(strings.TrimSpace(parts[0]), 64)
	if err != nil || t < 0 {
		return DanmakuItem{}, false
	}
	mode, _ := strconv.Atoi(strings.TrimSpace(parts[1]))
	if mode != 1 && mode != 4 && mode != 5 {
		mode = 1
	}
	color := 0xFFFFFF
	if len(parts) >= 4 {
		// Bilibili XML: time,mode,fontSize,color,...
		if c, err := strconv.Atoi(strings.TrimSpace(parts[3])); err == nil && c > 0 && c <= 0xFFFFFF {
			color = c
		}
	} else if c, err := strconv.Atoi(strings.TrimSpace(parts[2])); err == nil && c > 100 && c <= 0xFFFFFF {
		// DanDanPlay v2 JSON: time,mode,color[,user]
		color = c
	}
	return DanmakuItem{
		Time:   t,
		Mode:   mode,
		Color:  color,
		Text:   clean,
		Source: src,
	}, true
}

func sanitizePipe(s string) string {
	return strings.ReplaceAll(strings.TrimSpace(s), "|", " ")
}

var reFirstDigits = regexp.MustCompile(`\d+`)

func extractEpisodeNum(title string, fallback int) int {
	trimmed := strings.TrimSpace(title)
	if n, err := strconv.Atoi(trimmed); err == nil && n > 0 {
		return n
	}
	if m := reFirstDigits.FindString(trimmed); m != "" {
		if n, err := strconv.Atoi(m); err == nil && n > 0 && n < 2000 {
			return n
		}
	}
	return fallback
}
