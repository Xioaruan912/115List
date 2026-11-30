package handles

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	stdpath "path"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/sign"
	"github.com/OpenListTeam/OpenList/v4/internal/tgvio"
	"github.com/OpenListTeam/OpenList/v4/pkg/utils"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
)

func shortsStore() *tgvio.ShortsStore {
	return tgvio.Shorts(flags.DataDir)
}

var (
	shortsScanMu      sync.Mutex
	shortsScanning    bool
	shortsScannedDirs int
	shortsTotalDirs   int
	shortsLastError   string

	reShortsDateDir = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
)

func shortsScanStatus() (running bool, scanned, total int, lastErr string) {
	shortsScanMu.Lock()
	defer shortsScanMu.Unlock()
	return shortsScanning, shortsScannedDirs, shortsTotalDirs, shortsLastError
}

// tgvioManifest parses TGVIO's archive manifest.json inside a batch folder.
type tgvioManifest struct {
	CreatedAt string `json:"created_at"`
	Media     []struct {
		Index           int     `json:"index"`
		Kind            string  `json:"kind"`
		Path            string  `json:"path"`
		OriginalName    string  `json:"original_name"`
		SizeBytes       int64   `json:"size_bytes"`
		Sha256          string  `json:"sha256"`
		Width           int     `json:"width"`
		Height          int     `json:"height"`
		DurationSeconds float64 `json:"duration_seconds"`
	} `json:"media"`
}

func readRemoteJSON(ctx context.Context, realPath string, out any) bool {
	storage, actual, err := op.GetStorageAndActualPath(realPath)
	if err != nil {
		return false
	}
	obj, err := op.Get(ctx, storage, actual)
	if err != nil || obj == nil || obj.IsDir() || obj.GetSize() <= 0 || obj.GetSize() > 512<<10 {
		return false
	}
	link, _, err := op.Link(ctx, storage, actual, model.LinkArgs{})
	if err != nil || link == nil || link.URL == "" {
		return false
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, link.URL, nil)
	if err != nil {
		return false
	}
	for k, vals := range link.Header {
		for _, v := range vals {
			req.Header.Add(k, v)
		}
	}
	if req.Header.Get("User-Agent") == "" {
		req.Header.Set("User-Agent", "Mozilla/5.0")
	}
	client := &http.Client{Timeout: 8 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return false
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 512<<10))
	if err != nil {
		return false
	}
	return json.Unmarshal(raw, out) == nil
}

func pace115(ctx context.Context, d time.Duration) bool {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-t.C:
		return true
	}
}

func isShortsVideoName(name string) bool {
	ext := strings.ToLower(stdpath.Ext(name))
	switch ext {
	case ".mp4", ".mkv", ".mov", ".webm", ".m4v", ".ts", ".avi", ".flv":
		return true
	}
	return false
}

// startShortsScan runs a single-concurrency, 115-rate-limit-safe incremental crawl of all configured shorts roots.
func startShortsScan(force bool) bool {
	shortsScanMu.Lock()
	if shortsScanning {
		shortsScanMu.Unlock()
		return false
	}
	shortsScanning = true
	shortsScannedDirs = 0
	shortsTotalDirs = 0
	shortsLastError = ""
	shortsScanMu.Unlock()

	if force {
		shortsStore().ResetCompleteDirs()
	}

	go func() {
		defer func() {
			shortsStore().SaveNow()
			shortsScanMu.Lock()
			shortsScanning = false
			shortsScanMu.Unlock()
		}()

		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Minute)
		defer cancel()

		store := shortsStore()
		roots := store.Config().Paths
		for _, root := range roots {
			if ctx.Err() != nil {
				return
			}
			topObjs, err := fs.List(ctx, root, &fs.ListArgs{})
			if err != nil {
				shortsScanMu.Lock()
				shortsLastError = err.Error()
				shortsScanMu.Unlock()
				log.WithError(err).WithField("root", root).Warn("tgvio shorts: list root failed")
				continue
			}

			// Sort newest date dirs first so the freshest clips appear in the UI immediately.
			var topDirs []model.Obj
			for _, o := range topObjs {
				name := o.GetName()
				if strings.HasPrefix(name, ".") || strings.HasPrefix(name, "@") {
					continue
				}
				if o.IsDir() {
					topDirs = append(topDirs, o)
				} else if isShortsVideoName(name) {
					indexLooseShort(store, root, o, "", nil, false)
				}
			}
			sort.Slice(topDirs, func(i, j int) bool {
				return topDirs[i].GetName() > topDirs[j].GetName()
			})

			shortsScanMu.Lock()
			shortsTotalDirs += len(topDirs)
			shortsScanMu.Unlock()

			for _, d := range topDirs {
				if !pace115(ctx, 550*time.Millisecond) {
					return
				}
				dName := d.GetName()
				dPath := stdpath.Join(root, dName)

				// Skip already-completed historical date dirs (> 2 days old) on incremental scan.
				isDate := reShortsDateDir.MatchString(dName)
				if !force && isDate && store.IsCompleteDir(dPath) {
					shortsScanMu.Lock()
					shortsScannedDirs++
					shortsScanMu.Unlock()
					continue
				}

				switch dName {
				case "收藏":
					crawlShortsSubtree(ctx, store, dPath, "", nil, true, 0)
				case "标签收藏":
					tagDirs, err := fs.List(ctx, dPath, &fs.ListArgs{})
					if err == nil {
						for _, td := range tagDirs {
							if !td.IsDir() || strings.HasPrefix(td.GetName(), ".") {
								continue
							}
							if !pace115(ctx, 550*time.Millisecond) {
								return
							}
							tName := td.GetName()
							crawlShortsSubtree(ctx, store, stdpath.Join(dPath, tName), "", []string{tName}, false, 0)
						}
					}
				default:
					dateHint := ""
					if isDate {
						dateHint = dName
					}
					allComplete := crawlShortsSubtree(ctx, store, dPath, dateHint, nil, false, 0)
					if isDate && allComplete {
						// Only freeze date folders older than 2 days so today/yesterday keep picking up new batches.
						if t, err := time.Parse("2006-01-02", dName); err == nil && time.Since(t) > 48*time.Hour {
							store.MarkCompleteDir(dPath)
						}
					}
				}

				shortsScanMu.Lock()
				shortsScannedDirs++
				shortsScanMu.Unlock()
			}
		}
	}()
	return true
}

func indexLooseShort(store *tgvio.ShortsStore, dir string, o model.Obj, dateHint string, tags []string, starred bool) {
	fullPath := stdpath.Join(dir, o.GetName())
	date := dateHint
	if date == "" && !o.ModTime().IsZero() {
		date = o.ModTime().Format("2006-01-02")
	}
	title := strings.TrimSuffix(o.GetName(), stdpath.Ext(o.GetName()))
	store.Upsert(tgvio.ShortItem{
		Key:     fullPath,
		Dir:     dir,
		Name:    o.GetName(),
		Title:   title,
		Date:    date,
		Size:    o.GetSize(),
		ModTime: o.ModTime().Unix(),
		Starred: starred,
		Tags:    tags,
	})
}

// crawlShortsSubtree scans a date/batch/tag folder up to depth 3, reading TGVIO manifest.json when present.
func crawlShortsSubtree(ctx context.Context, store *tgvio.ShortsStore, dir, dateHint string, tags []string, starred bool, depth int) bool {
	if depth > 3 || ctx.Err() != nil {
		return false
	}
	if store.IsCompleteDir(dir) {
		return true
	}
	objs, err := fs.List(ctx, dir, &fs.ListArgs{})
	if err != nil {
		return false
	}

	var (
		videos      []model.Obj
		subdirs     []model.Obj
		hasComplete bool
		hasManifest bool
	)
	for _, o := range objs {
		name := o.GetName()
		if strings.HasPrefix(name, ".") || strings.HasPrefix(name, "@") {
			continue
		}
		if o.IsDir() {
			if name == "media" || name == "cover" {
				// TGVIO v1 media/ folder may hold videos directly
				if name == "media" {
					subdirs = append(subdirs, o)
				}
				continue
			}
			subdirs = append(subdirs, o)
			continue
		}
		if name == "_COMPLETE.json" {
			hasComplete = true
		} else if name == "manifest.json" {
			hasManifest = true
		} else if isShortsVideoName(name) {
			videos = append(videos, o)
		}
	}

	// Parse manifest.json if present in this batch folder.
	manifestByName := map[string]struct {
		originalName string
		duration     float64
		width        int
		height       int
		sha256       string
		index        int
	}{}
	manifestDate := dateHint
	if hasManifest {
		var m tgvioManifest
		if readRemoteJSON(ctx, stdpath.Join(dir, "manifest.json"), &m) {
			if manifestDate == "" && len(m.CreatedAt) >= 10 {
				manifestDate = m.CreatedAt[:10]
			}
			for _, item := range m.Media {
				base := stdpath.Base(item.Path)
				manifestByName[base] = struct {
					originalName string
					duration     float64
					width        int
					height       int
					sha256       string
					index        int
				}{
					originalName: strings.TrimSpace(item.OriginalName),
					duration:     item.DurationSeconds,
					width:        item.Width,
					height:       item.Height,
					sha256:       item.Sha256,
					index:        item.Index,
				}
			}
		}
	}

	if len(videos) > 0 {
		sort.Slice(videos, func(i, j int) bool {
			mi := manifestByName[videos[i].GetName()]
			mj := manifestByName[videos[j].GetName()]
			if mi.index != mj.index {
				return mi.index < mj.index
			}
			return videos[i].GetName() < videos[j].GetName()
		})
		total := len(videos)
		batchID := ""
		if total > 1 {
			batchID = dir
		}
		for idx, v := range videos {
			name := v.GetName()
			fullPath := stdpath.Join(dir, name)
			meta := manifestByName[name]
			title := meta.originalName
			if title != "" {
				title = strings.TrimSuffix(title, stdpath.Ext(title))
			}
			if title == "" {
				// Use parent folder + clip number when file is just a hex hash
				base := strings.TrimSuffix(name, stdpath.Ext(name))
				if len(base) >= 10 && isHexLike(base) {
					parentLabel := stdpath.Base(dir)
					if manifestDate != "" {
						title = manifestDate + " · #" + parentLabel
					} else {
						title = "短视频 #" + parentLabel
					}
					if total > 1 {
						title += " (" + itoa(idx+1) + "/" + itoa(total) + ")"
					}
				} else {
					title = base
				}
			}
			date := manifestDate
			if date == "" && !v.ModTime().IsZero() {
				date = v.ModTime().Format("2006-01-02")
			}
			store.Upsert(tgvio.ShortItem{
				Key:        fullPath,
				Dir:        dir,
				Name:       name,
				Title:      title,
				Date:       date,
				BatchID:    batchID,
				BatchIndex: idx + 1,
				BatchTotal: total,
				Size:       v.GetSize(),
				ModTime:    v.ModTime().Unix(),
				Width:      meta.width,
				Height:     meta.height,
				Duration:   meta.duration,
				Sha256:     meta.sha256,
				Starred:    starred,
				Tags:       tags,
			})
		}
	}

	allSubComplete := true
	for _, sd := range subdirs {
		if !pace115(ctx, 550*time.Millisecond) {
			return false
		}
		subPath := stdpath.Join(dir, sd.GetName())
		subDate := manifestDate
		if subDate == "" && reShortsDateDir.MatchString(sd.GetName()) {
			subDate = sd.GetName()
		}
		if !crawlShortsSubtree(ctx, store, subPath, subDate, tags, starred, depth+1) {
			allSubComplete = false
		}
	}

	if hasComplete {
		store.MarkCompleteDir(dir)
		return true
	}
	return len(subdirs) > 0 && allSubComplete
}

func isHexLike(s string) bool {
	for _, r := range s {
		if !((r >= '0' && r <= '9') || (r >= 'a' && r <= 'f') || (r >= 'A' && r <= 'F')) {
			return false
		}
	}
	return len(s) > 0
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b [16]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	return string(b[i:])
}

type shortItemView struct {
	tgvio.ShortItem
	Path  string `json:"path"`
	Thumb string `json:"thumb,omitempty"`
}

func toShortView(ctx context.Context, user *model.User, it tgvio.ShortItem, thumbBudget *int, pending *int) shortItemView {
	shown := it.Key
	if s, ok := user.ShowPath(it.Key); ok {
		shown = s
	}
	view := shortItemView{
		ShortItem: it,
		Path:      shown,
	}
	// Resolve or lazily queue a captured video frame via tgvio.VideoThumbs
	storage, actual, err := op.GetStorageAndActualPath(it.Key)
	if err == nil {
		if cloud, ok := storage.(tgvio.CloudVideo); ok {
			tKey := tgvio.ThumbKey(storage.GetStorage().ID, actual, it.Size, time.Unix(it.ModTime, 0))
			vt := tgvio.VideoThumbs(flags.DataDir)
			if _, ok := vt.File(tKey); ok {
				view.Thumb = "/tgvio/thumb/" + tKey + ".jpg"
			} else if thumbBudget != nil && *thumbBudget > 0 {
				// Only queue a small batch per list request to stay gentle on 115
				if obj, err := op.Get(ctx, storage, actual); err == nil && obj != nil {
					ready, waiting := vt.Want(tKey, cloud, obj)
					if ready {
						view.Thumb = "/tgvio/thumb/" + tKey + ".jpg"
					} else if waiting {
						*thumbBudget--
						if pending != nil {
							*pending++
						}
					}
				}
			}
		}
	}
	return view
}

// TgvioShortsList: GET /api/tgvio/shorts/list
func TgvioShortsList(c *gin.Context) {
	user, ok := requireAdultUnlocked(c)
	if !ok {
		return
	}
	store := shortsStore()
	items := store.List()
	running, scanned, total, lastErr := shortsScanStatus()

	// Auto-kick first background scan if index is completely empty and paths are configured.
	cfg := store.Config()
	if len(items) == 0 && len(cfg.Paths) > 0 && !running {
		if startShortsScan(false) {
			running = true
		}
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), 4*time.Second)
	defer cancel()
	thumbBudget := 8
	pendingThumbs := 0
	views := make([]shortItemView, 0, len(items))
	dateSet := map[string]bool{}
	for _, it := range items {
		views = append(views, toShortView(ctx, user, it, &thumbBudget, &pendingThumbs))
		if it.Date != "" {
			dateSet[it.Date] = true
		}
	}
	dates := make([]string, 0, len(dateSet))
	for d := range dateSet {
		dates = append(dates, d)
	}
	sort.Sort(sort.Reverse(sort.StringSlice(dates)))

	shownPaths := make([]string, 0, len(cfg.Paths))
	for _, p := range cfg.Paths {
		if s, ok := user.ShowPath(p); ok {
			shownPaths = append(shownPaths, s)
		}
	}

	common.SuccessResp(c, gin.H{
		"paths":          shownPaths,
		"items":          views,
		"tags":           store.AllTags(),
		"dates":          dates,
		"scanning":       running,
		"scanned_dirs":   scanned,
		"total_dirs":     total,
		"scan_error":     lastErr,
		"pending_thumbs": pendingThumbs,
	})
}

// TgvioShortsScan: POST /api/tgvio/shorts/scan {force?: bool}
func TgvioShortsScan(c *gin.Context) {
	if _, ok := requireAdultUnlocked(c); !ok {
		return
	}
	var req struct {
		Force bool `json:"force"`
	}
	_ = c.ShouldBindJSON(&req)
	started := startShortsScan(req.Force)
	running, scanned, total, lastErr := shortsScanStatus()
	common.SuccessResp(c, gin.H{
		"started":      started,
		"scanning":     running,
		"scanned_dirs": scanned,
		"total_dirs":   total,
		"scan_error":   lastErr,
	})
}

// TgvioShortsStar: POST /api/tgvio/shorts/star {key, starred}
func TgvioShortsStar(c *gin.Context) {
	if _, ok := requireAdultUnlocked(c); !ok {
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
	it, ok := shortsStore().SetStar(req.Key, req.Starred)
	if !ok {
		common.ErrorStrResp(c, "short video not found", 404)
		return
	}
	common.SuccessResp(c, gin.H{"item": it})
}

// TgvioShortsTags: POST /api/tgvio/shorts/tags {key, tags}
func TgvioShortsTags(c *gin.Context) {
	if _, ok := requireAdultUnlocked(c); !ok {
		return
	}
	var req struct {
		Key  string   `json:"key"`
		Tags []string `json:"tags"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || req.Key == "" {
		common.ErrorStrResp(c, "key is required", 400)
		return
	}
	it, ok := shortsStore().SetTags(req.Key, req.Tags)
	if !ok {
		common.ErrorStrResp(c, "short video not found", 404)
		return
	}
	common.SuccessResp(c, gin.H{"item": it, "all_tags": shortsStore().AllTags()})
}

// TgvioShortsDelete: POST /api/tgvio/shorts/delete {key}
func TgvioShortsDelete(c *gin.Context) {
	if _, ok := requireAdultUnlocked(c); !ok {
		return
	}
	var req struct {
		Key string `json:"key"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || req.Key == "" {
		common.ErrorStrResp(c, "key is required", 400)
		return
	}
	it, ok := shortsStore().Get(req.Key)
	if !ok {
		common.ErrorStrResp(c, "short video not found", 404)
		return
	}
	if !shortsStore().IsUnderShortsPath(it.Key) {
		common.ErrorStrResp(c, "path outside shorts roots", 403)
		return
	}
	if err := fs.Remove(c.Request.Context(), it.Key); err != nil {
		common.ErrorResp(c, err, 500)
		return
	}
	shortsStore().Delete(it.Key)
	common.SuccessResp(c, gin.H{"removed": it.Key})
}

// TgvioShortsDuplicates: GET /api/tgvio/shorts/duplicates
func TgvioShortsDuplicates(c *gin.Context) {
	user, ok := requireAdultUnlocked(c)
	if !ok {
		return
	}
	groups := shortsStore().Duplicates()
	ctx, cancel := context.WithTimeout(c.Request.Context(), 3*time.Second)
	defer cancel()
	out := make([][]shortItemView, 0, len(groups))
	budget := 0
	for _, g := range groups {
		row := make([]shortItemView, 0, len(g))
		for _, it := range g {
			row = append(row, toShortView(ctx, user, it, &budget, nil))
		}
		out = append(out, row)
	}
	common.SuccessResp(c, gin.H{"groups": out})
}

// TgvioShortsPlay: GET /api/tgvio/shorts/play?key=...
// Resolves folder password + issues a 115 cloud HLS playback ticket in one single round-trip.
func TgvioShortsPlay(c *gin.Context) {
	user, ok := requireAdultUnlocked(c)
	if !ok {
		return
	}
	key := strings.TrimSpace(c.Query("key"))
	if key == "" {
		common.ErrorStrResp(c, "key is required", 400)
		return
	}
	it, found := shortsStore().Get(key)
	if !found {
		common.ErrorStrResp(c, "short video not found", 404)
		return
	}
	shownDir, ok := user.ShowPath(it.Dir)
	if !ok {
		common.ErrorStrResp(c, "path not accessible", 403)
		return
	}
	folderPwd := ""
	if meta, err := op.GetNearestMeta(it.Key); err == nil && meta != nil && meta.Password != "" {
		folderPwd = meta.Password
	}

	var qualities []tgvio.CloudQuality
	ticket := ""
	if storage, actual, err := op.GetStorageAndActualPath(it.Key); err == nil {
		if cloud, ok := storage.(tgvio.CloudVideo); ok {
			ctx, cancel := context.WithTimeout(c.Request.Context(), 8*time.Second)
			defer cancel()
			if obj, err := op.Get(ctx, storage, actual); err == nil && obj != nil {
				if qs, err := cloud.CloudQualities(ctx, obj); err == nil && len(qs) > 0 {
					qualities = qs
					ticket = issueTicket(it.Key)
					videoTickets.Lock()
					videoTickets.m[ticket].storage, videoTickets.m[ticket].obj = storage, obj
					videoTickets.Unlock()
				}
			}
		}
	}

	originURL := "/d" + utils.EncodePath(it.Key, true) + "?sign=" + sign.Sign(it.Key)
	common.SuccessResp(c, gin.H{
		"dir":        shownDir,
		"name":       it.Name,
		"password":   folderPwd,
		"ticket":     ticket,
		"qualities":  qualities,
		"origin_url": originURL,
	})
}

// TgvioShortsAdmin: GET/POST /api/admin/tgvio/shorts
func TgvioShortsAdmin(c *gin.Context) {
	store := shortsStore()
	if c.Request.Method == http.MethodPost {
		var req struct {
			Paths []string `json:"paths"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			common.ErrorResp(c, err, 400)
			return
		}
		if err := store.SaveConfig(tgvio.ShortsConfig{Paths: req.Paths}); err != nil {
			common.ErrorResp(c, err, 400)
			return
		}
		startShortsScan(false)
	}
	cfg := store.Config()
	running, scanned, total, _ := shortsScanStatus()
	common.SuccessResp(c, gin.H{
		"config": cfg,
		"stats": gin.H{
			"total":        len(store.List()),
			"scanning":     running,
			"scanned_dirs": scanned,
			"total_dirs":   total,
		},
	})
}
