package handles

import (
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
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/tgvio"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	"github.com/pkg/errors"
)

// WatchlistItem is a user-saved film/series to watch or grab later, synced across devices.
type WatchlistItem struct {
	Key         string  `json:"key"` // "<kind>:<id>"
	Kind        string  `json:"kind"`
	ID          int     `json:"id"`
	Title       string  `json:"title"`
	Original    string  `json:"original,omitempty"`
	Year        int     `json:"year,omitempty"`
	Poster      string  `json:"poster,omitempty"`
	Rating      float64 `json:"rating,omitempty"`
	Cat         string  `json:"cat,omitempty"`
	AddedAt     int64   `json:"added_at"`
	InLibrary   bool    `json:"in_library,omitempty"`
	LibraryPath string  `json:"library_path,omitempty"`
}

type watchlistStore struct {
	path  string
	mu    sync.Mutex
	users map[uint][]WatchlistItem
}

var (
	watchlistOnce sync.Once
	watchlistInst *watchlistStore
)

func watchlists() *watchlistStore {
	watchlistOnce.Do(func() {
		watchlistInst = newWatchlistStore(filepath.Join(flags.DataDir, "tgvio", "watchlist.json"))
	})
	return watchlistInst
}

func newWatchlistStore(path string) *watchlistStore {
	s := &watchlistStore{path: path, users: map[uint][]WatchlistItem{}}
	if raw, err := os.ReadFile(path); err == nil {
		_ = json.Unmarshal(raw, &s.users)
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
}

func (s *watchlistStore) list(uid uint) []WatchlistItem {
	s.mu.Lock()
	defer s.mu.Unlock()
	src := s.users[uid]
	out := make([]WatchlistItem, len(src))
	copy(out, src)
	return out
}

func (s *watchlistStore) add(uid uint, item WatchlistItem) []WatchlistItem {
	s.mu.Lock()
	defer s.mu.Unlock()
	if item.Key == "" {
		item.Key = fmt.Sprintf("%s:%d", item.Kind, item.ID)
	}
	if item.AddedAt == 0 {
		item.AddedAt = time.Now().Unix()
	}
	list := s.users[uid]
	found := false
	for i := range list {
		if list[i].Key == item.Key {
			item.AddedAt = list[i].AddedAt
			list[i] = item
			found = true
			break
		}
	}
	if !found {
		list = append([]WatchlistItem{item}, list...)
		if len(list) > 300 {
			list = list[:300]
		}
	}
	s.users[uid] = list
	s.saveLocked()
	out := make([]WatchlistItem, len(list))
	copy(out, list)
	return out
}

func (s *watchlistStore) remove(uid uint, key string) []WatchlistItem {
	s.mu.Lock()
	defer s.mu.Unlock()
	list := s.users[uid]
	next := make([]WatchlistItem, 0, len(list))
	for _, it := range list {
		if it.Key != key {
			next = append(next, it)
		}
	}
	s.users[uid] = next
	s.saveLocked()
	out := make([]WatchlistItem, len(next))
	copy(out, next)
	return out
}

func (s *watchlistStore) removeKeys(uid uint, drop map[string]bool) []WatchlistItem {
	s.mu.Lock()
	defer s.mu.Unlock()
	list := s.users[uid]
	next := make([]WatchlistItem, 0, len(list))
	for _, it := range list {
		if !drop[it.Key] {
			next = append(next, it)
		}
	}
	s.users[uid] = next
	s.saveLocked()
	out := make([]WatchlistItem, len(next))
	copy(out, next)
	return out
}

// annotateWatchlist checks each saved item against the user's visible media library.
func annotateWatchlist(user *model.User, items []WatchlistItem) []WatchlistItem {
	if len(items) == 0 {
		return []WatchlistItem{}
	}
	owned := map[string]string{} // "kind:id" -> shown path
	for _, entry := range posters().Library() {
		if entry.None || entry.ID <= 0 || adultStore().Covers(entry.Dir) || !posters().InLibrary(entry.Dir) {
			continue
		}
		key := entry.Kind + ":" + strconv.Itoa(entry.ID)
		if _, exists := owned[key]; exists {
			continue
		}
		real := stdpath.Join(entry.Dir, entry.Name)
		if shown, ok := user.ShowPath(real); ok {
			owned[key] = shown
		}
	}
	out := make([]WatchlistItem, len(items))
	for i, it := range items {
		if p, ok := owned[it.Key]; ok {
			it.InLibrary = true
			it.LibraryPath = p
		} else {
			it.InLibrary = false
			it.LibraryPath = ""
		}
		out[i] = it
	}
	return out
}

// TgvioWatchlistGet: GET /api/tgvio/watchlist
func TgvioWatchlistGet(c *gin.Context) {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	items := annotateWatchlist(user, watchlists().list(user.ID))
	common.SuccessResp(c, gin.H{"items": items})
}

// TgvioWatchlistMutate: POST /api/tgvio/watchlist {action: "add"|"remove"|"clear_owned", key?, item?}
func TgvioWatchlistMutate(c *gin.Context) {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	var req struct {
		Action string         `json:"action"`
		Key    string         `json:"key"`
		Item   *WatchlistItem `json:"item"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	var items []WatchlistItem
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
		items = watchlists().add(user.ID, it)
	case "remove":
		if strings.TrimSpace(req.Key) == "" {
			common.ErrorStrResp(c, "key is required", 400)
			return
		}
		items = watchlists().remove(user.ID, strings.TrimSpace(req.Key))
	case "clear_owned":
		cur := annotateWatchlist(user, watchlists().list(user.ID))
		drop := map[string]bool{}
		for _, it := range cur {
			if it.InLibrary {
				drop[it.Key] = true
			}
		}
		items = watchlists().removeKeys(user.ID, drop)
	default:
		common.ErrorStrResp(c, "invalid action", 400)
		return
	}
	common.SuccessResp(c, gin.H{"items": annotateWatchlist(user, items)})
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
	Title       string `json:"title"`
	Year        int    `json:"year,omitempty"`
	Kind        string `json:"kind"`
	ParentPath  string `json:"parent_path"`
	ParentTitle string `json:"parent_title"`
	ParentYear  int    `json:"parent_year,omitempty"`
}

// TgvioLibraryDuplicates: GET /api/tgvio/library/duplicates — finds multiple copies
// of the same movie or TV season and misplaced items across the user's visible library (zero 115 requests).
func TgvioLibraryDuplicates(c *gin.Context) {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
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
		entry tgvio.Poster
		real  string
		shown string
		dir   string
		key   string
	}
	foldersByReal := map[string]tgvio.Poster{}
	var allVisible []visibleEntry

	for _, entry := range posters().Library() {
		if entry.None || entry.ID <= 0 || entry.Dir == "" || entry.Name == "" {
			continue
		}
		if adultStore().Covers(entry.Dir) || !posters().InLibrary(entry.Dir) || !mayOpen(entry.Dir) {
			continue
		}
		real := stdpath.Join(entry.Dir, entry.Name)
		if extrasPath(real) {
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
		if !tgvio.IsMediaFile(entry.Name) {
			foldersByReal[real] = entry
		}
		allVisible = append(allVisible, visibleEntry{entry: entry, real: real, shown: shown, dir: shownDir, key: tKey})

		isFile := tgvio.IsVideo(entry.Name)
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

	var misplaced []MisplacedItem
	seenMis := map[string]bool{}
	for _, item := range allVisible {
		anc := item.entry.Dir
		for anc != "" && anc != "/" && posters().InLibrary(anc) {
			if ancEntry, ok := foldersByReal[anc]; ok && ancEntry.ID > 0 && hasExplicitYearSuffix(anc) {
				ancKey := ancEntry.Kind + "/" + strconv.Itoa(ancEntry.ID)
				if ancKey != item.key && !seenMis[item.shown] {
					if ancShown, okAnc := user.ShowPath(anc); okAnc {
						seenMis[item.shown] = true
						misplaced = append(misplaced, MisplacedItem{
							Path:        item.shown,
							Dir:         item.dir,
							Name:        item.entry.Name,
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
	common.SuccessResp(c, gin.H{"groups": groups, "misplaced": misplaced})
}
