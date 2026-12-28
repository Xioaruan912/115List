package handles

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	stdpath "path"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	_115 "github.com/OpenListTeam/OpenList/v4/drivers/115"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/offline_download/tool"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/organize"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/OpenListTeam/tache"
	"github.com/gin-gonic/gin"
	pkgerrors "github.com/pkg/errors"
	log "github.com/sirupsen/logrus"
)

// TGVIO: 追番 — a followed season is checked against the built-in multi-source
// engine (115 PanSou instant transfer preferred, Mikan/DMHY/Knaben/Nyaa/BitSearch
// magnet offline fallback; legacy site readers still supported), and any missing
// episode is saved into the season folder and auto-organized.

const followSiteMulti = "multi"

type followEntry struct {
	Path        string           `json:"path"` // the season's folder (real)
	TMDb        int              `json:"tmdb"`
	Title       string           `json:"title"`
	Original    string           `json:"original,omitempty"`
	Season      int              `json:"season"`
	Site        string           `json:"site"` // "multi" or legacy reader site id
	SeedTitle   string           `json:"seed_title,omitempty"`
	Query       string           `json:"query"`
	Filter      string           `json:"filter,omitempty"` // optional space/comma keywords required in release title
	At          int64            `json:"at"`
	LastChecked int64            `json:"last_checked,omitempty"`
	LastAdded   []string         `json:"last_added,omitempty"`
	LastError   string           `json:"last_error,omitempty"`
	Requested   map[string]int64 `json:"requested,omitempty"` // release/ep key -> first asked (unix)
}

type followStore struct {
	path  string
	mu    sync.Mutex
	items []followEntry
}

var (
	followOnce   sync.Once
	followInst   *followStore
	followDiskMu sync.Mutex // serialize local snapshot writes with the inbox reader
)

func follows() *followStore {
	followOnce.Do(func() {
		followInst = &followStore{path: ppeelist.DataDir(flags.DataDir, "follows.json")}
		if raw, err := os.ReadFile(followInst.path); err == nil {
			_ = json.Unmarshal(raw, &followInst.items)
		}
	})
	return followInst
}

func (s *followStore) saveLocked() {
	followDiskMu.Lock()
	defer followDiskMu.Unlock()
	if raw, err := json.Marshal(s.items); err == nil {
		tmp := s.path + ".tmp"
		if err := os.WriteFile(tmp, raw, 0o600); err == nil {
			_ = os.Rename(tmp, s.path)
		}
	}
}

func (s *followStore) moved(oldPath, newPath string) {
	if oldPath == "" || newPath == "" || oldPath == newPath {
		return
	}
	oldPath, newPath = stdpath.Clean(oldPath), stdpath.Clean(newPath)
	s.mu.Lock()
	defer s.mu.Unlock()
	changed := false
	for i := range s.items {
		p := stdpath.Clean(s.items[i].Path)
		if p == oldPath || strings.HasPrefix(p, oldPath+"/") {
			s.items[i].Path = newPath + strings.TrimPrefix(p, oldPath)
			changed = true
		}
	}
	if changed {
		s.saveLocked()
	}
}

func requireFollowPerm(c *gin.Context, write bool) (*model.User, bool) {
	user, _ := c.Request.Context().Value(conf.UserKey).(*model.User)
	if user == nil || user.IsGuest() || user.Disabled || isSubProfileRequest(c) {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return nil, false
	}
	if write && !user.IsAdmin() && !user.CanWriteContent() && !user.CanAddOfflineDownloadTasks() {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return nil, false
	}
	return user, true
}

func canAccessFollowPath(user *model.User, real string, write bool) bool {
	if real == "" || real == "/" || isPrivateOrLockedRealPath(real) || adultStore().Covers(real) || shortsStore().Covers(real) {
		return false
	}
	meta, err := op.GetNearestMeta(real)
	if err != nil && !errors.Is(pkgerrors.Cause(err), errs.MetaNotFound) {
		return false
	}
	if !webCanAccess(user, meta, real, "") {
		return false
	}
	if write && !common.CanWrite(user, meta, real) {
		return false
	}
	return true
}

func (s *followStore) find(path string) int {
	for i := range s.items {
		if s.items[i].Path == path {
			return i
		}
	}
	return -1
}

func (s *followStore) snapshot() []followEntry {
	s.mu.Lock()
	defer s.mu.Unlock()
	items := make([]followEntry, len(s.items))
	copy(items, s.items)
	for i := range items {
		items[i].Requested = maps.Clone(items[i].Requested)
	}
	return items
}

func (s *followStore) list() []followEntry {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]followEntry, len(s.items))
	for i, it := range s.items {
		it.Requested = nil
		out[i] = it
	}
	return out
}

// PpeelistFollowList: GET /api/ppeelist/follow - the seasons followed.
func PpeelistFollowList(c *gin.Context) {
	user, ok := requireFollowPerm(c, false)
	if !ok {
		return
	}
	out := []followEntry{}
	for _, it := range follows().list() {
		if !canAccessFollowPath(user, it.Path, false) {
			continue
		}
		if shown, ok := user.ShowPath(it.Path); ok {
			it.Path = shown
			out = append(out, it)
		}
	}
	common.SuccessResp(c, gin.H{"items": out, "enabled": resourceSites().Config().Enabled})
}

type followReq struct {
	Path string `json:"path"`
}

// PpeelistFollowAdd: POST /api/ppeelist/follow {path} - follow that season.
func PpeelistFollowAdd(c *gin.Context) {
	var req followReq
	if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.Path) == "" {
		common.ErrorStrResp(c, "path is required", 400)
		return
	}
	user, ok := requireFollowPerm(c, true)
	if !ok {
		return
	}
	real, err := user.JoinPath(req.Path)
	if err != nil || real == "/" || !canAccessFollowPath(user, real, true) {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return
	}
	entry, err := followFor(c.Request.Context(), real)
	if err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	s := follows()
	s.mu.Lock()
	if i := s.find(real); i >= 0 {
		entry.Requested = s.items[i].Requested
		entry.Filter = s.items[i].Filter
		entry.LastChecked = s.items[i].LastChecked
		entry.LastAdded = s.items[i].LastAdded
		s.items[i] = entry
	} else {
		s.items = append(s.items, entry)
	}
	s.saveLocked()
	s.mu.Unlock()
	if shown, ok := user.ShowPath(real); ok {
		entry.Path = shown
	}
	entry.Requested = nil
	common.SuccessResp(c, gin.H{"item": entry})
}

type followUpdateReq struct {
	Path   string  `json:"path"`
	Query  *string `json:"query"`
	Filter *string `json:"filter"`
}

// PpeelistFollowUpdate: POST /api/ppeelist/follow/update {path, query?, filter?}
func PpeelistFollowUpdate(c *gin.Context) {
	var req followUpdateReq
	if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.Path) == "" {
		common.ErrorStrResp(c, "path is required", 400)
		return
	}
	user, ok := requireFollowPerm(c, true)
	if !ok {
		return
	}
	real, err := user.JoinPath(req.Path)
	if err != nil || !canAccessFollowPath(user, real, true) {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return
	}
	s := follows()
	s.mu.Lock()
	i := s.find(real)
	if i < 0 {
		s.mu.Unlock()
		common.ErrorStrResp(c, "not following this season", 404)
		return
	}
	if req.Query != nil {
		q := strings.TrimSpace(*req.Query)
		if q != "" {
			s.items[i].Query = q
		}
	}
	if req.Filter != nil {
		s.items[i].Filter = strings.TrimSpace(*req.Filter)
	}
	entry := s.items[i]
	s.saveLocked()
	s.mu.Unlock()
	if shown, ok := user.ShowPath(real); ok {
		entry.Path = shown
	}
	entry.Requested = nil
	common.SuccessResp(c, gin.H{"item": entry})
}

// PpeelistFollowRemove: POST /api/ppeelist/follow/remove {path}
func PpeelistFollowRemove(c *gin.Context) {
	var req followReq
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorStrResp(c, "path is required", 400)
		return
	}
	user, ok := requireFollowPerm(c, true)
	if !ok {
		return
	}
	real, err := user.JoinPath(req.Path)
	if err != nil || !canAccessFollowPath(user, real, false) {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return
	}
	s := follows()
	s.mu.Lock()
	if i := s.find(real); i >= 0 {
		s.items = append(s.items[:i], s.items[i+1:]...)
		s.saveLocked()
	}
	s.mu.Unlock()
	common.SuccessResp(c)
}

// PpeelistFollowCheck: POST /api/ppeelist/follow/check - look now.
func PpeelistFollowCheck(c *gin.Context) {
	if _, ok := requireFollowPerm(c, true); !ok {
		return
	}
	parts, err := checkFollows(c.Request.Context(), true)
	if err != nil {
		common.ErrorResp(c, err, 500)
		return
	}
	common.SuccessResp(c, gin.H{"parts": parts})
}

func hasDirectSearchEngine(cfg ppeelist.ResourceConfig) bool {
	if cfg.PanSouEnabled() || cfg.BTEnabled() {
		return true
	}
	for _, s := range cfg.Sites {
		if s.Enabled && s.Reader == "torznab" {
			return true
		}
	}
	return false
}

// followFor: resolves a season folder to a follow entry. Prefers the built-in
// multi-source direct-search engine (PanSou 115 + BT + Torznab), falling back
// to legacy HTML site readers only when direct search is disabled.
func followFor(ctx context.Context, dir string) (followEntry, error) {
	parent, base := stdpath.Dir(dir), stdpath.Base(dir)
	found, _ := posters().Lookup(parent, []string{base})
	p := found[base]
	if p == nil || p.None || p.Kind != "tv" {
		return followEntry{}, fmt.Errorf("这不是剧集的季文件夹")
	}
	season := p.Season
	if season == 0 {
		season = ppeelist.SeasonOf(base)
	}
	details, err := posters().Details(ctx, "tv", p.ID)
	if err != nil || details == nil || details.None {
		return followEntry{}, fmt.Errorf("读不到这个剧的资料")
	}
	cfg := resourceSites().Config()
	if !cfg.Enabled {
		return followEntry{}, fmt.Errorf("请先在设置中启用「找资源」")
	}
	query := strings.TrimSpace(yearSuffix.ReplaceAllString(base, ""))
	if query == "" {
		query = details.Title
	}
	if hasDirectSearchEngine(cfg) {
		return followEntry{
			Path:     dir,
			TMDb:     p.ID,
			Title:    details.Title,
			Original: strings.TrimSpace(details.Original),
			Season:   season,
			Site:     followSiteMulti,
			Query:    query,
			At:       time.Now().Unix(),
		}, nil
	}
	site := ""
	for _, s := range cfg.Sites {
		if s.Enabled && s.Reader != "" && s.Reader != "torznab" {
			site = s.ID
			break
		}
	}
	if site == "" {
		return followEntry{}, fmt.Errorf("没有可用的资源搜索引擎，请在设置中开启内置盘搜或 BT 直搜")
	}
	reader, err := resourceSites().ReaderFor(site)
	if err != nil {
		return followEntry{}, err
	}
	titles, err := reader.Titles(ctx, query)
	if err != nil {
		return followEntry{}, err
	}
	best := pickResourceTitle(titles, details.Title, query, details.Year)
	if best == nil {
		return followEntry{}, fmt.Errorf("资源站上没有找到「%s」", query)
	}
	return followEntry{Path: dir, TMDb: p.ID, Title: details.Title, Original: strings.TrimSpace(details.Original), Season: season,
		Site: site, SeedTitle: best.ID, Query: query, At: time.Now().Unix()}, nil
}

var yearSuffix = regexp.MustCompile(`\s*[（(]\s*(?:19|20)\d{2}\s*[)）]\s*$`)

// pickResourceTitle: the site's title that is this series (its own name, or
// the season's name), never a film beside it.
func pickResourceTitle(titles []ppeelist.ResourceTitle, series, query string, year int) *ppeelist.ResourceTitle {
	want := normalizeNames(series)
	whole := normalizeNames(query)
	for i := range titles {
		t := &titles[i]
		got := normalizeNames(t.Title)
		if got == "" {
			continue
		}
		if got == whole || strings.HasPrefix(got, want) && strings.Contains(got, "季") {
			return t
		}
		if year > 0 && t.Year > 0 && (t.Year-year > 2 || year-t.Year > 2) {
			continue
		}
		if got == want {
			return t
		}
	}
	for i := range titles {
		if strings.HasPrefix(normalizeNames(titles[i].Title), want) && want != "" {
			return &titles[i]
		}
	}
	return nil
}

func normalizeNames(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(s) {
		if r >= '0' && r <= '9' || r >= 'a' && r <= 'z' || r >= 0x4e00 && r <= 0x9fff {
			b.WriteRune(r)
		}
	}
	return b.String()
}

var episodeInName = regexp.MustCompile(`(?i)S(\d{1,2})E(\d{1,4})`)
var followFilterSep = regexp.MustCompile(`[\s,，、;；]+`)

// followFilterMatches returns true if title contains every keyword specified in filter.
func followFilterMatches(title, filter string) bool {
	f := strings.TrimSpace(filter)
	if f == "" {
		return true
	}
	low := strings.ToLower(title)
	for _, tok := range followFilterSep.Split(f, -1) {
		tok = strings.ToLower(strings.TrimSpace(tok))
		if tok == "" {
			continue
		}
		if !strings.Contains(low, tok) {
			return false
		}
	}
	return true
}

func scoreFollowHit(hit ppeelist.ResourceHit) int {
	score := 0
	if hit.Kind == "115" {
		score += 400
	}
	low := strings.ToLower(hit.Title)
	if strings.Contains(low, "中字") || strings.Contains(low, "简") || strings.Contains(low, "繁") || strings.Contains(low, "chs") || strings.Contains(low, "cht") || strings.Contains(low, "中英") {
		score += 60
	}
	if strings.Contains(low, "2160p") || strings.Contains(low, "4k") {
		score += 35
	} else if strings.Contains(low, "1080p") {
		score += 30
	} else if strings.Contains(low, "720p") {
		score += 15
	}
	if hit.Seeders > 0 {
		s := hit.Seeders
		if s > 50 {
			s = 50
		}
		score += s
	}
	return score
}

type followEpPick struct {
	Season  int
	Episode int
	Best115 *ppeelist.ResourceHit
	BestMag *ppeelist.ResourceHit
}

func episodeFromTitle(title string, wantSeason int, counts map[int]int) (int, int) {
	season, ep := ppeelist.ParseEpisode(title)
	if ep == 0 {
		return 0, 0
	}
	season, ep = placeInSeason(counts, season, ep)
	if season == 0 && wantSeason > 0 {
		explicit := ppeelist.SeasonOf(title)
		if explicit == 0 || explicit == wantSeason {
			season = wantSeason
		}
	}
	return season, ep
}

// pickFollowCandidates groups direct-search hits by missing episode and selects
// the highest-scoring 115 instant share (preferred) plus best magnet fallback.
func pickFollowCandidates(hits []ppeelist.ResourceHit, wantSeason int, counts map[int]int, have map[[2]int]bool, requested map[string]int64, filter string, now int64, force bool) []followEpPick {
	type bucket struct {
		season  int
		ep      int
		best115 *ppeelist.ResourceHit
		s115    int
		bestMag *ppeelist.ResourceHit
		sMag    int
	}
	byEp := map[[2]int]*bucket{}
	for i := range hits {
		h := hits[i]
		if h.URL == "" || !followFilterMatches(h.Title, filter) {
			continue
		}
		season, ep := episodeFromTitle(h.Title, wantSeason, counts)
		if ep == 0 {
			continue
		}
		if wantSeason > 0 && season != wantSeason {
			continue
		}
		key := [2]int{season, ep}
		if have[key] {
			continue
		}
		epReqKey := fmt.Sprintf("S%02dE%02d", season, ep)
		if !force {
			if at, ok := requested[epReqKey]; ok && now-at < 3*24*3600 {
				continue
			}
			if at, ok := requested[h.ID]; ok && now-at < 3*24*3600 {
				continue
			}
		}
		b := byEp[key]
		if b == nil {
			b = &bucket{season: season, ep: ep}
			byEp[key] = b
		}
		sc := scoreFollowHit(h)
		cp := h
		if h.Kind == "115" {
			if b.best115 == nil || sc > b.s115 {
				b.best115 = &cp
				b.s115 = sc
			}
		} else if h.Kind == "magnet" {
			if b.bestMag == nil || sc > b.sMag {
				b.bestMag = &cp
				b.sMag = sc
			}
		}
	}
	out := make([]followEpPick, 0, len(byEp))
	for _, b := range byEp {
		if b.best115 != nil || b.bestMag != nil {
			out = append(out, followEpPick{Season: b.season, Episode: b.ep, Best115: b.best115, BestMag: b.bestMag})
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Season != out[j].Season {
			return out[i].Season < out[j].Season
		}
		return out[i].Episode < out[j].Episode
	})
	return out
}

// receiveFollow115 tries to save a single episode from a verified 115 share link
// straight into the season directory. Returns false if no matching video file is found.
func receiveFollow115(ctx context.Context, seasonDir, link string, wantSeason, wantEp int, counts map[int]int) bool {
	code, pass, ok := parseShareLink(link)
	if !ok {
		return false
	}
	storage, actual, err := op.GetStorageAndActualPath(seasonDir)
	if err != nil {
		return false
	}
	pan, ok := storage.(*_115.Pan115)
	if !ok {
		return false
	}
	snap, pass, err := shareSnapWithCaseFallback(ctx, pan, code, pass, "")
	if err != nil || snap == nil || len(snap.Items) == 0 {
		return false
	}
	pickShareItems := func(cur *_115.ShareSnapshot) []string {
		var matchedIDs []string
		var videoIDs []string
		for _, item := range cur.Items {
			if item.IsDir || !ppeelist.IsVideo(item.Name) {
				continue
			}
			videoIDs = append(videoIDs, item.ID)
			s, e := episodeFromTitle(item.Name, wantSeason, counts)
			if e == wantEp && (wantSeason == 0 || s == wantSeason) {
				matchedIDs = append(matchedIDs, item.ID)
			}
		}
		if len(matchedIDs) > 0 {
			return matchedIDs
		}
		if len(videoIDs) == 1 && len(cur.Items) <= 3 {
			return videoIDs
		}
		return nil
	}
	ids := pickShareItems(snap)
	if len(ids) == 0 {
		child := ""
		for _, item := range snap.Items {
			if !item.IsDir || !organize.SafeTarget(item.Name) {
				continue
			}
			if len(snap.Items) == 1 || ppeelist.SeasonOf(item.Name) == wantSeason {
				if child != "" {
					child = ""
					break
				}
				child = item.ID
			}
		}
		if child != "" {
			if sub, sErr := pan.ShareSnap(ctx, code, pass, child); sErr == nil && sub != nil {
				if subIDs := pickShareItems(sub); len(subIDs) > 0 {
					snap = sub
					ids = subIDs
				}
			}
		}
	}
	if len(ids) == 0 {
		return false
	}
	if _, _, err := receiveShare(ctx, pan, actual, seasonDir, code, pass, ids, snap); err != nil {
		log.Warnf("tgvio follow 115 save S%02dE%02d: %v", wantSeason, wantEp, err)
		return false
	}
	_ = organizeStore().Mark(seasonDir, true)
	KickAutoOrganize()
	return true
}

func recordExistingEpisode(have map[[2]int]bool, name string, wantSeason int, counts map[int]int) {
	if m := episodeInName.FindStringSubmatch(name); m != nil {
		season, _ := strconv.Atoi(m[1])
		ep, _ := strconv.Atoi(m[2])
		have[[2]int{season, ep}] = true
		return
	}
	if s, ep := episodeFromTitle(name, wantSeason, counts); ep > 0 {
		have[[2]int{s, ep}] = true
	}
}

func scanExistingEpisodes(ctx context.Context, dir string, wantSeason int, counts map[int]int) (map[[2]int]bool, error) {
	have := map[[2]int]bool{}
	objs, err := fs.List(ctx, dir, &fs.ListArgs{Refresh: true})
	if err != nil {
		return nil, err
	}
	for _, o := range objs {
		name := o.GetName()
		if o.IsDir() {
			if ppeelist.IsInternalName(name) || ppeelist.SkipDir(name) {
				continue
			}
			// Check the folder name and passively cached 1-level child entries without extra drive lists.
			recordExistingEpisode(have, name, wantSeason, counts)
			for _, child := range names().Entries(stdpath.Join(dir, name)) {
				if !child.Dir && ppeelist.IsVideo(child.Name) {
					recordExistingEpisode(have, child.Name, wantSeason, counts)
				}
			}
			continue
		}
		if !ppeelist.IsVideo(name) {
			continue
		}
		recordExistingEpisode(have, name, wantSeason, counts)
	}
	if tool.DownloadTaskManager != nil {
		target := stdpath.Clean(dir)
		for _, t := range tool.DownloadTaskManager.GetAll() {
			st := t.GetState()
			if st == tache.StateSucceeded || st == tache.StateFailed || st == tache.StateCanceled {
				continue
			}
			dst := stdpath.Clean(t.DstDirPath)
			if dst == target || strings.HasPrefix(dst, target+"/") {
				recordExistingEpisode(have, t.GetName(), wantSeason, counts)
				recordExistingEpisode(have, t.Url, wantSeason, counts)
			}
		}
	}
	return have, nil
}

// checkFollows: for every followed season, checks the built-in multi-source engine
// (or legacy site reader) and saves missing episodes (115 instant transfer preferred,
// magnet offline download fallback).
func checkFollows(ctx context.Context, force bool) ([]string, error) {
	cfg := resourceSites().Config()
	if !cfg.Enabled {
		return nil, nil
	}
	s := follows()
	acquisitionMu.Lock()
	defer acquisitionMu.Unlock()
	items := s.snapshot()
	ledger, err := completionLedger.update(nil)
	if err != nil {
		return nil, err
	}
	reserved := func(id, s, e int) bool {
		key := organize.EpisodeKey{ID: id, Season: s, Episode: e}
		job, exists := ledger.Jobs[key.Key()]
		if !exists {
			return false
		}
		return job.State != organize.Waiting || ledger.Enabled && !ledger.Paused[id] && !cfg.ManualOrganize
	}
	if len(items) == 0 {
		return nil, nil
	}
	parts := []string{}
	now := time.Now().Unix()
	directAvail := hasDirectSearchEngine(cfg)

	for i := range items {
		it := &items[i]
		it.LastChecked = now
		it.LastError = ""
		addedThisSeason := []string{}
		counts := seasonCounts(ctx, it.TMDb)
		have, scanErr := scanExistingEpisodes(ctx, it.Path, it.Season, counts)
		if scanErr != nil {
			it.LastError = "读取季目录失败：" + scanErr.Error()
			log.Warnf("ppeelist follow scan %s: %v", it.Title, scanErr)
			continue
		}

		useMulti := it.Site == followSiteMulti || it.Site == "" || it.SeedTitle == ""
		if !useMulti {
			if _, err := resourceSites().ReaderFor(it.Site); err != nil && directAvail {
				useMulti = true
			}
		}

		if useMulti {
			if !directAvail {
				it.LastError = "未启用内置多源搜索引擎"
				continue
			}
			q := strings.TrimSpace(it.Query)
			if q == "" {
				q = it.Title
			}
			alt := strings.TrimSpace(it.Original)
			if alt == "" && it.TMDb > 0 {
				if d, err := posters().Details(ctx, "tv", it.TMDb); err == nil && d != nil {
					alt = strings.TrimSpace(d.Original)
					it.Original = alt
				}
			}
			sctx, cancel := context.WithTimeout(ctx, 15*time.Second)
			res, err := resourceSites().SearchWithAlt(sctx, q, alt)
			cancel()
			if err != nil {
				it.LastError = err.Error()
				log.Warnf("tgvio follow multi %s: %v", it.Title, err)
				continue
			}
			picks := pickFollowCandidates(res.Items, it.Season, counts, have, it.Requested, it.Filter, now, force)
			for _, pick := range picks {
				if reserved(it.TMDb, pick.Season, pick.Episode) {
					continue
				}
				epTag := fmt.Sprintf("S%02dE%02d", pick.Season, pick.Episode)
				saved := false
				if pick.Best115 != nil {
					if receiveFollow115(ctx, it.Path, pick.Best115.URL, pick.Season, pick.Episode, counts) {
						saved = true
						if it.Requested == nil {
							it.Requested = map[string]int64{}
						}
						it.Requested[epTag] = now
						it.Requested[pick.Best115.ID] = now
						label := fmt.Sprintf("%s %s（115秒存）", it.Title, epTag)
						parts = append(parts, label)
						addedThisSeason = append(addedThisSeason, epTag)
						log.Infof("tgvio follow 115: %s -> %s (%s)", it.Title, epTag, pick.Best115.Title)
					}
				}
				if !saved && pick.BestMag != nil {
					dst := it.Path
					if dst == "" {
						dst = cfg.Folder
					}
					t, err := tool.AddURL(ctx, &tool.AddURLArgs{URL: pick.BestMag.URL, DstDirPath: dst, Tool: "115 Cloud"})
					if err != nil {
						log.Warnf("tgvio follow magnet %s %s: %v", it.Title, epTag, err)
						continue
					}
					go waitAndWrap(ctx, t, dst, it.Path, pick.BestMag.Title)
					if it.Requested == nil {
						it.Requested = map[string]int64{}
					}
					it.Requested[epTag] = now
					it.Requested[pick.BestMag.ID] = now
					label := fmt.Sprintf("%s %s（离线）", it.Title, epTag)
					parts = append(parts, label)
					addedThisSeason = append(addedThisSeason, epTag)
					log.Infof("tgvio follow magnet: %s -> %s (%s)", it.Title, epTag, pick.BestMag.Title)
				}
				if len(parts) >= 8 {
					break
				}
			}
			if len(addedThisSeason) > 0 {
				it.LastAdded = addedThisSeason
			}
			continue
		}

		// Legacy HTML site reader path (backward compatible).
		reader, err := resourceSites().ReaderFor(it.Site)
		if err != nil {
			it.LastError = err.Error()
			continue
		}
		seeds, err := reader.Seeds(ctx, it.SeedTitle)
		if err != nil {
			it.LastError = err.Error()
			log.Warnf("tgvio follow %s: %v", it.Title, err)
			continue
		}
		for _, seed := range seeds {
			if !followFilterMatches(seed.Title, it.Filter) {
				continue
			}
			season, ep := episodeFromTitle(seed.Title, it.Season, counts)
			if ep == 0 {
				continue
			}
			if it.Season > 0 && season != it.Season {
				continue
			}
			if have[[2]int{season, ep}] || reserved(it.TMDb, season, ep) {
				continue
			}
			epTag := fmt.Sprintf("S%02dE%02d", season, ep)
			if at, ok := it.Requested[seed.ID]; ok && now-at < 3*24*3600 && !force {
				continue
			}
			if at, ok := it.Requested[epTag]; ok && now-at < 3*24*3600 && !force {
				continue
			}
			magnet, err := reader.Magnet(ctx, seed.ID)
			if err != nil || magnet == "" {
				continue
			}
			dst := it.Path
			if dst == "" {
				dst = cfg.Folder
			}
			t, err := tool.AddURL(ctx, &tool.AddURLArgs{URL: magnet, DstDirPath: dst, Tool: "115 Cloud"})
			if err != nil {
				log.Warnf("tgvio follow %s: %v", seed.Title, err)
				continue
			}
			go waitAndWrap(ctx, t, dst, it.Path, seed.Title)
			if it.Requested == nil {
				it.Requested = map[string]int64{}
			}
			it.Requested[seed.ID] = now
			it.Requested[epTag] = now
			parts = append(parts, fmt.Sprintf("%s %s", it.Title, epTag))
			addedThisSeason = append(addedThisSeason, epTag)
			log.Infof("tgvio follow: %s -> %s (%s)", it.Title, epTag, seed.Title)
			if len(parts) >= 8 {
				break
			}
		}
		if len(addedThisSeason) > 0 {
			it.LastAdded = addedThisSeason
		}
	}
	s.mu.Lock()
	for i := range items {
		if j := s.find(items[i].Path); j >= 0 {
			if items[i].Requested != nil {
				s.items[j].Requested = items[i].Requested
			}
			if items[i].Original != "" {
				s.items[j].Original = items[i].Original
			}
			s.items[j].LastChecked = items[i].LastChecked
			s.items[j].LastError = items[i].LastError
			if len(items[i].LastAdded) > 0 {
				s.items[j].LastAdded = items[i].LastAdded
			}
		}
	}
	s.saveLocked()
	s.mu.Unlock()
	return parts, nil
}

func seasonCounts(ctx context.Context, id int) map[int]int {
	out := map[int]int{}
	seasons, err := posters().Seasons(ctx, id)
	if err != nil {
		return out
	}
	for _, s := range seasons {
		out[s.Season] = s.Episodes
	}
	return out
}

// placeInSeason: a release numbering on from the series' first episode
// ("Season 2 - 176") is that season's own number.
func placeInSeason(counts map[int]int, season, ep int) (int, int) {
	if n := counts[season]; season > 1 && n > 0 && ep > n {
		before := 0
		for s := 1; s < season; s++ {
			before += counts[s]
		}
		if ep > before && ep-before <= n {
			return season, ep - before
		}
	}
	return season, ep
}

// waitAndWrap: a single release lands as one file in the download folder (no
// folder for the organizer to take); once the download is done it goes into a
// folder of its own name and is marked, so the organizer files it into the
// season, as it does for a release that came as a folder.
func waitAndWrap(ctx context.Context, t interface{ GetState() tache.State }, root, season, release string) {
	if t == nil || root == "" {
		return
	}
	ctx = context.WithoutCancel(ctx)
	for i := 0; i < 480; i++ { // up to two hours
		s := t.GetState()
		if s == tache.StateSucceeded || s == tache.StateFailed || s == tache.StateCanceled {
			break
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(15 * time.Second):
		}
	}
	// When the download already targeted the season folder directly, mark the
	// season for auto-organize without fragile filename matching at root.
	if season != "" && stdpath.Clean(root) == stdpath.Clean(season) {
		_ = organizeStore().Mark(season, true)
		KickAutoOrganize()
		return
	}
	path := stdpath.Join(root, release)
	obj, err := fs.Get(ctx, path, &fs.GetArgs{NoLog: true})
	if err != nil || obj == nil {
		return
	}
	if season != "" {
		// Into the season it belongs to: its plan, known from the follow, names
		// the file (S02E06) where a release folder at the library root cannot
		// say which series it is.
		if err := moveRetrying(ctx, path, season); err != nil {
			log.Warnf("tgvio follow: moving %s: %v", release, err)
			return
		}
		posters().Moved(root, season, release)
		_ = organizeStore().Mark(season, true)
		KickAutoOrganize()
		return
	}
	if obj.IsDir() {
		_ = organizeStore().Mark(path, true)
		KickAutoOrganize()
		return
	}
	tmp := path + ".part"
	if err := fs.MakeDir(ctx, tmp); err != nil {
		log.Warnf("tgvio follow: wrapping %s: %v", release, err)
		return
	}
	if err := moveRetrying(ctx, path, tmp); err != nil {
		log.Warnf("tgvio follow: moving %s: %v", release, err)
		return
	}
	if err := renameIn(ctx, root, stdpath.Base(tmp), release); err != nil {
		log.Warnf("tgvio follow: naming %s: %v", release, err)
		return
	}
	_ = organizeStore().Mark(path, true)
	KickAutoOrganize()
}

var lastFollowCheck = time.Now()

// autoCheckFollows: every six hours the followed seasons are looked at.
func autoCheckFollows(ctx context.Context) {
	if time.Since(lastFollowCheck) < 6*time.Hour {
		return
	}
	lastFollowCheck = time.Now()
	if _, err := checkFollows(ctx, false); err != nil {
		log.Warnf("tgvio follow: %v", err)
	}
}
