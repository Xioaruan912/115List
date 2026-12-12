package tgvio

import (
	"encoding/json"
	"os"
	stdpath "path"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

// ShortsConfig configures the isolated private short-video library.
type ShortsConfig struct {
	Paths []string `json:"paths"`
}

// ShortItem represents one indexed short video inside the private shorts roots.
type ShortItem struct {
	Key        string   `json:"key"`                   // canonical real full path
	Dir        string   `json:"dir"`                   // real parent dir
	Name       string   `json:"name"`                  // filename
	Title      string   `json:"title,omitempty"`       // readable title (from manifest.json or folder/file)
	Date       string   `json:"date,omitempty"`        // YYYY-MM-DD
	BatchID    string   `json:"batch_id,omitempty"`    // parent batch dir path for grouping multi-clip posts
	BatchIndex int      `json:"batch_index,omitempty"` // 1-based index inside batch
	BatchTotal int      `json:"batch_total,omitempty"` // total videos in batch
	Size       int64    `json:"size,omitempty"`
	ModTime    int64    `json:"mod_time,omitempty"` // unix seconds
	Width      int      `json:"width,omitempty"`
	Height     int      `json:"height,omitempty"`
	Duration   float64  `json:"duration,omitempty"` // seconds
	Sha1       string   `json:"sha1,omitempty"`
	Sha256     string   `json:"sha256,omitempty"`
	Folders    []string `json:"folders,omitempty"`
	Starred    bool     `json:"starred,omitempty"`
	Tags       []string `json:"tags,omitempty"`
	WatchedAt  int64    `json:"watched_at,omitempty"` // unix ms when last watched
	AddedAt    int64    `json:"added_at,omitempty"`   // unix ms
}

type shortsDisk struct {
	ObjectHashes bool                  `json:"object_hashes,omitempty"` // false for legacy indexes with unverified/inherited digests
	Items        map[string]*ShortItem `json:"items"`
	CompleteDirs map[string]int64      `json:"complete_dirs,omitempty"` // leaf/date dir -> scanned unix sec
	CustomTags   []string              `json:"custom_tags,omitempty"`
}

// ShortsStore persists the private short-video index and config on disk.
type ShortsStore struct {
	mu           sync.Mutex
	dataDir      string
	cfg          ShortsConfig
	items        map[string]*ShortItem
	completeDirs map[string]int64
	customTags   []string
	saveTimer    *time.Timer
}

var (
	shortsOnce sync.Once
	shortsInst *ShortsStore
)

// Shorts returns the singleton ShortsStore under dataDir/tgvio/.
func Shorts(dataDir string) *ShortsStore {
	shortsOnce.Do(func() {
		shortsInst = newShortsStore(dataDir)
	})
	return shortsInst
}

func newShortsStore(dataDir string) *ShortsStore {
	s := &ShortsStore{
		dataDir:      dataDir,
		items:        map[string]*ShortItem{},
		completeDirs: map[string]int64{},
	}
	s.load()
	return s
}

func (s *ShortsStore) configPath() string {
	return filepath.Join(s.dataDir, "tgvio", "shorts_config.json")
}

func (s *ShortsStore) indexPath() string {
	return filepath.Join(s.dataDir, "tgvio", "shorts.json")
}

func (s *ShortsStore) load() {
	if raw, err := os.ReadFile(s.configPath()); err == nil {
		_ = json.Unmarshal(raw, &s.cfg)
	}
	if len(s.cfg.Paths) == 0 {
		// Sensible default matching the standard /115/Yello/短视频 layout.
		s.cfg.Paths = []string{"/115/Yello/短视频"}
	}
	if raw, err := os.ReadFile(s.indexPath()); err == nil {
		var d shortsDisk
		if json.Unmarshal(raw, &d) == nil {
			if d.Items != nil {
				s.items = d.Items
			}
			if d.CompleteDirs != nil {
				s.completeDirs = d.CompleteDirs
			}
			s.customTags = d.CustomTags
			backfilled := false
			for _, it := range s.items {
				if !d.ObjectHashes { // Older digests could belong to a previous object at this path.
					it.Sha1, it.Sha256 = "", ""
				}
				if len(it.Tags) == 0 && it.Title != "" {
					if inferred := InferShortTags(it.Title); len(inferred) > 0 {
						it.Tags = inferred
						backfilled = true
					}
				}
			}
			if backfilled {
				s.scheduleSaveLocked()
			}
		}
	}
}

func (s *ShortsStore) scheduleSaveLocked() {
	if s.saveTimer != nil {
		s.saveTimer.Stop()
	}
	s.saveTimer = time.AfterFunc(400*time.Millisecond, s.SaveNow)
}

// SaveNow flushes the shorts index to disk atomically.
func (s *ShortsStore) SaveNow() {
	s.mu.Lock()
	d := shortsDisk{
		ObjectHashes: true,
		Items:        make(map[string]*ShortItem, len(s.items)),
		CompleteDirs: make(map[string]int64, len(s.completeDirs)),
		CustomTags:   append([]string(nil), s.customTags...),
	}
	for k, v := range s.items {
		cp := *v
		if v.Tags != nil {
			cp.Tags = append([]string(nil), v.Tags...)
		}
		d.Items[k] = &cp
	}
	for k, v := range s.completeDirs {
		d.CompleteDirs[k] = v
	}
	s.mu.Unlock()

	raw, err := json.Marshal(d)
	if err != nil {
		return
	}
	_ = os.MkdirAll(filepath.Dir(s.indexPath()), 0o755)
	tmp := s.indexPath() + ".tmp"
	if os.WriteFile(tmp, raw, 0o600) == nil {
		_ = os.Rename(tmp, s.indexPath())
	}
}

// Config returns a copy of the shorts configuration.
func (s *ShortsStore) Config() ShortsConfig {
	s.mu.Lock()
	defer s.mu.Unlock()
	cp := s.cfg
	cp.Paths = append([]string(nil), s.cfg.Paths...)
	return cp
}

// Covers reports whether realPath sits inside any configured private shorts directory.
func (s *ShortsStore) Covers(realPath string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.cfg.Paths) == 0 {
		return false
	}
	clean := stdpath.Clean(realPath)
	for _, root := range s.cfg.Paths {
		r := stdpath.Clean(root)
		if r != "/" && r != "." && (clean == r || strings.HasPrefix(clean, r+"/")) {
			return true
		}
	}
	return false
}

// SaveConfig persists the shorts roots.
func (s *ShortsStore) SaveConfig(cfg ShortsConfig) error {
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
		p = strings.TrimRight(p, "/")
		if p == "" || seen[p] {
			continue
		}
		seen[p] = true
		clean = append(clean, p)
	}
	cfg.Paths = clean

	s.mu.Lock()
	s.cfg = cfg
	s.mu.Unlock()

	raw, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	_ = os.MkdirAll(filepath.Dir(s.configPath()), 0o755)
	tmp := s.configPath() + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.configPath())
}

// IsCompleteDir reports whether a leaf/date dir was already scanned as complete.
func (s *ShortsStore) IsCompleteDir(dir string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, ok := s.completeDirs[dir]
	return ok
}

// MarkCompleteDir records that dir has _COMPLETE.json and need not be re-crawled.
func (s *ShortsStore) MarkCompleteDir(dir string) {
	s.mu.Lock()
	s.completeDirs[dir] = time.Now().Unix()
	s.scheduleSaveLocked()
	s.mu.Unlock()
}

// ResetCompleteDirs clears the incremental scan cache for a forced full rescan.
func (s *ShortsStore) ResetCompleteDirs() {
	s.mu.Lock()
	s.completeDirs = map[string]int64{}
	s.scheduleSaveLocked()
	s.mu.Unlock()
}

// Upsert merges a scanned ShortItem while preserving user-edited Starred and custom Tags.
func (s *ShortsStore) Upsert(it ShortItem) {
	if it.Key == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if existing, ok := s.items[it.Key]; ok {
		it.Folders = existing.Folders
		it.Starred = existing.Starred || it.Starred
		it.Tags = mergeUniqueTags(existing.Tags, it.Tags)
		if existing.WatchedAt > 0 && it.WatchedAt == 0 {
			it.WatchedAt = existing.WatchedAt
		}
		if existing.AddedAt > 0 {
			it.AddedAt = existing.AddedAt
		}
		if it.Title == "" {
			it.Title = existing.Title
		}
		if it.Duration == 0 {
			it.Duration = existing.Duration
		}
		if it.Width == 0 {
			it.Width = existing.Width
		}
		if it.Height == 0 {
			it.Height = existing.Height
		}
		// A missing digest is unknown, not proof this is the previously scanned object.
	} else if it.AddedAt == 0 {
		it.AddedAt = time.Now().UnixMilli()
	}
	cp := it
	if len(it.Tags) == 0 && it.Title != "" {
		cp.Tags = InferShortTags(it.Title)
	} else if it.Tags != nil {
		cp.Tags = append([]string(nil), it.Tags...)
	}
	s.items[it.Key] = &cp
	s.scheduleSaveLocked()
}

var (
	shortHashTagRe    = regexp.MustCompile(`#([\p{Han}A-Za-z0-9_]{2,12})`)
	shortBracketTagRe = regexp.MustCompile(`[\[【]([^\]】]{2,10})[\]】]`)
	shortTagNoiseRe   = regexp.MustCompile(`(?i)^(?:\d+|1080p|2160p|720p|4k|8k|hd|mp4|hevc|h26[45]|hdr|aac|complete|part\s*\d+|p\d+)$`)
)

// InferShortTags extracts up to 4 concise #hashtag or [bracket] category tags from a short clip title.
func InferShortTags(title string) []string {
	if title == "" {
		return nil
	}
	var out []string
	seen := map[string]bool{}
	add := func(raw string) {
		if len(out) >= 4 {
			return
		}
		t := strings.TrimSpace(raw)
		if t == "" || shortTagNoiseRe.MatchString(t) || strings.Contains(t, "http") || strings.Contains(t, ".com") {
			return
		}
		if r := len([]rune(t)); r < 2 || r > 10 {
			return
		}
		if !seen[t] {
			seen[t] = true
			out = append(out, t)
		}
	}
	for _, m := range shortHashTagRe.FindAllStringSubmatch(title, -1) {
		add(m[1])
	}
	for _, m := range shortBracketTagRe.FindAllStringSubmatch(title, -1) {
		add(m[1])
	}
	return out
}

// SetMediaMeta updates missing/changed video dimensions and duration onto an indexed short clip.
func (s *ShortsStore) SetMediaMeta(key string, width, height int, dur float64) bool {
	if key == "" {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	it, ok := s.items[key]
	if !ok {
		return false
	}
	changed := false
	if width > 0 && height > 0 && (it.Width != width || it.Height != height) {
		it.Width = width
		it.Height = height
		changed = true
	}
	if dur > 0 && it.Duration <= 0 {
		it.Duration = dur
		changed = true
	}
	if changed {
		s.scheduleSaveLocked()
	}
	return changed
}

// SetDuration saves a probed duration (seconds) onto an indexed short clip when missing.
func (s *ShortsStore) SetDuration(key string, dur float64) {
	s.SetMediaMeta(key, 0, 0, dur)
}

func mergeUniqueTags(a, b []string) []string {
	if len(a) == 0 && len(b) == 0 {
		return nil
	}
	seen := map[string]bool{}
	out := make([]string, 0, len(a)+len(b))
	for _, list := range [][]string{a, b} {
		for _, t := range list {
			t = strings.TrimSpace(t)
			if t != "" && !seen[t] {
				seen[t] = true
				out = append(out, t)
			}
		}
	}
	return out
}

// Get returns a copy of a single ShortItem.
func (s *ShortsStore) Get(key string) (ShortItem, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	it, ok := s.items[key]
	if !ok {
		return ShortItem{}, false
	}
	cp := *it
	cp.Folders = append([]string(nil), it.Folders...)
	if it.Tags != nil {
		cp.Tags = append([]string(nil), it.Tags...)
	}
	return cp, true
}

// List returns all indexed short videos sorted newest date first.
func (s *ShortsStore) List() []ShortItem {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]ShortItem, 0, len(s.items))
	for _, it := range s.items {
		cp := *it
		cp.Folders = append([]string(nil), it.Folders...)
		if it.Tags != nil {
			cp.Tags = append([]string(nil), it.Tags...)
		}
		out = append(out, cp)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Date != out[j].Date {
			return out[i].Date > out[j].Date
		}
		if out[i].BatchID != out[j].BatchID {
			return out[i].BatchID > out[j].BatchID
		}
		if out[i].BatchIndex != out[j].BatchIndex {
			return out[i].BatchIndex < out[j].BatchIndex
		}
		return out[i].AddedAt > out[j].AddedAt
	})
	return out
}

// SetStar toggles favorite status on a short video.
func (s *ShortsStore) SetStar(key string, starred bool) (*ShortItem, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	it, ok := s.items[key]
	if !ok {
		return nil, false
	}
	it.Starred = starred
	s.scheduleSaveLocked()
	cp := *it
	cp.Folders = append([]string(nil), it.Folders...)
	if it.Tags != nil {
		cp.Tags = append([]string(nil), it.Tags...)
	}
	return &cp, true
}

// MarkWatched records that a short video has been watched.
func (s *ShortsStore) MarkWatched(key string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	it, ok := s.items[key]
	if !ok {
		return false
	}
	it.WatchedAt = time.Now().UnixMilli()
	s.scheduleSaveLocked()
	return true
}

// ClearWatched resets WatchedAt across all short videos.
func (s *ShortsStore) ClearWatched() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := 0
	for _, it := range s.items {
		if it.WatchedAt > 0 {
			it.WatchedAt = 0
			n++
		}
	}
	if n > 0 {
		s.scheduleSaveLocked()
	}
	return n
}

// BatchStar sets starred on multiple keys at once.
func (s *ShortsStore) BatchStar(keys []string, starred bool) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := 0
	for _, k := range keys {
		if it, ok := s.items[k]; ok {
			it.Starred = starred
			n++
		}
	}
	if n > 0 {
		s.scheduleSaveLocked()
	}
	return n
}

// ChangeFolder updates membership without modifying the original file, tags or star.
func (s *ShortsStore) ChangeFolder(keys []string, folder string, add bool) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	folder = strings.TrimSpace(folder)
	if folder == "" || len([]rune(folder)) > 32 {
		return 0
	}
	n := 0
	for _, key := range keys {
		it := s.items[key]
		if it == nil {
			continue
		}
		next := make([]string, 0, len(it.Folders)+1)
		for _, name := range it.Folders {
			if name != folder {
				next = append(next, name)
			}
		}
		if add {
			next = append(next, folder)
		}
		it.Folders = next
		n++
	}
	if n > 0 {
		s.scheduleSaveLocked()
	}
	return n
}

// BatchAddTags appends tags onto multiple keys at once.
func (s *ShortsStore) BatchAddTags(keys, tags []string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	clean := mergeUniqueTags(nil, tags)
	if len(clean) == 0 {
		return 0
	}
	n := 0
	for _, k := range keys {
		if it, ok := s.items[k]; ok {
			it.Tags = mergeUniqueTags(it.Tags, clean)
			n++
		}
	}
	if n > 0 {
		s.customTags = mergeUniqueTags(s.customTags, clean)
		s.scheduleSaveLocked()
	}
	return n
}

// SetTags replaces tags on a short video and remembers new tag names.
func (s *ShortsStore) SetTags(key string, tags []string) (*ShortItem, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	it, ok := s.items[key]
	if !ok {
		return nil, false
	}
	clean := mergeUniqueTags(nil, tags)
	it.Tags = clean
	s.customTags = mergeUniqueTags(s.customTags, clean)
	s.scheduleSaveLocked()
	cp := *it
	cp.Folders = append([]string(nil), it.Folders...)
	if it.Tags != nil {
		cp.Tags = append([]string(nil), it.Tags...)
	}
	return &cp, true
}

// Delete removes a short video from the index.
func (s *ShortsStore) Delete(key string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.items[key]; !ok {
		return false
	}
	delete(s.items, key)
	s.scheduleSaveLocked()
	return true
}

func validShortHex(raw string, width int) (string, bool) {
	s := strings.TrimSpace(raw)
	if len(s) != width {
		return "", false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		isHex := (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')
		if !isHex {
			return "", false
		}
	}
	return strings.ToLower(s), true
}

// Duplicates previews candidates from the index; it does not authorize deletion.
// Require equal sizes and identical available digest sets. A SHA-1-only entry
// must not bridge two objects that disagree on SHA-256.
func (s *ShortsStore) Duplicates() [][]ShortItem {
	type evidence struct {
		size         int64
		sha1, sha256 string
	}
	buckets := map[evidence][]ShortItem{}
	for _, it := range s.List() {
		h1, ok1 := validShortHex(it.Sha1, 40)
		h256, ok256 := validShortHex(it.Sha256, 64)
		if it.Size <= 0 || (!ok1 && !ok256) || (it.Sha1 != "" && !ok1) || (it.Sha256 != "" && !ok256) {
			continue
		}
		key := evidence{it.Size, h1, h256}
		buckets[key] = append(buckets[key], it)
	}
	var groups [][]ShortItem
	for _, group := range buckets {
		if len(group) > 1 {
			sort.Slice(group, func(i, j int) bool { return group[i].Key < group[j].Key })
			groups = append(groups, group)
		}
	}
	sort.Slice(groups, func(i, j int) bool {
		if len(groups[i]) != len(groups[j]) {
			return len(groups[i]) > len(groups[j])
		}
		return groups[i][0].Key < groups[j][0].Key
	})
	return groups
}

// AllTags returns all unique tag names across items + custom tags.
func (s *ShortsStore) AllTags() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	seen := map[string]int{}
	for _, t := range s.customTags {
		seen[t] += 0
	}
	for _, it := range s.items {
		for _, t := range it.Tags {
			seen[t]++
		}
	}
	out := make([]string, 0, len(seen))
	for t := range seen {
		out = append(out, t)
	}
	sort.Slice(out, func(i, j int) bool {
		if seen[out[i]] != seen[out[j]] {
			return seen[out[i]] > seen[out[j]]
		}
		return out[i] < out[j]
	})
	return out
}

// IsUnderShortsPath reports whether realPath lives inside any configured shorts root.
func (s *ShortsStore) IsUnderShortsPath(realPath string) bool {
	s.mu.Lock()
	paths := append([]string(nil), s.cfg.Paths...)
	s.mu.Unlock()
	clean := strings.TrimRight(realPath, "/")
	for _, root := range paths {
		r := strings.TrimRight(root, "/")
		if r != "" && (clean == r || strings.HasPrefix(clean, r+"/")) {
			return true
		}
	}
	return false
}
