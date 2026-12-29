package handles

import (
	"archive/zip"
	"context"
	"crypto/hmac"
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

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	"github.com/pkg/errors"
)

// ------------------------------------------------------------------ shared library snapshot

type accessibleLibraryEntry struct {
	item     libraryItem
	realPath string
}

func accessibleLibraryMap(c *gin.Context) map[string]accessibleLibraryEntry {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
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

	type pick struct {
		entry    ppeelist.Poster
		shown    string
		realPath string
		file     bool
		seasons  map[int]bool
		first    int64
		places   []string
	}
	picks := map[string]*pick{}
	better := func(cur *pick, file bool, entry ppeelist.Poster, shown string) bool {
		if cur.file != file {
			return !file
		}
		if (cur.entry.Season == 0) != (entry.Season == 0) {
			return entry.Season == 0
		}
		return strings.Count(shown, "/") < strings.Count(cur.shown, "/")
	}

	for _, entry := range posters().Library() {
		if adultStore().Covers(entry.Dir) || shortsStore().Covers(entry.Dir) {
			continue
		}
		if onlyKidsCat && entry.Cat != "anime" && entry.Cat != "documentary" {
			continue
		}
		if !posters().InLibrary(entry.Dir) {
			continue
		}
		realPath := stdpath.Join(entry.Dir, entry.Name)
		if isPrivateOrLockedRealPath(realPath) {
			continue
		}
		if !mayOpen(entry.Dir) {
			continue
		}
		shown, ok := user.ShowPath(realPath)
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
		key := entry.Kind + "/" + strconv.Itoa(entry.ID)
		cur := picks[key]
		if cur == nil {
			cur = &pick{entry: entry, shown: shown, realPath: realPath, file: file, seasons: map[int]bool{}, first: entry.At}
			picks[key] = cur
		} else if better(cur, file, entry, shown) {
			cur.entry, cur.shown, cur.realPath, cur.file = entry, shown, realPath, file
		}
		if entry.Season > 0 {
			cur.seasons[entry.Season] = true
		}
		if len(cur.places) < 40 {
			cur.places = append(cur.places, shown)
		}
		if entry.At < cur.first {
			cur.first = entry.At
		}
	}

	out := make(map[string]accessibleLibraryEntry, len(picks))
	for key, p := range picks {
		e := p.entry
		if e.Season > 0 {
			if base := strings.TrimSpace(strings.SplitN(e.Title, " 第", 2)[0]); base != "" {
				e.Title = base
			}
			e.Season = 0
		}
		out[key] = accessibleLibraryEntry{
			item: libraryItem{
				posterOut: toPosterOut(&e),
				Path:      p.shown,
				File:      p.file,
				Seasons:   len(p.seasons),
				At:        p.first,
				Places:    p.places,
			},
			realPath: p.realPath,
		}
	}
	return out
}

// ------------------------------------------------------------------ meta & person (Feature 2)

// PpeelistLibraryMeta: GET /api/tgvio/library/meta?kind=movie|tv&id=
func PpeelistLibraryMeta(c *gin.Context) {
	kind := strings.TrimSpace(c.Query("kind"))
	id, err := strconv.Atoi(strings.TrimSpace(c.Query("id")))
	if (kind != "movie" && kind != "tv") || id <= 0 {
		common.ErrorStrResp(c, "kind and id are required", 400)
		return
	}
	if !posters().Enabled() {
		common.ErrorStrResp(c, "TMDB is not configured", 400)
		return
	}
	meta, err := posters().TitleMeta(c.Request.Context(), kind, id)
	if err != nil || meta == nil {
		common.ErrorResp(c, err, 502)
		return
	}
	// Copy before rewriting Avatar URLs so the cached memo stays canonical.
	resp := *meta
	resp.Directors = make([]ppeelist.PersonCredit, len(meta.Directors))
	for i, d := range meta.Directors {
		d.Avatar = posterURL("w185", d.Avatar)
		resp.Directors[i] = d
	}
	resp.Cast = make([]ppeelist.PersonCredit, len(meta.Cast))
	for i, ca := range meta.Cast {
		ca.Avatar = posterURL("w185", ca.Avatar)
		resp.Cast[i] = ca
	}
	resp.Studios = make([]ppeelist.StudioCredit, len(meta.Studios))
	for i, st := range meta.Studios {
		st.Logo = posterURL("w185", st.Logo)
		resp.Studios[i] = st
	}
	common.SuccessResp(c, resp)
}

// PpeelistLibraryStudio: GET /api/tgvio/library/studio?kind=company|network&id=&name=
func PpeelistLibraryStudio(c *gin.Context) {
	kind := strings.TrimSpace(c.Query("kind"))
	id, err := strconv.Atoi(strings.TrimSpace(c.Query("id")))
	if (kind != "company" && kind != "network") || id <= 0 {
		common.ErrorStrResp(c, "kind and id are required", 400)
		return
	}
	if !posters().Enabled() {
		common.ErrorStrResp(c, "TMDB is not configured", 400)
		return
	}
	profile, err := posters().Studio(c.Request.Context(), kind, id)
	if err != nil || profile == nil {
		common.ErrorResp(c, err, 502)
		return
	}
	ownedMap := accessibleLibraryMap(c)
	inLib := make([]libraryItem, 0)
	missing := make([]ppeelist.PersonWork, 0, 12)
	seenOwned := map[string]bool{}
	for _, w := range profile.Works {
		key := w.Kind + "/" + strconv.Itoa(w.ID)
		if own, ok := ownedMap[key]; ok {
			if !seenOwned[key] {
				seenOwned[key] = true
				inLib = append(inLib, own.item)
			}
			continue
		}
		if len(missing) < 12 && w.Poster != "" {
			cp := w
			cp.Poster = posterURL("w342", cp.Poster)
			missing = append(missing, cp)
		}
	}

	// Include any other library items tagged with this canonical studio label
	// (covers titles beyond page 1 of TMDB discover).
	wantNames := map[string]bool{}
	if n := strings.TrimSpace(profile.Name); n != "" {
		wantNames[strings.ToLower(n)] = true
	}
	if qn := strings.TrimSpace(c.Query("name")); qn != "" {
		wantNames[strings.ToLower(qn)] = true
	}
	var extraLib []libraryItem
	for key, own := range ownedMap {
		if seenOwned[key] {
			continue
		}
		matched := false
		for _, st := range own.item.Studios {
			if wantNames[strings.ToLower(strings.TrimSpace(st))] {
				matched = true
				break
			}
		}
		if matched {
			seenOwned[key] = true
			extraLib = append(extraLib, own.item)
		}
	}
	sort.Slice(extraLib, func(i, j int) bool {
		if extraLib[i].Rating != extraLib[j].Rating {
			return extraLib[i].Rating > extraLib[j].Rating
		}
		return extraLib[i].Year > extraLib[j].Year
	})
	inLib = append(inLib, extraLib...)

	common.SuccessResp(c, gin.H{
		"kind":           profile.Kind,
		"id":             profile.ID,
		"name":           profile.Name,
		"original_name":  profile.OriginalName,
		"logo":           posterURL("w185", profile.Logo),
		"origin_country": profile.OriginCountry,
		"headquarters":   profile.Headquarters,
		"in_library":     inLib,
		"missing":        missing,
	})
}

// PpeelistLibraryPerson: GET /api/tgvio/library/person?id=
func PpeelistLibraryPerson(c *gin.Context) {
	id, err := strconv.Atoi(strings.TrimSpace(c.Query("id")))
	if id <= 0 {
		common.ErrorStrResp(c, "id is required", 400)
		return
	}
	if !posters().Enabled() {
		common.ErrorStrResp(c, "TMDB is not configured", 400)
		return
	}
	profile, err := posters().Person(c.Request.Context(), id)
	if err != nil || profile == nil {
		common.ErrorResp(c, err, 502)
		return
	}
	ownedMap := accessibleLibraryMap(c)
	inLib := make([]libraryItem, 0)
	missing := make([]ppeelist.PersonWork, 0, 12)
	seenOwned := map[string]bool{}
	for _, w := range profile.Works {
		key := w.Kind + "/" + strconv.Itoa(w.ID)
		if own, ok := ownedMap[key]; ok {
			if !seenOwned[key] {
				seenOwned[key] = true
				inLib = append(inLib, own.item)
			}
			continue
		}
		if len(missing) < 12 && w.Poster != "" {
			cp := w
			cp.Poster = posterURL("w342", cp.Poster)
			missing = append(missing, cp)
		}
	}
	common.SuccessResp(c, gin.H{
		"id":         profile.ID,
		"name":       profile.Name,
		"avatar":     posterURL("w185", profile.Avatar),
		"known_for":  profile.KnownFor,
		"bio":        profile.Bio,
		"in_library": inLib,
		"missing":    missing,
	})
}

// ------------------------------------------------------------------ custom lists & sharing (Feature 5)

type LibraryList struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	Items     []string `json:"items"` // "<kind>/<tmdb_id>"
	ShareID   string   `json:"share_id,omitempty"`
	CreatedAt int64    `json:"created_at"`
	UpdatedAt int64    `json:"updated_at"`
}

type libraryListStore struct {
	path     string
	mu       sync.Mutex
	buckets  map[string][]LibraryList
}

var (
	libListOnce sync.Once
	libListInst *libraryListStore
)

func libraryLists() *libraryListStore {
	libListOnce.Do(func() {
		libListInst = newLibraryListStore(ppeelist.DataDir(flags.DataDir, "library_lists.json"))
	})
	return libListInst
}

func newLibraryListStore(path string) *libraryListStore {
	s := &libraryListStore{path: path, buckets: map[string][]LibraryList{}}
	if raw, err := os.ReadFile(path); err == nil {
		_ = json.Unmarshal(raw, &s.buckets)
	}
	// Older snapshots may contain null. All responses, including mutations,
	// expose an array so an empty list can be rendered after a reload.
	if s.buckets == nil {
		s.buckets = make(map[string][]LibraryList)
	}
	for _, lists := range s.buckets {
		for i := range lists {
			if lists[i].Items == nil {
				lists[i].Items = []string{}
			}
		}
	}
	return s
}

func (s *libraryListStore) bucketKey(uid uint, profileID string) string {
	if profileID == "" {
		return strconv.FormatUint(uint64(uid), 10)
	}
	return strconv.FormatUint(uint64(uid), 10) + ":" + profileID
}

func (s *libraryListStore) saveLocked() {
	_ = os.MkdirAll(filepath.Dir(s.path), 0o755)
	if raw, err := json.Marshal(s.buckets); err == nil {
		tmp := s.path + ".tmp"
		if os.WriteFile(tmp, raw, 0o600) == nil {
			_ = os.Rename(tmp, s.path)
		}
	}
}

func (s *libraryListStore) list(uid uint, profileID string) []LibraryList {
	s.mu.Lock()
	defer s.mu.Unlock()
	src := s.buckets[s.bucketKey(uid, profileID)]
	out := make([]LibraryList, len(src))
	for i, l := range src {
		l.Items = append([]string{}, l.Items...)
		out[i] = l
	}
	return out
}

func randomHexBytes(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func dedupStrings(in []string) []string {
	seen := make(map[string]bool, len(in))
	out := make([]string, 0, len(in))
	for _, s := range in {
		s = strings.TrimSpace(s)
		if s == "" || seen[s] {
			continue
		}
		seen[s] = true
		out = append(out, s)
	}
	return out
}

// PpeelistLibraryListsGet: GET /api/tgvio/library/lists
func PpeelistLibraryListsGet(c *gin.Context) {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	profID := ""
	if p := activeProfileFrom(c); p != nil {
		profID = p.ID
	}
	common.SuccessResp(c, gin.H{"lists": libraryLists().list(user.ID, profID)})
}

// PpeelistLibraryListsMutate: POST /api/tgvio/library/lists
func PpeelistLibraryListsMutate(c *gin.Context) {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	profID := ""
	if p := activeProfileFrom(c); p != nil {
		profID = p.ID
	}
	var req struct {
		Action string   `json:"action"` // "create" | "rename" | "delete" | "toggle_item" | "set_items"
		ID     string   `json:"id"`
		Name   string   `json:"name"`
		Item   string   `json:"item"`
		Items  []string `json:"items"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorStrResp(c, "invalid request", 400)
		return
	}
	store := libraryLists()
	bkey := store.bucketKey(user.ID, profID)
	now := time.Now().Unix()

	store.mu.Lock()
	defer store.mu.Unlock()
	lists := store.buckets[bkey]
	findIdx := func(id string) int {
		for i := range lists {
			if lists[i].ID == id {
				return i
			}
		}
		return -1
	}

	switch req.Action {
	case "create":
		name := strings.TrimSpace(req.Name)
		if name == "" {
			common.ErrorStrResp(c, "name is required", 400)
			return
		}
		if len([]rune(name)) > 40 {
			name = string([]rune(name)[:40])
		}
		if len(lists) >= 40 {
			common.ErrorStrResp(c, "too many lists", 400)
			return
		}
		item := LibraryList{
			ID:        randomHexBytes(6),
			Name:      name,
			Items:     dedupStrings(req.Items),
			CreatedAt: now,
			UpdatedAt: now,
		}
		if req.Item != "" {
			item.Items = dedupStrings(append(item.Items, req.Item))
		}
		lists = append([]LibraryList{item}, lists...)
		store.buckets[bkey] = lists
		store.saveLocked()
		common.SuccessResp(c, gin.H{"list": item, "lists": lists})
	case "rename":
		idx := findIdx(req.ID)
		name := strings.TrimSpace(req.Name)
		if idx < 0 || name == "" {
			common.ErrorStrResp(c, "list not found or empty name", 400)
			return
		}
		if len([]rune(name)) > 40 {
			name = string([]rune(name)[:40])
		}
		lists[idx].Name = name
		lists[idx].UpdatedAt = now
		store.buckets[bkey] = lists
		store.saveLocked()
		common.SuccessResp(c, gin.H{"list": lists[idx], "lists": lists})
	case "delete":
		idx := findIdx(req.ID)
		if idx < 0 {
			common.ErrorStrResp(c, "list not found", 404)
			return
		}
		lists = append(lists[:idx], lists[idx+1:]...)
		store.buckets[bkey] = lists
		store.saveLocked()
		common.SuccessResp(c, gin.H{"lists": lists})
	case "toggle_item":
		idx := findIdx(req.ID)
		itemKey := strings.TrimSpace(req.Item)
		if idx < 0 || itemKey == "" {
			common.ErrorStrResp(c, "list or item missing", 400)
			return
		}
		cur := lists[idx].Items
		found := false
		next := make([]string, 0, len(cur))
		for _, k := range cur {
			if k == itemKey {
				found = true
				continue
			}
			next = append(next, k)
		}
		if !found {
			next = append(next, itemKey)
		}
		lists[idx].Items = next
		lists[idx].UpdatedAt = now
		store.buckets[bkey] = lists
		store.saveLocked()
		common.SuccessResp(c, gin.H{"added": !found, "list": lists[idx], "lists": lists})
	case "set_items":
		idx := findIdx(req.ID)
		if idx < 0 {
			common.ErrorStrResp(c, "list not found", 404)
			return
		}
		lists[idx].Items = dedupStrings(req.Items)
		lists[idx].UpdatedAt = now
		store.buckets[bkey] = lists
		store.saveLocked()
		common.SuccessResp(c, gin.H{"list": lists[idx], "lists": lists})
	default:
		common.ErrorStrResp(c, "unknown action", 400)
	}
}

// PpeelistLibraryListShare: POST /api/tgvio/library/lists/share
func PpeelistLibraryListShare(c *gin.Context) {
	if isSubProfileRequest(c) {
		common.ErrorStrResp(c, "sub-profiles cannot create shares", 403)
		return
	}
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	if !user.CanShare() {
		common.ErrorStrResp(c, "permission denied", 403)
		return
	}
	var req struct {
		ID          string `json:"id"`
		Days        int    `json:"days"`
		Pwd         string `json:"pwd"`
		MaxAccessed int    `json:"max_accessed"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.ID) == "" {
		common.ErrorStrResp(c, "list id is required", 400)
		return
	}

	store := libraryLists()
	bkey := store.bucketKey(user.ID, "")
	store.mu.Lock()
	var target *LibraryList
	for i := range store.buckets[bkey] {
		if store.buckets[bkey][i].ID == req.ID {
			cp := store.buckets[bkey][i]
			target = &cp
			break
		}
	}
	store.mu.Unlock()
	if target == nil {
		common.ErrorStrResp(c, "list not found", 404)
		return
	}

	ownedMap := accessibleLibraryMap(c)
	files := make([]string, 0, len(target.Items))
	seenBase := map[string]bool{}
	seenReal := map[string]bool{}
	for _, itemKey := range target.Items {
		entry, ok := ownedMap[itemKey]
		if !ok || entry.realPath == "" || seenReal[entry.realPath] {
			continue
		}
		if !user.IsAdmin() && !user.Sees(entry.realPath) {
			continue
		}
		base := stdpath.Base(entry.realPath)
		if seenBase[base] {
			continue
		}
		seenBase[base] = true
		seenReal[entry.realPath] = true
		files = append(files, entry.realPath)
	}
	if len(files) == 0 {
		common.ErrorStrResp(c, "list has no shareable titles", 400)
		return
	}

	var expires *time.Time
	if req.Days > 0 {
		t := time.Now().Add(time.Duration(req.Days) * 24 * time.Hour)
		expires = &t
	}
	s := &model.Sharing{
		SharingDB: &model.SharingDB{
			Expires:     expires,
			Pwd:         strings.TrimSpace(req.Pwd),
			MaxAccessed: req.MaxAccessed,
			Remark:      target.Name,
		},
		Files:   files,
		Creator: user,
	}
	id, err := op.CreateSharing(s)
	if err != nil {
		common.ErrorResp(c, err, 500)
		return
	}
	store.mu.Lock()
	for i := range store.buckets[bkey] {
		if store.buckets[bkey][i].ID == req.ID {
			store.buckets[bkey][i].ShareID = id
			store.saveLocked()
			break
		}
	}
	store.mu.Unlock()
	common.SuccessResp(c, gin.H{
		"id":      id,
		"pwd":     s.Pwd,
		"files":   files,
		"expires": expires,
		"remark":  s.Remark,
	})
}

// ------------------------------------------------------------------ external player & zero-115 STRM/NFO (Feature 4)

type libraryStrmState struct {
	Secret       string `json:"secret"`
	Token        string `json:"token"`
	LastExported int    `json:"last_exported,omitempty"`
	LastDir      string `json:"last_dir,omitempty"`
	LastAt       int64  `json:"last_at,omitempty"`
}

type libraryStrmStore struct {
	path  string
	mu    sync.Mutex
	state libraryStrmState
}

var (
	libStrmOnce sync.Once
	libStrmInst *libraryStrmStore
)

func libraryStrm() *libraryStrmStore {
	libStrmOnce.Do(func() {
		libStrmInst = newLibraryStrmStore(ppeelist.DataDir(flags.DataDir, "library_strm.json"))
	})
	return libStrmInst
}

func newLibraryStrmStore(path string) *libraryStrmStore {
	s := &libraryStrmStore{path: path}
	if raw, err := os.ReadFile(path); err == nil {
		_ = json.Unmarshal(raw, &s.state)
	}
	changed := false
	if len(s.state.Secret) < 32 {
		s.state.Secret = randomHexBytes(32)
		changed = true
	}
	if len(s.state.Token) < 32 {
		s.state.Token = randomHexBytes(24)
		changed = true
	}
	if changed {
		s.mu.Lock()
		s.saveLocked()
		s.mu.Unlock()
	}
	return s
}

func (s *libraryStrmStore) saveLocked() {
	_ = os.MkdirAll(filepath.Dir(s.path), 0o700)
	if raw, err := json.Marshal(s.state); err == nil {
		tmp := s.path + ".tmp"
		if os.WriteFile(tmp, raw, 0o600) == nil {
			_ = os.Rename(tmp, s.path)
		}
	}
}

func (s *libraryStrmStore) secrets() (secret, token string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.state.Secret, s.state.Token
}

func (s *libraryStrmStore) rotate() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state.Secret = randomHexBytes(32)
	s.state.Token = randomHexBytes(24)
	s.saveLocked()
}

func (s *libraryStrmStore) signPath(realPath string, exp int64) string {
	sec, _ := s.secrets()
	mac := hmac.New(sha256.New, []byte(sec))
	_, _ = mac.Write([]byte(realPath + "|" + strconv.FormatInt(exp, 10)))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func (s *libraryStrmStore) verifySig(realPath, expStr, sig string) bool {
	exp, err := strconv.ParseInt(expStr, 10, 64)
	if err != nil || exp < time.Now().Unix() || sig == "" {
		return false
	}
	expected := s.signPath(realPath, exp)
	return subtle.ConstantTimeCompare([]byte(sig), []byte(expected)) == 1
}

func (s *libraryStrmStore) verifyToken(tok string) bool {
	if strings.TrimSpace(tok) == "" {
		return false
	}
	_, expected := s.secrets()
	return subtle.ConstantTimeCompare([]byte(tok), []byte(expected)) == 1
}

func isLibrarySubExt(name string) bool {
	switch strings.ToLower(stdpath.Ext(name)) {
	case ".srt", ".ass", ".ssa", ".vtt":
		return true
	}
	return false
}

var subtitleRevisionRe = regexp.MustCompile(`(?i)\.assrt-r(\d{19})-(\d+)$`)

func subtitleLangFormatRank(tag, ext string) int {
	low := strings.ToLower(tag)
	lang := 0
	switch {
	case strings.Contains(low, "双语") || strings.Contains(low, "中英") || strings.Contains(low, "简英") ||
		strings.Contains(low, "chs&eng") || strings.Contains(low, "chs.eng") || strings.Contains(low, "chs_eng") ||
		strings.Contains(low, "sc&en") || strings.Contains(low, "zh&en") || strings.Contains(low, "bilingual"):
		lang = 5
	case strings.Contains(low, ".chs") || strings.Contains(low, "chs") || strings.Contains(low, ".sc") ||
		strings.Contains(low, ".gb") || strings.Contains(low, ".zh") || strings.Contains(low, ".chi") ||
		strings.Contains(low, ".zho") || strings.Contains(low, "简") || strings.Contains(low, "中字"):
		lang = 4
	case strings.Contains(low, ".cht") || strings.Contains(low, "cht") || strings.Contains(low, ".tc") ||
		strings.Contains(low, "big5") || strings.Contains(low, "繁"):
		lang = 3
	case strings.Contains(low, ".eng") || strings.Contains(low, ".en") || strings.Contains(low, "english"):
		lang = 2
	}
	bonus := 0
	if ext == ".ass" || ext == ".ssa" {
		bonus = 1
	}
	return lang*2 + bonus
}

func pickSubtitleEntry(entries []ppeelist.NameEntry) string {
	type cand struct {
		name string
		rev  string
		rank int
		low  string
	}
	var best *cand
	for _, entry := range entries {
		if entry.Dir || !isLibrarySubExt(entry.Name) {
			continue
		}
		ext := strings.ToLower(stdpath.Ext(entry.Name))
		stem := strings.TrimSuffix(entry.Name, stdpath.Ext(entry.Name))
		rev := ""
		tag := stem
		if m := subtitleRevisionRe.FindStringSubmatch(stem); m != nil {
			wantSize, err := strconv.ParseInt(m[2], 10, 64)
			if err != nil || (entry.Size > 0 && entry.Size != wantSize) {
				continue
			}
			rev = m[1]
			tag = strings.TrimSuffix(stem, m[0])
		}
		c := cand{
			name: entry.Name,
			rev:  rev,
			rank: subtitleLangFormatRank(tag, ext),
			low:  strings.ToLower(entry.Name),
		}
		if best == nil ||
			c.rev > best.rev ||
			(c.rev == best.rev && (c.rank > best.rank || (c.rank == best.rank && c.low < best.low))) {
			cp := c
			best = &cp
		}
	}
	if best == nil {
		return ""
	}
	return best.name
}

// Prefer a sidecar belonging to this release. An unrelated subtitle from a
// different episode must never be signed just because it is in the same folder.
func libraryVideoSubtitle(video string, entries []ppeelist.NameEntry) string {
	prefix := strings.ToLower(strings.TrimSuffix(video, stdpath.Ext(video))) + "."
	var own, other []ppeelist.NameEntry
	single := true
	for _, entry := range entries {
		if entry.Dir {
			continue
		}
		if ppeelist.IsVideo(entry.Name) && !strings.EqualFold(entry.Name, video) {
			single = false
		}
		if !isLibrarySubExt(entry.Name) {
			continue
		}
		if strings.HasPrefix(strings.ToLower(entry.Name), prefix) {
			own = append(own, entry)
		} else {
			other = append(other, entry)
		}
	}
	if len(own) > 0 {
		return pickSubtitleEntry(own)
	}
	if single {
		return pickSubtitleEntry(other)
	}
	return ""
}

func resolveLibraryVideoAndSub(ctx context.Context, realPath string, allowDriveList bool) (videoPath string, subPath string, err error) {
	dirEntries := ppeelist.Names(flags.DataDir).Entries(realPath)
	if ppeelist.IsMediaFile(realPath) && len(dirEntries) == 0 {
		dir := stdpath.Dir(realPath)
		entries := ppeelist.Names(flags.DataDir).Entries(dir)
		if len(entries) == 0 && allowDriveList {
			if objs, lErr := fs.List(ctx, dir, &fs.ListArgs{NoLog: true}); lErr == nil {
				for _, o := range objs {
					entries = append(entries, ppeelist.NameEntry{Name: o.GetName(), Dir: o.IsDir(), Size: o.GetSize()})
				}
			}
		}
		if sn := libraryVideoSubtitle(stdpath.Base(realPath), entries); sn != "" {
			subPath = stdpath.Join(dir, sn)
		}
		return realPath, subPath, nil
	}

	entries := dirEntries
	if len(entries) == 0 && allowDriveList {
		objs, lErr := fs.List(ctx, realPath, &fs.ListArgs{NoLog: true})
		if lErr != nil {
			return "", "", lErr
		}
		for _, o := range objs {
			entries = append(entries, ppeelist.NameEntry{Name: o.GetName(), Dir: o.IsDir(), Size: o.GetSize()})
		}
	}
	var bestVideo string
	var bestSize int64 = -1
	for _, e := range entries {
		if !e.Dir && ppeelist.IsVideo(e.Name) && e.Size >= bestSize {
			bestSize = e.Size
			bestVideo = e.Name
		}
	}
	if bestVideo == "" && !allowDriveList {
		return realPath, "", nil
	}
	if bestVideo == "" && allowDriveList {
		return "", "", fmt.Errorf("no playable video in folder")
	}
	if sn := libraryVideoSubtitle(bestVideo, entries); sn != "" {
		subPath = stdpath.Join(realPath, sn)
	}
	return stdpath.Join(realPath, bestVideo), subPath, nil
}

func checkKidsCategoryAllowedForPath(c *gin.Context, realPath string) bool {
	prof := activeProfileFrom(c)
	if prof == nil || !prof.OnlyKidsCat {
		return true
	}
	cleanTarget := stdpath.Clean(realPath)
	for _, entry := range posters().Library() {
		full := stdpath.Clean(stdpath.Join(entry.Dir, entry.Name))
		if cleanTarget == full || strings.HasPrefix(cleanTarget, full+"/") {
			return entry.Cat == "anime" || entry.Cat == "documentary"
		}
	}
	return false
}

// PpeelistLibraryExternal: POST /api/tgvio/library/external {path, password}
func PpeelistLibraryExternal(c *gin.Context) {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	var req struct {
		Path     string `json:"path"`
		Password string `json:"password"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.Path) == "" {
		common.ErrorStrResp(c, "path is required", 400)
		return
	}
	realPath, err := user.JoinPath(req.Path)
	if err != nil {
		common.ErrorResp(c, err, 403)
		return
	}
	if adultStore().Covers(realPath) || shortsStore().Covers(realPath) {
		common.ErrorStrResp(c, "forbidden", 403)
		return
	}
	if !checkKidsCategoryAllowedForPath(c, realPath) {
		common.ErrorStrResp(c, "forbidden for current profile", 403)
		return
	}
	meta, err := op.GetNearestMeta(realPath)
	if err != nil && !errors.Is(errors.Cause(err), errs.MetaNotFound) {
		common.ErrorResp(c, err, 500, true)
		return
	}
	if !webCanAccess(user, meta, realPath, req.Password) {
		common.ErrorStrResp(c, "password is incorrect or you have no permission", 403)
		return
	}

	videoPath, subPath, err := resolveLibraryVideoAndSub(c.Request.Context(), realPath, true)
	if err != nil || videoPath == "" {
		common.ErrorStrResp(c, "no playable video found", 404)
		return
	}
	exp := time.Now().Add(24 * time.Hour).Unix()
	strm := libraryStrm()
	sig := strm.signPath(videoPath, exp)
	base := requestExternalBase(c)
	streamURL := fmt.Sprintf("%s/api/tgvio/library/strm/play?p=%s&exp=%d&sig=%s", base, url.QueryEscape(videoPath), exp, url.QueryEscape(sig))
	hlsURL := streamURL + "&mode=hls"
	subURL := ""
	if subPath != "" {
		subSig := strm.signPath(subPath, exp)
		subURL = fmt.Sprintf("%s/api/tgvio/library/strm/sub?p=%s&exp=%d&sig=%s", base, url.QueryEscape(subPath), exp, url.QueryEscape(subSig))
	}

	mpvB64 := base64.RawURLEncoding.EncodeToString([]byte(streamURL))
	mpvLink := "mpv://play/" + mpvB64
	if subURL != "" {
		mpvLink += "?subfile=" + base64.RawURLEncoding.EncodeToString([]byte(subURL))
	}
	common.SuccessResp(c, gin.H{
		"stream_url":    streamURL,
		"hls_url":       hlsURL,
		"sub_url":       subURL,
		"iina_url":      "iina://weblink?url=" + url.QueryEscape(streamURL),
		"infuse_url":    "infuse://x-callback-url/play?url=" + url.QueryEscape(streamURL),
		"vidhub_url":    "open-vidhub://x-callback-url/open?url=" + url.QueryEscape(streamURL),
		"senplayer_url": "senplayer://x-callback-url/play?url=" + url.QueryEscape(streamURL),
		"potplayer_url": "potplayer://" + streamURL,
		"vlc_url":       "vlc://" + streamURL,
		"mpv_url":       mpvLink,
	})
}

func authorizeLibraryRelay(c *gin.Context, realPath string) bool {
	if realPath == "" || adultStore().Covers(realPath) || shortsStore().Covers(realPath) {
		return false
	}
	strm := libraryStrm()
	if sig := c.Query("sig"); sig != "" {
		return strm.verifySig(realPath, c.Query("exp"), sig)
	}
	if tok := c.Query("token"); tok != "" && !isSubProfileRequest(c) && strm.verifyToken(tok) {
		return posters().InLibrary(stdpath.Dir(realPath)) && !isPrivateOrLockedRealPath(realPath)
	}
	return false
}

// PpeelistLibraryStrmPlay: GET/HEAD /api/tgvio/library/strm/play
func PpeelistLibraryStrmPlay(c *gin.Context) {
	rawP := strings.TrimSpace(c.Query("p"))
	if !strings.HasPrefix(rawP, "/") {
		c.Status(http.StatusNotFound)
		return
	}
	realPath := stdpath.Clean(rawP)
	if !authorizeLibraryRelay(c, realPath) {
		c.Status(http.StatusNotFound)
		return
	}
	ctx := c.Request.Context()
	videoPath, _, err := resolveLibraryVideoAndSub(ctx, realPath, true)
	if err != nil || videoPath == "" {
		c.Status(http.StatusNotFound)
		return
	}
	storage, actual, err := op.GetStorageAndActualPath(videoPath)
	if err != nil {
		c.Status(http.StatusNotFound)
		return
	}

	mode := strings.ToLower(strings.TrimSpace(c.Query("mode")))
	if mode != "hls" {
		link, obj, lErr := fs.Link(ctx, videoPath, model.LinkArgs{IP: c.ClientIP(), Header: c.Request.Header})
		if lErr == nil && link != nil && link.URL != "" {
			var size int64
			if obj != nil {
				size = obj.GetSize()
			}
			observeAdminRelayForExternal(c, videoPath, size, "STRM")
			c.Header("Cache-Control", "no-store")
			c.Redirect(http.StatusFound, link.URL)
			return
		}
	}

	if cloud, ok := storage.(ppeelist.CloudVideo); ok {
		if obj, gErr := op.Get(ctx, storage, actual); gErr == nil && obj != nil {
			if qualities, qErr := cloud.CloudQualities(ctx, obj); qErr == nil && len(qualities) > 0 {
				best := qualities[0]
				for _, q := range qualities {
					if q.Height > best.Height {
						best = q
					}
				}
				ticket := issueTicket(videoPath)
				videoTickets.Lock()
				if t := videoTickets.m[ticket]; t != nil {
					t.storage = storage
					t.obj = obj
					t.qualities = qualities
				}
				videoTickets.Unlock()
				c.Header("Cache-Control", "no-store")
				c.Redirect(http.StatusFound, requestExternalBase(c)+"/ppeelist/hls/"+ticket+"/"+url.PathEscape(best.ID)+"/index.m3u8")
				return
			}
		}
	}
	c.Status(http.StatusBadGateway)
}

// PpeelistLibraryStrmSub: GET/HEAD /api/tgvio/library/strm/sub
func PpeelistLibraryStrmSub(c *gin.Context) {
	rawP := strings.TrimSpace(c.Query("p"))
	if !strings.HasPrefix(rawP, "/") {
		c.Status(http.StatusNotFound)
		return
	}
	realPath := stdpath.Clean(rawP)
	if !authorizeLibraryRelay(c, realPath) || !isLibrarySubExt(realPath) {
		c.Status(http.StatusNotFound)
		return
	}
	ctx := c.Request.Context()
	link, _, err := fs.Link(ctx, realPath, model.LinkArgs{IP: c.ClientIP(), Header: c.Request.Header})
	if err != nil || link == nil || link.URL == "" {
		c.Status(http.StatusBadGateway)
		return
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, link.URL, nil)
	if err != nil {
		c.Status(http.StatusBadGateway)
		return
	}
	for k, vs := range link.Header {
		for _, v := range vs {
			req.Header.Add(k, v)
		}
	}
	resp, err := (&http.Client{Timeout: 15 * time.Second}).Do(req)
	if err != nil {
		c.Status(http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		c.Status(http.StatusBadGateway)
		return
	}
	c.Header("Content-Type", "text/plain; charset=utf-8")
	c.Header("Cache-Control", "no-store")
	observeAdminRelayForExternal(c, realPath, int64(len(raw)), "STRM")
	c.String(http.StatusOK, ppeelist.NormalizeSubtitleUTF8(raw))
}

type libraryMovieNFO struct {
	XMLName       xml.Name `xml:"movie"`
	Title         string   `xml:"title"`
	OriginalTitle string   `xml:"originaltitle,omitempty"`
	Year          int      `xml:"year,omitempty"`
	Plot          string   `xml:"plot,omitempty"`
	Rating        float64  `xml:"rating,omitempty"`
	TMDBID        int      `xml:"tmdbid,omitempty"`
	Genres        []string `xml:"genre,omitempty"`
	Studios       []string `xml:"studio,omitempty"`
}

type libraryTVNFO struct {
	XMLName       xml.Name `xml:"tvshow"`
	Title         string   `xml:"title"`
	OriginalTitle string   `xml:"originaltitle,omitempty"`
	Year          int      `xml:"year,omitempty"`
	Plot          string   `xml:"plot,omitempty"`
	Rating        float64  `xml:"rating,omitempty"`
	TMDBID        int      `xml:"tmdbid,omitempty"`
	Genres        []string `xml:"genre,omitempty"`
	Studios       []string `xml:"studio,omitempty"`
}

type strmVirtualFile struct {
	relPath string
	data    []byte
}

func defaultLibraryStrmDir() string {
	return ppeelist.DataDir(flags.DataDir, "strm_library")
}

func isAllowedLibraryStrmDir(p string) bool {
	clean := filepath.Clean(strings.TrimSpace(p))
	def := filepath.Clean(defaultLibraryStrmDir())
	if clean == def || strings.HasPrefix(clean, def+string(filepath.Separator)) {
		return true
	}
	return isSafeLocalStrmDir(clean)
}

func buildLibraryStrmFiles(c *gin.Context, base string, withNFO bool, useToken bool) ([]strmVirtualFile, int) {
	ownedMap := accessibleLibraryMap(c)
	strm := libraryStrm()
	_, tok := strm.secrets()
	exp := time.Now().Add(30 * 24 * time.Hour).Unix()
	makeURL := func(realPath string) string {
		if useToken {
			return fmt.Sprintf("%s/api/tgvio/library/strm/play?p=%s&token=%s", base, url.QueryEscape(realPath), url.QueryEscape(tok))
		}
		sig := strm.signPath(realPath, exp)
		return fmt.Sprintf("%s/api/tgvio/library/strm/play?p=%s&exp=%d&sig=%s", base, url.QueryEscape(realPath), exp, url.QueryEscape(sig))
	}

	// Collect all entries per title using only posters().Library() + NameIndex (0 drive requests).
	type epFile struct {
		season   int
		ep       int
		realPath string
		name     string
	}
	tvSeasons := map[string][]epFile{}
	for _, e := range posters().Library() {
		if e.Kind != "tv" || adultStore().Covers(e.Dir) || shortsStore().Covers(e.Dir) {
			continue
		}
		key := e.Kind + "/" + strconv.Itoa(e.ID)
		dirPath := stdpath.Join(e.Dir, e.Name)
		seasonNum := e.Season
		if seasonNum == 0 {
			seasonNum = ppeelist.SeasonOf(e.Name)
		}
		for _, ne := range ppeelist.Names(flags.DataDir).Entries(dirPath) {
			if ne.Dir || !ppeelist.IsVideo(ne.Name) {
				continue
			}
			epNum, _ := ppeelist.ParseEpisode(ne.Name)
			if epNum <= 0 {
				continue
			}
			sNum := seasonNum
			if sNum <= 0 {
				sNum = ppeelist.SeasonOf(ne.Name)
			}
			if sNum <= 0 {
				sNum = 1
			}
			tvSeasons[key] = append(tvSeasons[key], epFile{
				season:   sNum,
				ep:       epNum,
				realPath: stdpath.Join(dirPath, ne.Name),
				name:     ne.Name,
			})
		}
	}

	keys := make([]string, 0, len(ownedMap))
	for k := range ownedMap {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	var files []strmVirtualFile
	titleCount := 0
	for _, k := range keys {
		entry := ownedMap[k]
		it := entry.item
		safeTitle := ppeelist.SafeName(it.Title)
		if safeTitle == "" {
			safeTitle = strconv.Itoa(it.ID)
		}
		folderName := safeTitle
		if it.Year > 0 {
			folderName = fmt.Sprintf("%s (%d)", safeTitle, it.Year)
		}
		if it.Kind == "movie" {
			targetPath := entry.realPath
			if !it.File {
				if vPath, _, err := resolveLibraryVideoAndSub(c.Request.Context(), entry.realPath, false); err == nil && vPath != "" {
					targetPath = vPath
				}
			}
			files = append(files, strmVirtualFile{
				relPath: pathJoinSlash("电影", folderName, folderName+".strm"),
				data:    []byte(makeURL(targetPath) + "\n"),
			})
			if withNFO {
				raw, _ := xml.MarshalIndent(libraryMovieNFO{
					Title:         it.Title,
					OriginalTitle: it.Original,
					Year:          it.Year,
					Plot:          it.Overview,
					Rating:        it.Rating,
					TMDBID:        it.ID,
					Genres:        it.Genres,
					Studios:       it.Studios,
				}, "", "  ")
				files = append(files, strmVirtualFile{
					relPath: pathJoinSlash("电影", folderName, "movie.nfo"),
					data:    append([]byte(xml.Header), raw...),
				})
			}
			titleCount++
			continue
		}

		// TV / Anime
		eps := tvSeasons[k]
		if len(eps) == 0 {
			// Fallback to direct folder entry if episode names weren't cached yet.
			files = append(files, strmVirtualFile{
				relPath: pathJoinSlash("剧集", folderName, "Season 01", folderName+" - S01E01.strm"),
				data:    []byte(makeURL(entry.realPath) + "\n"),
			})
		} else {
			seenEp := map[string]bool{}
			for _, ep := range eps {
				tag := fmt.Sprintf("S%02dE%02d", ep.season, ep.ep)
				if seenEp[tag] {
					continue
				}
				seenEp[tag] = true
				files = append(files, strmVirtualFile{
					relPath: pathJoinSlash("剧集", folderName, fmt.Sprintf("Season %02d", ep.season), fmt.Sprintf("%s - %s.strm", safeTitle, tag)),
					data:    []byte(makeURL(ep.realPath) + "\n"),
				})
			}
		}
		if withNFO {
			raw, _ := xml.MarshalIndent(libraryTVNFO{
				Title:         it.Title,
				OriginalTitle: it.Original,
				Year:          it.Year,
				Plot:          it.Overview,
				Rating:        it.Rating,
				TMDBID:        it.ID,
				Genres:        it.Genres,
				Studios:       it.Studios,
			}, "", "  ")
			files = append(files, strmVirtualFile{
				relPath: pathJoinSlash("剧集", folderName, "tvshow.nfo"),
				data:    append([]byte(xml.Header), raw...),
			})
		}
		titleCount++
	}
	return files, titleCount
}

func pathJoinSlash(parts ...string) string {
	return strings.Join(parts, "/")
}

// PpeelistLibraryStrmStatus: GET /api/tgvio/library/strm/status
func PpeelistLibraryStrmStatus(c *gin.Context) {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	strm := libraryStrm()
	strm.mu.Lock()
	st := strm.state
	strm.mu.Unlock()
	common.SuccessResp(c, gin.H{
		"is_admin":      user.IsAdmin() && !isSubProfileRequest(c),
		"default_dir":   defaultLibraryStrmDir(),
		"last_dir":      st.LastDir,
		"last_exported": st.LastExported,
		"last_at":       st.LastAt,
		"webdav_url":    requestExternalBase(c) + "/dav/@strm/",
		"emby_url":      requestExternalBase(c) + "/emby",
		"title_count":   len(accessibleLibraryMap(c)),
	})
}

// PpeelistLibraryStrmExport: POST /api/tgvio/library/strm/export {local_dir, with_nfo}
func PpeelistLibraryStrmExport(c *gin.Context) {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	if !user.IsAdmin() || isSubProfileRequest(c) {
		common.ErrorStrResp(c, "admin required", 403)
		return
	}
	var req struct {
		LocalDir string `json:"local_dir"`
		WithNFO  bool   `json:"with_nfo"`
	}
	_ = c.ShouldBindJSON(&req)
	targetDir := strings.TrimSpace(req.LocalDir)
	if targetDir == "" {
		targetDir = defaultLibraryStrmDir()
	}
	targetDir = filepath.Clean(targetDir)
	if !isAllowedLibraryStrmDir(targetDir) {
		common.ErrorStrResp(c, "unsafe local_dir path", 400)
		return
	}
	files, titles := buildLibraryStrmFiles(c, requestExternalBase(c), req.WithNFO, true)
	for _, f := range files {
		dst := filepath.Join(targetDir, filepath.FromSlash(f.relPath))
		if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
			common.ErrorResp(c, err, 500)
			return
		}
		if err := os.WriteFile(dst, f.data, 0o644); err != nil {
			common.ErrorResp(c, err, 500)
			return
		}
	}
	now := time.Now().Unix()
	strm := libraryStrm()
	strm.mu.Lock()
	strm.state.LastDir = targetDir
	strm.state.LastExported = titles
	strm.state.LastAt = now
	strm.saveLocked()
	strm.mu.Unlock()
	common.SuccessResp(c, gin.H{
		"titles":   titles,
		"files":    len(files),
		"target":   targetDir,
		"exported": now,
	})
}

// PpeelistLibraryStrmZip: GET /api/tgvio/library/strm/zip?with_nfo=1
func PpeelistLibraryStrmZip(c *gin.Context) {
	withNFO := c.DefaultQuery("with_nfo", "1") != "0"
	files, _ := buildLibraryStrmFiles(c, requestExternalBase(c), withNFO, false)
	c.Header("Content-Type", "application/zip")
	c.Header("Content-Disposition", `attachment; filename="115list-strm-library.zip"`)
	c.Header("Cache-Control", "no-store")
	zw := zip.NewWriter(c.Writer)
	for _, f := range files {
		w, err := zw.Create(f.relPath)
		if err != nil {
			continue
		}
		_, _ = w.Write(f.data)
	}
	_ = zw.Close()
}

// PpeelistLibraryStrmRotate: POST /api/admin/tgvio/library/strm/rotate
func PpeelistLibraryStrmRotate(c *gin.Context) {
	libraryStrm().rotate()
	common.SuccessResp(c, gin.H{"rotated": true})
}
