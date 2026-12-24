package handles

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	stdpath "path"
	"path/filepath"
	"regexp"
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
	"github.com/OpenListTeam/OpenList/v4/pkg/utils"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	"github.com/pkg/errors"
)

// WatchlistItem is a user-saved film/series to watch or grab later, synced across devices.
type WatchlistItem struct {
	Key          string  `json:"key"` // "<kind>:<id>"
	Kind         string  `json:"kind"`
	ID           int     `json:"id"`
	Title        string  `json:"title"`
	Original     string  `json:"original,omitempty"`
	Year         int     `json:"year,omitempty"`
	Poster       string  `json:"poster,omitempty"`
	Rating       float64 `json:"rating,omitempty"`
	Cat          string  `json:"cat,omitempty"`
	AddedAt      int64   `json:"added_at"`
	InLibrary    bool    `json:"in_library,omitempty"`
	LibraryPath  string  `json:"library_path,omitempty"`
	AutoGrab     bool    `json:"auto_grab,omitempty"`
	TargetSpec   string  `json:"target_spec,omitempty"` // "any" | "4k" | "4k_cnsub"
	TargetDir    string  `json:"target_dir,omitempty"`
	RadarState   string  `json:"radar_state,omitempty"` // "" | "watching" | "grabbed" | "error"
	GrabbedTitle string  `json:"grabbed_title,omitempty"`
	GrabbedKind  string  `json:"grabbed_kind,omitempty"` // "115" | "magnet"
	GrabbedAt    int64   `json:"grabbed_at,omitempty"`
	LastChecked  int64   `json:"last_checked,omitempty"`
	LastError    string  `json:"last_error,omitempty"`
}

type watchlistStore struct {
	path     string
	profPath string
	mu       sync.Mutex
	users    map[uint][]WatchlistItem
	profiles map[uint]map[string][]WatchlistItem
}

var (
	watchlistOnce sync.Once
	watchlistInst *watchlistStore
)

func watchlists() *watchlistStore {
	watchlistOnce.Do(func() {
		watchlistInst = newWatchlistStore(ppeelist.DataDir(flags.DataDir, "watchlist.json"))
	})
	return watchlistInst
}

func newWatchlistStore(path string) *watchlistStore {
	profPath := filepath.Join(filepath.Dir(path), "watchlist_profiles.json")
	s := &watchlistStore{
		path:     path,
		profPath: profPath,
		users:    map[uint][]WatchlistItem{},
		profiles: map[uint]map[string][]WatchlistItem{},
	}
	if raw, err := os.ReadFile(path); err == nil {
		_ = json.Unmarshal(raw, &s.users)
	}
	if raw, err := os.ReadFile(profPath); err == nil {
		_ = json.Unmarshal(raw, &s.profiles)
	}
	return s
}

func (s *watchlistStore) saveLocked() {
	_ = os.MkdirAll(filepath.Dir(s.path), 0o755)
	if raw, err := json.Marshal(s.users); err == nil {
		tmp := s.path + ".tmp"
		if os.WriteFile(tmp, raw, 0o600) == nil {
			_ = os.Rename(tmp, s.path)
		}
	}
	if s.profPath != "" && len(s.profiles) > 0 {
		if raw, err := json.Marshal(s.profiles); err == nil {
			tmp := s.profPath + ".tmp"
			if os.WriteFile(tmp, raw, 0o600) == nil {
				_ = os.Rename(tmp, s.profPath)
			}
		}
	}
}

func (s *watchlistStore) list(uid uint) []WatchlistItem {
	return s.listForProfile(uid, "")
}

func (s *watchlistStore) listForProfile(uid uint, profileID string) []WatchlistItem {
	s.mu.Lock()
	defer s.mu.Unlock()
	var src []WatchlistItem
	if profileID == "" {
		src = s.users[uid]
	} else if s.profiles[uid] != nil {
		src = s.profiles[uid][profileID]
	}
	out := make([]WatchlistItem, len(src))
	copy(out, src)
	return out
}

func (s *watchlistStore) getBucketLocked(uid uint, profileID string) []WatchlistItem {
	if profileID == "" {
		return s.users[uid]
	}
	if s.profiles == nil {
		s.profiles = map[uint]map[string][]WatchlistItem{}
	}
	if s.profiles[uid] == nil {
		s.profiles[uid] = map[string][]WatchlistItem{}
	}
	return s.profiles[uid][profileID]
}

func (s *watchlistStore) setBucketLocked(uid uint, profileID string, list []WatchlistItem) {
	if profileID == "" {
		s.users[uid] = list
		return
	}
	if s.profiles == nil {
		s.profiles = map[uint]map[string][]WatchlistItem{}
	}
	if s.profiles[uid] == nil {
		s.profiles[uid] = map[string][]WatchlistItem{}
	}
	s.profiles[uid][profileID] = list
}

func (s *watchlistStore) add(uid uint, item WatchlistItem) []WatchlistItem {
	return s.addForProfile(uid, "", item)
}

func (s *watchlistStore) addForProfile(uid uint, profileID string, item WatchlistItem) []WatchlistItem {
	s.mu.Lock()
	defer s.mu.Unlock()
	if item.Key == "" {
		item.Key = fmt.Sprintf("%s:%d", item.Kind, item.ID)
	}
	if item.AddedAt == 0 {
		item.AddedAt = time.Now().Unix()
	}
	list := s.getBucketLocked(uid, profileID)
	found := false
	for i := range list {
		if list[i].Key == item.Key {
			item.AddedAt = list[i].AddedAt
			if !item.AutoGrab && list[i].AutoGrab {
				item.AutoGrab = list[i].AutoGrab
				item.TargetSpec = list[i].TargetSpec
				item.TargetDir = list[i].TargetDir
				item.RadarState = list[i].RadarState
			}
			if item.GrabbedTitle == "" {
				item.GrabbedTitle = list[i].GrabbedTitle
				item.GrabbedKind = list[i].GrabbedKind
				item.GrabbedAt = list[i].GrabbedAt
			}
			if item.LastChecked == 0 {
				item.LastChecked = list[i].LastChecked
				item.LastError = list[i].LastError
			}
			list[i] = item
			found = true
			break
		}
	}
	if !found {
		if item.AutoGrab {
			if item.TargetSpec == "" {
				item.TargetSpec = "any"
			}
			item.RadarState = "watching"
		}
		list = append([]WatchlistItem{item}, list...)
		if len(list) > 300 {
			list = list[:300]
		}
	}
	s.setBucketLocked(uid, profileID, list)
	s.saveLocked()
	out := make([]WatchlistItem, len(list))
	copy(out, list)
	return out
}

func (s *watchlistStore) remove(uid uint, key string) []WatchlistItem {
	return s.removeForProfile(uid, "", key)
}

func (s *watchlistStore) removeForProfile(uid uint, profileID, key string) []WatchlistItem {
	s.mu.Lock()
	defer s.mu.Unlock()
	list := s.getBucketLocked(uid, profileID)
	next := make([]WatchlistItem, 0, len(list))
	for _, it := range list {
		if it.Key != key {
			next = append(next, it)
		}
	}
	s.setBucketLocked(uid, profileID, next)
	s.saveLocked()
	out := make([]WatchlistItem, len(next))
	copy(out, next)
	return out
}

func (s *watchlistStore) setRadarForProfile(uid uint, profileID, key string, autoGrab bool, targetSpec, targetDir string) ([]WatchlistItem, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	list := s.getBucketLocked(uid, profileID)
	found := false
	for i := range list {
		if list[i].Key == key {
			list[i].AutoGrab = autoGrab
			if targetSpec != "" {
				list[i].TargetSpec = targetSpec
			} else if list[i].TargetSpec == "" {
				list[i].TargetSpec = "any"
			}
			if targetDir != "" {
				list[i].TargetDir = targetDir
			}
			if autoGrab {
				list[i].RadarState = "watching"
				list[i].LastError = ""
			} else if list[i].RadarState == "watching" || list[i].RadarState == "error" {
				list[i].RadarState = ""
			}
			found = true
			break
		}
	}
	if !found {
		return nil, false
	}
	s.setBucketLocked(uid, profileID, list)
	s.saveLocked()
	out := make([]WatchlistItem, len(list))
	copy(out, list)
	return out, true
}

func (s *watchlistStore) updateRadarItem(uid uint, key string, fn func(*WatchlistItem)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	list := s.getBucketLocked(uid, "")
	changed := false
	for i := range list {
		if list[i].Key == key {
			fn(&list[i])
			changed = true
			break
		}
	}
	if changed {
		s.setBucketLocked(uid, "", list)
		s.saveLocked()
	}
}

func (s *watchlistStore) removeKeys(uid uint, drop map[string]bool) []WatchlistItem {
	return s.removeKeysForProfile(uid, "", drop)
}

func (s *watchlistStore) removeKeysForProfile(uid uint, profileID string, drop map[string]bool) []WatchlistItem {
	s.mu.Lock()
	defer s.mu.Unlock()
	list := s.getBucketLocked(uid, profileID)
	next := make([]WatchlistItem, 0, len(list))
	for _, it := range list {
		if !drop[it.Key] {
			next = append(next, it)
		}
	}
	s.setBucketLocked(uid, profileID, next)
	s.saveLocked()
	out := make([]WatchlistItem, len(next))
	copy(out, next)
	return out
}

func (s *watchlistStore) clearProfile(uid uint, profileID string) {
	if profileID == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.profiles != nil && s.profiles[uid] != nil {
		if _, ok := s.profiles[uid][profileID]; ok {
			delete(s.profiles[uid], profileID)
			s.saveLocked()
		}
	}
}

func betterWatchlistCandidate(curShown string, curFile bool, curSeason int, candShown string, candFile bool, candSeason int) bool {
	if curFile != candFile {
		return !candFile
	}
	if (curSeason == 0) != (candSeason == 0) {
		return candSeason == 0
	}
	curDepth, candDepth := strings.Count(curShown, "/"), strings.Count(candShown, "/")
	if curDepth != candDepth {
		return candDepth < curDepth
	}
	return candShown < curShown
}

// annotateWatchlist checks each saved item against the user's visible media library.
func annotateWatchlist(c *gin.Context, user *model.User, items []WatchlistItem) []WatchlistItem {
	if len(items) == 0 {
		return []WatchlistItem{}
	}
	prof := activeProfileFrom(c)
	onlyKidsCat := prof != nil && prof.OnlyKidsCat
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
	type ownedPick struct {
		shown  string
		file   bool
		season int
	}
	owned := map[string]ownedPick{} // "kind:id" -> best shown path
	for _, entry := range posters().Library() {
		if entry.None || entry.ID <= 0 || entry.Dir == "" || entry.Name == "" {
			continue
		}
		if adultStore().Covers(entry.Dir) || shortsStore().Covers(entry.Dir) || !posters().InLibrary(entry.Dir) {
			continue
		}
		if onlyKidsCat && entry.Cat != "anime" && entry.Cat != "documentary" {
			continue
		}
		real := stdpath.Join(entry.Dir, entry.Name)
		if isPrivateOrLockedRealPath(real) || !mayOpen(entry.Dir) {
			continue
		}
		shown, ok := user.ShowPath(real)
		if !ok {
			continue
		}
		if prefix := stdpath.Base(entry.Dir) + " "; entry.Season > 0 && strings.HasPrefix(entry.Name, prefix) && entry.Dir != "/" {
			continue
		}
		if !ppeelist.ShouldShowInLibrary(entry.Dir, entry.Name, shown, entry.Manual) {
			continue
		}
		file := ppeelist.IsMediaFile(entry.Name)
		key := entry.Kind + ":" + strconv.Itoa(entry.ID)
		if cur, exists := owned[key]; !exists || betterWatchlistCandidate(cur.shown, cur.file, cur.season, shown, file, entry.Season) {
			owned[key] = ownedPick{shown: shown, file: file, season: entry.Season}
		}
	}
	out := make([]WatchlistItem, len(items))
	for i, it := range items {
		if p, ok := owned[it.Key]; ok {
			it.InLibrary = true
			it.LibraryPath = p.shown
		} else {
			it.InLibrary = false
			it.LibraryPath = ""
		}
		out[i] = it
	}
	return out
}

// PpeelistWatchlistGet: GET /api/tgvio/watchlist
func PpeelistWatchlistGet(c *gin.Context) {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	profID := activeProfileID(c)
	items := annotateWatchlist(c, user, watchlists().listForProfile(user.ID, profID))
	common.SuccessResp(c, gin.H{"items": items})
}

// PpeelistWatchlistMutate: POST /api/tgvio/watchlist {action: "add"|"remove"|"clear_owned"|"set_radar"|"check_now", ...}
func PpeelistWatchlistMutate(c *gin.Context) {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	profID := activeProfileID(c)
	var req struct {
		Action     string         `json:"action"`
		Key        string         `json:"key"`
		Item       *WatchlistItem `json:"item"`
		AutoGrab   bool           `json:"auto_grab"`
		TargetSpec string         `json:"target_spec"`
		TargetDir  string         `json:"target_dir"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	spec := normalizeRadarSpec(req.TargetSpec)
	var items []WatchlistItem
	var extraGrabbed []string
	switch req.Action {
	case "add":
		if req.Item == nil || req.Item.ID <= 0 || strings.TrimSpace(req.Item.Title) == "" {
			common.ErrorStrResp(c, "item with id and title is required", 400)
			return
		}
		it := *req.Item
		if it.Kind != "tv" {
			it.Kind = "movie"
		}
		it.Key = fmt.Sprintf("%s:%d", it.Kind, it.ID)
		if it.AutoGrab {
			if isSubProfileRequest(c) || !userCanUseRadar(user) {
				common.ErrorStrResp(c, "permission denied", 403)
				return
			}
			it.TargetSpec = normalizeRadarSpec(it.TargetSpec)
			it.RadarState = "watching"
		}
		items = watchlists().addForProfile(user.ID, profID, it)
	case "remove":
		if strings.TrimSpace(req.Key) == "" {
			common.ErrorStrResp(c, "key is required", 400)
			return
		}
		items = watchlists().removeForProfile(user.ID, profID, strings.TrimSpace(req.Key))
	case "clear_owned":
		cur := annotateWatchlist(c, user, watchlists().listForProfile(user.ID, profID))
		drop := map[string]bool{}
		for _, it := range cur {
			if it.InLibrary {
				drop[it.Key] = true
			}
		}
		items = watchlists().removeKeysForProfile(user.ID, profID, drop)
	case "set_radar":
		if isSubProfileRequest(c) || !userCanUseRadar(user) {
			common.ErrorStrResp(c, "permission denied", 403)
			return
		}
		key := strings.TrimSpace(req.Key)
		if key == "" && req.Item != nil && req.Item.ID > 0 {
			kind := req.Item.Kind
			if kind != "tv" {
				kind = "movie"
			}
			key = fmt.Sprintf("%s:%d", kind, req.Item.ID)
		}
		if key == "" {
			common.ErrorStrResp(c, "key is required", 400)
			return
		}
		var ok bool
		items, ok = watchlists().setRadarForProfile(user.ID, profID, key, req.AutoGrab, spec, strings.TrimSpace(req.TargetDir))
		if !ok && req.Item != nil && req.Item.ID > 0 && strings.TrimSpace(req.Item.Title) != "" {
			it := *req.Item
			if it.Kind != "tv" {
				it.Kind = "movie"
			}
			it.Key = key
			it.AutoGrab = req.AutoGrab
			it.TargetSpec = spec
			it.TargetDir = strings.TrimSpace(req.TargetDir)
			if req.AutoGrab {
				it.RadarState = "watching"
			}
			items = watchlists().addForProfile(user.ID, profID, it)
			ok = true
		}
		if !ok {
			common.ErrorStrResp(c, "watchlist item not found", 404)
			return
		}
	case "check_now":
		if isSubProfileRequest(c) || !userCanUseRadar(user) {
			common.ErrorStrResp(c, "permission denied", 403)
			return
		}
		grabbed, err := patrolWatchlistRadar(c.Request.Context(), user.ID, strings.TrimSpace(req.Key), true)
		if err != nil {
			common.ErrorResp(c, err, 502)
			return
		}
		extraGrabbed = grabbed
		items = watchlists().listForProfile(user.ID, profID)
	default:
		common.ErrorStrResp(c, "invalid action", 400)
		return
	}
	resp := gin.H{"items": annotateWatchlist(c, user, items)}
	if extraGrabbed != nil {
		resp["grabbed"] = extraGrabbed
	}
	common.SuccessResp(c, resp)
}

// --- Normal Library Deduplication / Upgrade Audit (洗版体检) ---

type LibraryDupCopy struct {
	Path string   `json:"path"`
	Dir  string   `json:"dir"`
	Name string   `json:"name"`
	File bool     `json:"file,omitempty"`
	Size int64    `json:"size,omitempty"`
	Tags []string `json:"tags,omitempty"`
	At   int64    `json:"at,omitempty"`
}

type LibraryDupGroup struct {
	Key    string           `json:"key"`
	Kind   string           `json:"kind"`
	ID     int              `json:"id"`
	Title  string           `json:"title"`
	Year   int              `json:"year,omitempty"`
	Season int              `json:"season,omitempty"`
	Poster string           `json:"poster,omitempty"`
	Copies []LibraryDupCopy `json:"copies"`
}

var dupTagMatchers = []struct {
	re  *regexp.Regexp
	tag string
}{
	{regexp.MustCompile(`(?i)\b(2160p|4k|uhd)\b`), "4K"},
	{regexp.MustCompile(`(?i)\b1080[pi]\b`), "1080P"},
	{regexp.MustCompile(`(?i)\b720p\b`), "720P"},
	{regexp.MustCompile(`(?i)\bremux\b`), "REMUX"},
	{regexp.MustCompile(`(?i)(原盘|blu-?ray|bdmv)`), "原盘"},
	{regexp.MustCompile(`(?i)(杜比视界|\bdv\b|dovi|dolby\.?vision)`), "杜比视界"},
	{regexp.MustCompile(`(?i)\bhdr(10\+?)?\b`), "HDR"},
	{regexp.MustCompile(`(?i)(中字|简繁|双语|chs|cht)`), "中字"},
	{regexp.MustCompile(`(?i)(国语|国粤|粤语)`), "国粤"},
}

func extractQualityTags(name string) []string {
	var tags []string
	for _, m := range dupTagMatchers {
		if m.re.MatchString(name) {
			tags = append(tags, m.tag)
		}
	}
	return tags
}

type rawDupItem struct {
	Kind   string
	ID     int
	Season int
	Title  string
	Year   int
	Poster string
	Copy   LibraryDupCopy
}

// groupLibraryDuplicates groups duplicate copies of the same movie or TV season
// while discarding parent/child folder pairs (e.g. "Movie (2024)/" and "Movie (2024)/Movie.mkv").
func groupLibraryDuplicates(items []rawDupItem) []LibraryDupGroup {
	byKey := map[string][]rawDupItem{}
	for _, it := range items {
		key := fmt.Sprintf("%s:%d", it.Kind, it.ID)
		if it.Kind == "tv" {
			if it.Season > 0 {
				key = fmt.Sprintf("tv:%d:s%d", it.ID, it.Season)
			} else {
				key = fmt.Sprintf("tv:%d:root", it.ID)
			}
		}
		byKey[key] = append(byKey[key], it)
	}
	var groups []LibraryDupGroup
	for key, list := range byKey {
		if len(list) < 2 {
			continue
		}
		// Deduplicate exact same path first.
		seenPath := map[string]bool{}
		uniq := make([]rawDupItem, 0, len(list))
		for _, it := range list {
			if seenPath[it.Copy.Path] {
				continue
			}
			seenPath[it.Copy.Path] = true
			uniq = append(uniq, it)
		}
		// Remove ancestor/descendant overlaps: if copy B sits inside folder copy A,
		// keep the more specific child (or skip ancestor) so one movie folder + its inner file isn't flagged.
		filtered := make([]rawDupItem, 0, len(uniq))
		for i, a := range uniq {
			isAncestorOfAnother := false
			for j, b := range uniq {
				if i == j {
					continue
				}
				if strings.HasPrefix(b.Copy.Path, strings.TrimRight(a.Copy.Path, "/")+"/") {
					isAncestorOfAnother = true
					break
				}
			}
			if !isAncestorOfAnother {
				filtered = append(filtered, a)
			}
		}
		if len(filtered) < 2 {
			continue
		}
		sort.Slice(filtered, func(i, j int) bool {
			if filtered[i].Copy.Size != filtered[j].Copy.Size {
				return filtered[i].Copy.Size > filtered[j].Copy.Size
			}
			return filtered[i].Copy.Path < filtered[j].Copy.Path
		})
		head := filtered[0]
		copies := make([]LibraryDupCopy, len(filtered))
		for i, it := range filtered {
			copies[i] = it.Copy
		}
		groups = append(groups, LibraryDupGroup{
			Key:    key,
			Kind:   head.Kind,
			ID:     head.ID,
			Title:  head.Title,
			Year:   head.Year,
			Season: head.Season,
			Poster: head.Poster,
			Copies: copies,
		})
	}
	sort.Slice(groups, func(i, j int) bool {
		if len(groups[i].Copies) != len(groups[j].Copies) {
			return len(groups[i].Copies) > len(groups[j].Copies)
		}
		return groups[i].Title < groups[j].Title
	})
	return groups
}

// MisplacedItem flags a film or series sitting inside another film's/series' year-tagged folder
// (e.g. a sequel file left inside the first film's folder).
type MisplacedItem struct {
	Path        string `json:"path"`
	Dir         string `json:"dir"`
	Name        string `json:"name"`
	File        bool   `json:"file,omitempty"`
	Title       string `json:"title"`
	Year        int    `json:"year,omitempty"`
	Kind        string `json:"kind"`
	ParentPath  string `json:"parent_path"`
	ParentTitle string `json:"parent_title"`
	ParentYear  int    `json:"parent_year,omitempty"`
}

// MissingEpisodeGap describes missing episode numbers within an indexed TV season folder.
type MissingEpisodeGap struct {
	ID      int    `json:"id"`
	Dir     string `json:"dir"`
	Title   string `json:"title"`
	Season  int    `json:"season"`
	Have    int    `json:"have"`
	MaxEp   int    `json:"max_ep"`
	Missing []int  `json:"missing"`
	Aired   bool   `json:"aired,omitempty"`
	Poster  string `json:"poster,omitempty"`
}

var seasonZeroDirRe = regexp.MustCompile(`(?i)^(?:season\s*0+|s0+|第\s*[0零]\s*季)$`)

func isSameTitleVariant(a, b ppeelist.Poster, ancPath string) bool {
	if a.Year > 0 && a.Year == b.Year {
		stem := strings.TrimSuffix(a.Name, stdpath.Ext(a.Name))
		if strings.EqualFold(stem, stdpath.Base(ancPath)) {
			return true
		}
		at, bt := ppeelist.Fold(a.Title), ppeelist.Fold(b.Title)
		if at != "" && at == bt {
			return true
		}
		if b.Original != "" && at == ppeelist.Fold(b.Original) {
			return true
		}
		if a.Original != "" && ppeelist.Fold(a.Original) == bt {
			return true
		}
	}
	return false
}

// PpeelistLibraryDuplicates: GET /api/tgvio/library/duplicates — finds multiple copies
// of the same movie or TV season and misplaced items across the user's visible library (zero 115 requests).
func PpeelistLibraryDuplicates(c *gin.Context) {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	prof := activeProfileFrom(c)
	if prof != nil && (prof.Kids || prof.OnlyKidsCat) {
		common.SuccessResp(c, gin.H{"groups": []LibraryDupGroup{}, "misplaced": []MisplacedItem{}, "missing_episodes": []MissingEpisodeGap{}, "coverage": map[string][]int{}})
		return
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

	var raw []rawDupItem
	type visibleEntry struct {
		entry ppeelist.Poster
		real  string
		shown string
		dir   string
		key   string
	}
	foldersByReal := map[string]ppeelist.Poster{}
	var allVisible []visibleEntry

	for _, entry := range posters().Library() {
		if entry.None || entry.ID <= 0 || entry.Dir == "" || entry.Name == "" {
			continue
		}
		if adultStore().Covers(entry.Dir) || !posters().InLibrary(entry.Dir) || !mayOpen(entry.Dir) {
			continue
		}
		real := stdpath.Join(entry.Dir, entry.Name)
		if ppeelist.HasAuxPath(real) || isPrivateOrLockedRealPath(real) || !mayOpen(real) {
			continue
		}
		shown, ok := user.ShowPath(real)
		if !ok {
			continue
		}
		shownDir, okDir := user.ShowPath(entry.Dir)
		if !okDir {
			shownDir = stdpath.Dir(shown)
		}
		tKey := entry.Kind + "/" + strconv.Itoa(entry.ID)
		if !ppeelist.IsMediaFile(entry.Name) {
			foldersByReal[real] = entry
		}
		allVisible = append(allVisible, visibleEntry{entry: entry, real: real, shown: shown, dir: shownDir, key: tKey})

		isFile := ppeelist.IsVideo(entry.Name)
		var sz int64
		if hits := names().Search(entry.Name, 20, func(dir string) bool { return dir == entry.Dir }); len(hits) > 0 {
			for _, h := range hits {
				if h.Parent == entry.Dir && h.Name == entry.Name {
					sz = h.Size
					break
				}
			}
		}
		raw = append(raw, rawDupItem{
			Kind:   entry.Kind,
			ID:     entry.ID,
			Season: entry.Season,
			Title:  entry.Title,
			Year:   entry.Year,
			Poster: posterURL("w185", entry.Poster),
			Copy: LibraryDupCopy{
				Path: shown,
				Dir:  shownDir,
				Name: entry.Name,
				File: isFile,
				Size: sz,
				Tags: extractQualityTags(entry.Name),
				At:   entry.At,
			},
		})
	}
	groups := groupLibraryDuplicates(raw)
	if groups == nil {
		groups = []LibraryDupGroup{}
	}

	sort.Slice(allVisible, func(i, j int) bool {
		if len(allVisible[i].real) != len(allVisible[j].real) {
			return len(allVisible[i].real) < len(allVisible[j].real)
		}
		return allVisible[i].real < allVisible[j].real
	})

	var misplaced []MisplacedItem
	seenMisReal := map[string]bool{}
	seenMis := map[string]bool{}
	for _, item := range allVisible {
		anc := item.entry.Dir
		skipNested := false
		for probe := item.entry.Dir; probe != "" && probe != "/" && posters().InLibrary(probe); probe = stdpath.Dir(probe) {
			if seenMisReal[probe] {
				skipNested = true
				break
			}
			if next := stdpath.Dir(probe); next == probe {
				break
			}
		}
		if skipNested {
			continue
		}
		for anc != "" && anc != "/" && posters().InLibrary(anc) {
			if ancEntry, ok := foldersByReal[anc]; ok && ancEntry.ID > 0 && ppeelist.HasExplicitYearSuffix(anc) {
				ancKey := ancEntry.Kind + "/" + strconv.Itoa(ancEntry.ID)
				if ancKey != item.key && !seenMis[item.shown] {
					if isSameTitleVariant(item.entry, ancEntry, anc) {
						break
					}
					if ancEntry.Kind == "tv" {
						ancFold := ppeelist.Fold(ancEntry.Title)
						itemFold := ppeelist.Fold(item.entry.Title)
						if ancFold != "" && strings.HasPrefix(itemFold, ancFold) {
							break
						}
					}
					if ancShown, okAnc := user.ShowPath(anc); okAnc {
						seenMisReal[item.real] = true
						seenMis[item.shown] = true
						misplaced = append(misplaced, MisplacedItem{
							Path:        item.shown,
							Dir:         item.dir,
							Name:        item.entry.Name,
							File:        ppeelist.IsVideo(item.entry.Name),
							Title:       item.entry.Title,
							Year:        item.entry.Year,
							Kind:        item.entry.Kind,
							ParentPath:  ancShown,
							ParentTitle: ancEntry.Title,
							ParentYear:  ancEntry.Year,
						})
						break
					}
				}
			}
			next := stdpath.Dir(anc)
			if next == anc {
				break
			}
			anc = next
		}
	}
	sort.Slice(misplaced, func(i, j int) bool {
		if misplaced[i].ParentPath != misplaced[j].ParentPath {
			return misplaced[i].ParentPath < misplaced[j].ParentPath
		}
		return misplaced[i].Path < misplaced[j].Path
	})
	if misplaced == nil {
		misplaced = []MisplacedItem{}
	}

	audit := indexedAudit(foldersByReal, mayOpen, user.ShowPath)
	missingGaps, coverage, checked := audit.results(posters().CachedAirDates, time.Now())
	sort.Slice(missingGaps, func(i, j int) bool {
		if missingGaps[i].Title != missingGaps[j].Title {
			return missingGaps[i].Title < missingGaps[j].Title
		}
		if missingGaps[i].Season != missingGaps[j].Season {
			return missingGaps[i].Season < missingGaps[j].Season
		}
		return missingGaps[i].Dir < missingGaps[j].Dir
	})
	if missingGaps == nil {
		missingGaps = []MissingEpisodeGap{}
	}

	common.SuccessResp(c, gin.H{"groups": groups, "misplaced": misplaced, "missing_episodes": missingGaps, "coverage": coverage, "checked_tv": checked})
}

type relocateReq struct {
	Path  string `json:"path"`
	Title string `json:"title"`
	Year  int    `json:"year"`
}

// PpeelistLibraryRelocate: POST /api/tgvio/library/relocate moves a misplaced film/series
// subfolder out to the library root, or wraps a loose misplaced video file in "Title (Year)/".
func PpeelistLibraryRelocate(c *gin.Context) {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	if !user.CanMove() {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return
	}
	var req relocateReq
	if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.Path) == "" {
		common.ErrorStrResp(c, "path is required", 400)
		return
	}
	reqPath, err := user.JoinPath(req.Path)
	if err != nil || reqPath == "/" || isPrivateOrLockedRealPath(reqPath) || !posters().InLibrary(reqPath) {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return
	}
	libRoot := ""
	for _, root := range posters().Config().Paths {
		clean := stdpath.Clean(root)
		if utils.IsSubPath(clean, reqPath) && reqPath != clean && len(clean) > len(libRoot) {
			libRoot = clean
		}
	}
	if libRoot == "" || stdpath.Dir(reqPath) == libRoot {
		common.ErrorStrResp(c, "already at library root", 400)
		return
	}
	srcParent := stdpath.Dir(reqPath)
	for _, checkDir := range []string{srcParent, libRoot} {
		meta, merr := op.GetNearestMeta(checkDir)
		if merr != nil && !errors.Is(errors.Cause(merr), errs.MetaNotFound) {
			common.ErrorResp(c, merr, 500, true)
			return
		}
		if !webCanAccess(user, meta, checkDir, "") || !common.CanWrite(user, meta, checkDir) {
			common.ErrorResp(c, errs.PermissionDenied, 403)
			return
		}
	}

	ctx := context.WithoutCancel(c.Request.Context())
	obj, err := fs.Get(ctx, reqPath, &fs.GetArgs{NoLog: true})
	if err != nil {
		common.ErrorResp(c, err, 404)
		return
	}
	var targetReal string
	if obj.IsDir() {
		dstParent := libRoot
		// If this movie belongs to a TMDB collection whose folder already exists at libRoot, merge into it.
		p, _ := posters().Lookup(srcParent, []string{obj.GetName()})
		if mPoster := p[obj.GetName()]; mPoster != nil && !mPoster.None && mPoster.Kind == "movie" {
			if cid, cname := posters().FilmCollection(ctx, mPoster.ID); cid > 0 {
				colFolder := ppeelist.CollectionFolderName(cid, cname, []string{mPoster.Title})
				if colFolder != "" {
					colPath := stdpath.Join(libRoot, colFolder)
					if colObj, _ := fs.Get(ctx, colPath, &fs.GetArgs{NoLog: true}); colObj != nil && colObj.IsDir() {
						dstParent = colPath
					}
				}
			}
		}
		dst := stdpath.Join(dstParent, obj.GetName())
		if dst == reqPath {
			common.ErrorStrResp(c, "已在目标目录中", 400)
			return
		}
		if isPrivateOrLockedRealPath(dstParent) || isPrivateOrLockedRealPath(dst) || organizeWritable(ctx, reqPath, srcParent, dstParent, dst) != nil {
			common.ErrorResp(c, errs.PermissionDenied, 403)
			return
		}
		release, ok := acquireOrganize([]string{reqPath, srcParent, dstParent, dst}, "", false)
		if !ok {
			common.ErrorStrResp(c, "该目录正在整理，请稍后再试", 409)
			return
		}
		defer release()
		if exists, _ := fs.Get(ctx, dst, &fs.GetArgs{NoLog: true}); exists != nil {
			if !exists.IsDir() {
				common.ErrorStrResp(c, "目标目录已存在同名文件："+obj.GetName(), 409)
				return
			}
			if err := mergeDirIntoExisting(ctx, reqPath, dst); err != nil {
				common.ErrorResp(c, err, 500)
				return
			}
			targetReal = dst
		} else {
			if err := moveRetrying(ctx, reqPath, dstParent); err != nil {
				common.ErrorResp(c, err, 500)
				return
			}
			posters().Moved(srcParent, dstParent, obj.GetName())
			posters().RenamedDir(reqPath, dst)
			targetReal = dst
		}
	} else {
		box := ppeelist.SafeName(strings.TrimSpace(req.Title))
		if box == "" {
			box = ppeelist.SafeName(strings.TrimSuffix(obj.GetName(), stdpath.Ext(obj.GetName())))
		}
		if box == "" {
			common.ErrorStrResp(c, "cannot determine target folder name", 400)
			return
		}
		if req.Year > 0 && !strings.Contains(box, strconv.Itoa(req.Year)) {
			box = fmt.Sprintf("%s (%d)", box, req.Year)
		}
		dstDir := stdpath.Join(libRoot, box)
		dstFile := stdpath.Join(dstDir, obj.GetName())
		if isPrivateOrLockedRealPath(dstDir) || isPrivateOrLockedRealPath(dstFile) || organizeWritable(ctx, reqPath, srcParent, libRoot, dstDir, dstFile) != nil {
			common.ErrorResp(c, errs.PermissionDenied, 403)
			return
		}
		release, ok := acquireOrganize([]string{reqPath, srcParent, dstDir}, "", false)
		if !ok {
			common.ErrorStrResp(c, "该目录正在整理，请稍后再试", 409)
			return
		}
		defer release()
		if existing, _ := fs.Get(ctx, dstDir, &fs.GetArgs{NoLog: true}); existing == nil {
			if err := fs.MakeDir(ctx, dstDir); err != nil {
				common.ErrorResp(c, err, 500)
				return
			}
		} else if !existing.IsDir() {
			common.ErrorStrResp(c, "目标路径存在同名文件："+box, 409)
			return
		}
		if clash, _ := fs.Get(ctx, stdpath.Join(dstDir, obj.GetName()), &fs.GetArgs{NoLog: true}); clash != nil {
			common.ErrorStrResp(c, "目标文件夹内已存在同名文件："+obj.GetName(), 409)
			return
		}
		if err := moveRetrying(ctx, reqPath, dstDir); err != nil {
			common.ErrorResp(c, err, 500)
			return
		}
		posters().Moved(srcParent, dstDir, obj.GetName())
		posters().NameFolderAs(libRoot, box, obj.GetName())
		targetReal = dstDir
	}
	shownTarget, _ := user.ShowPath(targetReal)
	common.SuccessResp(c, gin.H{"target": shownTarget})
}
