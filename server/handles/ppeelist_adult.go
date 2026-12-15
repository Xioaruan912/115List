package handles

import (
	"bytes"
	"context"
	"crypto/subtle"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	stdpath "path"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/offline_download/tool"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/setting"
	"github.com/OpenListTeam/OpenList/v4/internal/stream"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
)

var adultHookOnce sync.Once

func adultStore() *ppeelist.AdultStore {
	st := ppeelist.Adult(flags.DataDir)
	adultHookOnce.Do(func() {
		st.SetOnScraped(onAdultItemScraped)
		ppeelist.SetAdultOfflineSubmit(submitAdultOfflineMagnet)
		st.StartWishlistWorker()
	})
	return st
}

func submitAdultOfflineMagnet(ctx context.Context, magnetURL string) error {
	cfg := adultStore().Config()
	if !cfg.Enabled || len(cfg.Paths) == 0 {
		return fmt.Errorf("adult library path not configured")
	}
	dstDir := stdpath.Clean(cfg.Paths[0])
	tools := tool.Tools.NamesForPath(dstDir)
	if len(tools) == 0 {
		return fmt.Errorf("no offline download tool for %s", dstDir)
	}
	chosen := tools[0]
	for _, t := range tools {
		if t == "115 Cloud" || t == "115 Open" || t == "PikPak" || t == "GuangYaPan" {
			chosen = t
			break
		}
	}
	_, err := tool.AddURL(ctx, &tool.AddURLArgs{
		URL:          magnetURL,
		DstDirPath:   dstDir,
		Tool:         chosen,
		DeletePolicy: tool.DeleteOnUploadSucceed,
	})
	return err
}

func adultTokenFrom(c *gin.Context) string {
	if tok := strings.TrimSpace(c.GetHeader("X-Adult-Token")); tok != "" {
		return tok
	}
	return strings.TrimSpace(c.Query("at"))
}

func requireAdultUnlocked(c *gin.Context) (*model.User, bool) {
	if isSubProfileRequest(c) {
		common.ErrorStrResp(c, "adult library is disabled", 404)
		return nil, false
	}
	user, ok := c.Request.Context().Value(conf.UserKey).(*model.User)
	if !ok || user == nil {
		common.ErrorStrResp(c, "unauthorized", 401)
		return nil, false
	}
	if !adultStore().Config().Enabled {
		common.ErrorStrResp(c, "adult library is disabled", 404)
		return nil, false
	}
	if !adultStore().IsUnlocked(int64(user.ID), adultTokenFrom(c)) {
		common.ErrorStrResp(c, "adult vault is locked", 403)
		return nil, false
	}
	return user, true
}

// requireAdultImageUnlocked authenticates <img> requests via either Authorization header
// or ?tk=<session_token> query parameter, enforcing non-guest login + adult vault unlock.
func requireAdultImageUnlocked(c *gin.Context) (*model.User, bool) {
	if isSubProfileRequest(c) {
		c.Status(http.StatusNotFound)
		return nil, false
	}
	if user, ok := c.Request.Context().Value(conf.UserKey).(*model.User); ok && user != nil && !user.IsGuest() {
		return requireAdultUnlocked(c)
	}
	token := strings.TrimSpace(c.GetHeader("Authorization"))
	if token == "" {
		token = strings.TrimSpace(c.Query("tk"))
	}
	if token == "" {
		c.Status(http.StatusUnauthorized)
		return nil, false
	}
	var user *model.User
	if adminTok := setting.GetStr(conf.Token); adminTok != "" && subtle.ConstantTimeCompare([]byte(token), []byte(adminTok)) == 1 {
		var err error
		user, err = op.GetAdmin()
		if err != nil || user == nil {
			c.Status(http.StatusUnauthorized)
			return nil, false
		}
	} else {
		claims, err := common.ParseToken(token)
		if err != nil {
			c.Status(http.StatusUnauthorized)
			return nil, false
		}
		user, err = op.GetUserByName(claims.Username)
		if err != nil || user == nil || user.IsGuest() || user.Disabled || claims.PwdTS != user.PwdTS {
			c.Status(http.StatusUnauthorized)
			return nil, false
		}
		if claims.ID != "" && !common.TouchDeviceSession(claims.ID, user.ID, c.ClientIP()) {
			c.Status(http.StatusUnauthorized)
			return nil, false
		}
	}
	if !adultStore().Config().Enabled {
		c.Status(http.StatusNotFound)
		return nil, false
	}
	if !adultStore().IsUnlocked(int64(user.ID), adultTokenFrom(c)) {
		c.Status(http.StatusForbidden)
		return nil, false
	}
	return user, true
}

type adultItemView struct {
	Key       string                `json:"key"`
	Code      string                `json:"code"`
	Name      string                `json:"name"`
	Path      string                `json:"path"`
	Dir       string                `json:"dir"`
	IsDir     bool                  `json:"is_dir,omitempty"`
	Size      int64                 `json:"size,omitempty"`
	Title     string                `json:"title,omitempty"`
	Date      string                `json:"date,omitempty"`
	Year      int                   `json:"year,omitempty"`
	Runtime   int                   `json:"runtime,omitempty"`
	Rating    float64               `json:"rating,omitempty"`
	Studio    string                `json:"studio,omitempty"`
	Series    string                `json:"series,omitempty"`
	Actors    []string              `json:"actors,omitempty"`
	Genres    []string              `json:"genres,omitempty"`
	FileTags  []string              `json:"file_tags,omitempty"`
	Plot       string                `json:"plot,omitempty"`
	Samples    []string              `json:"samples,omitempty"`
	TrailerURL string                `json:"trailer_url,omitempty"`
	Cover      string                `json:"cover,omitempty"`
	Thumb     string                `json:"thumb,omitempty"`
	JavdbID   string                `json:"javdb_id,omitempty"`
	Source    string                `json:"source,omitempty"`
	Scraped   bool                  `json:"scraped,omitempty"`
	Folders   []string              `json:"folders,omitempty"`
	Starred   bool                  `json:"starred,omitempty"`
	Pos       float64               `json:"pos,omitempty"`
	Dur       float64               `json:"dur,omitempty"`
	WatchedAt int64                 `json:"watched_at,omitempty"`
	Bookmarks []ppeelist.AdultBookmark `json:"bookmarks,omitempty"`
	At        int64                 `json:"at"`
}

func toAdultView(user *model.User, it ppeelist.AdultItem) *adultItemView {
	shownDir, visible := user.ShowPath(it.Dir)
	if !visible {
		return nil
	}
	v := &adultItemView{
		Key:       it.Key,
		Code:      it.Code,
		Name:      it.Name,
		Path:      stdpath.Join(shownDir, it.Name),
		Dir:       shownDir,
		IsDir:     it.IsDir,
		Size:      it.Size,
		Title:     it.Title,
		Date:      it.Date,
		Year:      it.Year,
		Runtime:   it.Runtime,
		Rating:    it.Rating,
		Studio:    it.Studio,
		Series:    it.Series,
		Actors:    it.Actors,
		Genres:    it.Genres,
		FileTags:  it.FileTags,
		Plot:       it.Plot,
		Samples:    it.Samples,
		TrailerURL: it.TrailerURL,
		JavdbID:    it.JavdbID,
		Source:    it.Source,
		Scraped:   it.Scraped,
		Folders:   it.Folders,
		Starred:   it.Starred,
		Pos:       it.Pos,
		Dur:       it.Dur,
		WatchedAt: it.WatchedAt,
		Bookmarks: it.Bookmarks,
		At:        it.At,
	}
	if it.CoverFile != "" {
		v.Cover = "/api/ppeelist/adult/image/" + it.CoverFile
	}
	if it.ThumbFile != "" {
		v.Thumb = "/api/ppeelist/adult/image/" + it.ThumbFile
	}
	return v
}

// PpeelistAdultStatus: GET /api/tgvio/adult/status — safe status check (exposes no titles or covers when locked).
func PpeelistAdultStatus(c *gin.Context) {
	cfg := adultStore().Config()
	if isSubProfileRequest(c) {
		common.SuccessResp(c, gin.H{
			"enabled":      false,
			"hide_nav":     true,
			"has_password": false,
			"unlocked":     false,
			"blur":         cfg.BlurEnabled(),
			"aspect":       cfg.EffectiveAspect(),
			"paths":        []string{},
			"path_hashes":  privateShownHashesForUser(realUserFrom(c)),
		})
		return
	}
	user, _ := c.Request.Context().Value(conf.UserKey).(*model.User)
	unlocked := false
	shownPaths := []string{}
	pathHashes := []string{}
	if user != nil {
		pathHashes = privateShownHashesForUser(user)
		unlocked = adultStore().IsUnlocked(int64(user.ID), adultTokenFrom(c))
		if unlocked {
			for _, p := range cfg.Paths {
				if shown, ok := user.ShowPath(p); ok {
					shownPaths = append(shownPaths, shown)
				}
			}
		}
	}
	common.SuccessResp(c, gin.H{
		"enabled":        cfg.Enabled,
		"hide_nav":       cfg.HideNavEnabled(),
		"has_password":   cfg.PasswordActive(),
		"unlocked":       unlocked,
		"blur":           cfg.BlurEnabled(),
		"aspect":         cfg.EffectiveAspect(),
		"has_javdb_auth": unlocked && adultStore().HasJavDBAuth(),
		"paths":          shownPaths,
		"path_hashes":    pathHashes,
	})
}

// PpeelistAdultUnlock: POST /api/tgvio/adult/unlock {password}
func PpeelistAdultUnlock(c *gin.Context) {
	if isSubProfileRequest(c) {
		common.ErrorStrResp(c, "adult library is disabled", 404)
		return
	}
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	var req struct {
		Password string `json:"password"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	tok, ok := adultStore().Unlock(int64(user.ID), req.Password)
	if !ok {
		common.ErrorStrResp(c, "wrong adult vault password", 403)
		return
	}
	common.SuccessResp(c, gin.H{"token": tok})
}

// PpeelistAdultLock: POST /api/tgvio/adult/lock
func PpeelistAdultLock(c *gin.Context) {
	adultStore().Lock(adultTokenFrom(c))
	common.SuccessResp(c, gin.H{"locked": true})
}

// PpeelistAdultLibrary: GET /api/tgvio/adult/library
func PpeelistAdultLibrary(c *gin.Context) {
	user, ok := requireAdultUnlocked(c)
	if !ok {
		return
	}
	cfg := adultStore().Config()
	checkAdultNewFiles(cfg.Paths)
	raw := adultStore().Library()
	out := make([]*adultItemView, 0, len(raw))
	pendingThumbs := 0
	thumbCache := map[string][]model.Obj{}
	ctx := c.Request.Context()
	for _, it := range raw {
		if v := toAdultView(user, it); v != nil {
			if v.Cover == "" && v.Thumb == "" {
				if thumbURL, waiting := adultFallbackThumb(ctx, it, thumbCache); thumbURL != "" {
					v.Thumb = thumbURL
				} else if waiting {
					pendingThumbs++
				}
			}
			out = append(out, v)
		}
	}
	shownPaths := []string{}
	for _, p := range cfg.Paths {
		if shown, visible := user.ShowPath(p); visible {
			shownPaths = append(shownPaths, shown)
		}
	}
	common.SuccessResp(c, gin.H{
		"items":          out,
		"blur":           cfg.BlurEnabled(),
		"aspect":         cfg.EffectiveAspect(),
		"paths":          shownPaths,
		"pending_thumbs": pendingThumbs,
	})
}

// adultFallbackThumb asks ppeelist.VideoThumbs for a captured frame when an adult
// item has no scraped cover (e.g. MGS amateur codes or non-code videos).
func adultFallbackThumb(ctx context.Context, it ppeelist.AdultItem, cache map[string][]model.Obj) (string, bool) {
	targetDir := it.Dir
	if it.IsDir {
		targetDir = stdpath.Join(it.Dir, it.Name)
	}
	storage, actual, err := op.GetStorageAndActualPath(targetDir)
	cloud, isCloud := storage.(ppeelist.CloudVideo)
	if err != nil || !isCloud {
		return "", false
	}
	objs, ok := cache[targetDir]
	if !ok {
		listed, err := op.List(ctx, storage, actual, model.ListArgs{})
		if err != nil {
			cache[targetDir] = nil
			return "", false
		}
		objs = listed
		cache[targetDir] = objs
	}
	var obj model.Obj
	if it.IsDir {
		for _, o := range objs {
			if !o.IsDir() && ppeelist.IsVideo(o.GetName()) {
				if obj == nil || o.GetSize() > obj.GetSize() {
					obj = o
				}
			}
		}
	} else {
		for _, o := range objs {
			if !o.IsDir() && o.GetName() == it.Name {
				obj = o
				break
			}
		}
	}
	if obj == nil || strings.HasSuffix(strings.ToLower(obj.GetName()), ".iso") {
		return "", false
	}
	key := ppeelist.ThumbKey(storage.GetStorage().ID, stdpath.Join(actual, obj.GetName()), obj.GetSize(), obj.ModTime())
	ready, waiting := ppeelist.VideoThumbs(flags.DataDir).Want(key, cloud, obj)
	if ready {
		return "/ppeelist/thumb/" + key + ".jpg", false
	}
	return "", waiting
}

var (
	adultCleanMu     sync.Mutex
	adultCleaningDir = map[string]bool{}
)

// isInternalAdultDir reports whether a directory path is an internal metadata/cache
// folder (such as .tgvio, @eaDir, .recycle) that must never be walked or cleaned.
func isInternalAdultDir(dir string) bool {
	for _, seg := range strings.Split(stdpath.Clean(dir), "/") {
		if seg == "" {
			continue
		}
		if strings.HasPrefix(seg, ".") || strings.HasPrefix(seg, "@") || strings.EqualFold(seg, "_strm") {
			return true
		}
	}
	return false
}

// cleanAdultDirObjects removes ad/junk files (promo images, .url/.txt/.html/.apk/.torrent,
// and tiny/ad-named promo videos alongside a >=150MB main video) in an adult library
// folder so each release folder stays clean with only its main video (and subtitles).
func cleanAdultDirObjects(ctx context.Context, dir string, objs []model.Obj, isRoot bool) {
	if len(objs) == 0 || isInternalAdultDir(dir) {
		return
	}
	var mainVideoSize int64
	for _, o := range objs {
		if !o.IsDir() && ppeelist.IsVideo(o.GetName()) && o.GetSize() > mainVideoSize {
			mainVideoSize = o.GetSize()
		}
	}
	var toRemove []string
	for _, o := range objs {
		name := o.GetName()
		if o.IsDir() {
			if strings.EqualFold(name, "_thumbnails") {
				toRemove = append(toRemove, name)
			}
			continue
		}
		if ppeelist.IsAdultSubtitle(name) {
			continue
		}
		if ppeelist.IsAdultJunkFile(name, !isRoot) {
			toRemove = append(toRemove, name)
			continue
		}
		if !isRoot && ppeelist.IsVideo(name) && ppeelist.IsAdultAdVideo(name, o.GetSize(), mainVideoSize) {
			toRemove = append(toRemove, name)
		}
	}
	if len(toRemove) == 0 {
		return
	}
	adultCleanMu.Lock()
	if adultCleaningDir[dir] {
		adultCleanMu.Unlock()
		return
	}
	adultCleaningDir[dir] = true
	adultCleanMu.Unlock()
	defer func() {
		adultCleanMu.Lock()
		delete(adultCleaningDir, dir)
		adultCleanMu.Unlock()
	}()

	removed := 0
	for _, name := range toRemove {
		if err := fs.Remove(ctx, stdpath.Join(dir, name)); err == nil {
			removed++
		}
	}
	if removed > 0 {
		log.Infof("tgvio adult clean: removed %d ad/junk items in %s", removed, dir)
	}
}

func isAdultRootPath(dir string, roots []string) bool {
	clean := stdpath.Clean(dir)
	for _, r := range roots {
		if stdpath.Clean(r) == clean {
			return true
		}
	}
	return false
}

func scanAdultPaths(ctx context.Context, paths []string) int {
	scanned := 0
	seen := map[string]bool{}
	walkComplete := true
	var walk func(dir string, depth int)
	walk = func(dir string, depth int) {
		if depth > 2 || scanned >= 500 {
			if scanned >= 500 {
				walkComplete = false
			}
			return
		}
		objs, err := fs.List(ctx, dir, &fs.ListArgs{NoLog: true})
		if err != nil {
			walkComplete = false
			return
		}
		cleanAdultDirObjects(ctx, dir, objs, depth == 0)
		var mainVideoSize int64
		for _, o := range objs {
			if !o.IsDir() && ppeelist.IsVideo(o.GetName()) && o.GetSize() > mainVideoSize {
				mainVideoSize = o.GetSize()
			}
		}
		cleanDir := stdpath.Clean(dir)
		for _, o := range objs {
			if scanned >= 500 {
				walkComplete = false
				return
			}
			name := o.GetName()
			if o.IsDir() {
				if isInternalAdultDir(name) || strings.EqualFold(name, "_thumbnails") {
					continue
				}
				code, _ := ppeelist.ParseAdultCode(name)
				if code != "" {
					adultStore().IndexFile(cleanDir, name, true, o.GetSize())
					seen[stdpath.Join(cleanDir, name)] = true
					scanned++
					// Also inspect inside code-named release folder to clean ad/junk files.
					if depth < 2 {
						subDir := stdpath.Join(cleanDir, name)
						if subObjs, err := fs.List(ctx, subDir, &fs.ListArgs{NoLog: true}); err == nil {
							cleanAdultDirObjects(ctx, subDir, subObjs, false)
						}
					}
				} else if depth < 2 {
					walk(stdpath.Join(cleanDir, name), depth+1)
				}
			} else if ppeelist.IsVideo(name) {
				if depth > 0 && ppeelist.IsAdultAdVideo(name, o.GetSize(), mainVideoSize) {
					continue
				}
				adultStore().IndexFile(cleanDir, name, false, o.GetSize())
				seen[stdpath.Join(cleanDir, name)] = true
				scanned++
			}
		}
	}
	for _, root := range paths {
		walk(root, 0)
	}
	if walkComplete && len(seen) > 0 {
		if pruned := adultStore().PruneMissing(paths, seen); pruned > 0 {
			log.Infof("tgvio adult prune: removed %d stale entries", pruned)
		}
	}
	if adultStore().Config().AutoRenameEnabled() {
		if renamed := autoRenameAdultLibrary(ctx); renamed > 0 {
			log.Infof("tgvio adult auto-rename: standardized %d items", renamed)
		}
	}
	go prewarmAdultStoryboards()
	return scanned
}

var (
	adultPrewarmMu      sync.Mutex
	adultPrewarmRunning bool
)

// prewarmAdultStoryboards gently queues 9-frame scene storyboards in the background
// for all adult library videos that do not yet have one cached, so opening any
// movie detail sheet displays the 9-grid quick jump immediately.
func prewarmAdultStoryboards() {
	cfg := adultStore().Config()
	if !cfg.Enabled || len(cfg.Paths) == 0 {
		return
	}
	adultPrewarmMu.Lock()
	if adultPrewarmRunning {
		adultPrewarmMu.Unlock()
		return
	}
	adultPrewarmRunning = true
	adultPrewarmMu.Unlock()
	defer func() {
		adultPrewarmMu.Lock()
		adultPrewarmRunning = false
		adultPrewarmMu.Unlock()
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	items := adultStore().Library()
	dirCache := map[string][]model.Obj{}
	sb := ppeelist.Storyboards(flags.DataDir)
	queued := 0
	for _, it := range items {
		if ctx.Err() != nil {
			break
		}
		targetDir := it.Dir
		if it.IsDir {
			targetDir = stdpath.Join(it.Dir, it.Name)
		}
		storage, actual, err := op.GetStorageAndActualPath(targetDir)
		cloud, isCloud := storage.(ppeelist.CloudVideo)
		if err != nil || !isCloud {
			continue
		}
		objs, ok := dirCache[targetDir]
		if !ok {
			listed, err := op.List(ctx, storage, actual, model.ListArgs{})
			if err != nil {
				dirCache[targetDir] = nil
				continue
			}
			objs = listed
			dirCache[targetDir] = objs
		}
		var obj model.Obj
		if it.IsDir {
			for _, o := range objs {
				if !o.IsDir() && ppeelist.IsVideo(o.GetName()) && (obj == nil || o.GetSize() > obj.GetSize()) {
					obj = o
				}
			}
		} else {
			for _, o := range objs {
				if !o.IsDir() && o.GetName() == it.Name {
					obj = o
					break
				}
			}
		}
		if obj == nil || strings.HasSuffix(strings.ToLower(obj.GetName()), ".iso") {
			continue
		}
		sbKey := ppeelist.ThumbKey(storage.GetStorage().ID, stdpath.Join(actual, obj.GetName()), obj.GetSize(), obj.ModTime())
		if meta, pending := sb.Want(sbKey, cloud, obj); meta == nil && pending {
			queued++
		}
	}
	if queued > 0 {
		log.Infof("tgvio adult storyboard prewarm: queued %d videos", queued)
	}
}

var adultRenameMu sync.Mutex

func onAdultItemScraped(it ppeelist.AdultItem) {
	cfg := adultStore().Config()
	if !cfg.Enabled || !cfg.AutoRenameEnabled() || it.Code == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	if autoRenameAdultItem(ctx, it, nil) {
		log.Infof("tgvio adult auto-rename: standardized %s", it.Code)
	}
}

// autoRenameAdultItem standardizes one scraped adult file or release folder to
// "[演员] CODE [标签].ext" (or "CODE [标签].ext"), checking sibling names to avoid collisions.
func autoRenameAdultItem(ctx context.Context, it ppeelist.AdultItem, dirUsed map[string]map[string]bool) bool {
	if isInternalAdultDir(it.Dir) {
		return false
	}
	target := ppeelist.BuildAdultRenameName(it, true)
	if target == "" || (it.Code == "" && target == it.Name) {
		return false
	}
	adultRenameMu.Lock()
	defer adultRenameMu.Unlock()

	used := map[string]bool{}
	dirKey := strings.ToLower(it.Dir)
	if dirUsed != nil && dirUsed[dirKey] != nil {
		used = dirUsed[dirKey]
	} else if objs, err := fs.List(ctx, it.Dir, &fs.ListArgs{NoLog: true}); err == nil {
		for _, o := range objs {
			used[strings.ToLower(o.GetName())] = true
		}
		if dirUsed != nil {
			dirUsed[dirKey] = used
		}
	} else {
		return false
	}

	curName := it.Name
	renamed := false
	if target != curName {
		if !used[strings.ToLower(target)] {
			if err := fs.Rename(ctx, stdpath.Join(it.Dir, curName), target); err == nil {
				delete(used, strings.ToLower(curName))
				used[strings.ToLower(target)] = true
				adultStore().Renamed(it.Dir, curName, target)
				curName = target
				renamed = true
			}
		}
	}

	// If this entry is a release folder, also standardize the single main video inside it.
	if it.IsDir {
		folderPath := stdpath.Join(it.Dir, curName)
		if subObjs, err := fs.List(ctx, folderPath, &fs.ListArgs{NoLog: true}); err == nil {
			cleanAdultDirObjects(ctx, folderPath, subObjs, false)
			var mainVid model.Obj
			vidCount := 0
			subUsed := map[string]bool{}
			for _, o := range subObjs {
				if o.IsDir() {
					continue
				}
				subUsed[strings.ToLower(o.GetName())] = true
				if ppeelist.IsVideo(o.GetName()) {
					vidCount++
					if mainVid == nil || o.GetSize() > mainVid.GetSize() {
						mainVid = o
					}
				}
			}
			if mainVid != nil && (vidCount == 1 || mainVid.GetSize() >= 150<<20) {
				ext := stdpath.Ext(mainVid.GetName())
				vidTarget := curName + ext
				if vidTarget != mainVid.GetName() && !subUsed[strings.ToLower(vidTarget)] {
					if err := fs.Rename(ctx, stdpath.Join(folderPath, mainVid.GetName()), vidTarget); err == nil {
						renamed = true
					}
				}
			}
		}
	}
	return renamed
}

func autoRenameAdultLibrary(ctx context.Context) int {
	items := adultStore().Library()
	dirUsed := map[string]map[string]bool{}
	done := 0
	for _, it := range items {
		if ctx.Err() != nil {
			break
		}
		if it.Code != "" && !it.Scraped && !it.None {
			continue
		}
		if autoRenameAdultItem(ctx, it, dirUsed) {
			done++
			select {
			case <-ctx.Done():
				return done
			case <-time.After(120 * time.Millisecond):
			}
		}
	}
	return done
}

// PpeelistAdultScan: POST /api/tgvio/adult/scan — scans configured adult paths (1 level deep + subfolders)
// and queues background auto-scraping without hitting TMDB.
func PpeelistAdultScan(c *gin.Context) {
	user, ok := requireAdultUnlocked(c)
	if !ok {
		return
	}
	cfg := adultStore().Config()
	ctx, cancel := context.WithTimeout(c.Request.Context(), 25*time.Second)
	defer cancel()

	visible := make([]string, 0, len(cfg.Paths))
	for _, root := range cfg.Paths {
		if _, ok := user.ShowPath(root); ok {
			visible = append(visible, root)
		}
	}
	scanned := scanAdultPaths(ctx, visible)
	common.SuccessResp(c, gin.H{"scanned": scanned, "stats": adultStore().Stats()})
}

// observeAdultObjects incrementally indexes any newly added videos seen during
// normal directory listing (/api/fs/list) with zero extra 115 API calls, and
// cleans ad/junk files in the background if any are present.
func observeAdultObjects(dir string, objs []model.Obj) {
	st := adultStore()
	cfg := st.Config()
	if !cfg.Enabled || !st.Covers(dir) || isInternalAdultDir(dir) {
		return
	}
	isRoot := isAdultRootPath(dir, cfg.Paths)
	objsCopy := append([]model.Obj(nil), objs...)
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		cleanAdultDirObjects(ctx, dir, objsCopy, isRoot)
	}()
	var mainVideoSize int64
	for _, o := range objs {
		if !o.IsDir() && ppeelist.IsVideo(o.GetName()) && o.GetSize() > mainVideoSize {
			mainVideoSize = o.GetSize()
		}
	}
	for _, o := range objs {
		name := o.GetName()
		if o.IsDir() {
			if isInternalAdultDir(name) || strings.EqualFold(name, "_thumbnails") {
				continue
			}
			if code, _ := ppeelist.ParseAdultCode(name); code != "" {
				st.IndexFile(dir, name, true, o.GetSize())
			}
		} else if ppeelist.IsVideo(name) {
			if !isRoot && ppeelist.IsAdultAdVideo(name, o.GetSize(), mainVideoSize) {
				continue
			}
			st.IndexFile(dir, name, false, o.GetSize())
		}
	}
}

var (
	adultInitialScanDone bool
	adultCheckMu         sync.Mutex
	adultLastCheck       time.Time
)

// checkAdultNewFiles does a throttled (at most once per 2 min) non-blocking
// incremental check when the user opens /@private so newly finished offline
// downloads are automatically picked up without blind periodic polling.
func checkAdultNewFiles(paths []string) {
	if len(paths) == 0 {
		return
	}
	adultCheckMu.Lock()
	if time.Since(adultLastCheck) < 2*time.Minute {
		adultCheckMu.Unlock()
		return
	}
	adultLastCheck = time.Now()
	adultCheckMu.Unlock()

	pathsCopy := append([]string(nil), paths...)
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
		defer cancel()
		scanAdultPaths(ctx, pathsCopy)
	}()
}

// autoScanAdultInitial runs a one-time scan after startup ONLY if paths are
// configured and the adult index is still empty (no blind periodic polling).
func autoScanAdultInitial() {
	if adultInitialScanDone {
		return
	}
	cfg := adultStore().Config()
	if !cfg.Enabled || len(cfg.Paths) == 0 {
		return
	}
	adultInitialScanDone = true
	if adultStore().Stats().Total > 0 {
		go func() {
			time.Sleep(15 * time.Second)
			prewarmAdultStoryboards()
		}()
		return
	}
	paths := append([]string(nil), cfg.Paths...)
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
		defer cancel()
		scanAdultPaths(ctx, paths)
	}()
}

// PpeelistAdultSearch: POST /api/tgvio/adult/search {q} — manual metadata lookup by release code.
func PpeelistAdultSearch(c *gin.Context) {
	if _, ok := requireAdultUnlocked(c); !ok {
		return
	}
	var req struct {
		Query string `json:"q"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.Query) == "" {
		common.ErrorStrResp(c, "query is required", 400)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 12*time.Second)
	defer cancel()
	results, err := adultStore().ScrapeCode(ctx, req.Query)
	if err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	if results == nil {
		results = []ppeelist.AdultMeta{}
	}
	common.SuccessResp(c, gin.H{"results": results})
}

// PpeelistAdultSet: POST /api/tgvio/adult/set {key, meta} — manually bind metadata to an item.
func PpeelistAdultSet(c *gin.Context) {
	user, ok := requireAdultUnlocked(c)
	if !ok {
		return
	}
	var req struct {
		Key  string          `json:"key"`
		Meta ppeelist.AdultMeta `json:"meta"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || req.Key == "" {
		common.ErrorStrResp(c, "key and meta are required", 400)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
	defer cancel()
	it, err := adultStore().ApplyMeta(ctx, req.Key, req.Meta, true)
	if err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	common.SuccessResp(c, gin.H{"item": toAdultView(user, *it)})
}

// PpeelistAdultItemEnrich: POST /api/tgvio/adult/item/enrich {key}
func PpeelistAdultItemEnrich(c *gin.Context) {
	user, ok := requireAdultUnlocked(c)
	if !ok {
		return
	}
	var req struct {
		Key string `json:"key"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.Key) == "" {
		common.ErrorStrResp(c, "key is required", 400)
		return
	}
	it, exists := adultStore().Get(req.Key)
	if !exists {
		common.ErrorStrResp(c, "item not found", 404)
		return
	}
	if _, visible := user.ShowPath(it.Dir); !visible {
		common.ErrorStrResp(c, "item not found", 404)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 12*time.Second)
	defer cancel()
	updated, err := adultStore().EnrichItem(ctx, req.Key)
	if err != nil || updated == nil {
		common.SuccessResp(c, gin.H{"item": toAdultView(user, it)})
		return
	}
	common.SuccessResp(c, gin.H{"item": toAdultView(user, *updated)})
}

// PpeelistAdultImage: GET /api/tgvio/adult/image/:file — strictly authenticated & unlocked cover image server.
func PpeelistAdultImage(c *gin.Context) {
	if _, ok := requireAdultImageUnlocked(c); !ok {
		return
	}
	p, ok := adultStore().ImagePath(c.Param("file"))
	if !ok {
		c.Status(http.StatusNotFound)
		return
	}
	c.Header("Cache-Control", "private, max-age=86400")
	c.File(p)
}

// PpeelistAdultThumb: GET /api/tgvio/adult/thumb?code=XXX — on-demand cached cover thumbnail
// for adult resource search results, strictly gated by vault unlock.
func PpeelistAdultThumb(c *gin.Context) {
	if _, ok := requireAdultImageUnlocked(c); !ok {
		return
	}
	code := strings.TrimSpace(c.Query("code"))
	if code == "" {
		c.Status(http.StatusNotFound)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
	defer cancel()
	p, ok := adultStore().ResolveCodeThumb(ctx, code)
	if !ok {
		c.Status(http.StatusNotFound)
		return
	}
	c.Header("Cache-Control", "private, max-age=86400")
	c.File(p)
}

// PpeelistAdultResourceSearch: POST /api/tgvio/adult/resources/search {q}
func PpeelistAdultResourceSearch(c *gin.Context) {
	if _, ok := requireAdultUnlocked(c); !ok {
		return
	}
	runAdultResourceSearch(c)
}

// PpeelistAdultAdminResourceSearch: POST /api/admin/tgvio/adult/resources/search {q}
func PpeelistAdultAdminResourceSearch(c *gin.Context) {
	runAdultResourceSearch(c)
}

func runAdultResourceSearch(c *gin.Context) {
	var req struct {
		Query string `json:"q"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	res, err := adultStore().SearchAdultResources(c.Request.Context(), req.Query)
	if err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	common.SuccessResp(c, res)
}

// PpeelistAdultRenamePlan: POST /api/tgvio/adult/rename/plan {with_actor}
func PpeelistAdultRenamePlan(c *gin.Context) {
	user, ok := requireAdultUnlocked(c)
	if !ok {
		return
	}
	var req struct {
		WithActor bool `json:"with_actor"`
	}
	_ = c.ShouldBindJSON(&req)
	items := adultStore().Library()
	// Track existing & planned names per directory so duplicate variants of the same code
	// never collide during rename.
	usedByDir := map[string]map[string]bool{}
	for _, it := range items {
		k := strings.ToLower(it.Dir)
		if usedByDir[k] == nil {
			usedByDir[k] = map[string]bool{}
		}
		usedByDir[k][strings.ToLower(it.Name)] = true
	}
	steps := make([]ppeelist.AdultRenameStep, 0)
	for _, it := range items {
		shownDir, visible := user.ShowPath(it.Dir)
		if !visible || it.Code == "" {
			continue
		}
		target := ppeelist.BuildAdultRenameName(it, req.WithActor)
		if target == "" || target == it.Name {
			continue
		}
		dirKey := strings.ToLower(it.Dir)
		if usedByDir[dirKey][strings.ToLower(target)] {
			continue
		}
		usedByDir[dirKey][strings.ToLower(target)] = true
		steps = append(steps, ppeelist.AdultRenameStep{
			Dir:     shownDir,
			OldName: it.Name,
			NewName: target,
			Code:    it.Code,
		})
	}
	common.SuccessResp(c, gin.H{"steps": steps})
}

// PpeelistAdultRenameApply: POST /api/tgvio/adult/rename/apply {steps}
func PpeelistAdultRenameApply(c *gin.Context) {
	user, ok := requireAdultUnlocked(c)
	if !ok {
		return
	}
	var req struct {
		Steps []ppeelist.AdultRenameStep `json:"steps"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	done := 0
	var errsList []string
	for _, st := range req.Steps {
		realDir, err := user.JoinPath(st.Dir)
		if err != nil || !adultStore().Covers(realDir) {
			errsList = append(errsList, st.OldName+": outside adult library")
			continue
		}
		if err := fs.Rename(c.Request.Context(), stdpath.Join(realDir, st.OldName), st.NewName); err != nil {
			errsList = append(errsList, st.OldName+": "+err.Error())
			continue
		}
		adultStore().Renamed(realDir, st.OldName, st.NewName)
		done++
	}
	common.SuccessResp(c, gin.H{"done": done, "errors": errsList})
}

// PpeelistAdultAdmin: GET/POST /api/admin/tgvio/adult — admin configuration for the private adult library.
func PpeelistAdultAdmin(c *gin.Context) {
	if c.Request.Method == http.MethodPost {
		var req struct {
			Enabled       *bool    `json:"enabled"`
			Paths         []string `json:"paths"`
			HideNav       *bool    `json:"hide_nav"`
			Blur          *bool    `json:"blur"`
			Aspect        string   `json:"aspect"`
			AutoScrape    *bool    `json:"auto_scrape"`
			AutoRename    *bool    `json:"auto_rename"`
			ScrapeProxy     *string  `json:"scrape_proxy"`
			MetaTubeURL     *string  `json:"metatube_url"`
			MetaTubeToken   *string  `json:"metatube_token"`
			NewPassword     *string  `json:"new_password"`
			PasswordEnabled *bool    `json:"password_enabled"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			common.ErrorResp(c, err, 400)
			return
		}
		cfg := adultStore().Config()
		if req.Enabled != nil {
			cfg.Enabled = *req.Enabled
		}
		if req.Paths != nil {
			cfg.Paths = req.Paths
		}
		if req.HideNav != nil {
			v := *req.HideNav
			cfg.HideNav = &v
		}
		if req.Blur != nil {
			cfg.Blur = req.Blur
		}
		if req.Aspect != "" {
			cfg.Aspect = req.Aspect
		}
		if req.AutoScrape != nil {
			cfg.AutoScrape = req.AutoScrape
		}
		if req.AutoRename != nil {
			cfg.AutoRename = req.AutoRename
		}
		if req.ScrapeProxy != nil {
			cfg.ScrapeProxy = strings.TrimSpace(*req.ScrapeProxy)
		}
		if req.MetaTubeURL != nil {
			cfg.MetaTubeURL = *req.MetaTubeURL
		}
		if req.MetaTubeToken != nil {
			cfg.MetaTubeToken = *req.MetaTubeToken
		}
		if req.PasswordEnabled != nil {
			cfg.PasswordEnabled = req.PasswordEnabled
		}
		if err := adultStore().SaveConfig(cfg); err != nil {
			common.ErrorResp(c, err, 400)
			return
		}
		if req.PasswordEnabled != nil {
			adultStore().RevokeAllSessions()
		}
		if req.NewPassword != nil {
			if err := adultStore().SetPassword(*req.NewPassword); err != nil {
				common.ErrorResp(c, err, 400)
				return
			}
		}
		if cfg.Enabled && len(cfg.Paths) > 0 && (req.Paths != nil || req.Enabled != nil) {
			pathsCopy := append([]string(nil), cfg.Paths...)
			go func() {
				ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
				defer cancel()
				scanAdultPaths(ctx, pathsCopy)
			}()
		}
	}
	cfg := adultStore().Config()
	paths := cfg.Paths
	if paths == nil {
		paths = []string{}
	}
	common.SuccessResp(c, gin.H{
		"config": gin.H{
			"enabled":          cfg.Enabled,
			"paths":            paths,
			"has_password":     cfg.PasswordActive(),
			"password_enabled": cfg.PasswordActive(),
			"password_set":     cfg.PasswordHash != "",
			"hide_nav":         cfg.HideNavEnabled(),
			"blur":             cfg.BlurEnabled(),
			"aspect":           cfg.EffectiveAspect(),
			"auto_scrape":      cfg.AutoScrapeEnabled(),
			"auto_rename":      cfg.AutoRenameEnabled(),
			"scrape_proxy":     cfg.ScrapeProxy,
			"metatube_url":     cfg.MetaTubeURL,
			"metatube_token":   cfg.MetaTubeToken != "",
			"javdb_host":       cfg.JavDBHost,
			"javdb_accounts":   adultStore().ListJavDBAccounts(),
		},
		"stats": adultStore().Stats(),
	})
}

// PpeelistAdultAdminReset: POST /api/admin/tgvio/adult/reset
func PpeelistAdultAdminReset(c *gin.Context) {
	n := adultStore().Reset()
	common.SuccessResp(c, gin.H{"cleared": n})
}

// PpeelistAdultAdminScan: POST /api/admin/tgvio/adult/scan — office-safe scan trigger
// from Settings that returns only numeric statistics (no titles or covers).
func PpeelistAdultAdminScan(c *gin.Context) {
	cfg := adultStore().Config()
	if !cfg.Enabled || len(cfg.Paths) == 0 {
		common.SuccessResp(c, gin.H{"scanned": 0, "stats": adultStore().Stats()})
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 90*time.Second)
	defer cancel()
	scanned := scanAdultPaths(ctx, cfg.Paths)
	common.SuccessResp(c, gin.H{"scanned": scanned, "stats": adultStore().Stats()})
}

func PpeelistAdultFolder(c *gin.Context) {
	user, ok := requireAdultUnlocked(c)
	if !ok {
		return
	}
	var req struct {
		Key    string `json:"key"`
		Folder string `json:"folder"`
		Add    *bool  `json:"add"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || req.Add == nil || strings.TrimSpace(req.Folder) == "" || len([]rune(req.Folder)) > 32 {
		common.ErrorStrResp(c, "invalid membership", 400)
		return
	}
	it, found := adultStore().Get(req.Key)
	if !found || toAdultView(user, it) == nil || !adultStore().SetFolder(req.Key, req.Folder, *req.Add) {
		common.ErrorStrResp(c, "item not found", 404)
		return
	}
	common.SuccessResp(c, gin.H{"ok": true})
}

// PpeelistAdultStar: POST /api/tgvio/adult/star {key, starred}
func PpeelistAdultStar(c *gin.Context) {
	user, ok := requireAdultUnlocked(c)
	if !ok {
		return
	}
	var req struct {
		Key     string `json:"key"`
		Starred bool   `json:"starred"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || req.Key == "" {
		common.ErrorStrResp(c, "key is required", 400)
		return
	}
	it, found := adultStore().SetStar(req.Key, req.Starred)
	if !found {
		common.ErrorStrResp(c, "item not found", 404)
		return
	}
	common.SuccessResp(c, gin.H{"item": toAdultView(user, *it)})
}

// PpeelistAdultProgress: POST /api/tgvio/adult/progress {key, path, pos, dur}
// Isolated watch progress for the private library (never touches main progress or Trakt).
func PpeelistAdultProgress(c *gin.Context) {
	user, ok := requireAdultUnlocked(c)
	if !ok {
		return
	}
	var req struct {
		Key  string  `json:"key"`
		Path string  `json:"path"`
		Pos  float64 `json:"pos"`
		Dur  float64 `json:"dur"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	key := req.Key
	if key == "" && req.Path != "" {
		if realPath, err := user.JoinPath(req.Path); err == nil {
			key = realPath
		}
	}
	if key == "" {
		common.ErrorStrResp(c, "key or path is required", 400)
		return
	}
	it, found := adultStore().SetProgress(key, req.Pos, req.Dur)
	if !found {
		common.SuccessResp(c, gin.H{"ok": false})
		return
	}
	common.SuccessResp(c, gin.H{"ok": true, "item": toAdultView(user, *it)})
}

// PpeelistAdultProgressClear: POST /api/tgvio/adult/progress/clear {keys?: string[]}
func PpeelistAdultProgressClear(c *gin.Context) {
	if _, ok := requireAdultUnlocked(c); !ok {
		return
	}
	var req struct {
		Keys []string `json:"keys"`
	}
	_ = c.ShouldBindJSON(&req)
	cleared := adultStore().ClearProgress(req.Keys)
	common.SuccessResp(c, gin.H{"cleared": cleared})
}

// PpeelistAdultBookmarks: POST /api/tgvio/adult/bookmarks {key, path, bookmarks}
func PpeelistAdultBookmarks(c *gin.Context) {
	user, ok := requireAdultUnlocked(c)
	if !ok {
		return
	}
	var req struct {
		Key       string                `json:"key"`
		Path      string                `json:"path"`
		Bookmarks []ppeelist.AdultBookmark `json:"bookmarks"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	key := req.Key
	if key == "" && req.Path != "" {
		if realPath, err := user.JoinPath(req.Path); err == nil {
			key = realPath
		}
	}
	if key == "" {
		common.ErrorStrResp(c, "key or path is required", 400)
		return
	}
	it, found := adultStore().SetBookmarks(key, req.Bookmarks)
	if !found {
		common.ErrorStrResp(c, "item not found", 404)
		return
	}
	common.SuccessResp(c, gin.H{"item": toAdultView(user, *it)})
}

// PpeelistAdultDuplicates: GET /api/tgvio/adult/duplicates
func PpeelistAdultDuplicates(c *gin.Context) {
	user, ok := requireAdultUnlocked(c)
	if !ok {
		return
	}
	groups := adultStore().DuplicateGroups()
	out := make([][]*adultItemView, 0, len(groups))
	for _, g := range groups {
		views := make([]*adultItemView, 0, len(g))
		for _, it := range g {
			if v := toAdultView(user, it); v != nil {
				views = append(views, v)
			}
		}
		if len(views) >= 2 {
			out = append(out, views)
		}
	}
	common.SuccessResp(c, gin.H{"groups": out})
}

// PpeelistAdultDelete: POST /api/tgvio/adult/delete {key}
func PpeelistAdultDelete(c *gin.Context) {
	user, ok := requireAdultUnlocked(c)
	if !ok {
		return
	}
	var req struct {
		Key string `json:"key"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || req.Key == "" {
		common.ErrorStrResp(c, "key is required", 400)
		return
	}
	it, found := adultStore().Get(req.Key)
	if !found {
		common.ErrorStrResp(c, "item not found", 404)
		return
	}
	if _, visible := user.ShowPath(it.Dir); !visible || !adultStore().Covers(it.Dir) {
		common.ErrorStrResp(c, "forbidden", 403)
		return
	}
	if err := fs.Remove(c.Request.Context(), stdpath.Join(it.Dir, it.Name)); err != nil {
		common.ErrorResp(c, err, 500)
		return
	}
	adultStore().Remove(req.Key)
	common.SuccessResp(c, gin.H{"removed": req.Key})
}

type adultOrganizeStep struct {
	Kind       string `json:"kind"` // "flatten" | "actor_archive"
	Key        string `json:"key"`
	Code       string `json:"code,omitempty"`
	FromDir    string `json:"from_dir"`
	FromName   string `json:"from_name"`
	ToDir      string `json:"to_dir"`
	ToName     string `json:"to_name"`
	Actor      string `json:"actor,omitempty"`
	InnerVideo string `json:"inner_video,omitempty"`
}

// PpeelistAdultOrganizePlan: POST /api/tgvio/adult/organize/plan {flatten, by_actor}
func PpeelistAdultOrganizePlan(c *gin.Context) {
	user, ok := requireAdultUnlocked(c)
	if !ok {
		return
	}
	var req struct {
		Flatten bool `json:"flatten"`
		ByActor bool `json:"by_actor"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		req.Flatten = true
		req.ByActor = true
	}
	cfg := adultStore().Config()
	items := adultStore().Library()
	ctx, cancel := context.WithTimeout(c.Request.Context(), 25*time.Second)
	defer cancel()

	// Collect existing top-level non-code subfolders under each root (candidate actor folders).
	rootSubfolders := map[string][]string{}
	for _, root := range cfg.Paths {
		cr := stdpath.Clean(root)
		if objs, err := fs.List(ctx, cr, &fs.ListArgs{NoLog: true}); err == nil {
			for _, o := range objs {
				if o.IsDir() && !isInternalAdultDir(o.GetName()) {
					if code, _ := ppeelist.ParseAdultCode(o.GetName()); code == "" {
						rootSubfolders[cr] = append(rootSubfolders[cr], o.GetName())
					}
				}
			}
		}
	}

	steps := make([]adultOrganizeStep, 0)
	// 1. Single-video release folder flattening
	if req.Flatten {
		for _, it := range items {
			if !it.IsDir {
				continue
			}
			shownDir, visible := user.ShowPath(it.Dir)
			if !visible {
				continue
			}
			folderPath := stdpath.Join(it.Dir, it.Name)
			subObjs, err := fs.List(ctx, folderPath, &fs.ListArgs{NoLog: true})
			if err != nil {
				continue
			}
			var videos []model.Obj
			hasSubdir := false
			for _, o := range subObjs {
				if o.IsDir() {
					if !isInternalAdultDir(o.GetName()) {
						hasSubdir = true
					}
					continue
				}
				if ppeelist.IsVideo(o.GetName()) {
					videos = append(videos, o)
				}
			}
			if hasSubdir || len(videos) != 1 {
				continue
			}
			vidName := videos[0].GetName()
			steps = append(steps, adultOrganizeStep{
				Kind:       "flatten",
				Key:        it.Key,
				Code:       it.Code,
				FromDir:    shownDir,
				FromName:   it.Name,
				ToDir:      shownDir,
				ToName:     vidName,
				InnerVideo: vidName,
			})
		}
	}

	// 2. Auto-archive root-level items into actor folders (matching existing folders like 八卦海 <-> 八掛うみ).
	if req.ByActor {
		for _, it := range items {
			if len(it.Actors) == 0 || it.Actors[0] == "" {
				continue
			}
			cleanDir := stdpath.Clean(it.Dir)
			if !isAdultRootPath(cleanDir, cfg.Paths) {
				continue
			}
			shownRoot, visible := user.ShowPath(cleanDir)
			if !visible {
				continue
			}
			primaryActor := it.Actors[0]
			folder := ppeelist.MatchActorFolder(primaryActor, rootSubfolders[cleanDir])
			if folder == "" {
				folder = ppeelist.SafeName(primaryActor)
			}
			if folder == "" {
				continue
			}
			steps = append(steps, adultOrganizeStep{
				Kind:     "actor_archive",
				Key:      it.Key,
				Code:     it.Code,
				FromDir:  shownRoot,
				FromName: it.Name,
				ToDir:    stdpath.Join(shownRoot, folder),
				ToName:   it.Name,
				Actor:    primaryActor,
			})
		}
	}
	common.SuccessResp(c, gin.H{"steps": steps})
}

// PpeelistAdultOrganizeApply: POST /api/tgvio/adult/organize/apply {steps}
func PpeelistAdultOrganizeApply(c *gin.Context) {
	user, ok := requireAdultUnlocked(c)
	if !ok {
		return
	}
	var req struct {
		Steps []adultOrganizeStep `json:"steps"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	ctx := c.Request.Context()
	done := 0
	var errsList []string
	for _, st := range req.Steps {
		realFromDir, err1 := user.JoinPath(st.FromDir)
		realToDir, err2 := user.JoinPath(st.ToDir)
		if err1 != nil || err2 != nil || !adultStore().Covers(realFromDir) || !adultStore().Covers(realToDir) {
			errsList = append(errsList, st.FromName+": outside adult library")
			continue
		}
		if st.Kind == "flatten" {
			folderPath := stdpath.Join(realFromDir, st.FromName)
			subObjs, err := fs.List(ctx, folderPath, &fs.ListArgs{NoLog: true})
			if err != nil {
				errsList = append(errsList, st.FromName+": "+err.Error())
				continue
			}
			movedMain := false
			for _, o := range subObjs {
				if o.IsDir() {
					continue
				}
				name := o.GetName()
				if ppeelist.IsVideo(name) || ppeelist.IsAdultSubtitle(name) {
					if _, err := fs.Move(ctx, stdpath.Join(folderPath, name), realToDir); err != nil {
						errsList = append(errsList, name+": "+err.Error())
						continue
					}
					if name == st.InnerVideo || ppeelist.IsVideo(name) {
						movedMain = true
					}
				}
			}
			if movedMain {
				_ = fs.Remove(ctx, folderPath)
				adultStore().Moved(realFromDir, st.FromName, realToDir, st.ToName, false)
				done++
			}
		} else if st.Kind == "actor_archive" {
			// Ensure target actor directory exists.
			if _, err := fs.Get(ctx, realToDir, &fs.GetArgs{NoLog: true}); err != nil {
				if mkErr := fs.MakeDir(ctx, realToDir); mkErr != nil {
					errsList = append(errsList, st.FromName+": "+mkErr.Error())
					continue
				}
			}
			it, exists := adultStore().Get(st.Key)
			srcName := st.FromName
			srcDir := realFromDir
			isDir := false
			if exists {
				srcDir = it.Dir
				srcName = it.Name
				isDir = it.IsDir
			}
			if _, err := fs.Move(ctx, stdpath.Join(srcDir, srcName), realToDir); err != nil {
				errsList = append(errsList, srcName+": "+err.Error())
				continue
			}
			adultStore().Moved(srcDir, srcName, realToDir, srcName, isDir)
			done++
		}
	}
	common.SuccessResp(c, gin.H{"done": done, "errors": errsList})
}

// PpeelistAdultStoryboard: GET /api/tgvio/adult/storyboard?key=...
func PpeelistAdultStoryboard(c *gin.Context) {
	if _, ok := requireAdultUnlocked(c); !ok {
		return
	}
	key := strings.TrimSpace(c.Query("key"))
	if key == "" {
		common.ErrorStrResp(c, "key is required", 400)
		return
	}
	it, found := adultStore().Get(key)
	if !found {
		common.ErrorStrResp(c, "item not found", 404)
		return
	}
	targetDir := it.Dir
	if it.IsDir {
		targetDir = stdpath.Join(it.Dir, it.Name)
	}
	storage, actual, err := op.GetStorageAndActualPath(targetDir)
	cloud, isCloud := storage.(ppeelist.CloudVideo)
	if err != nil || !isCloud {
		common.SuccessResp(c, gin.H{"ready": false, "pending": false, "frames": []any{}})
		return
	}
	objs, err := op.List(c.Request.Context(), storage, actual, model.ListArgs{})
	if err != nil {
		common.SuccessResp(c, gin.H{"ready": false, "pending": false, "frames": []any{}})
		return
	}
	var obj model.Obj
	if it.IsDir {
		for _, o := range objs {
			if !o.IsDir() && ppeelist.IsVideo(o.GetName()) && (obj == nil || o.GetSize() > obj.GetSize()) {
				obj = o
			}
		}
	} else {
		for _, o := range objs {
			if !o.IsDir() && o.GetName() == it.Name {
				obj = o
				break
			}
		}
	}
	if obj == nil {
		common.SuccessResp(c, gin.H{"ready": false, "pending": false, "frames": []any{}})
		return
	}
	sbKey := ppeelist.ThumbKey(storage.GetStorage().ID, stdpath.Join(actual, obj.GetName()), obj.GetSize(), obj.ModTime())
	meta, pending := ppeelist.Storyboards(flags.DataDir).Want(sbKey, cloud, obj)
	if meta == nil {
		common.SuccessResp(c, gin.H{"ready": false, "pending": pending, "frames": []any{}})
		return
	}
	type frameOut struct {
		Idx int     `json:"idx"`
		At  float64 `json:"at"`
		URL string  `json:"url"`
	}
	frames := make([]frameOut, 0, len(meta.Frames))
	for _, f := range meta.Frames {
		frames = append(frames, frameOut{
			Idx: f.Idx,
			At:  f.At,
			URL: "/api/ppeelist/adult/storyboard/" + sbKey + "/" + strconv.Itoa(f.Idx),
		})
	}
	common.SuccessResp(c, gin.H{"ready": true, "pending": false, "dur": meta.Dur, "frames": frames})
}

// PpeelistAdultStoryboardFrame: GET /api/tgvio/adult/storyboard/:hash/:idx
func PpeelistAdultStoryboardFrame(c *gin.Context) {
	if _, ok := requireAdultImageUnlocked(c); !ok {
		return
	}
	idx, err := strconv.Atoi(c.Param("idx"))
	if err != nil {
		c.Status(http.StatusNotFound)
		return
	}
	p, ok := ppeelist.Storyboards(flags.DataDir).FrameFile(c.Param("hash"), idx)
	if !ok {
		c.Status(http.StatusNotFound)
		return
	}
	c.Header("Cache-Control", "private, max-age=86400")
	c.File(p)
}

// PpeelistAdultSubtitlesSearch: POST /api/tgvio/adult/subtitles/search {code}
func PpeelistAdultSubtitlesSearch(c *gin.Context) {
	if _, ok := requireAdultUnlocked(c); !ok {
		return
	}
	var req struct {
		Code string `json:"code"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.Code) == "" {
		common.ErrorStrResp(c, "code is required", 400)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
	defer cancel()
	hits, err := adultStore().SearchAdultSubtitles(ctx, req.Code)
	if err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	common.SuccessResp(c, gin.H{"items": hits})
}

// PpeelistAdultSubtitlesSave: POST /api/tgvio/adult/subtitles/save {key, url}
func PpeelistAdultSubtitlesSave(c *gin.Context) {
	user, ok := requireAdultUnlocked(c)
	if !ok {
		return
	}
	var req struct {
		Key string `json:"key"`
		URL string `json:"url"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || req.Key == "" || req.URL == "" {
		common.ErrorStrResp(c, "key and url are required", 400)
		return
	}
	it, found := adultStore().Get(req.Key)
	if !found {
		common.ErrorStrResp(c, "item not found", 404)
		return
	}
	if _, visible := user.ShowPath(it.Dir); !visible || !adultStore().Covers(it.Dir) {
		common.ErrorStrResp(c, "forbidden", 403)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 20*time.Second)
	defer cancel()
	data, err := adultStore().DownloadAdultSubtitle(ctx, req.URL)
	if err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	targetDir := it.Dir
	baseVideo := it.Name
	if it.IsDir {
		targetDir = stdpath.Join(it.Dir, it.Name)
		if objs, err := fs.List(ctx, targetDir, &fs.ListArgs{NoLog: true}); err == nil {
			var best model.Obj
			for _, o := range objs {
				if !o.IsDir() && ppeelist.IsVideo(o.GetName()) && (best == nil || o.GetSize() > best.GetSize()) {
					best = o
				}
			}
			if best != nil {
				baseVideo = best.GetName()
			}
		}
	}
	stem := strings.TrimSuffix(baseVideo, stdpath.Ext(baseVideo))
	ext := ".srt"
	lowerURL := strings.ToLower(req.URL)
	switch {
	case strings.Contains(lowerURL, ".ass"):
		ext = ".ass"
	case strings.Contains(lowerURL, ".ssa"):
		ext = ".ssa"
	case strings.Contains(lowerURL, ".vtt"):
		ext = ".vtt"
	}
	subName := stem + ".zh" + ext
	file := &stream.FileStream{
		Obj:      &model.Object{Name: subName, Size: int64(len(data)), Modified: time.Now()},
		Reader:   bytes.NewReader(data),
		Mimetype: "text/plain",
	}
	if err := fs.PutDirectly(ctx, targetDir, file); err != nil {
		common.ErrorResp(c, err, 500)
		return
	}
	adultStore().MarkItemHasSubtitle(req.Key)
	common.SuccessResp(c, gin.H{"name": subName})
}

// PpeelistAdultPlay: GET /api/tgvio/adult/play?key=...
// Resolves the exact playable video (dir + name, diving into release folders when needed)
// and provides the nearest folder password for the already-unlocked vault user so the
// native Viewer can play directly from /@private without extra folder-password prompts.
func PpeelistAdultPlay(c *gin.Context) {
	user, ok := requireAdultUnlocked(c)
	if !ok {
		return
	}
	key := strings.TrimSpace(c.Query("key"))
	if key == "" {
		common.ErrorStrResp(c, "key is required", 400)
		return
	}
	it, found := adultStore().Get(key)
	if !found {
		common.ErrorStrResp(c, "item not found", 404)
		return
	}
	targetDir := it.Dir
	videoName := it.Name
	if it.IsDir {
		targetDir = stdpath.Join(it.Dir, it.Name)
		objs, err := fs.List(c.Request.Context(), targetDir, &fs.ListArgs{NoLog: true})
		if err != nil {
			common.ErrorResp(c, err, 500)
			return
		}
		var best model.Obj
		for _, o := range objs {
			if !o.IsDir() && ppeelist.IsVideo(o.GetName()) && (best == nil || o.GetSize() > best.GetSize()) {
				best = o
			}
		}
		if best == nil {
			common.ErrorStrResp(c, "no playable video in folder", 404)
			return
		}
		videoName = best.GetName()
	}
	shownDir, visible := user.ShowPath(targetDir)
	if !visible {
		common.ErrorStrResp(c, "forbidden", 403)
		return
	}
	pwd := ""
	if meta, err := op.GetNearestMeta(targetDir); err == nil && meta != nil {
		pwd = meta.Password
	}
	common.SuccessResp(c, gin.H{
		"dir":      shownDir,
		"name":     videoName,
		"password": pwd,
	})
}

// PpeelistAdultDiscover: GET /api/tgvio/adult/discover?category=all|studio|fc2&exclude=...
// Returns randomized trending unowned releases with cover art and official highlight stills.
func PpeelistAdultDiscover(c *gin.Context) {
	if _, ok := requireAdultUnlocked(c); !ok {
		return
	}
	var exclude []string
	if raw := strings.TrimSpace(c.Query("exclude")); raw != "" {
		exclude = strings.Split(raw, ",")
	}
	category := strings.TrimSpace(c.Query("category"))
	ctx, cancel := context.WithTimeout(c.Request.Context(), 18*time.Second)
	defer cancel()
	items, err := adultStore().DiscoverAdult(ctx, exclude, category)
	if err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	if items == nil {
		items = []ppeelist.AdultDiscoverItem{}
	}
	common.SuccessResp(c, gin.H{"items": items})
}

// PpeelistAdultActorWorks: GET /api/tgvio/adult/actor?name=...&page=1
// Finds other releases starring this actor/actress with covers, highlight stills, and owned status.
func PpeelistAdultActorWorks(c *gin.Context) {
	if _, ok := requireAdultUnlocked(c); !ok {
		return
	}
	name := strings.TrimSpace(c.Query("name"))
	if name == "" {
		common.ErrorStrResp(c, "actor name is required", 400)
		return
	}
	page, _ := strconv.Atoi(c.Query("page"))
	if page < 1 {
		page = 1
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 18*time.Second)
	defer cancel()
	items, hasMore, err := adultStore().ActorWorks(ctx, name, page)
	if err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	if items == nil {
		items = []ppeelist.AdultDiscoverItem{}
	}
	common.SuccessResp(c, gin.H{"actor": name, "page": page, "items": items, "has_more": hasMore})
}

// PpeelistAdultFollowsGet: GET /api/tgvio/adult/follows
func PpeelistAdultFollowsGet(c *gin.Context) {
	if _, ok := requireAdultUnlocked(c); !ok {
		return
	}
	common.SuccessResp(c, gin.H{"follows": adultStore().ListFollows()})
}

// PpeelistAdultFollowsAction: POST /api/tgvio/adult/follows {actor, action}
func PpeelistAdultFollowsAction(c *gin.Context) {
	if _, ok := requireAdultUnlocked(c); !ok {
		return
	}
	var req struct {
		Actor  string `json:"actor"`
		Action string `json:"action"` // "add" | "remove" | "check"
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 20*time.Second)
	defer cancel()
	switch req.Action {
	case "add":
		adultStore().AddFollow(req.Actor)
		follows := adultStore().CheckFollows(ctx, false)
		common.SuccessResp(c, gin.H{"follows": follows})
	case "remove":
		follows := adultStore().RemoveFollow(req.Actor)
		common.SuccessResp(c, gin.H{"follows": follows})
	case "check":
		follows := adultStore().CheckFollows(ctx, true)
		common.SuccessResp(c, gin.H{"follows": follows})
	default:
		common.ErrorStrResp(c, "invalid action", 400)
	}
}


func isForbiddenAdultIP(ip net.IP) bool {
	if ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsUnspecified() {
		return true
	}
	if v4 := ip.To4(); v4 != nil {
		if v4[0] == 10 || (v4[0] == 172 && v4[1] >= 16 && v4[1] <= 31) || (v4[0] == 192 && v4[1] == 168) {
			return true
		}
		return false
	}
	return false
}

func isTrustedAdultImageURL(ctx context.Context, raw string) bool {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Scheme != "https" || u.Hostname() == "" {
		return false
	}
	host := strings.ToLower(u.Hostname())
	if host == "localhost" || strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".internal") {
		return false
	}
	if ip := net.ParseIP(host); ip != nil {
		return !isForbiddenAdultIP(ip)
	}
	ips, err := net.DefaultResolver.LookupIP(ctx, "ip", host)
	if err == nil {
		for _, ip := range ips {
			if isForbiddenAdultIP(ip) {
				return false
			}
		}
	}
	return true
}

// PpeelistAdultProxyImage: GET /api/tgvio/adult/proxy-image?u=... — authenticated CDN image proxy with JavDB XOR decoding.
func PpeelistAdultProxyImage(c *gin.Context) {
	if _, ok := requireAdultImageUnlocked(c); !ok {
		return
	}
	rawURL := strings.TrimSpace(c.Query("u"))
	ctx, cancel := context.WithTimeout(c.Request.Context(), 12*time.Second)
	defer cancel()
	if !isTrustedAdultImageURL(ctx, rawURL) {
		c.Status(http.StatusBadRequest)
		return
	}
	p, ok := adultStore().CacheProxyImage(ctx, rawURL)
	if !ok {
		c.Status(http.StatusNotFound)
		return
	}
	c.Header("Cache-Control", "private, max-age=86400")
	c.File(p)
}

// PpeelistAdultActorAvatar: GET /api/tgvio/adult/actor-avatar?name=... — GFriends cached actress portrait.
func PpeelistAdultActorAvatar(c *gin.Context) {
	if _, ok := requireAdultImageUnlocked(c); !ok {
		return
	}
	name := strings.TrimSpace(c.Query("name"))
	if name == "" {
		c.Status(http.StatusNotFound)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 12*time.Second)
	defer cancel()
	p, ok := adultStore().ResolveActorAvatarFile(ctx, name)
	if !ok {
		c.Status(http.StatusNotFound)
		return
	}
	c.Header("Cache-Control", "private, max-age=86400")
	c.File(p)
}

// PpeelistAdultActorsList: GET /api/tgvio/adult/actors — canonical actor cards with alias merging.
func PpeelistAdultActorsList(c *gin.Context) {
	if _, ok := requireAdultUnlocked(c); !ok {
		return
	}
	follows := adultStore().ListFollows()
	followed := make([]string, 0, len(follows))
	for _, f := range follows {
		followed = append(followed, f.Actor)
	}
	actors := adultStore().ListActors(followed)
	common.SuccessResp(c, gin.H{"actors": actors})
}

// PpeelistAdultActorProfile: GET /api/tgvio/adult/actor/profile?name=...
func PpeelistAdultActorProfile(c *gin.Context) {
	if _, ok := requireAdultUnlocked(c); !ok {
		return
	}
	name := strings.TrimSpace(c.Query("name"))
	if name == "" {
		common.ErrorStrResp(c, "name is required", 400)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 12*time.Second)
	defer cancel()
	prof := adultStore().GetActorProfile(ctx, name)
	common.SuccessResp(c, gin.H{"profile": prof})
}

// PpeelistAdultSubtitlesPreview: POST /api/tgvio/adult/subtitles/preview {url, runtime}
func PpeelistAdultSubtitlesPreview(c *gin.Context) {
	if _, ok := requireAdultUnlocked(c); !ok {
		return
	}
	var req struct {
		URL     string `json:"url"`
		Runtime int    `json:"runtime"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.URL) == "" {
		common.ErrorStrResp(c, "url is required", 400)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
	defer cancel()
	preview, err := adultStore().PreviewAdultSubtitle(ctx, req.URL, req.Runtime)
	if err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	common.SuccessResp(c, preview)
}

// PpeelistAdultWishlistGet: GET /api/tgvio/adult/wishlist
func PpeelistAdultWishlistGet(c *gin.Context) {
	if _, ok := requireAdultUnlocked(c); !ok {
		return
	}
	common.SuccessResp(c, gin.H{"items": adultStore().ListWishlist()})
}

// PpeelistAdultWishlistAction: POST /api/tgvio/adult/wishlist {action, code, rule, auto_offline, title, cover_url, actors}
func PpeelistAdultWishlistAction(c *gin.Context) {
	if _, ok := requireAdultUnlocked(c); !ok {
		return
	}
	var req struct {
		Action      string   `json:"action"` // "add" | "remove" | "check"
		Code        string   `json:"code"`
		Rule        string   `json:"rule"`
		AutoOffline *bool    `json:"auto_offline"`
		Title       string   `json:"title"`
		CoverURL    string   `json:"cover_url"`
		Actors      []string `json:"actors"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 25*time.Second)
	defer cancel()
	switch req.Action {
	case "add":
		autoOff := true
		if req.AutoOffline != nil {
			autoOff = *req.AutoOffline
		}
		items := adultStore().AddWish(ctx, req.Code, ppeelist.AdultWishRule(req.Rule), autoOff, req.Title, req.CoverURL, req.Actors)
		common.SuccessResp(c, gin.H{"items": items})
	case "remove":
		items := adultStore().RemoveWish(req.Code)
		common.SuccessResp(c, gin.H{"items": items})
	case "check":
		items := adultStore().CheckWishlist(ctx, true)
		common.SuccessResp(c, gin.H{"items": items})
	default:
		common.ErrorStrResp(c, "invalid action", 400)
	}
}

// PpeelistAdultReverseSearch: POST /api/tgvio/adult/reverse-search (multipart file)
func PpeelistAdultReverseSearch(c *gin.Context) {
	if _, ok := requireAdultUnlocked(c); !ok {
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, (8<<20)+65536)
	fh, err := c.FormFile("file")
	if err != nil {
		common.ErrorStrResp(c, "请上传截图文件", 400)
		return
	}
	f, err := fh.Open()
	if err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, (8<<20)+1))
	if err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	if len(raw) > 8<<20 {
		common.ErrorStrResp(c, "图片不能超过 8MB", 400)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 30*time.Second)
	defer cancel()
	cands, err := adultStore().ReverseSearchImage(ctx, raw)
	if err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	if cands == nil {
		cands = []ppeelist.AdultReverseCandidate{}
	}
	common.SuccessResp(c, gin.H{"candidates": cands})
}

// PpeelistAdultReviews: GET /api/tgvio/adult/reviews?key=...&code=...&javdb_id=...
func PpeelistAdultReviews(c *gin.Context) {
	user, ok := requireAdultUnlocked(c)
	if !ok {
		return
	}
	key := strings.TrimSpace(c.Query("key"))
	code := strings.TrimSpace(c.Query("code"))
	javdbID := strings.TrimSpace(c.Query("javdb_id"))
	if key != "" {
		it, exists := adultStore().Get(key)
		if !exists {
			common.ErrorStrResp(c, "item not found", 404)
			return
		}
		if _, visible := user.ShowPath(it.Dir); !visible {
			common.ErrorStrResp(c, "item not found", 404)
			return
		}
		if code == "" {
			code = it.Code
		}
		if javdbID == "" {
			javdbID = it.JavdbID
		}
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
	defer cancel()
	reviews, lists, err := adultStore().FetchMovieReviewsAndLists(ctx, javdbID, code)
	if err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	if reviews == nil {
		reviews = []ppeelist.AdultMovieReview{}
	}
	if lists == nil {
		lists = []ppeelist.AdultPlaylistMeta{}
	}
	common.SuccessResp(c, gin.H{"reviews": reviews, "related_lists": lists})
}

// PpeelistAdultPlaylist: GET /api/tgvio/adult/playlist?id=...&page=...
func PpeelistAdultPlaylist(c *gin.Context) {
	if _, ok := requireAdultUnlocked(c); !ok {
		return
	}
	id := strings.TrimSpace(c.Query("id"))
	if id == "" {
		common.ErrorStrResp(c, "id is required", 400)
		return
	}
	page, _ := strconv.Atoi(c.DefaultQuery("page", "1"))
	ctx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
	defer cancel()
	detail, err := adultStore().FetchJavDBPlaylist(ctx, id, page)
	if err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	common.SuccessResp(c, detail)
}

// PpeelistAdultAdminJavDBLogin: POST /api/admin/tgvio/adult/javdb/login
func PpeelistAdultAdminJavDBLogin(c *gin.Context) {
	var req struct {
		Username         string `json:"username"`
		Password         string `json:"password"`
		RememberPassword *bool  `json:"remember_password"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	remember := true
	if req.RememberPassword != nil {
		remember = *req.RememberPassword
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
	defer cancel()
	acct, err := adultStore().LoginJavDBAccount(ctx, req.Username, req.Password, remember)
	if err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	common.SuccessResp(c, gin.H{"account": acct, "accounts": adultStore().ListJavDBAccounts()})
}

// PpeelistAdultAdminJavDBRemove: POST /api/admin/tgvio/adult/javdb/remove
func PpeelistAdultAdminJavDBRemove(c *gin.Context) {
	var req struct {
		Username string `json:"username"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.Username) == "" {
		common.ErrorStrResp(c, "username is required", 400)
		return
	}
	common.SuccessResp(c, gin.H{"accounts": adultStore().RemoveJavDBAccount(req.Username)})
}

// PpeelistAdultAdminJavDBProbeHost: POST /api/admin/tgvio/adult/javdb/probe-host
func PpeelistAdultAdminJavDBProbeHost(c *gin.Context) {
	ctx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
	defer cancel()
	host, latMs, err := adultStore().SelectJavDBHost(ctx, true)
	if err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	common.SuccessResp(c, gin.H{"host": host, "latency_ms": latMs})
}
