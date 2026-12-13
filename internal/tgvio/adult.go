package tgvio

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"io"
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

	"github.com/PuerkitoBio/goquery"
	"golang.org/x/time/rate"
)

// JavDBAccount stores an optional JavDB App API account for pure-JSON access.
type JavDBAccount struct {
	UserID   int64  `json:"user_id,omitempty"`
	Username string `json:"username"`
	Password string `json:"password,omitempty"`
	Token    string `json:"token,omitempty"`
	Updated  int64  `json:"updated,omitempty"`
}

// AdultConfig configures the isolated private adult media library.
type AdultConfig struct {
	Enabled         bool           `json:"enabled"`
	Paths           []string       `json:"paths"`
	PasswordHash    string         `json:"password_hash,omitempty"`
	PasswordEnabled *bool          `json:"password_enabled,omitempty"`
	HideNav         *bool          `json:"hide_nav,omitempty"`
	Blur            *bool          `json:"blur,omitempty"`
	Aspect          string         `json:"aspect,omitempty"` // "landscape" | "portrait"
	AutoScrape      *bool          `json:"auto_scrape,omitempty"`
	AutoRename      *bool          `json:"auto_rename,omitempty"`
	ScrapeProxy     string         `json:"scrape_proxy,omitempty"`
	MetaTubeURL     string         `json:"metatube_url,omitempty"`
	MetaTubeToken   string         `json:"metatube_token,omitempty"`
	JavDBDeviceUUID string         `json:"javdb_device_uuid,omitempty"`
	JavDBHost       string         `json:"javdb_host,omitempty"`
	JavDBAccounts   []JavDBAccount `json:"javdb_accounts,omitempty"`
	StrmToken       string         `json:"strm_token,omitempty"`
}

func (c AdultConfig) PasswordActive() bool {
	if c.PasswordHash == "" {
		return false
	}
	if c.PasswordEnabled != nil {
		return *c.PasswordEnabled
	}
	return true
}

func (c AdultConfig) HideNavEnabled() bool {
	if c.HideNav != nil {
		return *c.HideNav
	}
	return true
}

func (c AdultConfig) BlurEnabled() bool {
	return false
}

func (c AdultConfig) AutoScrapeEnabled() bool {
	return c.AutoScrape == nil || *c.AutoScrape
}

func (c AdultConfig) AutoRenameEnabled() bool {
	return c.AutoRename == nil || *c.AutoRename
}

func (c AdultConfig) EffectiveAspect() string {
	if c.Aspect == "portrait" {
		return "portrait"
	}
	return "landscape"
}

// AdultBookmark is a saved timestamp marker inside an adult video.
type AdultBookmark struct {
	At    float64 `json:"at"`
	Label string  `json:"label,omitempty"`
}

// AdultItem is one indexed entry in the private adult library.
type AdultItem struct {
	Key        string          `json:"key"`
	Code       string          `json:"code"`
	Name       string          `json:"name"`
	Dir        string          `json:"dir"`
	IsDir      bool            `json:"is_dir,omitempty"`
	Size       int64           `json:"size,omitempty"`
	Title      string          `json:"title,omitempty"`
	Date       string          `json:"date,omitempty"`
	Year       int             `json:"year,omitempty"`
	Runtime    int             `json:"runtime,omitempty"`
	Rating     float64         `json:"rating,omitempty"`
	Studio     string          `json:"studio,omitempty"`
	Series     string          `json:"series,omitempty"`
	Actors     []string        `json:"actors,omitempty"`
	Genres     []string        `json:"genres,omitempty"`
	FileTags   []string        `json:"file_tags,omitempty"` // 中字, 4K, 无码, 破解, VR
	Plot       string          `json:"plot,omitempty"`
	Samples    []string        `json:"samples,omitempty"`
	TrailerURL string          `json:"trailer_url,omitempty"`
	CoverFile  string          `json:"cover_file,omitempty"`
	ThumbFile  string          `json:"thumb_file,omitempty"`
	CoverURL   string          `json:"cover_url,omitempty"`
	ThumbURL   string          `json:"thumb_url,omitempty"`
	JavdbID    string          `json:"javdb_id,omitempty"`
	Source     string          `json:"source,omitempty"` // "javdb" | "r18dev" | "javbus" | "metatube" | "nfo" | "filename"
	Scraped    bool            `json:"scraped,omitempty"`
	None       bool            `json:"none,omitempty"`
	Manual     bool            `json:"manual,omitempty"`
	Folders    []string        `json:"folders,omitempty"`
	Starred    bool            `json:"starred,omitempty"`
	Pos        float64         `json:"pos,omitempty"`
	Dur        float64         `json:"dur,omitempty"`
	WatchedAt  int64           `json:"watched_at,omitempty"`
	Bookmarks  []AdultBookmark `json:"bookmarks,omitempty"`
	At         int64           `json:"at"`
}

// AdultMeta is a metadata candidate returned by Scrape/Search.
type AdultMeta struct {
	Code     string   `json:"code"`
	Title    string   `json:"title"`
	Date     string   `json:"date,omitempty"`
	Year     int      `json:"year,omitempty"`
	Runtime  int      `json:"runtime,omitempty"`
	Rating   float64  `json:"rating,omitempty"`
	Studio   string   `json:"studio,omitempty"`
	Series   string   `json:"series,omitempty"`
	Actors   []string `json:"actors,omitempty"`
	Genres   []string `json:"genres,omitempty"`
	Plot     string   `json:"plot,omitempty"`
	CoverURL   string   `json:"cover_url,omitempty"`
	ThumbURL   string   `json:"thumb_url,omitempty"`
	Samples    []string `json:"samples,omitempty"`
	TrailerURL string   `json:"trailer_url,omitempty"`
	JavdbID    string   `json:"javdb_id,omitempty"`
	Source   string   `json:"source"`
}

// AdultStats summarizes the private library for the admin settings page.
type AdultStats struct {
	Total   int `json:"total"`
	Scraped int `json:"scraped"`
	Actors  int `json:"actors"`
	Pending int `json:"pending"`
}

type adultUnlockSession struct {
	userID   int64
	lastSeen time.Time
}

type adultJob struct {
	key  string
	code string
}

// AdultStore manages the isolated private adult library, password vault sessions,
// background rate-limited metadata scraping, and authenticated cover image caching.
type AdultStore struct {
	dir        string
	cfgPath    string
	dataPath   string
	posterDir  string
	http       *http.Client
	limiter    *rate.Limiter
	mu         sync.Mutex
	cfg        AdultConfig
	items      map[string]*AdultItem
	saveAt     *time.Timer
	queue        chan adultJob
	queued       map[string]bool
	enrichTried  map[string]time.Time
	onScraped    func(AdultItem)
	sessionMu    sync.Mutex
	sessions     map[string]*adultUnlockSession // token -> session
	javdbHostMem string
	javdbHostAt  time.Time
	javdbAcctSeq uint64
}

var (
	adultOnce     sync.Once
	adultInstance *AdultStore

	reFC2Code      = regexp.MustCompile(`(?i)\bFC2[-_\s]*(?:PPV[-_\s]*)?(\d{5,8})\b`)
	reHeyzoParse   = regexp.MustCompile(`(?i)\bHEYZO[-_\s]*(\d{3,5})\b`)
	reUncensPrefix = regexp.MustCompile(`(?i)(?:^|[^a-z0-9])(1PONDO|10MUSUME|CARIB|PACO)[-_\s]*(\d{6})[-_](\d{2,3})(?:[^0-9]|$)`)
	reUncensDate   = regexp.MustCompile(`(?i)(?:^|[^0-9])(\d{6})[-_](\d{2,3})(?:[^0-9]|$)`)
	reTokyoParse   = regexp.MustCompile(`(?i)(?:^|[^a-z0-9])(n|k|kb)-?(\d{4})(?:[^a-z0-9]|$)`)
	reLeadingDate  = regexp.MustCompile(`(?:19|20)\d{2}[-_.]\d{2}[-_.]\d{2}`)
	reStdAdultCode = regexp.MustCompile(`(?i)(?:^|[^a-z0-9])(?:\d{1,2})?(\d{3}[a-z]{2,5}|[a-z]{2,6})[-_\s]?(\d{3,5})(?:uc|ch|[cu])?(?:[^a-z0-9]|$)`)
	reGluedCode    = regexp.MustCompile(`(?i)(?:^|[^a-z0-9])(?:\d{1,2})?(\d{3}[a-z]{2,5}|[a-z]{2,6})-(\d{3})`)
	reCodeNoise    = regexp.MustCompile(`(?i)(?:https?://)?(?:[\w-]+\.)+(?:com|net|org|cc|me|tv|xyz|top|vip|la)@?`)
	reResSkip      = regexp.MustCompile(`(?i)^(2160p|1080p|720p|480p|x264|x265|h264|h265|hevc|avc|aac|mp4|mkv|avi|wmv|ts|web|hd|sd|bd|uhd|hdr)$`)
	reTagSub       = regexp.MustCompile(`(?i)(?:[-_.\s\[]c(?:h)?(?:[-_.\s\]]|$)|中字|中文字幕|中文|字幕|\bchs\b|\bcht\b)`)
	reTagUncens    = regexp.MustCompile(`(?i)(?:无码|無碼|uncensored|\d{3,5}u(?:[-_.\s\]]|$)|[-_.\s\[]u(?:[-_.\s\]]|$))`)
	reTagCrack     = regexp.MustCompile(`(?i)(?:破解|流出|leak|[-_.\s\[]uc(?:[-_.\s\]]|$))`)
	reTag4K        = regexp.MustCompile(`(?i)(?:\b4k\b|2160p|\buhd\b)`)
	reTagVR        = regexp.MustCompile(`(?i)(?:\bvr\b|\b8k\b)`)
	reJavBusDate   = regexp.MustCompile(`(\d{4}-\d{2}-\d{2})`)
	reJavBusMin    = regexp.MustCompile(`(\d{2,3})\s*(?:分鐘|分钟|min)`)
	reAdultAdVideo = regexp.MustCompile(`(?i)(?:宣传|广告|最新地址|地址发布|免费观看|扫码|澳门|葡京|彩票|赌博|棋牌|直播|网址|公众号|防走丢|sample|trailer|preview|intro|promo|bonus|teaser)`)
)

// IsAdultSubtitle reports whether a filename is a genuine subtitle file to keep.
func IsAdultSubtitle(name string) bool {
	switch strings.ToLower(stdpath.Ext(name)) {
	case ".srt", ".ass", ".ssa", ".vtt", ".sub", ".idx":
		return true
	}
	return false
}

// IsAdultJunkFile reports whether a non-video file is typical BT/115 ad junk
// (promo images, .url/.html/.txt/.apk/.torrent/.mht/.chm, etc.).
func IsAdultJunkFile(name string, inSubfolder bool) bool {
	ext := strings.ToLower(stdpath.Ext(name))
	switch ext {
	case ".txt", ".url", ".html", ".htm", ".mht", ".mhtml", ".chm", ".apk", ".exe", ".bat", ".cmd", ".lnk", ".torrent", ".ds_store":
		return true
	case ".jpg", ".jpeg", ".png", ".gif", ".bmp", ".webp":
		// Inside a release subfolder, images are promo/QR ads or redundant posters
		// (115List caches covers locally in adult_posters/).
		return inSubfolder || reAdultAdVideo.MatchString(name)
	}
	return false
}

// IsAdultAdVideo reports whether a smaller video alongside a main video (>= 150MB)
// is an ad/promo/sample clip that should be removed to keep 1 main video per folder.
func IsAdultAdVideo(name string, size, mainVideoSize int64) bool {
	if mainVideoSize < 150<<20 {
		return false // never delete when no clear main video exists
	}
	if size >= mainVideoSize {
		return false
	}
	// Tiny video (< 100MB) alongside a >=150MB main video, or explicitly ad-named clip (< 250MB).
	if size < 100<<20 {
		return true
	}
	if size < 250<<20 && reAdultAdVideo.MatchString(name) {
		return true
	}
	return false
}

// Adult returns the process-wide AdultStore rooted in dataDir/tgvio.
func Adult(dataDir string) *AdultStore {
	adultOnce.Do(func() {
		adultInstance = newAdultStore(filepath.Join(dataDir, "tgvio"))
	})
	return adultInstance
}

func newAdultStore(dir string) *AdultStore {
	s := &AdultStore{
		dir:       dir,
		cfgPath:   filepath.Join(dir, "adult_config.json"),
		dataPath:  filepath.Join(dir, "adult.json"),
		posterDir: filepath.Join(dir, "adult_posters"),
		http:      &http.Client{Timeout: 12 * time.Second},
		limiter:   rate.NewLimiter(2, 2),
		items:     map[string]*AdultItem{},
		queue:       make(chan adultJob, 2048),
		queued:      map[string]bool{},
		enrichTried: map[string]time.Time{},
		sessions:    map[string]*adultUnlockSession{},
	}
	if raw, err := os.ReadFile(s.cfgPath); err == nil {
		_ = json.Unmarshal(raw, &s.cfg)
	}
	if raw, err := os.ReadFile(s.dataPath); err == nil {
		_ = json.Unmarshal(raw, &s.items)
	}
	go s.work()
	// Re-parse any unscraped items whose code can now be extracted after parser upgrades.
	if s.cfg.AutoScrapeEnabled() {
		for key, it := range s.items {
			if it.Scraped {
				continue
			}
			if code, tags := ParseAdultCode(it.Name); code != "" && code != it.Code {
				it.Code = code
				it.None = false
				if len(tags) > 0 {
					it.FileTags = tags
				}
				s.scheduleSaveLocked()
				s.enqueue(key, code)
			}
		}
	}
	return s
}

// ParseAdultCode extracts a normalized release code (e.g. "SSIS-001", "FC2-PPV-1234567")
// and filename tags (中字, 4K, 无码, 破解, VR) from a video or folder name.
func ParseAdultCode(name string) (code string, tags []string) {
	stem := extension.ReplaceAllString(strings.TrimSpace(name), "")
	cleaned := reCodeNoise.ReplaceAllString(stem, " ")
	cleaned = reLeadingDate.ReplaceAllString(cleaned, " ")

	if m := reFC2Code.FindStringSubmatch(cleaned); m != nil {
		code = "FC2-PPV-" + m[1]
	} else if m := reHeyzoParse.FindStringSubmatch(cleaned); m != nil {
		code = "HEYZO-" + m[1]
	} else if m := reUncensPrefix.FindStringSubmatch(cleaned); m != nil {
		sep := "-"
		if len(m[3]) == 2 || strings.EqualFold(m[1], "1PONDO") || strings.EqualFold(m[1], "10MUSUME") || strings.EqualFold(m[1], "PACO") {
			sep = "_"
		}
		code = strings.ToUpper(m[1]) + "-" + m[2] + sep + m[3]
	} else {
		tryRegex := func(re *regexp.Regexp) string {
			for _, m := range re.FindAllStringSubmatch(cleaned, -1) {
				prefix := strings.ToUpper(m[1])
				num := m[2]
				if reResSkip.MatchString(prefix+num) || reResSkip.MatchString(prefix) {
					continue
				}
				if len(prefix) < 2 {
					continue
				}
				return prefix + "-" + num
			}
			return ""
		}
		code = tryRegex(reStdAdultCode)
		if code == "" {
			code = tryRegex(reGluedCode)
		}
		if code == "" {
			if m := reUncensDate.FindStringSubmatch(cleaned); m != nil {
				sep := "-"
				if len(m[2]) == 2 {
					sep = "_"
				}
				code = m[1] + sep + m[2]
			}
		}
		if code == "" {
			if m := reTokyoParse.FindStringSubmatch(cleaned); m != nil {
				code = strings.ToUpper(m[1]) + m[2]
			}
		}
	}

	if reTagSub.MatchString(stem) {
		tags = append(tags, "中字")
	}
	if reTag4K.MatchString(stem) {
		tags = append(tags, "4K")
	}
	if reTagCrack.MatchString(stem) {
		tags = append(tags, "破解")
	}
	if reTagUncens.MatchString(stem) {
		tags = append(tags, "无码")
	}
	if reTagVR.MatchString(stem) {
		tags = append(tags, "VR")
	}
	return code, tags
}

// --- Password & Vault Session Management ---

func hashAdultPassword(plain string) string {
	salt := make([]byte, 16)
	_, _ = rand.Read(salt)
	sum := sha256.Sum256(append(salt, []byte(plain)...))
	return hex.EncodeToString(salt) + "$" + hex.EncodeToString(sum[:])
}

func verifyAdultPassword(stored, plain string) bool {
	parts := strings.SplitN(stored, "$", 2)
	if len(parts) != 2 {
		return false
	}
	salt, err := hex.DecodeString(parts[0])
	if err != nil {
		return false
	}
	want, err := hex.DecodeString(parts[1])
	if err != nil {
		return false
	}
	got := sha256.Sum256(append(salt, []byte(plain)...))
	return subtle.ConstantTimeCompare(got[:], want) == 1
}

// HasPassword reports whether an independent vault password is active.
func (s *AdultStore) HasPassword() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.cfg.PasswordActive()
}

// RevokeAllSessions invalidates every active unlock token immediately.
func (s *AdultStore) RevokeAllSessions() {
	s.sessionMu.Lock()
	s.sessions = map[string]*adultUnlockSession{}
	s.sessionMu.Unlock()
}

// SetPassword sets a new independent password (empty string clears it) and revokes active unlock tokens.
func (s *AdultStore) SetPassword(plain string) error {
	s.mu.Lock()
	cfg := s.cfg
	if strings.TrimSpace(plain) == "" {
		cfg.PasswordHash = ""
		off := false
		cfg.PasswordEnabled = &off
	} else {
		cfg.PasswordHash = hashAdultPassword(plain)
		on := true
		cfg.PasswordEnabled = &on
	}
	s.mu.Unlock()
	if err := s.SaveConfig(cfg); err != nil {
		return err
	}
	s.RevokeAllSessions()
	return nil
}

// Unlock verifies the independent password and issues a 30-minute idle-timeout token for this user.
func (s *AdultStore) Unlock(userID int64, password string) (string, bool) {
	s.mu.Lock()
	active := s.cfg.PasswordActive()
	hash := s.cfg.PasswordHash
	s.mu.Unlock()
	if active && !verifyAdultPassword(hash, password) {
		return "", false
	}
	raw := make([]byte, 24)
	_, _ = rand.Read(raw)
	tok := hex.EncodeToString(raw)
	s.sessionMu.Lock()
	s.sessions[tok] = &adultUnlockSession{userID: userID, lastSeen: time.Now()}
	s.sessionMu.Unlock()
	return tok, true
}

// Lock revokes the unlock token immediately.
func (s *AdultStore) Lock(tok string) {
	if tok == "" {
		return
	}
	s.sessionMu.Lock()
	delete(s.sessions, tok)
	s.sessionMu.Unlock()
}

// IsUnlocked checks whether this user + token may access the private vault.
func (s *AdultStore) IsUnlocked(userID int64, tok string) bool {
	s.mu.Lock()
	hasPwd := s.cfg.PasswordActive()
	s.mu.Unlock()
	if !hasPwd {
		return true
	}
	if tok == "" {
		return false
	}
	s.sessionMu.Lock()
	defer s.sessionMu.Unlock()
	sess, ok := s.sessions[tok]
	if !ok || sess.userID != userID {
		return false
	}
	if time.Since(sess.lastSeen) > 30*time.Minute {
		delete(s.sessions, tok)
		return false
	}
	sess.lastSeen = time.Now()
	return true
}

// --- Configuration & Path Isolation ---

func (s *AdultStore) Config() AdultConfig {
	s.mu.Lock()
	defer s.mu.Unlock()
	cfg := s.cfg
	cfg.Paths = append([]string(nil), s.cfg.Paths...)
	return cfg
}

func (s *AdultStore) SaveConfig(cfg AdultConfig) error {
	clean := make([]string, 0, len(cfg.Paths))
	seen := map[string]bool{}
	for _, p := range cfg.Paths {
		p = strings.TrimSpace(p)
		if p == "" {
			continue
		}
		if !strings.HasPrefix(p, "/") {
			p = "/" + p
		}
		p = stdpath.Clean(p)
		if !seen[p] {
			seen[p] = true
			clean = append(clean, p)
		}
	}
	cfg.Paths = clean
	if cfg.Aspect != "portrait" {
		cfg.Aspect = "landscape"
	}
	cfg.MetaTubeURL = strings.TrimRight(strings.TrimSpace(cfg.MetaTubeURL), "/")
	cfg.MetaTubeToken = strings.TrimSpace(cfg.MetaTubeToken)

	if err := os.MkdirAll(s.dir, 0o700); err != nil {
		return err
	}
	raw, _ := json.MarshalIndent(cfg, "", "  ")
	if err := os.WriteFile(s.cfgPath, raw, 0o600); err != nil {
		return err
	}
	s.mu.Lock()
	s.cfg = cfg
	s.mu.Unlock()
	return nil
}

// Covers reports whether realPath is inside any configured adult library path.
// Used both by AdultLibrary and by regular 影视库 to guarantee 100% isolation.
func (s *AdultStore) Covers(realPath string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.cfg.Enabled || len(s.cfg.Paths) == 0 {
		return false
	}
	clean := stdpath.Clean(realPath)
	for _, root := range s.cfg.Paths {
		r := stdpath.Clean(root)
		if r == "/" || clean == r || strings.HasPrefix(clean, r+"/") {
			return true
		}
	}
	return false
}

// CoversConfigured reports whether realPath sits inside any configured private
// path even if the vault toggle is currently off, preventing progress leaks.
func (s *AdultStore) CoversConfigured(realPath string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.cfg.Paths) == 0 {
		return false
	}
	clean := stdpath.Clean(realPath)
	for _, root := range s.cfg.Paths {
		r := stdpath.Clean(root)
		if r == "/" || clean == r || strings.HasPrefix(clean, r+"/") {
			return true
		}
	}
	return false
}

// --- Indexing, Library Listing & Background Auto-Scraping ---

func adultKey(dir, name string) string {
	return stdpath.Clean(dir) + "/" + name
}

// IndexFile registers a video/folder inside an adult path and enqueues auto-scraping if needed.
func (s *AdultStore) IndexFile(dir, name string, isDir bool, size int64) *AdultItem {
	code, tags := ParseAdultCode(name)
	key := adultKey(dir, name)
	s.mu.Lock()
	existing, ok := s.items[key]
	if ok {
		existing.Size = size
		existing.IsDir = isDir
		if len(tags) > 0 {
			existing.FileTags = tags
		}
		if !existing.Scraped && code != "" && existing.Code != code {
			existing.Code = code
			existing.None = false
			s.scheduleSaveLocked()
		}
		needScrape := s.cfg.AutoScrapeEnabled() && !existing.Scraped && !existing.None && existing.Code != ""
		itemCopy := *existing
		s.mu.Unlock()
		if needScrape {
			s.enqueue(key, itemCopy.Code)
		}
		return &itemCopy
	}
	item := &AdultItem{
		Key:      key,
		Code:     code,
		Name:     name,
		Dir:      stdpath.Clean(dir),
		IsDir:    isDir,
		Size:     size,
		Title:    extension.ReplaceAllString(name, ""),
		FileTags: tags,
		Source:   "filename",
		At:       time.Now().Unix(),
	}
	s.items[key] = item
	needScrape := s.cfg.AutoScrapeEnabled() && code != ""
	itemCopy := *item
	s.scheduleSaveLocked()
	s.mu.Unlock()
	if needScrape {
		s.enqueue(key, code)
	}
	return &itemCopy
}

// Library returns all indexed items currently inside configured adult paths.
func (s *AdultStore) Library() []AdultItem {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]AdultItem, 0, len(s.items))
	for _, it := range s.items {
		if it == nil || !s.coversLocked(it.Dir) {
			continue
		}
		out = append(out, *it)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].At > out[j].At })
	return out
}

func (s *AdultStore) coversLocked(dir string) bool {
	if !s.cfg.Enabled || len(s.cfg.Paths) == 0 {
		return false
	}
	clean := stdpath.Clean(dir)
	for _, root := range s.cfg.Paths {
		r := stdpath.Clean(root)
		if r == "/" || clean == r || strings.HasPrefix(clean, r+"/") {
			return true
		}
	}
	return false
}

// Stats returns counts for the admin settings screen.
func (s *AdultStore) Stats() AdultStats {
	s.mu.Lock()
	defer s.mu.Unlock()
	actors := map[string]bool{}
	st := AdultStats{Pending: len(s.queued)}
	for _, it := range s.items {
		if it == nil || !s.coversLocked(it.Dir) {
			continue
		}
		st.Total++
		if it.Scraped {
			st.Scraped++
		}
		for _, a := range it.Actors {
			if a != "" {
				actors[a] = true
			}
		}
	}
	st.Actors = len(actors)
	return st
}

// Reset clears indexed entries (and optionally cached images).
func (s *AdultStore) Reset() int {
	s.mu.Lock()
	n := len(s.items)
	s.items = map[string]*AdultItem{}
	s.queued = map[string]bool{}
	s.scheduleSaveLocked()
	s.mu.Unlock()
	_ = os.RemoveAll(s.posterDir)
	return n
}

// ApplyMeta binds a metadata record (manual or scraped) to an item and caches its cover locally.
func (s *AdultStore) ApplyMeta(ctx context.Context, key string, meta AdultMeta, manual bool) (*AdultItem, error) {
	coverFile := ""
	if meta.CoverURL != "" {
		if f, err := s.cacheImage(ctx, meta.CoverURL); err == nil {
			coverFile = f
		}
	}
	thumbFile := ""
	if meta.ThumbURL != "" && meta.ThumbURL != meta.CoverURL {
		if f, err := s.cacheImage(ctx, meta.ThumbURL); err == nil {
			thumbFile = f
		}
	}
	s.mu.Lock()
	it, ok := s.items[key]
	if !ok {
		s.mu.Unlock()
		return nil, fmt.Errorf("item not found")
	}
	if meta.Code != "" {
		it.Code = meta.Code
	}
	if meta.Title != "" {
		it.Title = meta.Title
	}
	it.Date = meta.Date
	it.Year = meta.Year
	it.Runtime = meta.Runtime
	if meta.Rating > 0 {
		it.Rating = meta.Rating
	}
	it.Studio = meta.Studio
	it.Series = meta.Series
	it.Actors = meta.Actors
	it.Genres = meta.Genres
	if p := strings.TrimSpace(meta.Plot); p != "" {
		it.Plot = p
	}
	if len(meta.Samples) > 0 {
		it.Samples = dedupStringsCap(meta.Samples, 10)
	}
	if tr := strings.TrimSpace(meta.TrailerURL); tr != "" {
		it.TrailerURL = tr
	}
	it.CoverURL = meta.CoverURL
	it.ThumbURL = meta.ThumbURL
	if meta.JavdbID != "" {
		it.JavdbID = meta.JavdbID
	}
	if coverFile != "" {
		it.CoverFile = coverFile
	}
	if thumbFile != "" {
		it.ThumbFile = thumbFile
	}
	it.Source = meta.Source
	it.Scraped = true
	it.None = false
	it.Manual = manual
	cp := *it
	s.scheduleSaveLocked()
	s.mu.Unlock()
	return &cp, nil
}

// Renamed updates the stored key/name after a file rename.
func (s *AdultStore) Renamed(dir, oldName, newName string) {
	oldKey := adultKey(dir, oldName)
	newKey := adultKey(dir, newName)
	s.mu.Lock()
	defer s.mu.Unlock()
	if it, ok := s.items[oldKey]; ok {
		delete(s.items, oldKey)
		it.Key = newKey
		it.Name = newName
		s.items[newKey] = it
		s.scheduleSaveLocked()
	}
}

// PruneMissing removes stale/deleted entries under rootPaths that were not seen
// in the latest complete directory walk (eliminates ghost ad/renamed entries).
func (s *AdultStore) PruneMissing(rootPaths []string, seen map[string]bool) int {
	if len(rootPaths) == 0 {
		return 0
	}
	roots := make([]string, 0, len(rootPaths))
	for _, r := range rootPaths {
		if c := stdpath.Clean(r); c != "" && c != "." {
			roots = append(roots, c)
		}
	}
	underRoots := func(p string) bool {
		cp := stdpath.Clean(p)
		for _, r := range roots {
			if cp == r || strings.HasPrefix(cp, r+"/") {
				return true
			}
		}
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	removed := 0
	for key := range s.items {
		if underRoots(key) && !seen[key] {
			delete(s.items, key)
			removed++
		}
	}
	if removed > 0 {
		s.scheduleSaveLocked()
	}
	return removed
}

func dedupStringsCap(vals []string, max int) []string {
	if len(vals) == 0 {
		return nil
	}
	seen := make(map[string]bool, len(vals))
	out := make([]string, 0, min(len(vals), max))
	for _, raw := range vals {
		v := strings.TrimSpace(raw)
		if v == "" || (!strings.HasPrefix(v, "http://") && !strings.HasPrefix(v, "https://")) {
			continue
		}
		if seen[v] {
			continue
		}
		seen[v] = true
		out = append(out, v)
		if max > 0 && len(out) >= max {
			break
		}
	}
	return out
}

// EnrichItem lazily fetches official preview stills / plot / rating for an existing item
// that lacks Samples (e.g. scraped before Wave 2), rate-limited to once per 30 minutes per key.
func (s *AdultStore) EnrichItem(ctx context.Context, key string) (*AdultItem, error) {
	s.mu.Lock()
	it, ok := s.items[key]
	if !ok || it == nil {
		s.mu.Unlock()
		return nil, fmt.Errorf("item not found")
	}
	cp := *it
	if len(cp.Samples) > 0 || strings.TrimSpace(cp.Code) == "" {
		s.mu.Unlock()
		return &cp, nil
	}
	if s.enrichTried == nil {
		s.enrichTried = map[string]time.Time{}
	}
	if last, tried := s.enrichTried[key]; tried && time.Since(last) < 30*time.Minute {
		s.mu.Unlock()
		return &cp, nil
	}
	s.enrichTried[key] = time.Now()
	code := cp.Code
	s.mu.Unlock()

	metas, err := s.ScrapeCode(ctx, code)
	if err != nil || len(metas) == 0 {
		return &cp, nil
	}
	meta := metas[0]

	s.mu.Lock()
	defer s.mu.Unlock()
	cur, ok := s.items[key]
	if !ok || cur == nil {
		return &cp, nil
	}
	changed := false
	if len(cur.Samples) == 0 && len(meta.Samples) > 0 {
		cur.Samples = dedupStringsCap(meta.Samples, 10)
		changed = true
	}
	if cur.Plot == "" && strings.TrimSpace(meta.Plot) != "" {
		cur.Plot = strings.TrimSpace(meta.Plot)
		changed = true
	}
	if cur.Rating == 0 && meta.Rating > 0 {
		cur.Rating = meta.Rating
		changed = true
	}
	if len(cur.Genres) == 0 && len(meta.Genres) > 0 {
		cur.Genres = meta.Genres
		changed = true
	}
	if cur.Studio == "" && meta.Studio != "" {
		cur.Studio = meta.Studio
		changed = true
	}
	if cur.Series == "" && meta.Series != "" {
		cur.Series = meta.Series
		changed = true
	}
	if cur.JavdbID == "" && meta.JavdbID != "" {
		cur.JavdbID = meta.JavdbID
		changed = true
	}
	if cur.TrailerURL == "" && strings.TrimSpace(meta.TrailerURL) != "" {
		cur.TrailerURL = strings.TrimSpace(meta.TrailerURL)
		changed = true
	}
	if changed {
		s.scheduleSaveLocked()
	}
	res := *cur
	return &res, nil
}

// Get returns a copy of a single item by key.
func (s *AdultStore) Get(key string) (AdultItem, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	it, ok := s.items[key]
	if !ok {
		return AdultItem{}, false
	}
	return *it, true
}

// Remove deletes a single item from the index by key.
func (s *AdultStore) Remove(key string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.items[key]; !ok {
		return false
	}
	delete(s.items, key)
	s.scheduleSaveLocked()
	return true
}

// Moved updates an item's location, filename, and dir flag after flattening or archiving.
func (s *AdultStore) Moved(oldDir, oldName, newDir, newName string, isDir bool) {
	oldKey := adultKey(oldDir, oldName)
	newKey := adultKey(newDir, newName)
	s.mu.Lock()
	defer s.mu.Unlock()
	if it, ok := s.items[oldKey]; ok {
		delete(s.items, oldKey)
		it.Key = newKey
		it.Dir = stdpath.Clean(newDir)
		it.Name = newName
		it.IsDir = isDir
		s.items[newKey] = it
		s.scheduleSaveLocked()
	}
}

// SetFolder changes membership without changing tags, star or file location.
func (s *AdultStore) SetFolder(key, name string, add bool) bool {
	name = strings.TrimSpace(name)
	if name == "" || len([]rune(name)) > 32 {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	it := s.items[key]
	if it == nil {
		return false
	}
	next := make([]string, 0, len(it.Folders)+1)
	for _, folder := range it.Folders {
		if folder != name {
			next = append(next, folder)
		}
	}
	if add {
		next = append(next, name)
	}
	it.Folders = next
	s.scheduleSaveLocked()
	return true
}

// SetStar toggles favorite star status on an adult item.
func (s *AdultStore) SetStar(key string, starred bool) (*AdultItem, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	it, ok := s.items[key]
	if !ok {
		return nil, false
	}
	it.Starred = starred
	s.scheduleSaveLocked()
	cp := *it
	return &cp, true
}

// SetProgress updates isolated playback progress on an adult item (never touches main progress/Trakt).
func (s *AdultStore) SetProgress(key string, pos, dur float64) (*AdultItem, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	it, ok := s.items[key]
	if !ok {
		// Also match when caller passes the full file path inside a release folder.
		cleanKey := stdpath.Clean(key)
		for k, cand := range s.items {
			if k == cleanKey || (cand.IsDir && strings.HasPrefix(cleanKey, k+"/")) {
				it = cand
				ok = true
				break
			}
		}
	}
	if !ok {
		return nil, false
	}
	if pos < 0 {
		pos = 0
	}
	if dur > 0 && pos > dur {
		pos = dur
	}
	it.Pos = pos
	if dur > 0 {
		it.Dur = dur
	}
	it.WatchedAt = time.Now().UnixMilli()
	s.scheduleSaveLocked()
	cp := *it
	return &cp, true
}

// ClearProgress clears watch progress (Pos and WatchedAt) for the given keys,
// or for all items when keys is empty.
func (s *AdultStore) ClearProgress(keys []string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	cleared := 0
	if len(keys) == 0 {
		for _, it := range s.items {
			if it.Pos > 0 || it.WatchedAt > 0 {
				it.Pos = 0
				it.WatchedAt = 0
				cleared++
			}
		}
	} else {
		want := make(map[string]struct{}, len(keys))
		for _, k := range keys {
			want[k] = struct{}{}
		}
		for k, it := range s.items {
			if _, ok := want[k]; ok {
				if it.Pos > 0 || it.WatchedAt > 0 {
					it.Pos = 0
					it.WatchedAt = 0
					cleared++
				}
			}
		}
	}
	if cleared > 0 {
		s.scheduleSaveLocked()
	}
	return cleared
}

// SetBookmarks replaces the saved timestamp bookmarks on an adult item.
func (s *AdultStore) SetBookmarks(key string, bms []AdultBookmark) (*AdultItem, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	it, ok := s.items[key]
	if !ok {
		cleanKey := stdpath.Clean(key)
		for k, cand := range s.items {
			if k == cleanKey || (cand.IsDir && strings.HasPrefix(cleanKey, k+"/")) {
				it = cand
				ok = true
				break
			}
		}
	}
	if !ok {
		return nil, false
	}
	clean := make([]AdultBookmark, 0, len(bms))
	for _, b := range bms {
		if b.At >= 0 {
			clean = append(clean, AdultBookmark{At: b.At, Label: strings.TrimSpace(b.Label)})
		}
	}
	sort.Slice(clean, func(i, j int) bool { return clean[i].At < clean[j].At })
	it.Bookmarks = clean
	s.scheduleSaveLocked()
	cp := *it
	return &cp, true
}

func adultQualityScore(it AdultItem) int64 {
	var score int64
	for _, tag := range it.FileTags {
		switch tag {
		case "中字":
			score += 1_000_000_000_000
		case "4K":
			score += 500_000_000_000
		case "破解", "无码":
			score += 200_000_000_000
		}
	}
	if it.Starred {
		score += 100_000_000_000
	}
	score += it.Size
	return score
}

// DuplicateGroups returns groups of items sharing the same release code (len > 1),
// ordered within each group so index 0 is the recommended copy to keep.
func (s *AdultStore) DuplicateGroups() [][]AdultItem {
	all := s.Library()
	byCode := map[string][]AdultItem{}
	for _, it := range all {
		code := strings.ToUpper(strings.TrimSpace(it.Code))
		if code == "" {
			continue
		}
		byCode[code] = append(byCode[code], it)
	}
	var groups [][]AdultItem
	for _, g := range byCode {
		if len(g) < 2 {
			continue
		}
		sort.Slice(g, func(i, j int) bool {
			return adultQualityScore(g[i]) > adultQualityScore(g[j])
		})
		groups = append(groups, g)
	}
	sort.Slice(groups, func(i, j int) bool {
		return groups[i][0].Code < groups[j][0].Code
	})
	return groups
}

// MatchActorFolder matches a scraped actress name (often Japanese, e.g. "八掛うみ")
// against existing subfolder names (e.g. "八卦海") using the built-in zh<->ja alias table.
func MatchActorFolder(actor string, existingFolders []string) string {
	actor = strings.TrimSpace(actor)
	if actor == "" {
		return ""
	}
	lowerActor := strings.ToLower(actor)
	// Build candidate aliases for this actor (both Japanese and Chinese names).
	aliases := map[string]bool{lowerActor: true}
	for zh, pair := range adultChineseAliases {
		if strings.EqualFold(pair[0], actor) || strings.EqualFold(pair[1], actor) || strings.EqualFold(zh, actor) {
			aliases[strings.ToLower(zh)] = true
			if pair[0] != "" {
				aliases[strings.ToLower(pair[0])] = true
			}
		}
	}
	for _, folder := range existingFolders {
		lf := strings.ToLower(strings.TrimSpace(folder))
		if lf == "" {
			continue
		}
		if aliases[lf] {
			return folder
		}
	}
	// Secondary check: folder name contains exact Japanese actor name (e.g. "永瀬ゆい_松本").
	for _, folder := range existingFolders {
		if strings.Contains(folder, actor) {
			return folder
		}
	}
	return ""
}

func (s *AdultStore) enqueue(key, code string) {
	s.mu.Lock()
	if s.queued[key] {
		s.mu.Unlock()
		return
	}
	s.queued[key] = true
	s.mu.Unlock()
	select {
	case s.queue <- adultJob{key: key, code: code}:
	default:
	}
}

// SetOnScraped registers a callback fired after background scraping finishes an item.
func (s *AdultStore) SetOnScraped(fn func(AdultItem)) {
	s.mu.Lock()
	s.onScraped = fn
	s.mu.Unlock()
}

func (s *AdultStore) work() {
	for job := range s.queue {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		_ = s.limiter.Wait(ctx)
		metas, err := s.ScrapeCode(ctx, job.code)
		var updated *AdultItem
		if err == nil && len(metas) > 0 {
			updated, _ = s.ApplyMeta(ctx, job.key, metas[0], false)
		} else {
			s.mu.Lock()
			if it, ok := s.items[job.key]; ok && !it.Manual {
				it.None = true
				s.scheduleSaveLocked()
			}
			s.mu.Unlock()
		}
		cancel()
		s.mu.Lock()
		delete(s.queued, job.key)
		fn := s.onScraped
		s.mu.Unlock()
		if updated != nil && fn != nil {
			go fn(*updated)
		}
	}
}

func (s *AdultStore) scheduleSaveLocked() {
	if s.saveAt != nil {
		s.saveAt.Reset(1500 * time.Millisecond)
		return
	}
	s.saveAt = time.AfterFunc(1500*time.Millisecond, s.save)
}

func (s *AdultStore) save() {
	s.mu.Lock()
	raw, err := json.MarshalIndent(s.items, "", "  ")
	s.mu.Unlock()
	if err != nil {
		return
	}
	_ = os.MkdirAll(s.dir, 0o700)
	_ = os.WriteFile(s.dataPath, raw, 0o600)
}

// --- Local Authenticated Cover Image Cache ---

func (s *AdultStore) ImagePath(file string) (string, bool) {
	clean := filepath.Base(file)
	if clean == "." || clean == "/" || strings.Contains(clean, "..") {
		return "", false
	}
	p := filepath.Join(s.posterDir, clean)
	if _, err := os.Stat(p); err != nil {
		return "", false
	}
	return p, true
}

func (s *AdultStore) cacheImage(ctx context.Context, rawURL string) (string, error) {
	sum := sha256.Sum256([]byte(rawURL))
	name := hex.EncodeToString(sum[:10]) + ".jpg"
	dst := filepath.Join(s.posterDir, name)
	if _, err := os.Stat(dst); err == nil {
		return name, nil
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
	if strings.Contains(rawURL, "javbus.com") {
		req.Header.Set("Referer", "https://www.javbus.com/")
	} else if strings.Contains(rawURL, "dmm.co.jp") {
		req.Header.Set("Referer", "https://www.dmm.co.jp/")
	} else if strings.Contains(rawURL, "javdb.com") || strings.Contains(rawURL, "jdbimgs.com") {
		req.Header.Set("Referer", "https://javdb.com/")
	}
	resp, err := s.httpClient().Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("image HTTP %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 5<<20))
	if err != nil || len(body) < 256 {
		return "", fmt.Errorf("image too small")
	}
	body = decodeAdultImagePayload(body)
	if !strings.HasPrefix(http.DetectContentType(body), "image/") {
		return "", fmt.Errorf("not an image")
	}
	if err := os.MkdirAll(s.posterDir, 0o700); err != nil {
		return "", err
	}
	if err := os.WriteFile(dst, body, 0o600); err != nil {
		return "", err
	}
	return name, nil
}

// EnsureStrmToken returns the high-entropy STRM/external-player token, generating one if absent.
func (s *AdultStore) EnsureStrmToken() string {
	s.mu.Lock()
	tok := strings.TrimSpace(s.cfg.StrmToken)
	if tok != "" {
		s.mu.Unlock()
		return tok
	}
	raw := make([]byte, 24)
	_, _ = rand.Read(raw)
	tok = base64.RawURLEncoding.EncodeToString(raw)
	s.cfg.StrmToken = tok
	cfg := s.cfg
	s.mu.Unlock()
	_ = s.SaveConfig(cfg)
	return tok
}

// RotateStrmToken replaces the STRM token, immediately revoking all previous exported links.
func (s *AdultStore) RotateStrmToken() string {
	raw := make([]byte, 24)
	_, _ = rand.Read(raw)
	tok := base64.RawURLEncoding.EncodeToString(raw)
	s.mu.Lock()
	s.cfg.StrmToken = tok
	cfg := s.cfg
	s.mu.Unlock()
	_ = s.SaveConfig(cfg)
	return tok
}

// CacheProxyImage downloads (and XOR-decodes if needed) a trusted external image URL into posterDir.
func (s *AdultStore) CacheProxyImage(ctx context.Context, rawURL string) (string, bool) {
	fn, err := s.cacheImage(ctx, rawURL)
	if err != nil || fn == "" {
		return "", false
	}
	return s.ImagePath(fn)
}

// --- Built-in Auto-Scrapers (MetaTube optional -> Uncensored/FC2 -> JavDB + r18.dev merge -> JavBus -> Jav321 -> MGStage) ---

// ScrapeCode looks up metadata for a release code across configured & built-in providers.
func (s *AdultStore) ScrapeCode(ctx context.Context, rawQuery string) ([]AdultMeta, error) {
	code, _ := ParseAdultCode(rawQuery)
	if code == "" {
		code = strings.ToUpper(strings.TrimSpace(rawQuery))
	}
	if code == "" {
		return nil, nil
	}
	cfg := s.Config()
	var out []AdultMeta

	// 1. Optional self-hosted MetaTube API
	if cfg.MetaTubeURL != "" {
		if m, err := s.scrapeMetaTube(ctx, cfg.MetaTubeURL, cfg.MetaTubeToken, code); err == nil && len(m) > 0 {
			out = append(out, m...)
		}
	}

	// 1.5. FC2-PPV official embed + FC2DB enrichment (actresses & tags)
	if strings.HasPrefix(strings.ToUpper(code), "FC2-PPV-") {
		if fc2ID := strings.TrimPrefix(strings.ToUpper(code), "FC2-PPV-"); fc2ID != "" {
			var fc2Official, fc2dbMeta *AdultMeta
			if d, ok := s.fetchFC2DiscoverDetail(ctx, fc2ID); ok && d != nil {
				year := 0
				if len(d.Date) >= 4 {
					year, _ = strconv.Atoi(d.Date[:4])
				}
				fc2Official = &AdultMeta{
					Code:     d.Code,
					Title:    d.Title,
					Date:     d.Date,
					Year:     year,
					Studio:   d.Studio,
					Actors:   d.Actors,
					CoverURL: d.CoverURL,
					ThumbURL: d.CoverURL,
					Source:   "fc2",
				}
			}
			if m2, err := s.scrapeFC2DB(ctx, fc2ID); err == nil && m2 != nil {
				fc2dbMeta = m2
			}
			if merged := mergeAdultMeta(fc2Official, fc2dbMeta); merged != nil {
				out = append(out, *merged)
			}
		}
	}

	// 1.8. Dedicated uncensored studio providers (1Pondo / 10Musume / Caribbeancom / HEYZO / Tokyo-Hot)
	if len(out) == 0 {
		var uncens *AdultMeta
		switch {
		case reHeyzoCode.MatchString(code):
			uncens, _ = s.scrapeHEYZO(ctx, code)
		case reTokyoHotCode.MatchString(code):
			uncens, _ = s.scrapeTokyoHot(ctx, code)
		case rePondoDateCode.MatchString(code):
			if m, err := s.scrapePondoFamily(ctx, code); err == nil && m != nil {
				uncens = m
			} else if m, err := s.scrapeCaribbeancom(ctx, code); err == nil && m != nil {
				uncens = m
			}
		}
		if uncens != nil {
			if jdb, err := s.scrapeJavDB(ctx, code); err == nil && jdb != nil {
				uncens = mergeAdultMeta(uncens, jdb)
			}
			out = append(out, *uncens)
		}
	}

	// 2. JavDB + r18.dev concurrent lookup with field-level merge (Chinese title/rating + DMM HD cover)
	if len(out) == 0 {
		var (
			wg      sync.WaitGroup
			jdbMeta *AdultMeta
			r18Meta *AdultMeta
		)
		wg.Add(2)
		go func() {
			defer wg.Done()
			if m, err := s.scrapeJavDB(ctx, code); err == nil && m != nil {
				jdbMeta = m
			}
		}()
		go func() {
			defer wg.Done()
			if m, err := s.scrapeR18Dev(ctx, code); err == nil && m != nil {
				r18Meta = m
			}
		}()
		wg.Wait()

		if jdbMeta != nil && r18Meta != nil {
			// Prefer JavDB Chinese title/rating, enrich with r18.dev DMM HD cover if available.
			if r18Meta.CoverURL != "" {
				jdbMeta.ThumbURL = jdbMeta.CoverURL
				jdbMeta.CoverURL = r18Meta.CoverURL
			}
			merged := mergeAdultMeta(jdbMeta, r18Meta)
			out = append(out, *merged)
			out = append(out, *r18Meta)
		} else if jdbMeta != nil {
			out = append(out, *jdbMeta)
		} else if r18Meta != nil {
			out = append(out, *r18Meta)
		}
	}

	// 3. Built-in JavBus HTML fallback
	if len(out) == 0 {
		if m, err := s.scrapeJavBus(ctx, code); err == nil && m != nil {
			out = append(out, *m)
		}
	}
	// 3.5. Built-in Jav321 fallback
	if len(out) == 0 {
		if m, err := s.scrapeJav321(ctx, code); err == nil && m != nil {
			out = append(out, *m)
		}
	}
	// 4. Built-in MGStage fallback (for SIRO/374IMGN/420HOI/259LUXU etc., uses optional ScrapeProxy)
	if len(out) == 0 {
		if m, err := s.scrapeMGStage(ctx, code); err == nil && m != nil {
			out = append(out, *m)
		}
	}
	return out, nil
}

func (s *AdultStore) scrapeMetaTube(ctx context.Context, baseURL, token, code string) ([]AdultMeta, error) {
	u := baseURL + "/v1/movies/search?q=" + url.QueryEscape(code)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := s.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("metatube HTTP %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	return parseMetaTubeJSON(body)
}

func parseMetaTubeJSON(body []byte) ([]AdultMeta, error) {
	var resp struct {
		Data []struct {
			Number      string   `json:"number"`
			Title       string   `json:"title"`
			ReleaseDate string   `json:"release_date"`
			Runtime     int      `json:"runtime"`
			Maker       string   `json:"maker"`
			Series      string   `json:"series"`
			Actors        []string `json:"actors"`
			Genres        []string `json:"genres"`
			Summary       string   `json:"summary"`
			CoverURL      string   `json:"cover_url"`
			ThumbURL      string   `json:"thumb_url"`
			PreviewImages []string `json:"preview_images"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, err
	}
	out := make([]AdultMeta, 0, len(resp.Data))
	for _, it := range resp.Data {
		date := it.ReleaseDate
		if len(date) >= 10 {
			date = date[:10]
		}
		yr := 0
		if len(date) >= 4 {
			yr, _ = strconv.Atoi(date[:4])
		}
		out = append(out, AdultMeta{
			Code:     strings.ToUpper(strings.TrimSpace(it.Number)),
			Title:    strings.TrimSpace(it.Title),
			Date:     date,
			Year:     yr,
			Runtime:  it.Runtime,
			Studio:   strings.TrimSpace(it.Maker),
			Series:   strings.TrimSpace(it.Series),
			Actors:   it.Actors,
			Genres:   it.Genres,
			Plot:     strings.TrimSpace(it.Summary),
			CoverURL: strings.TrimSpace(it.CoverURL),
			ThumbURL: strings.TrimSpace(it.ThumbURL),
			Samples:  dedupStringsCap(it.PreviewImages, 10),
			Source:   "metatube",
		})
	}
	return out, nil
}

func (s *AdultStore) scrapeR18Dev(ctx context.Context, code string) (*AdultMeta, error) {
	parts := strings.SplitN(strings.ToLower(code), "-", 2)
	if len(parts) != 2 {
		return nil, fmt.Errorf("not standard code")
	}
	num, err := strconv.Atoi(parts[1])
	if err != nil {
		return nil, err
	}
	candidates := []string{
		fmt.Sprintf("https://r18.dev/videos/vod/movies/detail/-/combined=%s%05d/json", parts[0], num),
		fmt.Sprintf("https://r18.dev/videos/vod/movies/detail/-/dvd_id=%s/json", url.PathEscape(strings.ToUpper(code))),
	}
	for _, target := range candidates {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
		if err != nil {
			continue
		}
		req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
		req.Header.Set("Accept", "application/json, */*")
		req.Header.Set("Accept-Language", "zh-CN,zh;q=0.9,ja;q=0.8,en;q=0.7")
		resp, err := s.http.Do(req)
		if err != nil {
			continue
		}
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512<<10))
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			continue
		}
		if m, err := parseR18DevJSON(body); err == nil && m != nil {
			return m, nil
		}
	}
	return nil, fmt.Errorf("not found on r18.dev")
}

func parseR18DevJSON(body []byte) (*AdultMeta, error) {
	var d struct {
		DVDID          string `json:"dvd_id"`
		TitleJA        string `json:"title_ja"`
		TitleEN        string `json:"title_en"`
		CommentEN      string `json:"comment_en"`
		Description    string `json:"description"`
		ReleaseDate    string `json:"release_date"`
		RuntimeMins    int    `json:"runtime_mins"`
		MakerNameJA    string `json:"maker_name_ja"`
		MakerNameEN    string `json:"maker_name_en"`
		SeriesNameJA   string `json:"series_name_ja"`
		SeriesNameEN   string `json:"series_name_en"`
		JacketFullURL  string `json:"jacket_full_url"`
		JacketThumbURL string `json:"jacket_thumb_url"`
		SampleURL      string `json:"sample_url"`
		Gallery        []struct {
			ImageFull  string `json:"image_full"`
			ImageThumb string `json:"image_thumb"`
		} `json:"gallery"`
		Actresses      []struct {
			NameKanji  string `json:"name_kanji"`
			NameRomaji string `json:"name_romaji"`
		} `json:"actresses"`
		Categories []struct {
			NameJA string `json:"name_ja"`
			NameEN string `json:"name_en"`
		} `json:"categories"`
	}
	if err := json.Unmarshal(body, &d); err != nil {
		return nil, err
	}
	title := strings.TrimSpace(d.TitleJA)
	if title == "" {
		title = strings.TrimSpace(d.TitleEN)
	}
	if d.DVDID == "" && title == "" {
		return nil, fmt.Errorf("empty r18.dev payload")
	}
	date := strings.TrimSpace(d.ReleaseDate)
	if len(date) >= 10 {
		date = date[:10]
	}
	yr := 0
	if len(date) >= 4 {
		yr, _ = strconv.Atoi(date[:4])
	}
	studio := strings.TrimSpace(d.MakerNameJA)
	if studio == "" {
		studio = strings.TrimSpace(d.MakerNameEN)
	}
	series := strings.TrimSpace(d.SeriesNameJA)
	if series == "" {
		series = strings.TrimSpace(d.SeriesNameEN)
	}
	var actors []string
	for _, a := range d.Actresses {
		n := strings.TrimSpace(a.NameKanji)
		if n == "" {
			n = strings.TrimSpace(a.NameRomaji)
		}
		if n != "" {
			actors = append(actors, n)
		}
	}
	var genres []string
	for _, c := range d.Categories {
		n := strings.TrimSpace(c.NameJA)
		if n == "" {
			n = strings.TrimSpace(c.NameEN)
		}
		if n != "" {
			genres = append(genres, n)
		}
	}
	var samples []string
	for _, g := range d.Gallery {
		u := strings.TrimSpace(g.ImageFull)
		if u == "" {
			u = strings.TrimSpace(g.ImageThumb)
		}
		if u != "" {
			samples = append(samples, u)
		}
	}
	plot := strings.TrimSpace(d.Description)
	if plot == "" {
		plot = strings.TrimSpace(d.CommentEN)
	}
	return &AdultMeta{
		Code:     strings.ToUpper(strings.TrimSpace(d.DVDID)),
		Title:    title,
		Date:     date,
		Year:     yr,
		Runtime:  d.RuntimeMins,
		Studio:   studio,
		Series:   series,
		Actors:   actors,
		Genres:   genres,
		Plot:     plot,
		CoverURL:   strings.TrimSpace(d.JacketFullURL),
		ThumbURL:   strings.TrimSpace(d.JacketThumbURL),
		Samples:    dedupStringsCap(samples, 10),
		TrailerURL: strings.TrimSpace(d.SampleURL),
		Source:     "r18dev",
	}, nil
}

func (s *AdultStore) scrapeJavBus(ctx context.Context, code string) (*AdultMeta, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://www.javbus.com/"+url.PathEscape(strings.ToUpper(code)), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
	req.Header.Set("Accept-Language", "zh-CN,zh;q=0.9")
	req.Header.Set("Cookie", "existmag=mag")
	resp, err := s.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("javbus HTTP %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 512<<10))
	if err != nil {
		return nil, err
	}
	return parseJavBusHTML(code, body)
}

func parseJavBusHTML(code string, body []byte) (*AdultMeta, error) {
	doc, err := goquery.NewDocumentFromReader(strings.NewReader(string(body)))
	if err != nil {
		return nil, err
	}
	title := strings.TrimSpace(doc.Find("h3").First().Text())
	if title == "" {
		return nil, fmt.Errorf("javbus title not found")
	}
	// Strip leading code from JavBus h3 title ("SSIS-001 标题" -> "标题").
	upperCode := strings.ToUpper(strings.TrimSpace(code))
	if strings.HasPrefix(strings.ToUpper(title), upperCode) {
		title = strings.TrimSpace(title[len(upperCode):])
	}
	cover, _ := doc.Find("a.bigImage").First().Attr("href")
	if strings.HasPrefix(cover, "/") {
		cover = "https://www.javbus.com" + cover
	}
	infoText := doc.Find(".info").First().Text()
	date := ""
	if m := reJavBusDate.FindStringSubmatch(infoText); m != nil {
		date = m[1]
	}
	yr := 0
	if len(date) >= 4 {
		yr, _ = strconv.Atoi(date[:4])
	}
	runtime := 0
	if m := reJavBusMin.FindStringSubmatch(infoText); m != nil {
		runtime, _ = strconv.Atoi(m[1])
	}
	studio := ""
	series := ""
	doc.Find(".info p").Each(func(_ int, p *goquery.Selection) {
		txt := strings.TrimSpace(p.Text())
		if strings.Contains(txt, "製作商") || strings.Contains(txt, "制作商") {
			studio = strings.TrimSpace(p.Find("a").First().Text())
		} else if strings.Contains(txt, "系列") {
			series = strings.TrimSpace(p.Find("a").First().Text())
		}
	})
	var actors []string
	seenActor := map[string]bool{}
	doc.Find(".star-name a").Each(func(_ int, a *goquery.Selection) {
		n := strings.TrimSpace(a.Text())
		if n != "" && !seenActor[n] {
			seenActor[n] = true
			actors = append(actors, n)
		}
	})
	var genres []string
	seenGenre := map[string]bool{}
	doc.Find("span.genre label a").Each(func(_ int, a *goquery.Selection) {
		n := strings.TrimSpace(a.Text())
		if n != "" && !seenGenre[n] {
			seenGenre[n] = true
			genres = append(genres, n)
		}
	})
	var samples []string
	doc.Find("a.sample-box").Each(func(_ int, a *goquery.Selection) {
		if len(samples) >= 10 {
			return
		}
		href := strings.TrimSpace(a.AttrOr("href", ""))
		if strings.HasPrefix(href, "/") {
			href = "https://www.javbus.com" + href
		}
		if href != "" {
			samples = append(samples, href)
		}
	})
	return &AdultMeta{
		Code:     upperCode,
		Title:    title,
		Date:     date,
		Year:     yr,
		Runtime:  runtime,
		Studio:   studio,
		Series:   series,
		Actors:   actors,
		Genres:   genres,
		CoverURL: cover,
		Samples:  dedupStringsCap(samples, 10),
		Source:   "javbus",
	}, nil
}

// --- Optional NFO Parser (Jellyfin / Emby / MDCx compatible) ---

// ParseAdultNFO parses a standard Kodi/Jellyfin/MDCx .nfo XML file into AdultMeta.
func ParseAdultNFO(body []byte) (*AdultMeta, error) {
	var nfo struct {
		Num       string `xml:"num"`
		Title     string `xml:"title"`
		Premiered string `xml:"premiered"`
		Release   string `xml:"release"`
		Year      int    `xml:"year"`
		Runtime   int    `xml:"runtime"`
		Studio    string `xml:"studio"`
		Maker     string `xml:"maker"`
		Set       string `xml:"set"`
		Plot      string `xml:"plot"`
		Outline   string `xml:"outline"`
		Actors    []struct {
			Name string `xml:"name"`
		} `xml:"actor"`
		Genres []string `xml:"genre"`
		Tags   []string `xml:"tag"`
	}
	if err := xml.Unmarshal(body, &nfo); err != nil {
		return nil, err
	}
	if nfo.Num == "" && nfo.Title == "" {
		return nil, fmt.Errorf("empty nfo")
	}
	date := strings.TrimSpace(nfo.Premiered)
	if date == "" {
		date = strings.TrimSpace(nfo.Release)
	}
	yr := nfo.Year
	if yr == 0 && len(date) >= 4 {
		yr, _ = strconv.Atoi(date[:4])
	}
	studio := strings.TrimSpace(nfo.Studio)
	if studio == "" {
		studio = strings.TrimSpace(nfo.Maker)
	}
	var actors []string
	for _, a := range nfo.Actors {
		if n := strings.TrimSpace(a.Name); n != "" {
			actors = append(actors, n)
		}
	}
	genres := append([]string(nil), nfo.Genres...)
	if len(genres) == 0 {
		genres = append([]string(nil), nfo.Tags...)
	}
	plot := strings.TrimSpace(nfo.Plot)
	if plot == "" {
		plot = strings.TrimSpace(nfo.Outline)
	}
	return &AdultMeta{
		Code:    strings.ToUpper(strings.TrimSpace(nfo.Num)),
		Title:   strings.TrimSpace(nfo.Title),
		Date:    date,
		Year:    yr,
		Runtime: nfo.Runtime,
		Studio:  studio,
		Series:  strings.TrimSpace(nfo.Set),
		Actors:  actors,
		Genres:  genres,
		Plot:    plot,
		Source:  "nfo",
	}, nil
}

// --- Dedicated Adult Resource Search (Isolated from Normal ResourceFinder) ---

// SearchAdultResources searches Sukebei Nyaa + BitSearch + Knaben for a code or actress.
// adultChineseAliases maps common Chinese actress names (and frequent variants/typos)
// to their Japanese and Romaji search terms so Chinese users get full results on
// Sukebei, BitSearch, and Knaben without typing Japanese or English.
var adultChineseAliases = map[string][2]string{
	"深田咏美": {"深田えいみ", "Eimi Fukada"},
	"深田优美": {"深田えいみ", "Eimi Fukada"},
	"深田詠美": {"深田えいみ", "Eimi Fukada"},
	"三上悠亚": {"三上悠亜", "Yua Mikami"},
	"三上悠亜": {"三上悠亜", "Yua Mikami"},
	"河北彩花": {"河北彩花", "Saika Kawakita"},
	"河北彩伽": {"河北彩伽", "Saika Kawakita"},
	"桥本有菜": {"橋本ありな", "Arina Hashimoto"},
	"新有菜":  {"新ありな", "Arina Arata"},
	"桃乃木香奈": {"桃乃木かな", "Kana Momonogi"},
	"相泽南":  {"相沢みなみ", "Minami Aizawa"},
	"枫可怜":  {"楓カレン", "Karen Kaede"},
	"枫花恋":  {"楓カレン", "Karen Kaede"},
	"八卦海":  {"八掛うみ", "Umi Yatsugake"},
	"八挂海":  {"八掛うみ", "Umi Yatsugake"},
	"八掛海":  {"八掛うみ", "Umi Yatsugake"},
	"明里紬":  {"明里つむぎ", "Tsumugi Akari"},
	"明里䌷":  {"明里つむぎ", "Tsumugi Akari"},
	"波多野结衣": {"波多野結衣", "Yui Hatano"},
	"苍井空":  {"蒼井そら", "Sola Aoi"},
	"明日花绮罗": {"明日花キララ", "Kirara Asuka"},
	"吉泽明步": {"吉沢明歩", "Akiho Yoshizawa"},
	"小宵虎南": {"小宵こなん", "Konan Koyoi"},
	"石川澪":  {"石川澪", "Mio Ishikawa"},
	"伊藤舞雪": {"伊藤舞雪", "Mayuki Ito"},
	"松下纱荣子": {"松下紗栄子", "Saeko Matsushita"},
	"筱田优":  {"篠田ゆう", "Yu Shinoda"},
	"森泽佳奈": {"森沢かな", "Kana Morisawa"},
	"白桃花":  {"白桃はな", "Hana Shirato"},
	"凉森玲梦": {"涼森れむ", "Remu Suzumori"},
	"七泽米亚": {"七沢みあ", "Mia Nanasawa"},
	"樱空桃":  {"桜空もも", "Momo Sakura"},
	"葵司":   {"葵つかさ", "Tsukasa Aoi"},
	"天使萌":  {"天使もえ", "Moe Amatsuka"},
	"架乃由罗": {"架乃ゆら", "Yura Kano"},
	"美谷朱里": {"美谷朱里", "Akari Mitani"},
	"本乡爱":  {"本郷愛", "Ai Hongo"},
	"梦乃爱华": {"夢乃あいか", "Aika Yumeno"},
	"高桥圣子": {"高橋しょう子", "Shoko Takahashi"},
	"上原亚衣": {"上原亜衣", "Ai Uehara"},
	"天海翼":  {"天海つばさ", "Tsubasa Amami"},
	"水卜樱":  {"水卜さくら", "Sakura Miura"},
	"木下凛凛子": {"木下凛々子", "Ririko Kinoshita"},
	"白峰美羽": {"白峰ミウ", "Miu Shiramine"},
	"神宫寺奈绪": {"神宮寺ナオ", "Nao Jinguji"},
	"小野六花": {"小野六花", "Rikka Ono"},
	"松本一香": {"松本いちか", "Ichika Matsumoto"},
	"藤森里穗": {"藤森里穂", "Riho Fujimori"},
	"弥生美月": {"弥生みづき", "Mizuki Yayoi"},
	"仓本堇":  {"倉本すみれ", "Sumire Kuramoto"},
	"沙月芽衣": {"沙月恵奈", "Ena Satsuki"},
	"田中宁宁": {"田中ねね", "Nene Tanaka"},
	"美园和花": {"美園和花", "Waka Misono"},
	"八木奈奈": {"八木奈々", "Nana Yagi"},
	"森日向子": {"森日向子", "Hinako Mori"},
	"濑户环奈": {"瀬戸環奈", "Kanna Seto"},
	"金松季步": {"金松季歩", "Kiho Kanamatsu"},
	"山岸逢花": {"山岸逢花", "Aika Yamagishi"},
	"山岸绮花": {"山岸あや花", "Ayaka Yamagishi"},
	"椎名空":  {"椎名そら", "Sora Shiina"},
	"铃村爱里": {"鈴村あいり", "Airi Suzumura"},
	"小仓由菜": {"小倉由菜", "Yuna Ogura"},
	"安斋拉拉": {"安齋らら", "Rara Anzai"},
	"宇都宫紫苑": {"安齋らら", "Rara Anzai"},
	"希岛爱理": {"希島あいり", "Airi Kijima"},
	"北条麻妃": {"北条麻妃", "Maki Hojo"},
	"大槻响":  {"大槻ひびき", "Hibiki Otsuki"},
	"三宫椿":  {"三宮つばき", "Tsubaki Sannomiya"},
	"未步奈奈": {"未歩なな", "Nana Miho"},
	"宫下玲奈": {"宮下玲奈", "Rena Miyashita"},
}

var adultZhToJpKanji = strings.NewReplacer(
	"亚", "亜", "泽", "沢", "桥", "橋", "樱", "桜", "苍", "蒼",
	"纱", "紗", "荣", "栄", "筱", "篠", "铃", "鈴", "宫", "宮",
	"绪", "緒", "濑", "瀬", "户", "戸", "穗", "穂", "优", "優",
	"爱", "愛", "结", "結", "仓", "倉", "园", "園", "乡", "郷",
	"梦", "夢", "凉", "涼", "枫", "楓", "岛", "島", "冈", "岡",
	"广", "広", "东", "東", "斋", "斎", "滨", "浜", "咏", "詠",
)

type zhResolveEntry struct {
	jp     string
	romaji string
	at     time.Time
}

var (
	zhResolveMu    sync.Mutex
	zhResolveCache = map[string]zhResolveEntry{}
)

// resolveAdultNameViaWiki uses Chinese Wikipedia's exact title + redirect +
// Simplified/Traditional auto-conversion API to resolve ANY Chinese actress
// name (thousands of entries) into its official Japanese and English/Romaji
// interwiki names without fuzzy false matches.
func resolveAdultNameViaWiki(ctx context.Context, cli *http.Client, q string) (jp, romaji string) {
	zhResolveMu.Lock()
	if ent, ok := zhResolveCache[q]; ok && time.Since(ent.at) < 24*time.Hour {
		zhResolveMu.Unlock()
		return ent.jp, ent.romaji
	}
	zhResolveMu.Unlock()

	wctx, cancel := context.WithTimeout(ctx, 2500*time.Millisecond)
	defer cancel()

	u := "https://zh.wikipedia.org/w/api.php?" + url.Values{
		"action":        {"query"},
		"titles":        {q},
		"redirects":     {"1"},
		"converttitles": {"1"},
		"prop":          {"langlinks"},
		"lllimit":       {"500"},
		"format":        {"json"},
	}.Encode()
	req, err := http.NewRequestWithContext(wctx, http.MethodGet, u, nil)
	if err != nil {
		return "", ""
	}
	req.Header.Set("User-Agent", "115List-TGVIO/1.0")
	resp, err := cli.Do(req)
	if err != nil {
		return "", ""
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", ""
	}
	var payload struct {
		Query struct {
			Pages map[string]struct {
				Missing   *string `json:"missing"`
				LangLinks []struct {
					Lang string `json:"lang"`
					Name string `json:"*"`
				} `json:"langlinks"`
			} `json:"pages"`
		} `json:"query"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 256<<10)).Decode(&payload); err != nil {
		return "", ""
	}
	for _, p := range payload.Query.Pages {
		if p.Missing != nil {
			continue
		}
		for _, ll := range p.LangLinks {
			switch ll.Lang {
			case "ja":
				// Strip disambiguation suffix like " (AV女優)" or " (俳優)".
				name := strings.TrimSpace(ll.Name)
				if idx := strings.Index(name, " ("); idx > 0 {
					name = strings.TrimSpace(name[:idx])
				}
				jp = name
			case "en":
				name := strings.TrimSpace(ll.Name)
				if idx := strings.Index(name, " ("); idx > 0 {
					name = strings.TrimSpace(name[:idx])
				}
				romaji = name
			}
		}
	}
	zhResolveMu.Lock()
	zhResolveCache[q] = zhResolveEntry{jp: jp, romaji: romaji, at: time.Now()}
	zhResolveMu.Unlock()
	return jp, romaji
}

// ExpandAdultChineseQuery converts Chinese actress names into Japanese and Romaji
// search equivalents using: (1) instant typo/alias map, (2) dynamic Chinese
// Wikipedia exact-title + redirect interwiki lookup (covering thousands of
// actresses, cached 24h), and (3) simplified-to-Japanese kanji fallback.
func ExpandAdultChineseQuery(ctx context.Context, cli *http.Client, q string) (jp string, romaji string) {
	trimmed := strings.TrimSpace(q)
	if trimmed == "" || hasASCIIWord(trimmed) {
		return "", ""
	}
	if pair, ok := adultChineseAliases[trimmed]; ok {
		return pair[0], pair[1]
	}
	for zh, pair := range adultChineseAliases {
		if strings.Contains(trimmed, zh) {
			return pair[0], pair[1]
		}
	}
	if ctx != nil && cli != nil {
		if wjp, wrom := resolveAdultNameViaWiki(ctx, cli, trimmed); wjp != "" || wrom != "" {
			return wjp, wrom
		}
	}
	if conv := adultZhToJpKanji.Replace(trimmed); conv != trimmed {
		return conv, ""
	}
	return "", ""
}

var (
	adultThumbMu       sync.Mutex
	adultThumbCache    = map[string]string{} // code -> cached filename in posterDir
	adultThumbInflight = map[string]chan struct{}{}
)

// ResolveCodeThumb returns the cached local cover image path for a release code,
// fetching it on demand from the configured metadata scrapers if not yet cached.
func (s *AdultStore) ResolveCodeThumb(ctx context.Context, rawCode string) (string, bool) {
	code, _ := ParseAdultCode(rawCode)
	if code == "" {
		code = strings.ToUpper(strings.TrimSpace(rawCode))
	}
	if code == "" || len(code) > 32 {
		return "", false
	}
	// 1. Check already-indexed item in library.
	s.mu.Lock()
	for _, it := range s.items {
		if strings.EqualFold(it.Code, code) && it.CoverFile != "" {
			cf := it.CoverFile
			s.mu.Unlock()
			if p, ok := s.ImagePath(cf); ok {
				return p, true
			}
			s.mu.Lock()
			break
		}
	}
	s.mu.Unlock()

	// 2. Check in-memory code->filename cache.
	adultThumbMu.Lock()
	if fn, ok := adultThumbCache[code]; ok {
		adultThumbMu.Unlock()
		if fn == "" {
			return "", false
		}
		return s.ImagePath(fn)
	}
	// 3. Deduplicate concurrent fetches for the same code.
	if ch, ok := adultThumbInflight[code]; ok {
		adultThumbMu.Unlock()
		select {
		case <-ch:
		case <-ctx.Done():
			return "", false
		}
		adultThumbMu.Lock()
		fn := adultThumbCache[code]
		adultThumbMu.Unlock()
		if fn == "" {
			return "", false
		}
		return s.ImagePath(fn)
	}
	ch := make(chan struct{})
	adultThumbInflight[code] = ch
	adultThumbMu.Unlock()
	defer func() {
		adultThumbMu.Lock()
		delete(adultThumbInflight, code)
		close(ch)
		adultThumbMu.Unlock()
	}()

	results, err := s.ScrapeCode(ctx, code)
	if err != nil || len(results) == 0 {
		adultThumbMu.Lock()
		adultThumbCache[code] = ""
		adultThumbMu.Unlock()
		return "", false
	}
	imgURL := results[0].CoverURL
	if imgURL == "" {
		imgURL = results[0].ThumbURL
	}
	if imgURL == "" {
		adultThumbMu.Lock()
		adultThumbCache[code] = ""
		adultThumbMu.Unlock()
		return "", false
	}
	saved, err := s.cacheImage(ctx, imgURL)
	if err != nil || saved == "" {
		return "", false
	}
	adultThumbMu.Lock()
	adultThumbCache[code] = saved
	adultThumbMu.Unlock()
	return s.ImagePath(saved)
}

func (s *AdultStore) SearchAdultResources(ctx context.Context, query string) (SearchResult, error) {
	q := strings.TrimSpace(query)
	if q == "" {
		return SearchResult{Items: []ResourceHit{}, Sources: []SourceStatus{}}, nil
	}
	searchCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()

	jpQ, romajiQ := ExpandAdultChineseQuery(searchCtx, s.http, q)
	skQuery := q
	if jpQ != "" {
		skQuery = jpQ
	}

	helper := &Resources{http: s.http}
	type task struct {
		id   string
		name string
		fn   func(context.Context) ([]ResourceHit, error)
	}
	tasks := []task{
		{id: "javdb", name: "JavDB", fn: func(c context.Context) ([]ResourceHit, error) {
			return s.searchJavDBMagnets(c, q)
		}},
		{id: "sukebei", name: "Sukebei", fn: func(c context.Context) ([]ResourceHit, error) {
			hits, err := s.searchSukebei(c, skQuery)
			if err != nil {
				return nil, err
			}
			if romajiQ != "" && !strings.EqualFold(romajiQ, skQuery) {
				if extra, e2 := s.searchSukebei(c, romajiQ); e2 == nil {
					hits = append(hits, extra...)
				}
			}
			return hits, nil
		}},
		{id: "bitsearch", name: "BitSearch", fn: func(c context.Context) ([]ResourceHit, error) {
			bsQ := q
			if jpQ != "" {
				bsQ = jpQ
			}
			hits, err := helper.searchBitSearch(c, bsQ)
			if err != nil {
				return nil, err
			}
			return filterRelevantHits(hits, bsQ, romajiQ), nil
		}},
		{id: "apibay", name: "ApiBay", fn: func(c context.Context) ([]ResourceHit, error) {
			abQ := q
			if !hasASCIIWord(abQ) {
				if romajiQ != "" {
					abQ = romajiQ
				} else {
					return nil, nil
				}
			}
			hits, err := s.searchApiBayAdult(c, abQ)
			if err != nil {
				return nil, err
			}
			return filterRelevantHits(hits, abQ, jpQ), nil
		}},
		{id: "torrentscsv", name: "Torrents-CSV", fn: func(c context.Context) ([]ResourceHit, error) {
			tcQ := q
			if !hasASCIIWord(tcQ) {
				if romajiQ != "" {
					tcQ = romajiQ
				} else {
					return nil, nil
				}
			}
			hits, err := s.searchTorrentsCSV(c, tcQ)
			if err != nil {
				return nil, err
			}
			return filterRelevantHits(hits, tcQ, jpQ), nil
		}},
		{id: "knaben", name: "Knaben", fn: func(c context.Context) ([]ResourceHit, error) {
			knQ := q
			if !hasASCIIWord(knQ) {
				if romajiQ != "" {
					knQ = romajiQ
				} else {
					return nil, nil
				}
			}
			hits, err := helper.searchKnaben(c, knQ)
			if err != nil {
				return nil, err
			}
			return filterRelevantHits(hits, knQ, jpQ), nil
		}},
	}
	// If Chinese query was converted to Japanese, also search Sukebei with the original Chinese
	// query to catch Chinese-subtitled releases tagged with the Chinese actress name.
	if jpQ != "" && jpQ != q {
		tasks = append(tasks, task{id: "sukebei-zh", name: "Sukebei (中文)", fn: func(c context.Context) ([]ResourceHit, error) {
			return s.searchSukebei(c, q)
		}})
	}

	statuses := make([]SourceStatus, len(tasks))
	batches := make([][]ResourceHit, len(tasks))
	var wg sync.WaitGroup
	for i, t := range tasks {
		wg.Add(1)
		go func(idx int, t task) {
			defer wg.Done()
			tctx, tc := context.WithTimeout(searchCtx, 5*time.Second)
			defer tc()
			items, err := t.fn(tctx)
			st := SourceStatus{ID: t.id, Name: t.name, Count: len(items)}
			if err != nil {
				st.Error = shortError(err)
			}
			statuses[idx] = st
			batches[idx] = items
		}(i, t)
	}
	wg.Wait()

	merged := dedupeHits(batches)
	ownedByCode := map[string]AdultItem{}
	for _, it := range s.Library() {
		if it.Code != "" {
			k := strings.ToUpper(it.Code)
			if prev, exists := ownedByCode[k]; !exists || adultQualityScore(it) > adultQualityScore(prev) {
				ownedByCode[k] = it
			}
		}
	}
	// Attach parsed adult release tags (中字, 4K, 破解, 无码), cover thumbnail proxy URL, owned hint, and quality score.
	targetCode, _ := ParseAdultCode(q)
	for i := range merged {
		code, tags := ParseAdultCode(merged[i].Title)
		if len(merged[i].Tags) > 0 {
			seenTag := map[string]bool{}
			for _, t := range merged[i].Tags {
				seenTag[t] = true
			}
			for _, t := range tags {
				if !seenTag[t] {
					merged[i].Tags = append(merged[i].Tags, t)
				}
			}
		} else {
			merged[i].Tags = tags
		}
		if sc, ok := ScoreAdultMagnet(merged[i], targetCode, ""); ok && sc > 0 {
			merged[i].QualityScore = sc
		}
		if code != "" {
			merged[i].Cover = "/api/tgvio/adult/thumb?code=" + url.QueryEscape(code)
			if owned, ok := ownedByCode[strings.ToUpper(code)]; ok {
				parts := []string{"已有"}
				if owned.Size > 0 {
					parts = append(parts, fmt.Sprintf("%.1f GB", float64(owned.Size)/(1024*1024*1024)))
				}
				if len(owned.FileTags) > 0 {
					parts = append(parts, strings.Join(owned.FileTags, " "))
				}
				merged[i].Owned = strings.Join(parts, " · ")
			}
		}
	}
	if targetCode != "" {
		sort.SliceStable(merged, func(i, j int) bool {
			return merged[i].QualityScore > merged[j].QualityScore
		})
	}
	return SearchResult{Items: merged, Sources: statuses}, nil
}

func (s *AdultStore) searchSukebei(ctx context.Context, query string) ([]ResourceHit, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://sukebei.nyaa.si/?page=rss&q="+url.QueryEscape(query), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
	resp, err := s.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	hits, err := parseNyaaRSS(body)
	if err != nil {
		return nil, err
	}
	for i := range hits {
		hits[i].Source = "Sukebei"
	}
	return hits, nil
}

// --- Code-Based Rename Plan ---

// AdultRenameStep describes one proposed file rename.
type AdultRenameStep struct {
	Dir     string `json:"dir"`
	OldName string `json:"old_name"`
	NewName string `json:"new_name"`
	Code    string `json:"code"`
}

// BuildAdultRenameName builds a clean standardized filename: "SSIS-001 [中字].mp4" or "[演员] SSIS-001 [中字].mp4".
// For non-code files with website ad prefixes (e.g. "www.98T.la@..."), it strips the domain noise.
func BuildAdultRenameName(item AdultItem, withActor bool) string {
	if item.Code == "" {
		cleaned := strings.TrimSpace(reCodeNoise.ReplaceAllString(item.Name, ""))
		cleaned = strings.TrimLeft(cleaned, "@-_ ")
		if cleaned != "" && cleaned != item.Name {
			return cleaned
		}
		return item.Name
	}
	ext := ""
	if !item.IsDir {
		ext = filepath.Ext(item.Name)
	}
	var b strings.Builder
	if withActor && len(item.Actors) > 0 && item.Actors[0] != "" {
		b.WriteString("[")
		b.WriteString(SafeName(item.Actors[0]))
		b.WriteString("] ")
	}
	b.WriteString(item.Code)
	if len(item.FileTags) > 0 {
		b.WriteString(" [")
		b.WriteString(strings.Join(item.FileTags, " "))
		b.WriteString("]")
	}
	b.WriteString(ext)
	return strings.TrimSpace(b.String())
}
