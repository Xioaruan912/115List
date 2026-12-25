package ppeelist

import (
	"bytes"
	"compress/flate"
	"compress/gzip"
	"compress/zlib"
	"context"
	"crypto/md5"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"math"
	"math/big"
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
	"unicode"
	"unicode/utf8"
)

const (
	danmakuCacheTTL      = 12 * time.Hour
	danmakuMaxExternal   = 15000
	danmakuMaxRoomItems  = 2000
	danmakuMaxTextRunes  = 100
	danmakuDefaultUA     = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
	dandanOfficialBase   = "https://api.dandanplay.net"
	renrenTVSecret       = "cf65GPholnICgyw1xbrpA79XVkizOdMq"
	renrenTVDeviceID     = "tWEtIN7JG2DTDkBBigvj6A%3D%3D"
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
	Key          string `json:"key"`
	Title        string `json:"title"`
	Episode      int    `json:"episode,omitempty"`
	DurationSec  int    `json:"duration_sec,omitempty"`
	DanmakuCount int    `json:"danmaku_count,omitempty"`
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
	Title       string
	SeriesTitle string
	AltTitle    string
	TMDBID      int
	IsMovie     bool
	IsExtra     bool
	Season      int
	Episode     int
}

type danmakuBinding struct {
	Key          string   `json:"key"`
	Keys         []string `json:"keys,omitempty"`
	Anime        string   `json:"anime"`
	EpisodeTitle string   `json:"episode_title"`
	Source       string   `json:"source"`
	UpdatedAt    int64    `json:"at"`
}

type danmakuDiskCache struct {
	At           int64         `json:"at"`
	Anime        string        `json:"anime"`
	EpisodeTitle string        `json:"episode_title"`
	Source       string        `json:"source"`
	Items        []DanmakuItem `json:"items"`
}

type DanmakuStore struct {
	dir               string
	cfgPath           string
	bindPath          string
	cacheDir          string
	roomDir           string
	mu                sync.Mutex
	cfg               DanmakuConfig
	bindings          map[string]danmakuBinding
	http              *http.Client
	localHTTP         *http.Client
	localAPIURL       string
	biliBase          string
	kan360Base        string
	renrenSearchBase  string
	renrenDetailBases []string
	renrenDanmuBases  []string
	iqiyiSearchBase   string
	iqiyiAlbumBase    string
	iqiyiBulletBase   string
	tencentSearchBase string
	tencentBarrageBase string
	dandanBase        string
	dandanMirrorBase  string
	buvid3            string
	buvid4            string
	buvid3At          time.Time
	wbiMixin          string
	wbiAt             time.Time
}

var (
	danmakuOnce sync.Once
	danmakuInst *DanmakuStore
)

// Danmaku returns the process-wide danmaku store rooted in <dataDir>/tgvio/danmaku.
func Danmaku(dataDir string) *DanmakuStore {
	danmakuOnce.Do(func() {
		danmakuInst = NewDanmakuStore(DataDir(dataDir, "danmaku"), nil)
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
		dir:                dir,
		cfgPath:            filepath.Join(dir, "config.json"),
		bindPath:           filepath.Join(dir, "bindings.json"),
		cacheDir:           filepath.Join(dir, "cache"),
		roomDir:            filepath.Join(dir, "rooms"),
		cfg:                DanmakuConfig{Enabled: true, BilibiliEnabled: true, ChConvert: 1},
		bindings:           map[string]danmakuBinding{},
		http:               client,
		localHTTP:          &http.Client{Timeout: 12 * time.Second},
		localAPIURL:        strings.TrimRight(strings.TrimSpace(Env("DANMAKU_LOCAL_URL")), "/"),
		biliBase:           "https://api.bilibili.com",
		kan360Base:         "https://api.so.360kan.com",
		renrenSearchBase:   "https://api.pleasfun.com",
		renrenDetailBases:  []string{"https://api.gorafie.com", "https://api.pleasfun.com", "https://api.cluuid.cn"},
		renrenDanmuBases:   []string{"https://static-dm.qwdjapp.com", "https://static-dm.lequkeji.com", "https://static-dm.rrmj.plus"},
		iqiyiSearchBase:    "https://mesh.if.iqiyi.com",
		iqiyiAlbumBase:     "https://pcw-api.iqiyi.com",
		iqiyiBulletBase:    "https://cmts.iqiyi.com",
		tencentSearchBase:  "https://pbaccess.video.qq.com",
		tencentBarrageBase: "https://dm.video.qq.com",
		dandanBase:         dandanOfficialBase,
		dandanMirrorBase:   "https://api.danmaku.weeblify.app",
	}
	if alt := strings.TrimSpace(Env("BILI_BASE")); alt != "" {
		s.biliBase = strings.TrimRight(alt, "/")
	}
	if alt := strings.TrimSpace(Env("DANDAN_BASE")); alt != "" {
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
	reBiliBV       = regexp.MustCompile(`(?i)\b(BV[0-9A-Za-z]{10})\b`)
	reBiliEP       = regexp.MustCompile(`(?i)\bep(\d{4,12})\b`)
	reBiliSS       = regexp.MustCompile(`(?i)\bss(\d{3,12})\b`)
	reBiliCID      = regexp.MustCompile(`(?i)\bcid[:=](\d{4,14})\b`)
	reStripTag     = regexp.MustCompile(`<[^>]+>`)
	reSeasonCNTail = regexp.MustCompile(`[\s·:：\-]*第\s*([0-9]+|[一二三四五六七八九十百]+)\s*[季部](?:[\s·:：\-]+.*)?$`)
	reSeasonENTail = regexp.MustCompile(`(?i)[\s·:：\-]*(?:season|s)\s*0?(\d{1,2})(?:[\s·:：\-]+.*)?$`)
	reExtraDirOrFile = regexp.MustCompile(`(?i)(?:^|[\s/\\._\-\[\(【])(?:featurettes?|extras?|bonus|behind[\s._-]*the[\s._-]*scenes|menus?|ncop\d*|nced\d*|pv\d*|cm\d*|sp\d*|trailers?|samples?|特典|花絮|菜单|预告|特别篇)(?:$|[\s/\\._\-\]\)】])`)
	reYearToken      = regexp.MustCompile(`^(?:19|20)\d{2}$`)
	reEpSplitFirst   = regexp.MustCompile(`^(\d{1,4})\s*[（(]?(?:上|前|前篇)[)）]?$`)
	reEpSplitRest    = regexp.MustCompile(`^(\d{1,4})\s*[（(]?(?:中|下|后|后篇)[)）]?$`)
	reBracketHead  = regexp.MustCompile(`^\s*【[^】]{1,20}】\s*`)
	reBracketTail   = regexp.MustCompile(`\s*【[^】]{1,24}】\s*from\s+\w+\s*$`)
	reYearParen     = regexp.MustCompile(`\s*[（(](?:19|20)\d{2}[)）]\s*$`)
	reDubSuffix     = regexp.MustCompile(`\s*(?:[（(]?(?:普通话|国语|粤语|中配|原声|日配|英文|英语)(?:版)?[)）]?)\s*$`)
	reSeqTechToken   = regexp.MustCompile(`(?i)\b(?:4k|2k|8k|1080p|720p|2160p|480p|60fps|120fps|10bit|8bit|5\.1|7\.1|h264|h265|x264|x265|hevc|avc|hdr10|dts|aac|bd|hd|uhd)\b`)
	reEditionSuffix  = regexp.MustCompile(`(?i)[\s:：·\-]*(?:(?:4k)?(?:导演剪辑|导剪|加长|未删减|重映|修复|剧场|蓝光|完整|高清|中字|重制|纪念|终极|特别)版|director'?s\s*cut|extended(?:\s+edition)?|unrated|remastered)\s*$`)
	reSeqCNPart      = regexp.MustCompile(`第\s*([0-9]{1,2}|[一二三四五六七八九十])\s*部`)
	reSeqCJKArabic  = regexp.MustCompile(`[\p{Han}]([1-9]|1[0-9])(?:$|[\s:：·\-/(_（\[【])`)
	reSeqWordArabic = regexp.MustCompile(`(?i)[\s:：·\-]+(?:part|vol\.?|chapter)?\s*([1-9]|1[0-9])(?:$|[\s:：·\-/(_（\[【])`)
	reSeqRomanASCII = regexp.MustCompile(`[\s:：·\-]+(?:[Pp]art\s+)?(II|III|IV|V|VI|VII|VIII|IX|X)(?:$|[\s:：·\-/(_（\[【])`)
)

func parseCNNumber(s string) int {
	s = strings.TrimSpace(s)
	if s == "" {
		return 0
	}
	if n, err := strconv.Atoi(s); err == nil && n > 0 {
		return n
	}
	digits := map[rune]int{
		'零': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4,
		'五': 5, '六': 6, '七': 7, '八': 8, '九': 9,
	}
	runes := []rune(s)
	if len(runes) == 1 {
		if runes[0] == '十' {
			return 10
		}
		return digits[runes[0]]
	}
	total := 0
	cur := 0
	for _, r := range runes {
		if r == '十' {
			if cur == 0 {
				cur = 1
			}
			total += cur * 10
			cur = 0
		} else if r == '百' {
			if cur == 0 {
				cur = 1
			}
			total += cur * 100
			cur = 0
		} else if v, ok := digits[r]; ok {
			cur = v
		} else {
			return 0
		}
	}
	return total + cur
}

// StripSeasonSuffix removes trailing "第 X 季" / "Season X" suffixes without touching bare sequel digits (e.g. "沙丘2").
func StripSeasonSuffix(title string) (string, int) {
	t := strings.TrimSpace(title)
	if t == "" {
		return "", 0
	}
	if m := reSeasonCNTail.FindStringSubmatchIndex(t); m != nil {
		num := parseCNNumber(t[m[2]:m[3]])
		base := strings.TrimSpace(t[:m[0]])
		if base != "" && num > 0 {
			return base, num
		}
	}
	if m := reSeasonENTail.FindStringSubmatchIndex(t); m != nil {
		num, _ := strconv.Atoi(t[m[2]:m[3]])
		base := strings.TrimSpace(t[:m[0]])
		if base != "" && num > 0 {
			return base, num
		}
	}
	return t, 0
}

func extractSeriesBaseFromPath(realPath string) string {
	dir := stdpath.Dir(realPath)
	for i := 0; i < 3 && dir != "/" && dir != "." && dir != ""; i++ {
		base := stdpath.Base(dir)
		if isGenericLibraryContainerName(base) {
			break
		}
		if SeasonOf(base) == 0 && !reExtraDirOrFile.MatchString(base) {
			q, _, _, _ := CleanName(base)
			clean, _ := StripSeasonSuffix(strings.TrimSpace(q))
			if clean != "" && !isGenericLibraryContainerName(clean) {
				return clean
			}
		}
		dir = stdpath.Dir(dir)
	}
	return ""
}

func isSeasonSubtitleExtension(fullTitle, seriesBase string) bool {
	nt := normDanmakuTitle(fullTitle)
	ns := normDanmakuTitle(seriesBase)
	if nt == "" || ns == "" || nt == ns || !strings.HasPrefix(nt, ns) {
		return false
	}
	// Walk fullTitle until we have consumed all letters/digits matching ns,
	// then check the separator immediately following the series prefix.
	// A colon separator (e.g. "嗜血法医：杀魔新生") indicates a distinct spinoff series,
	// whereas a space separator (e.g. "鬼灭之刃 游郭篇", "赛博朋克：边缘行者 赛博朋克：边缘行者2")
	// indicates a TMDB season-level arc title.
	nsRunes := []rune(ns)
	matched := 0
	rest := ""
	for i, r := range fullTitle {
		if matched >= len(nsRunes) {
			rest = strings.TrimSpace(fullTitle[i:])
			break
		}
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			if unicode.ToLower(r) == nsRunes[matched] {
				matched++
			}
		}
	}
	if strings.HasPrefix(rest, ":") || strings.HasPrefix(rest, "：") {
		return false
	}
	return true
}

func isExtraMediaPath(realPath string) bool {
	fileBase := strings.TrimSuffix(stdpath.Base(realPath), stdpath.Ext(realPath))
	if reExtraDirOrFile.MatchString(fileBase) {
		return true
	}
	dir := stdpath.Dir(realPath)
	for i := 0; i < 2 && dir != "/" && dir != "." && dir != ""; i++ {
		base := stdpath.Base(dir)
		if isGenericLibraryContainerName(base) {
			break
		}
		if reExtraDirOrFile.MatchString(base) {
			return true
		}
		dir = stdpath.Dir(dir)
	}
	return false
}

// ParseDanmakuIdentity infers title, season, and episode from realPath + optional cached TMDB poster.
func ParseDanmakuIdentity(realPath string, poster *Poster) DanmakuIdentity {
	fileBase := strings.TrimSuffix(stdpath.Base(realPath), stdpath.Ext(realPath))
	parentDir := stdpath.Dir(realPath)
	parentBase := stdpath.Base(parentDir)
	grandDir := stdpath.Dir(parentDir)
	grandBase := stdpath.Base(grandDir)
	id := DanmakuIdentity{Season: 1, Episode: 1}
	hasExplicitEp := epSxxEyy.MatchString(fileBase) || epSeasonNum.MatchString(fileBase)
	if poster != nil {
		baseTitle, titleSeason := StripSeasonSuffix(strings.TrimSpace(poster.Title))
		altTitle, _ := StripSeasonSuffix(strings.TrimSpace(poster.Original))
		id.Title = baseTitle
		id.AltTitle = altTitle
		id.TMDBID = poster.ID
		id.IsMovie = poster.Kind == "movie" && !hasExplicitEp
		if poster.Season > 0 {
			id.Season = poster.Season
		} else if titleSeason > 0 {
			id.Season = titleSeason
		}
	}
	if !id.IsMovie && isExtraMediaPath(realPath) && !hasExplicitEp {
		id.IsExtra = true
		id.Episode = 0
		return id
	}
	if id.Title == "" || (poster != nil && poster.Kind == "movie" && hasExplicitEp) {
		// Cut episode suffix before cleaning so episode names (e.g. "Show - S01E10 - EpName") never leak into Title.
		srcName := fileBase
		if loc := epSxxEyy.FindStringIndex(srcName); loc != nil && loc[0] > 0 {
			srcName = strings.TrimRight(srcName[:loc[0]], " -._[(")
		} else if loc := epSeasonNum.FindStringIndex(srcName); loc != nil && loc[0] > 0 {
			srcName = strings.TrimRight(srcName[:loc[0]], " -._[(")
		}
		q, _, _, _ := CleanName(srcName)
		if q == "" && parentBase != "" && parentBase != "/" && !isGenericLibraryContainerName(parentBase) {
			q, _, _, _ = CleanName(parentBase)
		}
		if q == "" && grandBase != "" && grandBase != "/" && !isGenericLibraryContainerName(grandBase) {
			q, _, _, _ = CleanName(grandBase)
		}
		baseTitle, titleSeason := StripSeasonSuffix(strings.TrimSpace(q))
		if baseTitle != "" {
			id.Title = baseTitle
		}
		if titleSeason > 0 && id.Season == 1 {
			id.Season = titleSeason
		}
	}
	if id.IsMovie {
		id.Season = 1
		id.Episode = 1
		return id
	}
	if sb := extractSeriesBaseFromPath(realPath); sb != "" && isSeasonSubtitleExtension(id.Title, sb) {
		id.SeriesTitle = sb
	}
	parentSeason := SeasonOf(parentBase)
	if parentSeason > 0 {
		id.Season = parentSeason
	}
	if m := epSxxEyy.FindStringSubmatch(fileBase); m != nil {
		if sv, err := strconv.Atoi(m[1]); err == nil && sv >= 0 {
			id.Season = sv
		}
		if ev, err := strconv.Atoi(m[2]); err == nil && ev >= 0 {
			id.Episode = ev
		}
		return id
	}
	if m := epSeasonNum.FindStringSubmatch(fileBase); m != nil {
		if sv, err := strconv.Atoi(m[1]); err == nil && sv >= 0 {
			id.Season = sv
		}
		if ev, err := strconv.Atoi(m[2]); err == nil && ev >= 0 {
			id.Episode = ev
		}
		return id
	}
	for _, re := range []*regexp.Regexp{epCN, epTag, epBracket, epDash} {
		if m := re.FindStringSubmatch(fileBase); m != nil {
			// Never treat a 4-digit release year like "(2002)" as an episode number.
			if reYearToken.MatchString(strings.TrimSpace(m[1])) {
				continue
			}
			if ev, err := strconv.Atoi(m[1]); err == nil && ev > 0 && ev < 1900 {
				id.Episode = ev
				return id
			}
		}
	}
	// If no cached poster and no season/episode marker anywhere, treat as a movie rather than TV S01E01.
	if poster == nil && parentSeason == 0 {
		id.IsMovie = true
		id.Season = 1
		id.Episode = 1
	}
	return id
}

// Match resolves danmaku for realPath using bindings, enabled providers, and local room comments.
func (s *DanmakuStore) Match(ctx context.Context, realPath string, poster *Poster) (DanmakuMatch, []DanmakuItem, error) {
	return s.MatchWithDuration(ctx, realPath, poster, 0)
}

func normDanmakuDedupText(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(strings.TrimSpace(s)) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// estimateDanmakuShift computes the constant offset (in seconds) to add to
// secondary track B so its audience reaction bursts align with anchor track A.
// Returns (shiftSec, bestRatio, bestCorr, confident).
func estimateDanmakuShift(anchor, secondary []DanmakuItem) (float64, float64, float64, bool) {
	if len(anchor) < 80 || len(secondary) < 80 {
		return 0, 0, 0, false
	}
	anchorMaxT := 0.0
	for _, it := range anchor {
		if it.Time > anchorMaxT && it.Time <= 14400 {
			anchorMaxT = it.Time
		}
	}
	const binSec = 2.0
	nb := int((anchorMaxT+120)/binSec) + 2
	if nb < 40 {
		return 0, 0, 0, false
	}
	if nb > 7200 {
		nb = 7200
	}
	ha := make([]float64, nb)
	hb := make([]float64, nb)
	for _, it := range anchor {
		idx := int(it.Time / binSec)
		if idx >= 0 && idx < nb {
			ha[idx]++
		}
	}
	for _, it := range secondary {
		idx := int(it.Time / binSec)
		if idx >= 0 && idx < nb {
			hb[idx]++
		}
	}
	highPass := func(h []float64) []float64 {
		out := make([]float64, len(h))
		const w = 15 // +/-30s local baseline
		prefix := make([]float64, len(h)+1)
		for i, v := range h {
			prefix[i+1] = prefix[i] + v
		}
		for i := range h {
			lo := i - w
			if lo < 0 {
				lo = 0
			}
			hi := i + w + 1
			if hi > len(h) {
				hi = len(h)
			}
			avg := (prefix[hi] - prefix[lo]) / float64(hi-lo)
			if d := h[i] - avg; d > 0 {
				out[i] = d
			}
		}
		return out
	}
	fa := highPass(ha)
	fb := highPass(hb)
	normA, normB := 0.0, 0.0
	for i := range fa {
		normA += fa[i] * fa[i]
		normB += fb[i] * fb[i]
	}
	denom := math.Sqrt(normA * normB)
	if denom <= 1e-6 {
		return 0, 0, 0, false
	}

	// Search shift s in [-120s, +120s] (bins -60..+60): B_aligned(t) = B(t + s*binSec),
	// so anchor[i] matches secondary[i - s].
	const maxBins = 60
	bestS := 0
	bestScore := -1.0
	zeroScore := 0.0
	sumScore := 0.0
	count := 0
	for s := -maxBins; s <= maxBins; s++ {
		iStart := 0
		if s > 0 {
			iStart = s
		}
		iEnd := nb
		if s < 0 {
			iEnd = nb + s
		}
		dot := 0.0
		for i := iStart; i < iEnd; i++ {
			dot += fa[i] * fb[i-s]
		}
		if s == 0 {
			zeroScore = dot
		}
		if dot > bestScore {
			bestScore = dot
			bestS = s
		}
		sumScore += dot
		count++
	}
	if count == 0 || bestScore <= 0 {
		return 0, 0, 0, false
	}
	meanScore := sumScore / float64(count)
	bestRatio := bestScore / math.Max(1e-6, meanScore)
	bestCorr := bestScore / denom
	shiftSec := float64(bestS) * binSec
	confident := bestCorr >= 0.08 && bestRatio >= 1.30 && bestScore >= zeroScore*1.15 && math.Abs(shiftSec) >= 4
	return shiftSec, bestRatio, bestCorr, confident
}

func isOfficialDanmakuSource(src string) bool {
	switch strings.ToLower(strings.TrimSpace(src)) {
	case "", "bili_ugc", "bili_bv", "room":
		return false
	default:
		return true
	}
}

func mergeMultiSourceDanmaku(tracks [][]DanmakuItem, room []DanmakuItem) []DanmakuItem {
	return mergeMultiSourceDanmakuWithPolicy(tracks, nil, room, false)
}

func mergeMultiSourceDanmakuWithPolicy(tracks [][]DanmakuItem, sources []string, room []DanmakuItem, dropUncorrelated bool) []DanmakuItem {
	// Always prefer an official/standard release track (bili bangumi, renren, iqiyi,
	// tencent, dandan) as the anchor timeline over user-uploaded UGC (bili_bv/bili_ugc),
	// because UGC uploads frequently trim opening studio logos by 30-60s.
	anchorIdx := 0
	bestOfficial := false
	for i := 0; i < len(tracks); i++ {
		if len(tracks[i]) == 0 {
			continue
		}
		src := ""
		if i < len(sources) {
			src = sources[i]
		} else {
			src = tracks[i][0].Source
		}
		official := isOfficialDanmakuSource(src)
		if i == 0 {
			anchorIdx = 0
			bestOfficial = official
			continue
		}
		if official && !bestOfficial {
			anchorIdx = i
			bestOfficial = true
		} else if official == bestOfficial && len(tracks[i]) > len(tracks[anchorIdx]) {
			anchorIdx = i
		}
	}
	anchorMaxT := 0.0
	if len(tracks) > 0 {
		for _, it := range tracks[anchorIdx] {
			if it.Time > anchorMaxT {
				anchorMaxT = it.Time
			}
		}
	}
	ordered := make([][]DanmakuItem, 0, len(tracks))
	if len(tracks) > 0 {
		ordered = append(ordered, tracks[anchorIdx])
		for i, tr := range tracks {
			if i == anchorIdx {
				continue
			}
			shiftSec, _, bestCorr, confident := estimateDanmakuShift(tracks[anchorIdx], tr)
			// In auto-merge, drop dense secondary tracks whose reaction bursts do not
			// correlate with the anchor at any shift (wrong episode, different cut, or PAL speedup).
			if dropUncorrelated && len(tracks[anchorIdx]) >= 150 && len(tr) >= 150 && bestCorr < 0.08 {
				continue
			}
			if confident {
				shifted := make([]DanmakuItem, 0, len(tr))
				for _, it := range tr {
					nt := it.Time + shiftSec
					if nt < 0 || (anchorMaxT > 60 && nt > anchorMaxT+30) {
						continue
					}
					it.Time = math.Round(nt*1000) / 1000
					shifted = append(shifted, it)
				}
				ordered = append(ordered, shifted)
			} else {
				ordered = append(ordered, tr)
			}
		}
	}

	seen := make(map[string]bool, danmakuMaxExternal)
	out := make([]DanmakuItem, 0, danmakuMaxExternal)
	for _, list := range ordered {
		for _, item := range list {
			norm := normDanmakuDedupText(item.Text)
			if norm == "" {
				continue
			}
			bucket := int(item.Time / 3)
			key := strconv.Itoa(bucket) + ":" + norm
			if seen[key] {
				continue
			}
			seen[key] = true
			out = append(out, item)
			if len(out) >= danmakuMaxExternal {
				break
			}
		}
		if len(out) >= danmakuMaxExternal {
			break
		}
	}
	out = append(out, room...)
	sort.Slice(out, func(i, j int) bool { return out[i].Time < out[j].Time })
	return out
}

func ugcTitleMatches(candNorm string, targets []string) bool {
	if titleOverlapScore(candNorm, targets) >= 40 {
		return true
	}
	for _, tgt := range targets {
		if utf8.RuneCountInString(tgt) >= 2 && strings.Contains(candNorm, tgt) {
			return true
		}
	}
	return false
}

func isRecapOrClipTitle(title string) bool {
	lower := strings.ToLower(title)
	for _, bad := range []string{
		"解说", "分钟", "速看", "一口气", "看完", "全系列", "系列", "部曲",
		"白噪音", "助眠", "asmr", "bgm", "ost", "原声带", "纯音乐", "配乐",
		"学英语", "看电视", "观影报道", "首映", "采访", "发布会", "幕后", "花絮", "预告片", "深度解析", "吐槽", "剧透",
		"外国人看", "老外看", "陪你看", "一起看", "带你看",
		"预告", "混剪", "剪辑", "盘点", "拉片", "影评", "reaction", "反应",
		"合集", "联播", "连看", "串烧", "全集", "+",
		"1-2", "1-3", "1-4", "1-5", "1-6", "1-7", "1-8", "1-9",
		"1~2", "1~3", "1~4", "1~5", "1~6", "1至", "1到",
	} {
		if strings.Contains(lower, bad) {
			return true
		}
	}
	return false
}

func parseBiliDurationSec(raw string) int {
	parts := strings.Split(strings.TrimSpace(raw), ":")
	if len(parts) < 2 || len(parts) > 3 {
		return 0
	}
	total := 0
	for _, p := range parts {
		n, err := strconv.Atoi(strings.TrimSpace(p))
		if err != nil || n < 0 {
			return 0
		}
		total = total*60 + n
	}
	return total
}

// MatchWithDuration merges top matching candidates across distinct providers
// and optionally augments sparse official tracks with a duration-matched
// full-length Bilibili UGC upload.
func (s *DanmakuStore) MatchWithDuration(ctx context.Context, realPath string, poster *Poster, durationSec float64) (DanmakuMatch, []DanmakuItem, error) {
	room := s.LoadRoom(realPath)
	cfg := s.Config()
	if !cfg.Enabled {
		return DanmakuMatch{Count: len(room)}, room, nil
	}

	// 1. Check saved manual binding first.
	s.mu.Lock()
	bound, hasBinding := s.bindings[realPath]
	s.mu.Unlock()
	if hasBinding && len(bound.Keys) > 1 {
		items, meta, err := s.CommentsByKeys(ctx, realPath, bound.Keys, false)
		if err == nil {
			if meta.Anime == "" {
				meta.Anime = bound.Anime
			}
			if meta.EpisodeTitle == "" {
				meta.EpisodeTitle = bound.EpisodeTitle
			}
			meta.Source = joinUniqueDanmakuSources([]string{meta.Source})
			return meta, items, nil
		}
	} else if hasBinding && bound.Key != "" {
		items, meta, err := s.CommentsByKey(ctx, realPath, bound.Key, false)
		if err == nil {
			if meta.Anime == "" {
				meta.Anime = bound.Anime
			}
			if meta.EpisodeTitle == "" {
				meta.EpisodeTitle = bound.EpisodeTitle
			}
			meta.Source = joinUniqueDanmakuSources([]string{meta.Source})
			return meta, items, nil
		}
	}

	// 2. Auto-match from identity.
	id := ParseDanmakuIdentity(realPath, poster)
	if id.Title == "" || id.IsExtra || (!id.IsMovie && (id.Season == 0 || id.Episode == 0)) {
		return DanmakuMatch{Count: len(room)}, room, nil
	}
	animes, err := s.searchInternal(ctx, id.Title, id.TMDBID, id.Season, false)
	candidates := rankDanmakuCandidates(animes, id)
	if len(candidates) == 0 && id.SeriesTitle != "" && !strings.EqualFold(id.SeriesTitle, id.Title) {
		seriesAnimes, sErr := s.searchInternal(ctx, id.SeriesTitle, id.TMDBID, id.Season, false)
		if len(seriesAnimes) > 0 {
			seriesID := id
			seriesID.Title = id.SeriesTitle
			seriesID.SeriesTitle = ""
			animes = seriesAnimes
			candidates = rankDanmakuCandidates(animes, seriesID)
		}
		if err == nil {
			err = sErr
		}
	}
	if len(candidates) == 0 && id.AltTitle != "" && !strings.EqualFold(id.AltTitle, id.Title) {
		altAnimes, altErr := s.searchInternal(ctx, id.AltTitle, id.TMDBID, id.Season, false)
		if len(altAnimes) > 0 {
			animes = altAnimes
			candidates = rankDanmakuCandidates(animes, id)
		}
		if err == nil {
			err = altErr
		}
	}

	var picked []scoredCandidate
	usedProv := map[string]bool{}
	if len(candidates) > 0 {
		minScore := candidates[0].score - 25
		requireStrongTitle := candidates[0].titleScore >= 70
		for _, cand := range candidates {
			if cand.score < minScore || usedProv[cand.anime.Source] {
				continue
			}
			if requireStrongTitle && cand.titleScore < 70 {
				continue
			}
			usedProv[cand.anime.Source] = true
			picked = append(picked, cand)
			if len(picked) >= 3 {
				break
			}
		}
	}

	type fetchRes struct {
		idx   int
		cand  scoredCandidate
		ext   []DanmakuItem
		meta  DanmakuMatch
		err   error
	}
	results := make([]fetchRes, len(picked))
	if len(picked) > 0 {
		var wg sync.WaitGroup
		for i, cand := range picked {
			wg.Add(1)
			go func(idx int, c scoredCandidate) {
				defer wg.Done()
				items, meta, cErr := s.CommentsByKey(ctx, realPath, c.ep.Key, false)
				if cErr != nil {
					results[idx] = fetchRes{idx: idx, cand: c, err: cErr}
					return
				}
				// Strip room items so deduplication operates only on external sources.
				ext := make([]DanmakuItem, 0, len(items))
				for _, it := range items {
					if it.Source != "room" {
						ext = append(ext, it)
					}
				}
				results[idx] = fetchRes{idx: idx, cand: c, ext: ext, meta: meta}
			}(i, cand)
		}
		wg.Wait()
	}

	var extTracks [][]DanmakuItem
	var usedSources []string
	var primaryMeta DanmakuMatch
	var primaryCand scoredCandidate
	var lastErr error
	totalExt := 0
	for _, r := range results {
		if r.err != nil {
			lastErr = r.err
			continue
		}
		if len(r.ext) == 0 {
			continue
		}
		if len(extTracks) == 0 {
			primaryMeta = r.meta
			primaryCand = r.cand
		}
		extTracks = append(extTracks, r.ext)
		usedSources = append(usedSources, r.cand.anime.Source)
		totalExt += len(r.ext)
	}

	// 3. Duration-matched bili_ugc full-length fallback when official tracks are sparse.
	expectedDur := durationSec
	if expectedDur < 1200 && poster != nil && poster.Runtime >= 20 {
		expectedDur = float64(poster.Runtime * 60)
	}
	if cfg.BilibiliEnabled && totalExt < 2500 && expectedDur >= 1200 && id.IsMovie {
		tol := math.Max(45, expectedDur*0.025)
		minDur := expectedDur * 0.94
		maxDur := expectedDur * 1.65
		targets := []string{normDanmakuTitle(id.Title)}
		if alt := normDanmakuTitle(id.AltTitle); alt != "" && alt != targets[0] {
			targets = append(targets, alt)
		}
		uCtx, uCancel := context.WithTimeout(ctx, 5*time.Second)
		ugcList, uErr := s.searchBiliUGCWithOptions(uCtx, id.Title, true)
		uCancel()
		if uErr == nil {
			type ugcCandidate struct {
				anime DanmakuAnime
				ep    DanmakuEpisode
				exact bool
				dm    int
			}
			var eligible []ugcCandidate
			for _, u := range ugcList {
				if len(u.Episodes) == 0 || isRecapOrClipTitle(u.Title) {
					continue
				}
				ep := u.Episodes[0]
				dur := float64(ep.DurationSec)
				if dur < minDur || dur > maxDur {
					continue
				}
				if !ugcTitleMatches(normDanmakuTitle(u.Title), targets) {
					continue
				}
				if movieSequelConflictAny(u.Title, []string{id.Title, id.AltTitle}) {
					continue
				}
				if ep.DanmakuCount > 0 && ep.DanmakuCount < 30 {
					continue
				}
				eligible = append(eligible, ugcCandidate{
					anime: u,
					ep:    ep,
					exact: math.Abs(dur-expectedDur) <= tol,
					dm:    ep.DanmakuCount,
				})
			}
			sort.SliceStable(eligible, func(i, j int) bool {
				// Strongly prefer high-danmaku full-length uploads; break ties by exact duration.
				if eligible[i].dm != eligible[j].dm {
					return eligible[i].dm > eligible[j].dm
				}
				if eligible[i].exact != eligible[j].exact {
					return eligible[i].exact
				}
				return math.Abs(float64(eligible[i].ep.DurationSec)-expectedDur) < math.Abs(float64(eligible[j].ep.DurationSec)-expectedDur)
			})
			for _, cand := range eligible {
				items, uMeta, cErr := s.CommentsByKey(ctx, realPath, cand.ep.Key, false)
				if cErr != nil {
					continue
				}
				trimTail := float64(cand.ep.DurationSec) > expectedDur+60
				ext := make([]DanmakuItem, 0, len(items))
				for _, it := range items {
					if it.Source == "room" {
						continue
					}
					if trimTail && it.Time > expectedDur+15 {
						continue
					}
					ext = append(ext, it)
				}
				if len(ext) == 0 {
					continue
				}
				if len(extTracks) == 0 {
					primaryMeta = uMeta
					primaryCand = scoredCandidate{anime: cand.anime, ep: cand.ep}
				}
				extTracks = append(extTracks, ext)
				usedSources = append(usedSources, "bili_ugc")
				totalExt += len(ext)
				break
			}
		}
	}

	if len(extTracks) == 0 {
		if lastErr != nil {
			return DanmakuMatch{Count: len(room)}, room, lastErr
		}
		return DanmakuMatch{Count: len(room)}, room, err
	}
	if primaryMeta.Anime == "" {
		primaryMeta.Anime = primaryCand.anime.Title
	}
	if primaryMeta.EpisodeTitle == "" {
		primaryMeta.EpisodeTitle = primaryCand.ep.Title
	}
	if len(extTracks) == 1 {
		merged := make([]DanmakuItem, 0, len(extTracks[0])+len(room))
		merged = append(merged, extTracks[0]...)
		merged = append(merged, room...)
		sort.Slice(merged, func(i, j int) bool { return merged[i].Time < merged[j].Time })
		primaryMeta.Source = usedSources[0]
		primaryMeta.Count = len(merged)
		return primaryMeta, merged, nil
	}
	merged := mergeMultiSourceDanmakuWithPolicy(extTracks, usedSources, room, true)
	primaryMeta.Source = joinUniqueDanmakuSources(usedSources)
	primaryMeta.Count = len(merged)
	return primaryMeta, merged, nil
}

type scoredCandidate struct {
	anime      DanmakuAnime
	ep         DanmakuEpisode
	score      int
	titleScore int
}

func joinUniqueDanmakuSources(sources []string) string {
	seen := make(map[string]bool, len(sources))
	out := make([]string, 0, len(sources))
	for _, raw := range sources {
		for _, part := range strings.Split(raw, "+") {
			s := strings.TrimSpace(part)
			if s == "" || seen[s] {
				continue
			}
			seen[s] = true
			out = append(out, s)
		}
	}
	return strings.Join(out, "+")
}

func normDanmakuTitle(s string) string {
	s = reStripTag.ReplaceAllString(s, "")
	s = reBracketHead.ReplaceAllString(s, "")
	s = reBracketTail.ReplaceAllString(s, "")
	s = reYearParen.ReplaceAllString(s, "")
	s = reDubSuffix.ReplaceAllString(s, "")
	s, _ = StripSeasonSuffix(s)
	s = reYearParen.ReplaceAllString(s, "")
	var b strings.Builder
	for _, r := range strings.ToLower(strings.TrimSpace(s)) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func providerMatchBonus(src string) int {
	switch src {
	case "local_api", "custom":
		return 12
	case "dandan":
		return 10
	case "bili":
		return 9
	case "renren":
		return 8
	case "iqiyi":
		return 7
	case "tencent":
		return 6
	case "dandan_mirror":
		return 5
	default:
		return 0
	}
}

func extractMovieSequelNum(title string) int {
	s := reStripTag.ReplaceAllString(title, "")
	s = reBracketHead.ReplaceAllString(s, "")
	s = reBracketTail.ReplaceAllString(s, "")
	s = reYearParen.ReplaceAllString(s, "")
	s = reDubSuffix.ReplaceAllString(s, "")
	s = reSeqTechToken.ReplaceAllString(s, " ")
	s = strings.TrimSpace(s)
	if s == "" {
		return 0
	}
	if m := reSeqCNPart.FindStringSubmatch(s); m != nil {
		if n := parseCNNumber(m[1]); n >= 1 && n <= 19 {
			return n
		}
	}
	if m := reSeqCJKArabic.FindStringSubmatch(s); m != nil {
		if n, err := strconv.Atoi(m[1]); err == nil && n >= 1 && n <= 19 {
			return n
		}
	}
	if m := reSeqWordArabic.FindStringSubmatchIndex(s); m != nil && m[0] >= 2 {
		if n, err := strconv.Atoi(s[m[2]:m[3]]); err == nil && n >= 1 && n <= 19 {
			return n
		}
	}
	if m := reSeqRomanASCII.FindStringSubmatchIndex(s); m != nil && m[0] >= 2 {
		switch s[m[2]:m[3]] {
		case "II":
			return 2
		case "III":
			return 3
		case "IV":
			return 4
		case "V":
			return 5
		case "VI":
			return 6
		case "VII":
			return 7
		case "VIII":
			return 8
		case "IX":
			return 9
		case "X":
			return 10
		}
	}
	for _, r := range s {
		if r >= 'Ⅱ' && r <= 'Ⅹ' {
			return int(r-'Ⅰ') + 1
		}
	}
	return 0
}

func effectiveMovieSequel(n int) int {
	if n <= 1 {
		return 1
	}
	return n
}

func cleanMovieTitleForCompare(title string) string {
	s := reStripTag.ReplaceAllString(title, "")
	s = reBracketHead.ReplaceAllString(s, "")
	s = reBracketTail.ReplaceAllString(s, "")
	s = reYearParen.ReplaceAllString(s, "")
	s = reDubSuffix.ReplaceAllString(s, "")
	s = reEditionSuffix.ReplaceAllString(s, "")
	return strings.TrimSpace(s)
}

func splitMovieMainAndSub(title string) (string, string) {
	s := cleanMovieTitleForCompare(title)
	idx := strings.IndexAny(s, ":：")
	if idx < 0 {
		return normDanmakuTitle(s), ""
	}
	mainPart := normDanmakuTitle(s[:idx])
	rest := s[idx+len(":"):]
	if strings.HasPrefix(s[idx:], "：") {
		rest = s[idx+len("："):]
	}
	return mainPart, normDanmakuTitle(rest)
}

func extractMovieSubtitle(title string) string {
	_, sub := splitMovieMainAndSub(title)
	return sub
}

func movieSubtitleAliasScore(candTitle, targetTitle string) int {
	cMain, cSub := splitMovieMainAndSub(candTitle)
	tMain, tSub := splitMovieMainAndSub(targetTitle)
	if cSub == "" || tSub == "" {
		return 0
	}
	// Same unique subtitle with overlapping franchise prefix (e.g. "星球大战外传2：游侠索罗" vs "星球大战外传：游侠索罗")
	if cSub == tSub && utf8.RuneCountInString(tSub) >= 3 && (strings.Contains(cMain, tMain) || strings.Contains(tMain, cMain)) {
		return 70
	}
	// Reversed main/subtitle order (e.g. "游侠索罗：星球大战外传" vs "星球大战外传2：游侠索罗")
	if cMain == tSub && utf8.RuneCountInString(tSub) >= 3 && (strings.Contains(tMain, cSub) || strings.Contains(cSub, tMain)) {
		return 70
	}
	return 0
}

func movieSequelConflict(candTitle, targetTitle string) bool {
	if strings.TrimSpace(candTitle) == "" || strings.TrimSpace(targetTitle) == "" {
		return false
	}
	candSeq := extractMovieSequelNum(candTitle)
	targetSeq := extractMovieSequelNum(targetTitle)
	if effectiveMovieSequel(candSeq) != effectiveMovieSequel(targetSeq) {
		return true
	}
	// Reject subtitled spinoffs/sequels when matching an unsubtitled base title
	// (e.g. "死神来了" vs "死神来了：血脉诅咒", "异形" vs "异形：契约"), unless both
	// sides already carry the same explicit sequel number (e.g. "变形金刚4：绝迹重生" vs "变形金刚4").
	candSub := extractMovieSubtitle(candTitle)
	targetSub := extractMovieSubtitle(targetTitle)
	if (candSub == "") != (targetSub == "") && (candSeq == 0 || targetSeq == 0) {
		return true
	}
	if candSub != "" && targetSub != "" && candSub != targetSub {
		return true
	}
	return false
}

func movieSequelConflictAny(candTitle string, rawTargets []string) bool {
	candNorm := normDanmakuTitle(candTitle)
	for _, rt := range rawTargets {
		tn := normDanmakuTitle(rt)
		if tn == "" {
			continue
		}
		if candNorm == tn {
			return false
		}
		if strings.Contains(candNorm, tn) || strings.Contains(tn, candNorm) {
			if !movieSequelConflict(candTitle, rt) {
				return false
			}
		}
	}
	return true
}

func titleOverlapScore(candNorm string, targets []string) int {
	if candNorm == "" {
		return 0
	}
	best := 0
	for _, tgt := range targets {
		if tgt == "" {
			continue
		}
		if candNorm == tgt {
			if 80 > best {
				best = 80
			}
			continue
		}
		if strings.Contains(candNorm, tgt) || strings.Contains(tgt, candNorm) {
			shortStr, longStr := candNorm, tgt
			if utf8.RuneCountInString(tgt) < utf8.RuneCountInString(candNorm) {
				shortStr, longStr = tgt, candNorm
			}
			shortLen := utf8.RuneCountInString(shortStr)
			longLen := utf8.RuneCountInString(longStr)
			candIsShorter := utf8.RuneCountInString(candNorm) < utf8.RuneCountInString(tgt)
			minRatio := 0.5
			if candIsShorter && shortLen <= 2 {
				minRatio = 0.7
			}
			if shortLen >= 2 && longLen > 0 && float64(shortLen)/float64(longLen) >= minRatio {
				if 40 > best {
					best = 40
				}
			}
		}
	}
	return best
}

func isMovieOnlyEpisodeTitle(title string) bool {
	t := strings.TrimSpace(title)
	if t == "" {
		return false
	}
	for _, kw := range []string{"正片", "原版", "完整版", "国语版", "粤语版", "普通话版", "普通话", "电影版", "剧场版"} {
		if strings.Contains(t, kw) {
			return true
		}
	}
	return false
}

var reBareTvEpisodeTitle = regexp.MustCompile(`(?i)^(?:第\s*0*[1-9]\d*\s*[集话話期]|(?:ep?|s\d{1,2}[ ._-]*e)\s*0*[1-9]\d*)$`)

func isTvEpisodeNumberOnlyTitle(title string) bool {
	t := strings.TrimSpace(title)
	if t == "" || isMovieOnlyEpisodeTitle(t) {
		return false
	}
	return reBareTvEpisodeTitle.MatchString(t)
}

func tvSpinoffConflict(candTitle, targetTitle string) bool {
	cBase, _ := StripSeasonSuffix(cleanMovieTitleForCompare(candTitle))
	tBase, _ := StripSeasonSuffix(cleanMovieTitleForCompare(targetTitle))
	cSub := extractMovieSubtitle(cBase)
	tSub := extractMovieSubtitle(tBase)
	if (cSub == "") != (tSub == "") {
		return true
	}
	return false
}

func isNonEpisodeClipTitle(title string) bool {
	t := strings.TrimSpace(title)
	if t == "" {
		return false
	}
	for _, kw := range []string{"采访", "专访", "花絮", "预告", "幕后", "特辑", "混剪", "片花", "先导", "看点", "宣传片", "彩蛋", "拍摄花絮", "制作记录"} {
		if strings.Contains(t, kw) {
			return true
		}
	}
	return false
}

func subtitleTranslationVariantScore(candTitle, targetTitle string) int {
	cBase, _ := StripSeasonSuffix(cleanMovieTitleForCompare(candTitle))
	tBase, _ := StripSeasonSuffix(cleanMovieTitleForCompare(targetTitle))
	cMain, cSub := splitMovieMainAndSub(cBase)
	tMain, tSub := splitMovieMainAndSub(tBase)
	if cMain == "" || tMain == "" || cSub == "" || tSub == "" || cMain != tMain {
		return 0
	}
	if utf8.RuneCountInString(cMain) < 3 {
		return 0
	}
	for _, kw := range []string{"归来", "崛起", "前传", "外传", "续命", "新生", "剧场版", "电影", "ova", "sp", "特别篇", "制作", "纪录"} {
		if strings.Contains(cSub, kw) != strings.Contains(tSub, kw) {
			return 0
		}
	}
	cRunes := []rune(cSub)
	tRunes := []rune(tSub)
	if len(cRunes) < 2 || len(tRunes) < 2 {
		return 0
	}
	maxLen := len(cRunes)
	if len(tRunes) > maxLen {
		maxLen = len(tRunes)
	}
	if absInt(len(cRunes)-len(tRunes)) > 2 {
		return 0
	}
	tSet := map[rune]int{}
	for _, r := range tRunes {
		tSet[r]++
	}
	common := 0
	for _, r := range cRunes {
		if tSet[r] > 0 {
			common++
			tSet[r]--
		}
	}
	if float64(common)/float64(maxLen) >= 0.5 {
		return 55
	}
	return 0
}

func absInt(v int) int {
	if v < 0 {
		return -v
	}
	return v
}

func trailingBareSeasonNum(title string) int {
	s := cleanMovieTitleForCompare(title)
	s, existing := StripSeasonSuffix(s)
	if existing > 0 {
		return existing
	}
	s = strings.TrimSpace(s)
	runes := []rune(s)
	if len(runes) < 3 {
		return 0
	}
	last := runes[len(runes)-1]
	prev := runes[len(runes)-2]
	// Match trailing bare " 2".." 9" (e.g. "赛博朋克：边缘行者 2") or "<CJK>2".."<CJK>9" (e.g. "爱情公寓3").
	if last >= '2' && last <= '9' && (prev == ' ' || prev == '\t' || unicode.Is(unicode.Han, prev)) {
		return int(last - '0')
	}
	return 0
}

func stripTrailingBareSeasonNum(title string) string {
	s := strings.TrimSpace(cleanMovieTitleForCompare(title))
	runes := []rune(s)
	if len(runes) >= 3 {
		last := runes[len(runes)-1]
		prev := runes[len(runes)-2]
		if last >= '2' && last <= '9' && (prev == ' ' || prev == '\t' || unicode.Is(unicode.Han, prev)) {
			return strings.TrimSpace(string(runes[:len(runes)-1]))
		}
	}
	return s
}

func rankDanmakuCandidates(animes []DanmakuAnime, id DanmakuIdentity) []scoredCandidate {
	type targetEntry struct {
		raw  string
		norm string
	}
	var targetEntries []targetEntry
	if t := normDanmakuTitle(id.Title); t != "" {
		targetEntries = append(targetEntries, targetEntry{raw: id.Title, norm: t})
	}
	if t := normDanmakuTitle(id.AltTitle); t != "" && (len(targetEntries) == 0 || t != targetEntries[0].norm) {
		targetEntries = append(targetEntries, targetEntry{raw: id.AltTitle, norm: t})
	}
	if len(targetEntries) == 0 {
		return nil
	}
	targets := make([]string, 0, len(targetEntries))
	for _, te := range targetEntries {
		targets = append(targets, te.norm)
	}
	hasDistinctSeasonArc := id.SeriesTitle != "" && normDanmakuTitle(id.SeriesTitle) != normDanmakuTitle(id.Title)

	var out []scoredCandidate
	for _, anime := range animes {
		if len(anime.Episodes) == 0 || anime.Source == "bili_ugc" {
			continue
		}
		_, candSeason := StripSeasonSuffix(cleanMovieTitleForCompare(anime.Title))
		bareSeason := 0
		if !id.IsMovie && candSeason == 0 {
			if bare := trailingBareSeasonNum(anime.Title); bare > 1 && bare != trailingBareSeasonNum(id.Title) {
				candSeason = bare
				bareSeason = bare
			}
		}
		candNorm := normDanmakuTitle(anime.Title)
		if bareSeason > 1 {
			candNorm = normDanmakuTitle(stripTrailingBareSeasonNum(anime.Title))
		}
		score := 0
		if id.IsMovie {
			for _, te := range targetEntries {
				s := titleOverlapScore(candNorm, []string{te.norm})
				if s == 0 {
					s = movieSubtitleAliasScore(anime.Title, te.raw)
				}
				if s == 0 {
					continue
				}
				// Short 2-char movie titles (e.g. "潜伏", "招魂", "异形") must match
				// exactly after normalization, never via substring into a different title
				// like "潜伏者" or "招魂APP".
				if s < 80 && utf8.RuneCountInString(te.norm) <= 2 {
					continue
				}
				// Never match a shorter candidate word into an unsubtitled movie name
				// (e.g. candidate "复仇者" against movie "复仇者联盟", or "寄生" against "寄生虫").
				if s < 80 && utf8.RuneCountInString(candNorm) < utf8.RuneCountInString(te.norm) && extractMovieSubtitle(cleanMovieTitleForCompare(te.raw)) == "" {
					continue
				}
				if s < 70 && movieSequelConflict(anime.Title, te.raw) {
					continue
				}
				if s > score {
					score = s
				}
			}
		} else {
			for _, te := range targetEntries {
				s := titleOverlapScore(candNorm, []string{te.norm})
				if s == 0 {
					s = subtitleTranslationVariantScore(anime.Title, te.raw)
				}
				if s == 0 {
					continue
				}
				if s < 80 && tvSpinoffConflict(anime.Title, te.raw) {
					continue
				}
				if s > score {
					score = s
				}
			}
		}
		if score == 0 {
			continue
		}
		titleScore := score
		// Reject clip/recap/lesson/promo UGC videos returned by any provider unless exact title match.
		if score < 80 && isRecapOrClipTitle(anime.Title) {
			continue
		}
		if !id.IsMovie {
			// Reject 1-episode movie entries when matching a TV series.
			if len(anime.Episodes) == 1 && (id.Episode > 1 || isMovieOnlyEpisodeTitle(anime.Episodes[0].Title)) {
				continue
			}
			if id.Season > 1 {
				if candSeason == id.Season {
					score += 45
				} else if candSeason == 0 && hasDistinctSeasonArc && score >= 80 {
					// Season-specific arc title (e.g. "鬼灭之刃 游郭篇") matched exactly without "第三季".
					score += 40
				} else {
					continue
				}
			} else if id.Season == 1 {
				if candSeason > 1 {
					continue
				}
				score += 25
			}
		} else {
			if candSeason > 1 || len(anime.Episodes) > 3 {
				continue
			}
			if len(anime.Episodes) > 1 {
				allNumberedTvEps := true
				for _, ep := range anime.Episodes {
					if !isTvEpisodeNumberOnlyTitle(ep.Title) {
						allNumberedTvEps = false
						break
					}
				}
				if allNumberedTvEps {
					continue
				}
			} else if len(anime.Episodes) == 1 && titleScore < 80 && isTvEpisodeNumberOnlyTitle(anime.Episodes[0].Title) {
				continue
			}
			score += 20
		}

		var epMatch DanmakuEpisode
		if id.IsMovie {
			for _, ep := range anime.Episodes {
				if isNonEpisodeClipTitle(ep.Title) {
					continue
				}
				if isMovieOnlyEpisodeTitle(ep.Title) {
					epMatch = ep
					score += 30
					break
				}
			}
			if epMatch.Key == "" {
				for _, ep := range anime.Episodes {
					if isNonEpisodeClipTitle(ep.Title) {
						continue
					}
					epMatch = ep
					if isTvEpisodeNumberOnlyTitle(ep.Title) {
						score += 10
					} else {
						score += 25
					}
					break
				}
			}
		} else {
			for _, ep := range anime.Episodes {
				if isNonEpisodeClipTitle(ep.Title) {
					continue
				}
				if ep.Episode == id.Episode {
					epMatch = ep
					score += 40
					break
				}
			}
			if epMatch.Key == "" && len(anime.Episodes) == 1 && id.Episode <= 1 {
				if !isNonEpisodeClipTitle(anime.Episodes[0].Title) {
					epMatch = anime.Episodes[0]
					score += 15
				}
			}
			if epMatch.Key == "" && id.Episode > 0 && id.Episode <= len(anime.Episodes) {
				candEp := anime.Episodes[id.Episode-1]
				if (candEp.Episode == 0 || candEp.Episode == id.Episode) && !isNonEpisodeClipTitle(candEp.Title) {
					epMatch = candEp
					score += 10
				}
			}
		}
		if epMatch.Key == "" {
			continue
		}
		score += providerMatchBonus(anime.Source)
		out = append(out, scoredCandidate{anime: anime, ep: epMatch, score: score, titleScore: titleScore})
	}
	sort.SliceStable(out, func(i, j int) bool {
		return out[i].score > out[j].score
	})
	return out
}

// Search queries configured danmaku providers (for auto-match or general search).
func (s *DanmakuStore) Search(ctx context.Context, query string, tmdbID int) ([]DanmakuAnime, error) {
	return s.searchInternal(ctx, query, tmdbID, 0, false)
}

// SearchManual queries configured danmaku providers including Bilibili UGC videos for user-triggered search.
func (s *DanmakuStore) SearchManual(ctx context.Context, query string, tmdbID int) ([]DanmakuAnime, error) {
	return s.searchInternal(ctx, query, tmdbID, 0, true)
}

func (s *DanmakuStore) searchInternal(ctx context.Context, query string, tmdbID, targetSeason int, includeUGC bool) ([]DanmakuAnime, error) {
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

	type provResult struct {
		order int
		list  []DanmakuAnime
		err   error
	}
	ch := make(chan provResult, 8)
	var wg sync.WaitGroup
	launch := func(order int, fn func(context.Context) ([]DanmakuAnime, error)) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			pCtx, cancel := context.WithTimeout(ctx, 6*time.Second)
			defer cancel()
			list, err := fn(pCtx)
			ch <- provResult{order: order, list: list, err: err}
		}()
	}

	if s.localAPIURL != "" {
		launch(0, func(c context.Context) ([]DanmakuAnime, error) {
			return s.searchDanDanV2(c, s.localAPIURL, "local_api", q, tmdbID, false, true)
		})
	}
	if cfg.CustomAPIURL != "" {
		launch(1, func(c context.Context) ([]DanmakuAnime, error) {
			return s.searchDanDanV2(c, cfg.CustomAPIURL, "custom", q, tmdbID, false, false)
		})
	}
	if cfg.DandanAppID != "" && cfg.DandanAppSecret != "" {
		launch(2, func(c context.Context) ([]DanmakuAnime, error) {
			return s.searchDanDanV2(c, s.dandanBase, "dandan", q, tmdbID, true, false)
		})
	}
	if cfg.BilibiliEnabled {
		launch(3, func(c context.Context) ([]DanmakuAnime, error) {
			return s.searchBiliAll(c, q)
		})
		launch(4, func(c context.Context) ([]DanmakuAnime, error) {
			return s.searchRenren(c, q, targetSeason)
		})
		launch(5, func(c context.Context) ([]DanmakuAnime, error) {
			return s.searchIqiyi(c, q, targetSeason)
		})
		launch(6, func(c context.Context) ([]DanmakuAnime, error) {
			return s.searchTencent(c, q)
		})
		if cfg.DandanAppID == "" || cfg.DandanAppSecret == "" {
			launch(7, func(c context.Context) ([]DanmakuAnime, error) {
				return s.searchDanDanMirror(c, q)
			})
		}
		if includeUGC {
			launch(8, func(c context.Context) ([]DanmakuAnime, error) {
				longList, err := s.searchBiliUGCWithOptions(c, q, true)
				if len(longList) > 0 {
					return longList, err
				}
				return s.searchBiliUGC(c, q)
			})
		}
	}

	wg.Wait()
	close(ch)

	var results []provResult
	for r := range ch {
		results = append(results, r)
	}
	sort.Slice(results, func(i, j int) bool { return results[i].order < results[j].order })

	var out []DanmakuAnime
	var firstErr error
	for _, r := range results {
		if r.err != nil && firstErr == nil {
			firstErr = r.err
		}
		out = append(out, r.list...)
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
		cfg := s.Config()
		switch provider {
		case "local_api":
			if s.localAPIURL == "" {
				return room, DanmakuMatch{Count: len(room)}, errors.New("未配置本地弹幕引擎地址")
			}
			ext, err = s.fetchDanDanV2Comments(ctx, s.localAPIURL, "local_api", rawID, cfg.ChConvert, false, true)
		case "custom":
			if cfg.CustomAPIURL == "" {
				return room, DanmakuMatch{Count: len(room)}, errors.New("未配置自定义弹幕服务地址")
			}
			ext, err = s.fetchDanDanV2Comments(ctx, cfg.CustomAPIURL, "custom", rawID, cfg.ChConvert, false, false)
		case "dandan":
			if cfg.DandanAppID == "" || cfg.DandanAppSecret == "" {
				return room, DanmakuMatch{Count: len(room)}, errors.New("未配置弹弹play凭证")
			}
			ext, err = s.fetchDanDanV2Comments(ctx, s.dandanBase, "dandan", rawID, cfg.ChConvert, true, false)
		case "dandan_mirror":
			ext, err = s.fetchDanDanMirrorComments(ctx, rawID, cfg.ChConvert)
		case "bili":
			ext, err = s.fetchBiliComments(ctx, rawID)
		case "bili_bv", "bili_ugc":
			ext, err = s.fetchBiliBVComments(ctx, rawID)
		case "renren":
			ext, err = s.fetchRenrenComments(ctx, rawID)
		case "iqiyi":
			ext, err = s.fetchIqiyiComments(ctx, rawID)
		case "tencent":
			ext, err = s.fetchTencentComments(ctx, rawID)
		default:
			return room, DanmakuMatch{Count: len(room)}, fmt.Errorf("不支持的弹幕源: %s", provider)
		}
		if err != nil {
			return room, DanmakuMatch{Count: len(room)}, err
		}
		if len(ext) > danmakuMaxExternal {
			ext = ext[:danmakuMaxExternal]
		}
		if len(ext) > 0 {
			s.writeCache(canonicalKey, danmakuDiskCache{
				At:           time.Now().Unix(),
				Anime:        animeTitle,
				EpisodeTitle: epTitle,
				Source:       provider,
				Items:        ext,
			})
		}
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

// CommentsByKeys fetches and merges up to 4 manually selected danmaku sources.
func (s *DanmakuStore) CommentsByKeys(ctx context.Context, realPath string, keys []string, bind bool) ([]DanmakuItem, DanmakuMatch, error) {
	seen := map[string]bool{}
	var clean []string
	for _, k := range keys {
		k = strings.TrimSpace(k)
		if k == "" || seen[k] {
			continue
		}
		seen[k] = true
		clean = append(clean, k)
		if len(clean) >= 4 {
			break
		}
	}
	if len(clean) == 0 {
		room := s.LoadRoom(realPath)
		return room, DanmakuMatch{Count: len(room)}, errors.New("未选择弹幕源")
	}
	if len(clean) == 1 {
		return s.CommentsByKey(ctx, realPath, clean[0], bind)
	}
	room := s.LoadRoom(realPath)
	type part struct {
		ext  []DanmakuItem
		meta DanmakuMatch
		err  error
	}
	parts := make([]part, len(clean))
	var wg sync.WaitGroup
	for i, k := range clean {
		wg.Add(1)
		go func(idx int, key string) {
			defer wg.Done()
			items, meta, err := s.CommentsByKey(ctx, realPath, key, false)
			if err != nil {
				parts[idx] = part{err: err}
				return
			}
			ext := make([]DanmakuItem, 0, len(items))
			for _, it := range items {
				if it.Source != "room" {
					ext = append(ext, it)
				}
			}
			parts[idx] = part{ext: ext, meta: meta}
		}(i, k)
	}
	wg.Wait()

	var tracks [][]DanmakuItem
	var sources []string
	var usedKeys []string
	var primary DanmakuMatch
	var lastErr error
	for i, p := range parts {
		if p.err != nil {
			lastErr = p.err
			continue
		}
		if len(p.ext) == 0 {
			continue
		}
		if len(tracks) == 0 {
			primary = p.meta
		}
		tracks = append(tracks, p.ext)
		if p.meta.Source != "" {
			sources = append(sources, p.meta.Source)
		}
		usedKeys = append(usedKeys, clean[i])
	}
	if len(tracks) == 0 {
		if lastErr != nil {
			return room, DanmakuMatch{Count: len(room)}, lastErr
		}
		return room, DanmakuMatch{Count: len(room)}, errors.New("所选弹幕源均无弹幕")
	}
	merged := mergeMultiSourceDanmakuWithPolicy(tracks, sources, room, false)
	primary.Source = joinUniqueDanmakuSources(sources)
	primary.Count = len(merged)
	if bind && realPath != "" {
		s.mu.Lock()
		s.bindings[realPath] = danmakuBinding{
			Key:          usedKeys[0],
			Keys:         usedKeys,
			Anime:        primary.Anime,
			EpisodeTitle: primary.EpisodeTitle,
			Source:       primary.Source,
			UpdatedAt:    time.Now().Unix(),
		}
		raw, _ := json.MarshalIndent(s.bindings, "", "  ")
		s.mu.Unlock()
		_ = writeAtomic(s.bindPath, raw)
	}
	return merged, primary, nil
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
	if s.localAPIURL != "" {
		list, err := s.searchDanDanV2(ctx, s.localAPIURL, "local_api", "葬送的芙莉莲", 0, false, true)
		if err != nil {
			return "", fmt.Errorf("本地弹幕引擎连接失败: %w", err)
		}
		return fmt.Sprintf("本地弹幕引擎正常（返回 %d 条结果）", len(list)), nil
	}
	if cfg.CustomAPIURL != "" {
		list, err := s.searchDanDanV2(ctx, cfg.CustomAPIURL, "custom", "葬送的芙莉莲", 0, false, false)
		if err != nil {
			return "", fmt.Errorf("自定义弹幕源连接失败: %w", err)
		}
		return fmt.Sprintf("自定义弹幕源正常（返回 %d 条结果）", len(list)), nil
	}
	if cfg.DandanAppID != "" && cfg.DandanAppSecret != "" {
		list, err := s.searchDanDanV2(ctx, s.dandanBase, "dandan", "葬送的芙莉莲", 0, true, false)
		if err != nil {
			return "", fmt.Errorf("弹弹play官方接口连接失败: %w", err)
		}
		return fmt.Sprintf("弹弹play官方接口正常（返回 %d 条结果）", len(list)), nil
	}
	if cfg.BilibiliEnabled {
		list, err := s.searchInternal(ctx, "葬送的芙莉莲", 0, 0, false)
		if err != nil && len(list) == 0 {
			return "", fmt.Errorf("内置多平台弹幕源连接失败: %w", err)
		}
		seen := map[string]bool{}
		var srcs []string
		for _, a := range list {
			if a.Source != "" && !seen[a.Source] {
				seen[a.Source] = true
				srcs = append(srcs, a.Source)
			}
		}
		if len(srcs) == 0 {
			return "内置多平台弹幕源已开启（当前测试关键词未返回结果）", nil
		}
		return fmt.Sprintf("内置多平台弹幕源正常（命中 %s，共 %d 条剧目）", strings.Join(srcs, "/"), len(list)), nil
	}
	return "当前未启用任何外网弹幕源（仅使用本地/家庭弹幕）", nil
}

// --- DanDanPlay v2 / danmu_api Client ---

func dandanSignature(appID, appSecret, apiPath string, ts int64) string {
	raw := appID + strconv.FormatInt(ts, 10) + apiPath + appSecret
	sum := sha256.Sum256([]byte(raw))
	return base64.StdEncoding.EncodeToString(sum[:])
}

func (s *DanmakuStore) doDanDanGet(ctx context.Context, base, apiPath, rawQuery string, sign, useLocal bool) ([]byte, error) {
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
	client := s.http
	if useLocal && s.localHTTP != nil {
		client = s.localHTTP
	}
	resp, err := client.Do(req)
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

func (s *DanmakuStore) searchDanDanV2(ctx context.Context, base, srcName, query string, tmdbID int, sign, useLocal bool) ([]DanmakuAnime, error) {
	v := url.Values{}
	v.Set("anime", query)
	if tmdbID > 0 && srcName == "dandan" {
		v.Set("tmdbId", strconv.Itoa(tmdbID))
	}
	body, err := s.doDanDanGet(ctx, base, "/api/v2/search/episodes", v.Encode(), sign, useLocal)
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

func (s *DanmakuStore) fetchDanDanV2Comments(ctx context.Context, base, srcName, episodeID string, chConvert int, sign, useLocal bool) ([]DanmakuItem, error) {
	apiPath := "/api/v2/comment/" + url.PathEscape(episodeID)
	v := url.Values{}
	v.Set("withRelated", "true")
	if chConvert > 0 {
		v.Set("chConvert", strconv.Itoa(chConvert))
	}
	body, err := s.doDanDanGet(ctx, base, apiPath, v.Encode(), sign, useLocal)
	if err != nil {
		return nil, err
	}
	trimmed := bytes.TrimSpace(body)
	if len(trimmed) > 0 && trimmed[0] == '<' {
		return parseBilibiliXML(trimmed, srcName)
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
		item, ok := parseDanmakuP(c.P, c.M, srcName)
		if ok {
			out = append(out, item)
		}
	}
	return out, nil
}

func (s *DanmakuStore) searchDanDanMirror(ctx context.Context, query string) ([]DanmakuAnime, error) {
	if s.dandanMirrorBase == "" {
		return nil, nil
	}
	rawPath := "/v2/search/episodes?anime=" + url.QueryEscape(query)
	target := strings.TrimRight(s.dandanMirrorBase, "/") + "/ddp/v1?path=" + url.QueryEscape(rawPath)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "dandanplay/windows 17.1.0")
	req.Header.Set("Accept", "application/json")
	resp, err := s.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 400 {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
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
			eps = append(eps, DanmakuEpisode{
				Key:     fmt.Sprintf("dandan_mirror:%s|%s|%s", idStr, sanitizePipe(a.AnimeTitle), sanitizePipe(ep.EpisodeTitle)),
				Title:   ep.EpisodeTitle,
				Episode: extractEpisodeNum(ep.EpisodeTitle, idx+1),
			})
		}
		if len(eps) > 0 {
			out = append(out, DanmakuAnime{Title: a.AnimeTitle, Source: "dandan_mirror", Episodes: eps})
		}
	}
	return out, nil
}

func (s *DanmakuStore) fetchDanDanMirrorComments(ctx context.Context, episodeID string, chConvert int) ([]DanmakuItem, error) {
	if s.dandanMirrorBase == "" {
		return nil, errors.New("未配置弹弹play镜像地址")
	}
	rawPath := fmt.Sprintf("/v2/comment/%s?withRelated=true&chConvert=%d", url.PathEscape(episodeID), chConvert)
	target := strings.TrimRight(s.dandanMirrorBase, "/") + "/ddp/v1?path=" + url.QueryEscape(rawPath)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "dandanplay/windows 17.1.0")
	req.Header.Set("Accept", "application/json")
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
		if item, ok := parseDanmakuP(c.P, c.M, "dandan_mirror"); ok {
			out = append(out, item)
		}
	}
	return out, nil
}

// --- Bilibili + 360kan Client ---

var biliWbiMixinTable = []int{
	46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
	33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40,
	61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11,
	36, 20, 34, 44, 52,
}

func (s *DanmakuStore) ensureBiliCookies(ctx context.Context) (string, string) {
	s.mu.Lock()
	if s.buvid3 != "" && time.Since(s.buvid3At) < 6*time.Hour {
		b3, b4 := s.buvid3, s.buvid4
		s.mu.Unlock()
		return b3, b4
	}
	s.mu.Unlock()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.biliBase+"/x/frontend/finger/spi", nil)
	if err != nil {
		return "", ""
	}
	req.Header.Set("User-Agent", danmakuDefaultUA)
	req.Header.Set("Referer", "https://www.bilibili.com/")
	resp, err := s.http.Do(req)
	if err != nil {
		return "", ""
	}
	defer resp.Body.Close()
	var parsed struct {
		Data struct {
			B3 string `json:"b_3"`
			B4 string `json:"b_4"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&parsed); err == nil && parsed.Data.B3 != "" {
		s.mu.Lock()
		s.buvid3 = parsed.Data.B3
		s.buvid4 = parsed.Data.B4
		s.buvid3At = time.Now()
		s.mu.Unlock()
		return parsed.Data.B3, parsed.Data.B4
	}
	return "", ""
}

func (s *DanmakuStore) getBiliWBI(ctx context.Context) string {
	s.mu.Lock()
	if s.wbiMixin != "" && time.Since(s.wbiAt) < 1*time.Hour {
		m := s.wbiMixin
		s.mu.Unlock()
		return m
	}
	s.mu.Unlock()

	body, err := s.biliGet(ctx, s.biliBase+"/x/web-interface/nav", "https://www.bilibili.com/")
	if err != nil {
		return ""
	}
	var parsed struct {
		Data struct {
			WbiImg struct {
				ImgURL string `json:"img_url"`
				SubURL string `json:"sub_url"`
			} `json:"wbi_img"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return ""
	}
	extractKey := func(u string) string {
		slash := strings.LastIndexByte(u, '/')
		if slash >= 0 {
			u = u[slash+1:]
		}
		if dot := strings.IndexByte(u, '.'); dot > 0 {
			u = u[:dot]
		}
		return u
	}
	orig := extractKey(parsed.Data.WbiImg.ImgURL) + extractKey(parsed.Data.WbiImg.SubURL)
	if len(orig) < 64 {
		return ""
	}
	var b strings.Builder
	for _, idx := range biliWbiMixinTable {
		if idx < len(orig) {
			b.WriteByte(orig[idx])
		}
		if b.Len() >= 32 {
			break
		}
	}
	mixin := b.String()
	if len(mixin) == 32 {
		s.mu.Lock()
		s.wbiMixin = mixin
		s.wbiAt = time.Now()
		s.mu.Unlock()
	}
	return mixin
}

func signBiliWBI(params url.Values, mixin string) string {
	params.Set("wts", strconv.FormatInt(time.Now().Unix(), 10))
	encoded := params.Encode()
	sum := md5.Sum([]byte(encoded + mixin))
	return encoded + "&w_rid=" + hex.EncodeToString(sum[:])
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
	if b3, b4 := s.ensureBiliCookies(ctx); b3 != "" {
		cookie := fmt.Sprintf("buvid3=%s; b_nut=%d", b3, time.Now().Unix())
		if b4 != "" {
			cookie += "; buvid4=" + b4
		}
		req.Header.Set("Cookie", cookie)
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

func (s *DanmakuStore) searchBiliAll(ctx context.Context, query string) ([]DanmakuAnime, error) {
	out, err := s.search360KanBili(ctx, query)
	if len(out) > 0 {
		return out, nil
	}
	wbiOut, wbiErr := s.searchBiliKeyword(ctx, query)
	if len(wbiOut) > 0 {
		return wbiOut, nil
	}
	if err != nil {
		return nil, err
	}
	return nil, wbiErr
}

func (s *DanmakuStore) search360KanBili(ctx context.Context, query string) ([]DanmakuAnime, error) {
	if s.kan360Base == "" {
		return nil, nil
	}
	u := strings.TrimRight(s.kan360Base, "/") + "/index?force_v=1&kw=" + url.QueryEscape(query)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", danmakuDefaultUA)
	req.Header.Set("Referer", "https://www.360kan.com/")
	resp, err := s.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 400 {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	var parsed struct {
		Data struct {
			LongData json.RawMessage `json:"longData"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, err
	}
	trimmedLong := bytes.TrimSpace(parsed.Data.LongData)
	if len(trimmedLong) == 0 || trimmedLong[0] != '{' {
		return nil, nil
	}
	var longData struct {
		Rows []struct {
			TitleTxt  string                     `json:"titleTxt"`
			Playlinks map[string]json.RawMessage `json:"playlinks"`
		} `json:"rows"`
	}
	if err := json.Unmarshal(trimmedLong, &longData); err != nil {
		return nil, err
	}
	var out []DanmakuAnime
	seenSeason := map[string]bool{}
	for i, row := range longData.Rows {
		if i >= 5 {
			break
		}
		var biliURL string
		for k, rawVal := range row.Playlinks {
			if !strings.HasPrefix(k, "bilibili") {
				continue
			}
			var v string
			if json.Unmarshal(rawVal, &v) == nil && v != "" {
				biliURL = v
				break
			}
		}
		if biliURL == "" {
			continue
		}
		var seasonURL, dedupKey string
		if m := reBiliEP.FindStringSubmatch(biliURL); m != nil {
			dedupKey = "ep" + m[1]
			seasonURL = s.biliBase + "/pgc/view/web/season?ep_id=" + m[1]
		} else if m := reBiliSS.FindStringSubmatch(biliURL); m != nil {
			dedupKey = "ss" + m[1]
			seasonURL = s.biliBase + "/pgc/view/web/season?season_id=" + m[1]
		}
		if seasonURL == "" || seenSeason[dedupKey] {
			continue
		}
		seenSeason[dedupKey] = true
		anime, sErr := s.fetchBiliSeason(ctx, seasonURL)
		if sErr == nil && len(anime.Episodes) > 0 {
			if anime.Title == "" {
				anime.Title = strings.TrimSpace(reStripTag.ReplaceAllString(row.TitleTxt, ""))
			}
			out = append(out, anime)
		}
	}
	return out, nil
}

func (s *DanmakuStore) searchBiliKeyword(ctx context.Context, query string) ([]DanmakuAnime, error) {
	var out []DanmakuAnime
	var firstErr error
	mixin := s.getBiliWBI(ctx)
	for _, st := range []string{"media_bangumi", "media_ft"} {
		v := url.Values{}
		v.Set("search_type", st)
		v.Set("keyword", query)
		var u string
		if mixin != "" {
			u = s.biliBase + "/x/web-interface/wbi/search/type?" + signBiliWBI(v, mixin)
		} else {
			u = s.biliBase + "/x/web-interface/search/type?" + v.Encode()
		}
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

func (s *DanmakuStore) searchBiliUGC(ctx context.Context, query string) ([]DanmakuAnime, error) {
	return s.searchBiliUGCWithOptions(ctx, query, false)
}

func (s *DanmakuStore) searchBiliUGCWithOptions(ctx context.Context, query string, longOnly bool) ([]DanmakuAnime, error) {
	mixin := s.getBiliWBI(ctx)
	v := url.Values{}
	v.Set("search_type", "video")
	v.Set("keyword", query)
	maxItems := 5
	if longOnly {
		v.Set("duration", "4")
		v.Set("page", "1")
		v.Set("page_size", "15")
		maxItems = 15
	}
	var u string
	if mixin != "" {
		u = s.biliBase + "/x/web-interface/wbi/search/type?" + signBiliWBI(v, mixin)
	} else {
		u = s.biliBase + "/x/web-interface/search/type?" + v.Encode()
	}
	body, err := s.biliGet(ctx, u, "https://search.bilibili.com/")
	if err != nil {
		return nil, err
	}
	var parsed struct {
		Data struct {
			Result []struct {
				BVID        string `json:"bvid"`
				Title       string `json:"title"`
				Duration    string `json:"duration"`
				VideoReview int    `json:"video_review"`
			} `json:"result"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, err
	}
	var out []DanmakuAnime
	for i, item := range parsed.Data.Result {
		if i >= maxItems {
			break
		}
		bvid := strings.TrimSpace(item.BVID)
		if bvid == "" {
			continue
		}
		cleanTitle := strings.TrimSpace(reStripTag.ReplaceAllString(item.Title, ""))
		if cleanTitle == "" {
			cleanTitle = bvid
		}
		out = append(out, DanmakuAnime{
			Title:  cleanTitle,
			Source: "bili_ugc",
			Episodes: []DanmakuEpisode{{
				Key:          fmt.Sprintf("bili_bv:%s|%s|视频弹幕", bvid, sanitizePipe(cleanTitle)),
				Title:        "视频弹幕",
				Episode:      1,
				DurationSec:  parseBiliDurationSec(item.Duration),
				DanmakuCount: item.VideoReview,
			}},
		})
	}
	return out, nil
}

func (s *DanmakuStore) fetchBiliBVComments(ctx context.Context, bvid string) ([]DanmakuItem, error) {
	body, err := s.biliGet(ctx, s.biliBase+"/x/player/pagelist?bvid="+url.QueryEscape(bvid), "https://www.bilibili.com/")
	if err != nil {
		return nil, err
	}
	var parsed struct {
		Data []struct {
			CID int64 `json:"cid"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, err
	}
	for _, p := range parsed.Data {
		if p.CID > 0 {
			return s.fetchBiliComments(ctx, strconv.FormatInt(p.CID, 10))
		}
	}
	return nil, errors.New("未找到该 B 站视频的分P CID")
}

func readProtoVarint(data []byte, pos int) (uint64, int, bool) {
	var val uint64
	var shift uint
	for pos < len(data) {
		b := data[pos]
		pos++
		val |= uint64(b&0x7f) << shift
		if b < 0x80 {
			return val, pos, true
		}
		shift += 7
		if shift >= 64 {
			return 0, pos, false
		}
	}
	return 0, pos, false
}

func skipProtoField(data []byte, pos int, wire uint64) (int, bool) {
	switch wire {
	case 0:
		_, next, ok := readProtoVarint(data, pos)
		return next, ok
	case 1:
		if pos+8 > len(data) {
			return pos, false
		}
		return pos + 8, true
	case 2:
		n, next, ok := readProtoVarint(data, pos)
		if !ok || n > uint64(len(data)-next) {
			return pos, false
		}
		return next + int(n), true
	case 5:
		if pos+4 > len(data) {
			return pos, false
		}
		return pos + 4, true
	default:
		return pos, false
	}
}

func parseBiliDanmakuElem(raw []byte) (DanmakuItem, bool) {
	pos := 0
	var progressMS uint64
	mode := 1
	color := 0xFFFFFF
	text := ""
	for pos < len(raw) {
		tag, next, ok := readProtoVarint(raw, pos)
		if !ok {
			return DanmakuItem{}, false
		}
		pos = next
		field := tag >> 3
		wire := tag & 7
		switch {
		case field == 2 && wire == 0:
			v, np, ok := readProtoVarint(raw, pos)
			if !ok {
				return DanmakuItem{}, false
			}
			progressMS = v
			pos = np
		case field == 3 && wire == 0:
			v, np, ok := readProtoVarint(raw, pos)
			if !ok {
				return DanmakuItem{}, false
			}
			mode = int(v)
			pos = np
		case field == 5 && wire == 0:
			v, np, ok := readProtoVarint(raw, pos)
			if !ok {
				return DanmakuItem{}, false
			}
			color = int(v) & 0xFFFFFF
			pos = np
		case field == 7 && wire == 2:
			n, np, ok := readProtoVarint(raw, pos)
			if !ok || n > uint64(len(raw)-np) {
				return DanmakuItem{}, false
			}
			text = strings.TrimSpace(string(raw[np : np+int(n)]))
			pos = np + int(n)
		default:
			np, ok := skipProtoField(raw, pos, wire)
			if !ok {
				return DanmakuItem{}, false
			}
			pos = np
		}
	}
	if text == "" {
		return DanmakuItem{}, false
	}
	if mode != 4 && mode != 5 {
		mode = 1
	}
	return DanmakuItem{
		Time:   float64(progressMS) / 1000.0,
		Mode:   mode,
		Color:  color,
		Text:   text,
		Source: "bili",
	}, true
}

// parseBiliSegProtobuf decodes Bilibili DmSegMobileReply (repeated DanmakuElem field 1).
func parseBiliSegProtobuf(raw []byte) []DanmakuItem {
	pos := 0
	var out []DanmakuItem
	for pos < len(raw) {
		tag, next, ok := readProtoVarint(raw, pos)
		if !ok {
			break
		}
		pos = next
		field := tag >> 3
		wire := tag & 7
		if field == 1 && wire == 2 {
			n, np, ok := readProtoVarint(raw, pos)
			if !ok || n > uint64(len(raw)-np) {
				break
			}
			if item, valid := parseBiliDanmakuElem(raw[np : np+int(n)]); valid {
				out = append(out, item)
			}
			pos = np + int(n)
			continue
		}
		np, ok := skipProtoField(raw, pos, wire)
		if !ok {
			break
		}
		pos = np
	}
	return out
}

func (s *DanmakuStore) fetchBiliSegComments(ctx context.Context, cid string) ([]DanmakuItem, bool) {
	firstURL := s.biliBase + "/x/v2/dm/web/seg.so?type=1&oid=" + url.QueryEscape(cid) + "&segment_index=1"
	firstRaw, err := s.biliGet(ctx, firstURL, "https://www.bilibili.com/")
	if err != nil || len(firstRaw) == 0 {
		return nil, false
	}
	first := parseBiliSegProtobuf(firstRaw)
	if len(first) == 0 {
		return nil, false
	}
	out := make([]DanmakuItem, 0, danmakuMaxExternal)
	out = append(out, first...)

	const maxSeg = 24
	const workers = 4
	for start := 2; start <= maxSeg && len(out) < danmakuMaxExternal; start += workers {
		end := start + workers - 1
		if end > maxSeg {
			end = maxSeg
		}
		batch := make([][]DanmakuItem, end-start+1)
		var wg sync.WaitGroup
		for idx := start; idx <= end; idx++ {
			wg.Add(1)
			go func(seg int) {
				defer wg.Done()
				segURL := fmt.Sprintf("%s/x/v2/dm/web/seg.so?type=1&oid=%s&segment_index=%d", s.biliBase, url.QueryEscape(cid), seg)
				raw, gErr := s.biliGet(ctx, segURL, "https://www.bilibili.com/")
				if gErr != nil || len(raw) == 0 {
					return
				}
				batch[seg-start] = parseBiliSegProtobuf(raw)
			}(idx)
		}
		wg.Wait()
		emptyCount := 0
		for _, segItems := range batch {
			if len(segItems) == 0 {
				emptyCount++
				continue
			}
			for _, it := range segItems {
				out = append(out, it)
				if len(out) >= danmakuMaxExternal {
					break
				}
			}
			if len(out) >= danmakuMaxExternal {
				break
			}
		}
		if emptyCount == len(batch) {
			break
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Time < out[j].Time })
	return out, true
}

func (s *DanmakuStore) fetchBiliComments(ctx context.Context, cid string) ([]DanmakuItem, error) {
	// Fetch single-request full XML first (~8,500+ comments in one request) to avoid
	// triggering Bilibili per-IP rate limits with 20+ concurrent seg.so requests.
	raw, xmlErr := s.biliGet(ctx, s.biliBase+"/x/v1/dm/list.so?oid="+url.QueryEscape(cid), "https://www.bilibili.com/")
	var xmlItems []DanmakuItem
	if xmlErr == nil {
		if parsed, parseErr := parseBilibiliXML(decompressDanmakuBytes(raw), "bili"); parseErr == nil {
			xmlItems = parsed
		}
	}
	if len(xmlItems) >= 500 {
		return xmlItems, nil
	}
	if segItems, segOK := s.fetchBiliSegComments(ctx, cid); segOK && len(segItems) > len(xmlItems) {
		return segItems, nil
	}
	if len(xmlItems) > 0 {
		return xmlItems, nil
	}
	if xmlErr != nil {
		return nil, xmlErr
	}
	return nil, nil
}

// --- Renren (人人美剧) Client ---

func randomHex(nBytes int) string {
	b := make([]byte, nBytes)
	_, _ = rand.Read(b)
	return strings.ToUpper(hex.EncodeToString(b))
}

func randomRenrenAliID() string {
	const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
	var b strings.Builder
	b.WriteString("aY")
	for i := 0; i < 22; i++ {
		n, _ := rand.Int(rand.Reader, big.NewInt(int64(len(chars))))
		b.WriteByte(chars[n.Int64()])
	}
	return b.String()
}

func renrenTVSign(apiPath string, ts int64, params map[string]string) string {
	var b strings.Builder
	b.WriteString(apiPath)
	b.WriteByte('t')
	b.WriteString(strconv.FormatInt(ts, 10))
	if len(params) > 0 {
		keys := make([]string, 0, len(params))
		for k := range params {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			b.WriteString(k)
			b.WriteString(params[k])
		}
	}
	b.WriteString(renrenTVSecret)
	sum := md5.Sum([]byte(b.String()))
	return hex.EncodeToString(sum[:])
}

func (s *DanmakuStore) doRenrenTVGet(ctx context.Context, hostBase, apiPath string, params map[string]string) ([]byte, int, error) {
	ts := time.Now().UnixMilli()
	sign := renrenTVSign(apiPath, ts, params)
	v := url.Values{}
	for k, val := range params {
		v.Set(k, val)
	}
	target := strings.TrimRight(hostBase, "/") + apiPath
	if enc := v.Encode(); enc != "" {
		target += "?" + enc
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("clientVersion", "1.2.2")
	req.Header.Set("p", "Android")
	req.Header.Set("deviceid", renrenTVDeviceID)
	req.Header.Set("token", "")
	req.Header.Set("aliid", randomRenrenAliID())
	req.Header.Set("umid", "")
	req.Header.Set("clienttype", "android_qwtv_RRSP")
	req.Header.Set("pkt", "rrmj")
	req.Header.Set("t", strconv.FormatInt(ts, 10))
	req.Header.Set("sign", sign)
	req.Header.Set("isAgree", "1")
	req.Header.Set("et", "2")
	req.Header.Set("User-Agent", "okhttp/3.12.13")

	resp, err := s.http.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return nil, resp.StatusCode, err
	}
	if len(raw) >= 2 && raw[0] == 0x1f && raw[1] == 0x8b {
		if zr, gErr := gzip.NewReader(bytes.NewReader(raw)); gErr == nil {
			defer zr.Close()
			if dec, rErr := io.ReadAll(io.LimitReader(zr, 8<<20)); rErr == nil {
				raw = dec
			}
		}
	}
	return raw, resp.StatusCode, nil
}

type renrenSearchCandidate struct {
	id       string
	title    string
	seasonNo int
}

func (s *DanmakuStore) searchRenren(ctx context.Context, query string, targetSeason int) ([]DanmakuAnime, error) {
	if s.renrenSearchBase == "" {
		return nil, nil
	}
	u := strings.TrimRight(s.renrenSearchBase, "/") + "/search/comprehensive/precise-mixed?keywords=" + url.QueryEscape(query) + "&searchAfter=&size=20"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("aliId", randomHex(16))
	req.Header.Set("ct", "win_rrsp_gw")
	req.Header.Set("cv", "1.24.2")
	req.Header.Set("token", "")
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "Boost.Beast/351")

	resp, err := s.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 400 {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	var parsed struct {
		Code string `json:"code"`
		Data struct {
			SeasonList []struct {
				ID       json.Number `json:"id"`
				Title    string      `json:"title"`
				Alias    string      `json:"alias"`
				Name     string      `json:"name"`
				SeasonNo int         `json:"seasonNo"`
			} `json:"seasonList"`
			FuzzySeasonList []struct {
				ID       json.Number `json:"id"`
				Title    string      `json:"title"`
				Alias    string      `json:"alias"`
				Name     string      `json:"name"`
				SeasonNo int         `json:"seasonNo"`
			} `json:"fuzzySeasonList"`
			SeriesList []struct {
				Name       string `json:"name"`
				SeasonList []struct {
					ID       json.Number `json:"id"`
					Title    string      `json:"title"`
					Alias    string      `json:"alias"`
					Name     string      `json:"name"`
					SeasonNo int         `json:"seasonNo"`
				} `json:"seasonList"`
			} `json:"seriesList"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, err
	}
	if parsed.Code != "" && parsed.Code != "0000" {
		return nil, fmt.Errorf("renren code %s", parsed.Code)
	}

	var cands []renrenSearchCandidate
	seenID := map[string]bool{}
	addCand := func(id, title string, seasonNo int) {
		id = strings.TrimSpace(id)
		if id == "" || seenID[id] {
			return
		}
		seenID[id] = true
		cands = append(cands, renrenSearchCandidate{
			id:       id,
			title:    strings.TrimSpace(reStripTag.ReplaceAllString(title, "")),
			seasonNo: seasonNo,
		})
	}
	for _, item := range parsed.Data.SeasonList {
		t := firstNonEmpty(item.Title, item.Alias, item.Name)
		addCand(item.ID.String(), t, item.SeasonNo)
	}
	for _, series := range parsed.Data.SeriesList {
		for _, item := range series.SeasonList {
			t := firstNonEmpty(item.Title, item.Alias, item.Name)
			if t == "" && series.Name != "" && item.SeasonNo > 0 {
				t = fmt.Sprintf("%s 第%d季", series.Name, item.SeasonNo)
			}
			addCand(item.ID.String(), t, item.SeasonNo)
		}
	}
	for _, item := range parsed.Data.FuzzySeasonList {
		t := firstNonEmpty(item.Title, item.Alias, item.Name)
		addCand(item.ID.String(), t, item.SeasonNo)
	}
	if len(cands) == 0 {
		return nil, nil
	}

	qNorm := normDanmakuTitle(query)
	sort.SliceStable(cands, func(i, j int) bool {
		score := func(c renrenSearchCandidate) int {
			sc := titleOverlapScore(normDanmakuTitle(c.title), []string{qNorm})
			if targetSeason > 0 && c.seasonNo == targetSeason {
				sc += 50
			}
			return sc
		}
		return score(cands[i]) > score(cands[j])
	})

	limit := len(cands)
	if limit > 4 {
		limit = 4
	}
	out := make([]DanmakuAnime, 0, limit)
	var mu sync.Mutex
	var wg sync.WaitGroup
	for i := 0; i < limit; i++ {
		c := cands[i]
		wg.Add(1)
		go func(cand renrenSearchCandidate) {
			defer wg.Done()
			anime, dErr := s.fetchRenrenDramaDetail(ctx, cand.id, cand.title)
			if dErr == nil && len(anime.Episodes) > 0 {
				mu.Lock()
				out = append(out, anime)
				mu.Unlock()
			}
		}(c)
	}
	wg.Wait()
	return out, nil
}

func (s *DanmakuStore) fetchRenrenDramaDetail(ctx context.Context, seriesID, fallbackTitle string) (DanmakuAnime, error) {
	params := map[string]string{
		"isAgeLimit": "false",
		"seriesId":   seriesID,
		"episodeId":  "",
		"clarity":    "HD",
		"caption":    "0",
		"hevcOpen":   "1",
	}
	var lastErr error
	for _, host := range s.renrenDetailBases {
		raw, status, err := s.doRenrenTVGet(ctx, host, "/qwtv/drama/details", params)
		if err != nil {
			lastErr = err
			continue
		}
		if status >= 400 {
			lastErr = fmt.Errorf("HTTP %d", status)
			continue
		}
		var parsed struct {
			Code string `json:"code"`
			Data struct {
				DramaInfo struct {
					Title string `json:"title"`
				} `json:"dramaInfo"`
				EpisodeList []struct {
					Sid       string `json:"sid"`
					EpisodeNo int    `json:"episodeNo"`
					Title     string `json:"title"`
				} `json:"episodeList"`
			} `json:"data"`
		}
		if err := json.Unmarshal(raw, &parsed); err != nil {
			lastErr = err
			continue
		}
		if parsed.Code != "0000" || len(parsed.Data.EpisodeList) == 0 {
			continue
		}
		showTitle := firstNonEmpty(parsed.Data.DramaInfo.Title, fallbackTitle)
		eps := make([]DanmakuEpisode, 0, len(parsed.Data.EpisodeList))
		for i, ep := range parsed.Data.EpisodeList {
			sid := strings.TrimSpace(ep.Sid)
			if sid == "" {
				continue
			}
			epNum := ep.EpisodeNo
			if epNum <= 0 {
				epNum = i + 1
			}
			epLabel := strings.TrimSpace(ep.Title)
			if epLabel == "" {
				epLabel = fmt.Sprintf("第%d集", epNum)
			}
			eps = append(eps, DanmakuEpisode{
				Key:     fmt.Sprintf("renren:%s|%s|%s", sid, sanitizePipe(showTitle), sanitizePipe(epLabel)),
				Title:   epLabel,
				Episode: epNum,
			})
		}
		if len(eps) > 0 {
			return DanmakuAnime{Title: showTitle, Source: "renren", Episodes: eps}, nil
		}
	}
	return DanmakuAnime{}, lastErr
}

func (s *DanmakuStore) fetchRenrenComments(ctx context.Context, epSid string) ([]DanmakuItem, error) {
	if idx := strings.IndexByte(epSid, '-'); idx >= 0 {
		epSid = epSid[idx+1:]
	}
	apiPath := "/v1/produce/danmu/EPISODE/" + url.PathEscape(epSid)
	var lastErr error
	for idx, host := range s.renrenDanmuBases {
		var raw []byte
		var status int
		var err error
		if idx == 0 {
			raw, status, err = s.doRenrenTVGet(ctx, host, apiPath, nil)
		} else {
			req, rErr := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(host, "/")+apiPath, nil)
			if rErr != nil {
				continue
			}
			req.Header.Set("User-Agent", "Boost.Beast/351")
			resp, rErr := s.http.Do(req)
			if rErr != nil {
				lastErr = rErr
				continue
			}
			status = resp.StatusCode
			raw, err = io.ReadAll(io.LimitReader(resp.Body, 8<<20))
			resp.Body.Close()
		}
		if err != nil {
			lastErr = err
			continue
		}
		if status == 404 {
			if bytes.Contains(raw, []byte("Document not found")) {
				return nil, nil
			}
			continue
		}
		if status >= 400 {
			lastErr = fmt.Errorf("HTTP %d", status)
			continue
		}
		type rrItem struct {
			P       string `json:"p"`
			D       string `json:"d"`
			Content string `json:"content"`
		}
		var arr []rrItem
		if bytes.HasPrefix(bytes.TrimSpace(raw), []byte("[")) {
			if err := json.Unmarshal(raw, &arr); err != nil {
				lastErr = err
				continue
			}
		} else {
			var wrapped struct {
				Data []rrItem `json:"data"`
			}
			if err := json.Unmarshal(raw, &wrapped); err != nil {
				lastErr = err
				continue
			}
			arr = wrapped.Data
		}
		out := make([]DanmakuItem, 0, len(arr))
		for _, it := range arr {
			if item, ok := parseDanmakuP(it.P, firstNonEmpty(it.D, it.Content), "renren"); ok {
				out = append(out, item)
			}
		}
		sort.Slice(out, func(i, j int) bool { return out[i].Time < out[j].Time })
		return out, nil
	}
	return nil, lastErr
}

// --- iQiyi (爱奇艺) Client ---

func (s *DanmakuStore) searchIqiyi(ctx context.Context, query string, targetSeason int) ([]DanmakuAnime, error) {
	if s.iqiyiSearchBase == "" {
		return nil, nil
	}
	u := fmt.Sprintf("%s/portal/lw/search/homePageV3?key=%s&current_page=1&page_size=8&version=13.072.22029&mode=1",
		strings.TrimRight(s.iqiyiSearchBase, "/"), url.QueryEscape(query))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", danmakuDefaultUA)
	req.Header.Set("Referer", "https://www.iqiyi.com/")
	resp, err := s.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 400 {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	type iqiyiAlbum struct {
		Title   string      `json:"title"`
		QipuID  json.Number `json:"qipuId"`
		SiteID  string      `json:"siteId"`
		PageURL string      `json:"pageUrl"`
		Videos  []struct {
			QipuID json.Number `json:"qipuId"`
			Title  string      `json:"title"`
		} `json:"videos"`
	}
	var parsed struct {
		Data struct {
			Templates []struct {
				Template         int          `json:"template"`
				AlbumInfo        iqiyiAlbum   `json:"albumInfo"`
				IntentAlbumInfos []iqiyiAlbum `json:"intentAlbumInfos"`
			} `json:"templates"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, err
	}

	var out []DanmakuAnime
	seen := map[string]bool{}
	appendAlbum := func(alb iqiyiAlbum, fromIntent bool) {
		if len(out) >= 4 || alb.Title == "" || strings.Contains(alb.PageURL, "immersiveShort") {
			return
		}
		if alb.SiteID != "iqiyi" {
			if !fromIntent || alb.SiteID != "" || !strings.Contains(alb.PageURL, "iqiyi.com") {
				return
			}
		}
		aid := strings.TrimSpace(alb.QipuID.String())
		if aid == "" || aid == "0" || seen[aid] {
			return
		}
		seen[aid] = true
		var eps []DanmakuEpisode
		if (len(alb.Videos) > 0 || fromIntent) && s.iqiyiAlbumBase != "" {
			eps = s.fetchIqiyiEpisodes(ctx, aid, alb.Title)
			if len(eps) == 0 && len(alb.Videos) > 0 {
				for idx, v := range alb.Videos {
					vid := strings.TrimSpace(v.QipuID.String())
					if vid == "" {
						continue
					}
					epTitle := firstNonEmpty(v.Title, fmt.Sprintf("第%d集", idx+1))
					eps = append(eps, DanmakuEpisode{
						Key:     fmt.Sprintf("iqiyi:%s|%s|%s", vid, sanitizePipe(alb.Title), sanitizePipe(epTitle)),
						Title:   epTitle,
						Episode: idx + 1,
					})
				}
			}
		}
		if len(eps) == 0 && !fromIntent {
			eps = []DanmakuEpisode{{
				Key:     fmt.Sprintf("iqiyi:%s|%s|正片", aid, sanitizePipe(alb.Title)),
				Title:   "正片",
				Episode: 1,
			}}
		}
		if len(eps) > 0 {
			out = append(out, DanmakuAnime{Title: alb.Title, Source: "iqiyi", Episodes: eps})
		}
	}

	// Pass 1: franchise multi-season intentAlbumInfos (template 112), prioritizing targetSeason.
	for _, tpl := range parsed.Data.Templates {
		if len(tpl.IntentAlbumInfos) == 0 {
			continue
		}
		var matched, rest []iqiyiAlbum
		for _, alb := range tpl.IntentAlbumInfos {
			if targetSeason > 0 {
				_, cs := StripSeasonSuffix(cleanMovieTitleForCompare(alb.Title))
				if cs == 0 {
					cs = trailingBareSeasonNum(alb.Title)
				}
				if cs == targetSeason || (targetSeason == 1 && cs == 0) {
					matched = append(matched, alb)
					continue
				}
			}
			rest = append(rest, alb)
		}
		for _, alb := range matched {
			appendAlbum(alb, true)
		}
		if len(matched) == 0 {
			for _, alb := range rest {
				appendAlbum(alb, true)
			}
		}
	}
	// Pass 2: primary album cards (skip template 108 short UGC clips unless nothing else matched).
	for _, tpl := range parsed.Data.Templates {
		if tpl.Template == 108 {
			continue
		}
		appendAlbum(tpl.AlbumInfo, false)
	}
	if len(out) == 0 {
		for _, tpl := range parsed.Data.Templates {
			if tpl.Template == 108 {
				appendAlbum(tpl.AlbumInfo, false)
			}
		}
	}
	return out, nil
}

func (s *DanmakuStore) fetchIqiyiEpisodes(ctx context.Context, aid, showTitle string) []DanmakuEpisode {
	u := fmt.Sprintf("%s/albums/album/avlistinfo?aid=%s&size=100&page=1",
		strings.TrimRight(s.iqiyiAlbumBase, "/"), url.QueryEscape(aid))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil
	}
	req.Header.Set("User-Agent", danmakuDefaultUA)
	req.Header.Set("Referer", "https://www.iqiyi.com/")
	resp, err := s.http.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil || resp.StatusCode >= 400 {
		return nil
	}
	var parsed struct {
		Data struct {
			Epsodelist []struct {
				TvID  json.Number `json:"tvId"`
				Name  string      `json:"name"`
				Order int         `json:"order"`
			} `json:"epsodelist"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil
	}
	eps := make([]DanmakuEpisode, 0, len(parsed.Data.Epsodelist))
	for idx, ep := range parsed.Data.Epsodelist {
		tvid := strings.TrimSpace(ep.TvID.String())
		if tvid == "" {
			continue
		}
		epNum := ep.Order
		if epNum <= 0 {
			epNum = idx + 1
		}
		epTitle := firstNonEmpty(ep.Name, fmt.Sprintf("第%d集", epNum))
		eps = append(eps, DanmakuEpisode{
			Key:     fmt.Sprintf("iqiyi:%s|%s|%s", tvid, sanitizePipe(showTitle), sanitizePipe(epTitle)),
			Title:   epTitle,
			Episode: epNum,
		})
	}
	return eps
}

func (s *DanmakuStore) fetchIqiyiComments(ctx context.Context, tvid string) ([]DanmakuItem, error) {
	if s.iqiyiBulletBase == "" || len(tvid) < 4 {
		return nil, errors.New("爱奇艺剧集编号无效")
	}
	s1 := tvid[len(tvid)-4 : len(tvid)-2]
	s2 := tvid[len(tvid)-2:]
	base := strings.TrimRight(s.iqiyiBulletBase, "/")

	var out []DanmakuItem
	const batchSize = 6
	for start := 1; start <= 36; start += batchSize {
		type pageRes struct {
			page  int
			items []DanmakuItem
			done  bool
		}
		results := make([]pageRes, batchSize)
		var wg sync.WaitGroup
		for j := 0; j < batchSize; j++ {
			page := start + j
			wg.Add(1)
			go func(slot, p int) {
				defer wg.Done()
				u := fmt.Sprintf("%s/bullet/%s/%s/%s_300_%d.z", base, s1, s2, url.PathEscape(tvid), p)
				req, rErr := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
				if rErr != nil {
					results[slot] = pageRes{page: p, done: true}
					return
				}
				req.Header.Set("User-Agent", danmakuDefaultUA)
				req.Header.Set("Referer", "https://www.iqiyi.com/")
				resp, rErr := s.http.Do(req)
				if rErr != nil {
					results[slot] = pageRes{page: p, done: true}
					return
				}
				defer resp.Body.Close()
				if resp.StatusCode >= 400 {
					results[slot] = pageRes{page: p, done: true}
					return
				}
				raw, rErr := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
				if rErr != nil || len(raw) == 0 {
					results[slot] = pageRes{page: p, done: true}
					return
				}
				var xmlBytes []byte
				if zr, zErr := zlib.NewReader(bytes.NewReader(raw)); zErr == nil {
					xmlBytes, _ = io.ReadAll(io.LimitReader(zr, 8<<20))
					zr.Close()
				} else {
					xmlBytes = decompressDanmakuBytes(raw)
				}
				items := parseIqiyiBulletXML(xmlBytes)
				results[slot] = pageRes{page: p, items: items, done: len(items) == 0}
			}(j, page)
		}
		wg.Wait()
		stop := false
		for _, r := range results {
			out = append(out, r.items...)
			if r.done {
				stop = true
			}
			if len(out) >= danmakuMaxExternal {
				stop = true
			}
		}
		if stop {
			break
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Time < out[j].Time })
	return out, nil
}

func parseIqiyiBulletXML(raw []byte) []DanmakuItem {
	dec := xml.NewDecoder(bytes.NewReader(raw))
	dec.Strict = false
	var out []DanmakuItem
	var inBullet bool
	var curTag string
	var content, colorStr string
	var showTime float64
	var pos int
	for {
		tok, err := dec.Token()
		if err != nil {
			break
		}
		switch t := tok.(type) {
		case xml.StartElement:
			if t.Name.Local == "bulletInfo" {
				inBullet = true
				content, colorStr = "", ""
				showTime, pos = 0, 0
			} else if inBullet {
				curTag = t.Name.Local
			}
		case xml.CharData:
			if !inBullet {
				continue
			}
			val := string(t)
			switch curTag {
			case "content":
				content += val
			case "showTime":
				if f, pErr := strconv.ParseFloat(strings.TrimSpace(val), 64); pErr == nil {
					showTime = f
				}
			case "color":
				colorStr = strings.TrimSpace(val)
			case "position":
				pos, _ = strconv.Atoi(strings.TrimSpace(val))
			}
		case xml.EndElement:
			if t.Name.Local == "bulletInfo" && inBullet {
				inBullet = false
				clean := strings.TrimSpace(content)
				if clean != "" && showTime >= 0 {
					mode := 1
					if pos == 1 {
						mode = 5
					} else if pos == 2 {
						mode = 4
					}
					color := 0xFFFFFF
					if colorStr != "" {
						if c, cErr := strconv.ParseInt(strings.TrimPrefix(colorStr, "#"), 16, 32); cErr == nil && c > 0 && c <= 0xFFFFFF {
							color = int(c)
						}
					}
					out = append(out, DanmakuItem{
						Time:   showTime,
						Mode:   mode,
						Color:  color,
						Text:   clean,
						Source: "iqiyi",
					})
				}
			}
			curTag = ""
		}
	}
	return out
}

// --- Tencent Video (腾讯视频) Client ---

func (s *DanmakuStore) searchTencent(ctx context.Context, query string) ([]DanmakuAnime, error) {
	if s.tencentSearchBase == "" {
		return nil, nil
	}
	payload, _ := json.Marshal(map[string]any{
		"version":     "24072901",
		"clientType":  1,
		"filterValue": "",
		"uuid":        "115list-danmaku",
		"retry":       0,
		"query":       query,
		"pagenum":     0,
		"pagesize":    8,
		"queryFrom":   0,
		"isneedQc":    true,
		"extraInfo":   map[string]string{"isNewMarkLabel": "1", "multi_terminal_pc": "1"},
	})
	u := strings.TrimRight(s.tencentSearchBase, "/") + "/trpc.videosearch.mobile_search.MultiTerminalSearch/MbSearch?vplatform=2"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u, bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", danmakuDefaultUA)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "https://v.qq.com")
	req.Header.Set("Referer", "https://v.qq.com/")
	resp, err := s.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 400 {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	var parsed struct {
		Data struct {
			NormalList struct {
				ItemList []struct {
					Doc struct {
						ID string `json:"id"`
					} `json:"doc"`
					VideoInfo struct {
						Title        string `json:"title"`
						EpisodeSites []struct {
							EnName          string `json:"enName"`
							EpisodeInfoList []struct {
								ID    string `json:"id"`
								Title string `json:"title"`
							} `json:"episodeInfoList"`
						} `json:"episodeSites"`
					} `json:"videoInfo"`
				} `json:"itemList"`
			} `json:"normalList"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, err
	}
	var out []DanmakuAnime
	for _, item := range parsed.Data.NormalList.ItemList {
		showTitle := strings.TrimSpace(reStripTag.ReplaceAllString(item.VideoInfo.Title, ""))
		if showTitle == "" {
			continue
		}
		var hasQQ bool
		var eps []DanmakuEpisode
		for _, site := range item.VideoInfo.EpisodeSites {
			if site.EnName != "qq" {
				continue
			}
			hasQQ = true
			for idx, ep := range site.EpisodeInfoList {
				vid := strings.TrimSpace(ep.ID)
				if vid == "" {
					continue
				}
				epTitle := firstNonEmpty(ep.Title, fmt.Sprintf("第%d集", idx+1))
				eps = append(eps, DanmakuEpisode{
					Key:     fmt.Sprintf("tencent:%s|%s|%s", vid, sanitizePipe(showTitle), sanitizePipe(epTitle)),
					Title:   epTitle,
					Episode: extractEpisodeNum(epTitle, idx+1),
				})
			}
			break
		}
		if !hasQQ {
			continue
		}
		if len(eps) == 0 && item.Doc.ID != "" {
			eps = s.fetchTencentCoverVideos(ctx, item.Doc.ID, showTitle)
		}
		if len(eps) > 0 {
			out = append(out, DanmakuAnime{Title: showTitle, Source: "tencent", Episodes: eps})
			if len(out) >= 3 {
				break
			}
		}
	}
	return out, nil
}

func (s *DanmakuStore) fetchTencentCoverVideos(ctx context.Context, cid, showTitle string) []DanmakuEpisode {
	payload, _ := json.Marshal(map[string]any{
		"page_params": map[string]string{
			"req_from": "web_vsite", "page_id": "vsite_episode_list", "page_type": "detail_operation",
			"id_type": "1", "cid": cid, "lid": "", "page_num": "", "page_size": "100", "page_context": "",
		},
		"has_cache": 1,
	})
	u := strings.TrimRight(s.tencentSearchBase, "/") + "/trpc.universal_backend_service.page_server_rpc.PageServer/GetPageData?video_appid=3000010&vplatform=2"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u, bytes.NewReader(payload))
	if err != nil {
		return nil
	}
	req.Header.Set("User-Agent", danmakuDefaultUA)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "https://v.qq.com")
	req.Header.Set("Referer", "https://v.qq.com/")
	resp, err := s.http.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil || resp.StatusCode >= 400 {
		return nil
	}
	var parsed struct {
		Data struct {
			ModuleListDatas []struct {
				ModuleDatas []struct {
					ItemDataLists struct {
						ItemDatas []struct {
							ItemParams struct {
								VID       string `json:"vid"`
								Title     string `json:"title"`
								IsTrailer string `json:"is_trailer"`
							} `json:"item_params"`
						} `json:"item_datas"`
					} `json:"item_data_lists"`
				} `json:"module_datas"`
			} `json:"module_list_datas"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil
	}
	var eps []DanmakuEpisode
	for _, ml := range parsed.Data.ModuleListDatas {
		for _, md := range ml.ModuleDatas {
			for idx, it := range md.ItemDataLists.ItemDatas {
				vid := strings.TrimSpace(it.ItemParams.VID)
				if vid == "" || it.ItemParams.IsTrailer == "1" {
					continue
				}
				epTitle := firstNonEmpty(it.ItemParams.Title, "正片")
				eps = append(eps, DanmakuEpisode{
					Key:     fmt.Sprintf("tencent:%s|%s|%s", vid, sanitizePipe(showTitle), sanitizePipe(epTitle)),
					Title:   epTitle,
					Episode: extractEpisodeNum(epTitle, idx+1),
				})
			}
		}
	}
	return eps
}

func (s *DanmakuStore) fetchTencentComments(ctx context.Context, vid string) ([]DanmakuItem, error) {
	if s.tencentBarrageBase == "" || vid == "" {
		return nil, errors.New("腾讯视频编号无效")
	}
	base := strings.TrimRight(s.tencentBarrageBase, "/")
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/barrage/base/"+url.PathEscape(vid), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", danmakuDefaultUA)
	req.Header.Set("Referer", "https://v.qq.com/")
	resp, err := s.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 400 {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	var idxParsed struct {
		SegmentIndex map[string]struct {
			SegmentName  string `json:"segment_name"`
			SegmentStart string `json:"segment_start"`
		} `json:"segment_index"`
	}
	if err := json.Unmarshal(body, &idxParsed); err != nil {
		return nil, err
	}
	type segRef struct {
		start int64
		name  string
	}
	segs := make([]segRef, 0, len(idxParsed.SegmentIndex))
	for _, v := range idxParsed.SegmentIndex {
		if v.SegmentName == "" {
			continue
		}
		st, _ := strconv.ParseInt(v.SegmentStart, 10, 64)
		segs = append(segs, segRef{start: st, name: v.SegmentName})
	}
	sort.Slice(segs, func(i, j int) bool { return segs[i].start < segs[j].start })
	if len(segs) == 0 {
		return nil, nil
	}
	const maxSegs = 72
	if len(segs) > maxSegs {
		sampled := make([]segRef, 0, maxSegs)
		step := float64(len(segs)) / float64(maxSegs)
		for i := 0; i < maxSegs; i++ {
			idx := int(float64(i) * step)
			if idx >= len(segs) {
				idx = len(segs) - 1
			}
			sampled = append(sampled, segs[idx])
		}
		segs = sampled
	}

	var out []DanmakuItem
	var mu sync.Mutex
	var wg sync.WaitGroup
	sem := make(chan struct{}, 8)
	for _, sg := range segs {
		wg.Add(1)
		go func(segName string) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			su := fmt.Sprintf("%s/barrage/segment/%s/%s", base, url.PathEscape(vid), url.PathEscape(segName))
			sReq, rErr := http.NewRequestWithContext(ctx, http.MethodGet, su, nil)
			if rErr != nil {
				return
			}
			sReq.Header.Set("User-Agent", danmakuDefaultUA)
			sReq.Header.Set("Referer", "https://v.qq.com/")
			sResp, rErr := s.http.Do(sReq)
			if rErr != nil {
				return
			}
			defer sResp.Body.Close()
			if sResp.StatusCode >= 400 {
				return
			}
			sBody, rErr := io.ReadAll(io.LimitReader(sResp.Body, 4<<20))
			if rErr != nil {
				return
			}
			var segParsed struct {
				BarrageList []struct {
					TimeOffset   string `json:"time_offset"`
					Content      string `json:"content"`
					ContentStyle string `json:"content_style"`
				} `json:"barrage_list"`
			}
			if json.Unmarshal(sBody, &segParsed) != nil {
				return
			}
			local := make([]DanmakuItem, 0, len(segParsed.BarrageList))
			for _, b := range segParsed.BarrageList {
				text := strings.TrimSpace(b.Content)
				if text == "" {
					continue
				}
				ms, pErr := strconv.ParseFloat(strings.TrimSpace(b.TimeOffset), 64)
				if pErr != nil || ms < 0 {
					continue
				}
				color := 0xFFFFFF
				mode := 1
				if b.ContentStyle != "" {
					var st struct {
						Color    string `json:"color"`
						Position int    `json:"position"`
					}
					if json.Unmarshal([]byte(b.ContentStyle), &st) == nil {
						if st.Color != "" {
							if c, cErr := strconv.ParseInt(strings.TrimPrefix(st.Color, "#"), 16, 32); cErr == nil && c > 0 && c <= 0xFFFFFF {
								color = int(c)
							}
						}
						if st.Position == 1 {
							mode = 5
						} else if st.Position == 2 {
							mode = 4
						}
					}
				}
				local = append(local, DanmakuItem{
					Time:   ms / 1000.0,
					Mode:   mode,
					Color:  color,
					Text:   text,
					Source: "tencent",
				})
			}
			if len(local) > 0 {
				mu.Lock()
				out = append(out, local...)
				mu.Unlock()
			}
		}(sg.name)
	}
	wg.Wait()
	sort.Slice(out, func(i, j int) bool { return out[i].Time < out[j].Time })
	return out, nil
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

var (
	reEpSxxEyy       = regexp.MustCompile(`(?i)\bS\d{1,2}E(\d{1,4})\b`)
	reEpChinese      = regexp.MustCompile(`第\s*([0-9]+|[一二三四五六七八九十百]+)\s*[集话話期回]`)
	reEpPrefix       = regexp.MustCompile(`(?i)(?:^|[\s_\-])EP?\.?\s*0*(\d{1,4})\b`)
	reEpLeadingNum   = regexp.MustCompile(`^\s*0*(\d{1,4})(?:\s|[.:：\-]|$)`)
	reMovieFeatureKw = regexp.MustCompile(`正片|完整版|电影|剧场版|原声|普通话|国语|粤语|中字`)
)

func extractEpisodeNum(title string, fallback int) int {
	trimmed := strings.TrimSpace(reBracketHead.ReplaceAllString(title, ""))
	if trimmed == "" {
		return fallback
	}
	if n, err := strconv.Atoi(trimmed); err == nil && n > 0 && n < 2000 {
		return n
	}
	if m := reEpSplitFirst.FindStringSubmatch(trimmed); m != nil {
		if n, err := strconv.Atoi(m[1]); err == nil && n > 0 && n < 2000 {
			return n
		}
	}
	if reEpSplitRest.MatchString(trimmed) {
		return 0
	}
	if m := reEpSxxEyy.FindStringSubmatch(trimmed); m != nil {
		if n, err := strconv.Atoi(m[1]); err == nil && n > 0 && n < 2000 {
			return n
		}
	}
	if m := reEpChinese.FindStringSubmatch(trimmed); m != nil {
		if n := parseCNNumber(m[1]); n > 0 && n < 2000 {
			return n
		}
	}
	if m := reEpPrefix.FindStringSubmatch(trimmed); m != nil {
		if n, err := strconv.Atoi(m[1]); err == nil && n > 0 && n < 2000 {
			return n
		}
	}
	if reMovieFeatureKw.MatchString(trimmed) {
		return fallback
	}
	if m := reEpLeadingNum.FindStringSubmatch(trimmed); m != nil {
		if n, err := strconv.Atoi(m[1]); err == nil && n > 0 && n < 1900 {
			return n
		}
	}
	return fallback
}
