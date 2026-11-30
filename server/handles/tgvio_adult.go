package handles

import (
	"context"
	"crypto/subtle"
	"net/http"
	stdpath "path"
	"strings"
	"sync"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/setting"
	"github.com/OpenListTeam/OpenList/v4/internal/tgvio"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
)

var adultHookOnce sync.Once

func adultStore() *tgvio.AdultStore {
	st := tgvio.Adult(flags.DataDir)
	adultHookOnce.Do(func() {
		st.SetOnScraped(onAdultItemScraped)
	})
	return st
}

func adultTokenFrom(c *gin.Context) string {
	if tok := strings.TrimSpace(c.GetHeader("X-Adult-Token")); tok != "" {
		return tok
	}
	return strings.TrimSpace(c.Query("at"))
}

func requireAdultUnlocked(c *gin.Context) (*model.User, bool) {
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
	Key      string   `json:"key"`
	Code     string   `json:"code"`
	Name     string   `json:"name"`
	Path     string   `json:"path"`
	Dir      string   `json:"dir"`
	IsDir    bool     `json:"is_dir,omitempty"`
	Size     int64    `json:"size,omitempty"`
	Title    string   `json:"title,omitempty"`
	Date     string   `json:"date,omitempty"`
	Year     int      `json:"year,omitempty"`
	Runtime  int      `json:"runtime,omitempty"`
	Studio   string   `json:"studio,omitempty"`
	Series   string   `json:"series,omitempty"`
	Actors   []string `json:"actors,omitempty"`
	Genres   []string `json:"genres,omitempty"`
	FileTags []string `json:"file_tags,omitempty"`
	Cover    string   `json:"cover,omitempty"`
	Thumb    string   `json:"thumb,omitempty"`
	Source   string   `json:"source,omitempty"`
	Scraped  bool     `json:"scraped,omitempty"`
	At       int64    `json:"at"`
}

func toAdultView(user *model.User, it tgvio.AdultItem) *adultItemView {
	shownDir, visible := user.ShowPath(it.Dir)
	if !visible {
		return nil
	}
	v := &adultItemView{
		Key:      it.Key,
		Code:     it.Code,
		Name:     it.Name,
		Path:     stdpath.Join(shownDir, it.Name),
		Dir:      shownDir,
		IsDir:    it.IsDir,
		Size:     it.Size,
		Title:    it.Title,
		Date:     it.Date,
		Year:     it.Year,
		Runtime:  it.Runtime,
		Studio:   it.Studio,
		Series:   it.Series,
		Actors:   it.Actors,
		Genres:   it.Genres,
		FileTags: it.FileTags,
		Source:   it.Source,
		Scraped:  it.Scraped,
		At:       it.At,
	}
	if it.CoverFile != "" {
		v.Cover = "/api/tgvio/adult/image/" + it.CoverFile
	}
	if it.ThumbFile != "" {
		v.Thumb = "/api/tgvio/adult/image/" + it.ThumbFile
	}
	return v
}

// TgvioAdultStatus: GET /api/tgvio/adult/status — safe status check (exposes no titles or covers when locked).
func TgvioAdultStatus(c *gin.Context) {
	cfg := adultStore().Config()
	user, _ := c.Request.Context().Value(conf.UserKey).(*model.User)
	unlocked := false
	shownPaths := []string{}
	if user != nil {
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
		"enabled":      cfg.Enabled,
		"hide_nav":     cfg.HideNav,
		"has_password": cfg.PasswordHash != "",
		"unlocked":     unlocked,
		"blur":         cfg.BlurEnabled(),
		"aspect":       cfg.EffectiveAspect(),
		"paths":        shownPaths,
	})
}

// TgvioAdultUnlock: POST /api/tgvio/adult/unlock {password}
func TgvioAdultUnlock(c *gin.Context) {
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

// TgvioAdultLock: POST /api/tgvio/adult/lock
func TgvioAdultLock(c *gin.Context) {
	adultStore().Lock(adultTokenFrom(c))
	common.SuccessResp(c, gin.H{"locked": true})
}

// TgvioAdultLibrary: GET /api/tgvio/adult/library
func TgvioAdultLibrary(c *gin.Context) {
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

// adultFallbackThumb asks tgvio.VideoThumbs for a captured frame when an adult
// item has no scraped cover (e.g. MGS amateur codes or non-code videos).
func adultFallbackThumb(ctx context.Context, it tgvio.AdultItem, cache map[string][]model.Obj) (string, bool) {
	targetDir := it.Dir
	if it.IsDir {
		targetDir = stdpath.Join(it.Dir, it.Name)
	}
	storage, actual, err := op.GetStorageAndActualPath(targetDir)
	cloud, isCloud := storage.(tgvio.CloudVideo)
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
			if !o.IsDir() && tgvio.IsVideo(o.GetName()) {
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
	key := tgvio.ThumbKey(storage.GetStorage().ID, stdpath.Join(actual, obj.GetName()), obj.GetSize(), obj.ModTime())
	ready, waiting := tgvio.VideoThumbs(flags.DataDir).Want(key, cloud, obj)
	if ready {
		return "/tgvio/thumb/" + key + ".jpg", false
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
		if strings.HasPrefix(seg, ".") || strings.HasPrefix(seg, "@") {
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
		if !o.IsDir() && tgvio.IsVideo(o.GetName()) && o.GetSize() > mainVideoSize {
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
		if tgvio.IsAdultSubtitle(name) {
			continue
		}
		if tgvio.IsAdultJunkFile(name, !isRoot) {
			toRemove = append(toRemove, name)
			continue
		}
		if !isRoot && tgvio.IsVideo(name) && tgvio.IsAdultAdVideo(name, o.GetSize(), mainVideoSize) {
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
			if !o.IsDir() && tgvio.IsVideo(o.GetName()) && o.GetSize() > mainVideoSize {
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
				code, _ := tgvio.ParseAdultCode(name)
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
			} else if tgvio.IsVideo(name) {
				if depth > 0 && tgvio.IsAdultAdVideo(name, o.GetSize(), mainVideoSize) {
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
	return scanned
}

var adultRenameMu sync.Mutex

func onAdultItemScraped(it tgvio.AdultItem) {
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
func autoRenameAdultItem(ctx context.Context, it tgvio.AdultItem, dirUsed map[string]map[string]bool) bool {
	if isInternalAdultDir(it.Dir) {
		return false
	}
	target := tgvio.BuildAdultRenameName(it, true)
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
				if tgvio.IsVideo(o.GetName()) {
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

// TgvioAdultScan: POST /api/tgvio/adult/scan — scans configured adult paths (1 level deep + subfolders)
// and queues background auto-scraping without hitting TMDB.
func TgvioAdultScan(c *gin.Context) {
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
		if !o.IsDir() && tgvio.IsVideo(o.GetName()) && o.GetSize() > mainVideoSize {
			mainVideoSize = o.GetSize()
		}
	}
	for _, o := range objs {
		name := o.GetName()
		if o.IsDir() {
			if isInternalAdultDir(name) || strings.EqualFold(name, "_thumbnails") {
				continue
			}
			if code, _ := tgvio.ParseAdultCode(name); code != "" {
				st.IndexFile(dir, name, true, o.GetSize())
			}
		} else if tgvio.IsVideo(name) {
			if !isRoot && tgvio.IsAdultAdVideo(name, o.GetSize(), mainVideoSize) {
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
		return
	}
	paths := append([]string(nil), cfg.Paths...)
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
		defer cancel()
		scanAdultPaths(ctx, paths)
	}()
}

// TgvioAdultSearch: POST /api/tgvio/adult/search {q} — manual metadata lookup by release code.
func TgvioAdultSearch(c *gin.Context) {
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
		results = []tgvio.AdultMeta{}
	}
	common.SuccessResp(c, gin.H{"results": results})
}

// TgvioAdultSet: POST /api/tgvio/adult/set {key, meta} — manually bind metadata to an item.
func TgvioAdultSet(c *gin.Context) {
	user, ok := requireAdultUnlocked(c)
	if !ok {
		return
	}
	var req struct {
		Key  string          `json:"key"`
		Meta tgvio.AdultMeta `json:"meta"`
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

// TgvioAdultImage: GET /api/tgvio/adult/image/:file — strictly authenticated & unlocked cover image server.
func TgvioAdultImage(c *gin.Context) {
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

// TgvioAdultThumb: GET /api/tgvio/adult/thumb?code=XXX — on-demand cached cover thumbnail
// for adult resource search results, strictly gated by vault unlock.
func TgvioAdultThumb(c *gin.Context) {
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

// TgvioAdultResourceSearch: POST /api/tgvio/adult/resources/search {q}
func TgvioAdultResourceSearch(c *gin.Context) {
	if _, ok := requireAdultUnlocked(c); !ok {
		return
	}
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

// TgvioAdultRenamePlan: POST /api/tgvio/adult/rename/plan {with_actor}
func TgvioAdultRenamePlan(c *gin.Context) {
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
	steps := make([]tgvio.AdultRenameStep, 0)
	for _, it := range items {
		shownDir, visible := user.ShowPath(it.Dir)
		if !visible || it.Code == "" {
			continue
		}
		target := tgvio.BuildAdultRenameName(it, req.WithActor)
		if target == "" || target == it.Name {
			continue
		}
		dirKey := strings.ToLower(it.Dir)
		if usedByDir[dirKey][strings.ToLower(target)] {
			continue
		}
		usedByDir[dirKey][strings.ToLower(target)] = true
		steps = append(steps, tgvio.AdultRenameStep{
			Dir:     shownDir,
			OldName: it.Name,
			NewName: target,
			Code:    it.Code,
		})
	}
	common.SuccessResp(c, gin.H{"steps": steps})
}

// TgvioAdultRenameApply: POST /api/tgvio/adult/rename/apply {steps}
func TgvioAdultRenameApply(c *gin.Context) {
	user, ok := requireAdultUnlocked(c)
	if !ok {
		return
	}
	var req struct {
		Steps []tgvio.AdultRenameStep `json:"steps"`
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

// TgvioAdultAdmin: GET/POST /api/admin/tgvio/adult — admin configuration for the private adult library.
func TgvioAdultAdmin(c *gin.Context) {
	if c.Request.Method == http.MethodPost {
		var req struct {
			Enabled       *bool    `json:"enabled"`
			Paths         []string `json:"paths"`
			HideNav       *bool    `json:"hide_nav"`
			Blur          *bool    `json:"blur"`
			Aspect        string   `json:"aspect"`
			AutoScrape    *bool    `json:"auto_scrape"`
			AutoRename    *bool    `json:"auto_rename"`
			MetaTubeURL   *string  `json:"metatube_url"`
			MetaTubeToken *string  `json:"metatube_token"`
			NewPassword   *string  `json:"new_password"`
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
			cfg.HideNav = *req.HideNav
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
		if req.MetaTubeURL != nil {
			cfg.MetaTubeURL = *req.MetaTubeURL
		}
		if req.MetaTubeToken != nil {
			cfg.MetaTubeToken = *req.MetaTubeToken
		}
		if err := adultStore().SaveConfig(cfg); err != nil {
			common.ErrorResp(c, err, 400)
			return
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
			"enabled":        cfg.Enabled,
			"paths":          paths,
			"has_password":   cfg.PasswordHash != "",
			"hide_nav":       cfg.HideNav,
			"blur":           cfg.BlurEnabled(),
			"aspect":         cfg.EffectiveAspect(),
			"auto_scrape":    cfg.AutoScrapeEnabled(),
			"auto_rename":    cfg.AutoRenameEnabled(),
			"metatube_url":   cfg.MetaTubeURL,
			"metatube_token": cfg.MetaTubeToken != "",
		},
		"stats": adultStore().Stats(),
	})
}

// TgvioAdultAdminReset: POST /api/admin/tgvio/adult/reset
func TgvioAdultAdminReset(c *gin.Context) {
	n := adultStore().Reset()
	common.SuccessResp(c, gin.H{"cleared": n})
}

// TgvioAdultAdminScan: POST /api/admin/tgvio/adult/scan — office-safe scan trigger
// from Settings that returns only numeric statistics (no titles or covers).
func TgvioAdultAdminScan(c *gin.Context) {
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
