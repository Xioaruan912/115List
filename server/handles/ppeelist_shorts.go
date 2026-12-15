package handles

import (
	"context"
	"encoding/json"
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	stdpath "path"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/sign"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/pkg/utils"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
)

func shortsStore() *ppeelist.ShortsStore {
	return ppeelist.Shorts(flags.DataDir)
}

var (
	shortsScanMu      sync.Mutex
	shortsScanning    bool
	shortsScannedDirs int
	shortsTotalDirs   int
	shortsLastError   string

	shortsWarmMu      sync.Mutex
	shortsWarmRunning bool
	shortsWarmDone    int
	shortsWarmTotal   int
	shortsWarmCancel  context.CancelFunc

	reShortsDateDir = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
)

func shortsWarmStatus() (running bool, done, total int) {
	shortsWarmMu.Lock()
	defer shortsWarmMu.Unlock()
	return shortsWarmRunning, shortsWarmDone, shortsWarmTotal
}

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
			// Automatically pre-warm covers for any newly indexed short videos
			startShortsThumbWarm()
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
					crawlShortsSubtree(ctx, store, dPath, "", nil, true, nil, 0)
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
							crawlShortsSubtree(ctx, store, stdpath.Join(dPath, tName), "", []string{tName}, false, nil, 0)
						}
					}
				default:
					dateHint := ""
					if isDate {
						dateHint = dName
					}
					allComplete := crawlShortsSubtree(ctx, store, dPath, dateHint, nil, false, nil, 0)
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

func indexLooseShort(store *ppeelist.ShortsStore, dir string, o model.Obj, dateHint string, tags []string, starred bool) {
	fullPath := stdpath.Join(dir, o.GetName())
	date := dateHint
	if date == "" && !o.ModTime().IsZero() {
		date = o.ModTime().Format("2006-01-02")
	}
	title := strings.TrimSuffix(o.GetName(), stdpath.Ext(o.GetName()))
	store.Upsert(ppeelist.ShortItem{
		Key:     fullPath,
		Dir:     dir,
		Name:    o.GetName(),
		Title:   title,
		Date:    date,
		Size:    o.GetSize(),
		ModTime: o.ModTime().Unix(),
		Sha1:    o.GetHash().GetHash(utils.SHA1),
		Sha256:  o.GetHash().GetHash(utils.SHA256),
		Starred: starred,
		Tags:    tags,
	})
}

type shortManifestMedia struct {
	originalName string
	duration     float64
	width        int
	height       int
	index        int
}

// crawlShortsSubtree scans a date/batch/tag folder up to depth 3, reading TGVIO manifest.json when present.
func crawlShortsSubtree(ctx context.Context, store *ppeelist.ShortsStore, dir, dateHint string, tags []string, starred bool, inherited map[string]shortManifestMedia, depth int) bool {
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

	// Parse manifest.json if present in this batch folder, inheriting parent media metadata if needed.
	manifestByName := map[string]shortManifestMedia{}
	for k, v := range inherited {
		manifestByName[k] = v
	}
	manifestDate := dateHint
	if hasManifest {
		var m tgvioManifest
		if readRemoteJSON(ctx, stdpath.Join(dir, "manifest.json"), &m) {
			if manifestDate == "" && len(m.CreatedAt) >= 10 {
				manifestDate = m.CreatedAt[:10]
			}
			for _, item := range m.Media {
				base := stdpath.Base(item.Path)
				manifestByName[base] = shortManifestMedia{
					originalName: strings.TrimSpace(item.OriginalName),
					duration:     item.DurationSeconds,
					width:        item.Width,
					height:       item.Height,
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
					if parentLabel == "media" {
						parentLabel = stdpath.Base(stdpath.Dir(dir))
					}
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
			store.Upsert(ppeelist.ShortItem{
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
				Sha1:       strings.ToLower(strings.TrimSpace(v.GetHash().GetHash(utils.SHA1))),
				Sha256:     v.GetHash().GetHash(utils.SHA256),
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
		var subInherited map[string]shortManifestMedia
		if sd.GetName() == "media" && len(manifestByName) > 0 {
			subInherited = manifestByName
		}
		if !crawlShortsSubtree(ctx, store, subPath, subDate, tags, starred, subInherited, depth+1) {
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
	ppeelist.ShortItem
	Path  string `json:"path"`
	Thumb string `json:"thumb,omitempty"`
}

func toShortView(user *model.User, it ppeelist.ShortItem) shortItemView {
	shown := it.Key
	if s, ok := user.ShowPath(it.Key); ok {
		shown = s
	}
	return shortItemView{
		ShortItem: it,
		Path:      shown,
		Thumb:     "/api/ppeelist/shorts/thumb?key=" + url.QueryEscape(it.Key),
	}
}

var (
	shortsThumbSem    = make(chan struct{}, 4)
	shortsThumbFlight = struct {
		sync.Mutex
		m map[string]chan struct{}
	}{m: map[string]chan struct{}{}}
)

func decodeThumbDims(filePath string) (int, int) {
	f, err := os.Open(filePath)
	if err != nil {
		return 0, 0
	}
	defer f.Close()
	cfg, _, err := image.DecodeConfig(f)
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 {
		return 0, 0
	}
	return cfg.Width, cfg.Height
}

var shortsDimBackfillOnce sync.Once

func backfillShortDimsFromThumbs() {
	store := shortsStore()
	items := store.List()
	if len(items) == 0 {
		return
	}
	vThumbs := ppeelist.VideoThumbs(flags.DataDir)
	sDir := ppeelist.DataDir(flags.DataDir, "shorts_thumbs")
	for _, it := range items {
		if it.Width > 0 && it.Height > 0 {
			continue
		}
		storage, actual, err := op.GetStorageAndActualPath(it.Key)
		if err != nil {
			continue
		}
		tKey := ppeelist.ThumbKey(storage.GetStorage().ID, actual, it.Size, time.Unix(it.ModTime, 0))
		thumbPath := ""
		if existing, ok := vThumbs.File(tKey); ok {
			thumbPath = existing
		} else {
			cand := filepath.Join(sDir, tKey+".jpg")
			if info, statErr := os.Stat(cand); statErr == nil && info.Size() > 0 {
				thumbPath = cand
			}
		}
		if thumbPath != "" {
			if w, h := decodeThumbDims(thumbPath); w > 0 && h > 0 {
				store.SetMediaMeta(it.Key, w, h, 0)
			}
		}
	}
}

// PpeelistShortsThumb: GET /api/tgvio/shorts/thumb?key=...&tk=...&at=...
// Serves cached JPEG thumbnail or lazily captures 1 frame (115 Cloud HLS first, direct link ffmpeg fallback for tiny clips).
func PpeelistShortsThumb(c *gin.Context) {
	if _, ok := requireAdultImageUnlocked(c); !ok {
		return
	}
	key := strings.TrimSpace(c.Query("key"))
	if key == "" {
		c.Status(http.StatusBadRequest)
		return
	}
	it, found := shortsStore().Get(key)
	if !found {
		c.Status(http.StatusNotFound)
		return
	}
	storage, actual, err := op.GetStorageAndActualPath(it.Key)
	if err != nil {
		c.Status(http.StatusNotFound)
		return
	}
	tKey := ppeelist.ThumbKey(storage.GetStorage().ID, actual, it.Size, time.Unix(it.ModTime, 0))
	// 1. Check shared VideoThumbs cache first
	if existing, ok := ppeelist.VideoThumbs(flags.DataDir).File(tKey); ok {
		if it.Width == 0 || it.Height == 0 {
			if w, h := decodeThumbDims(existing); w > 0 && h > 0 {
				shortsStore().SetMediaMeta(it.Key, w, h, 0)
			}
		}
		c.Header("Cache-Control", "private, max-age=604800")
		c.File(existing)
		return
	}
	// 2. Check dedicated shorts_thumbs disk cache
	dir := ppeelist.DataDir(flags.DataDir, "shorts_thumbs")
	outPath := filepath.Join(dir, tKey+".jpg")
	if info, err := os.Stat(outPath); err == nil && info.Size() > 0 {
		if it.Width == 0 || it.Height == 0 {
			if w, h := decodeThumbDims(outPath); w > 0 && h > 0 {
				shortsStore().SetMediaMeta(it.Key, w, h, 0)
			}
		}
		c.Header("Cache-Control", "private, max-age=604800")
		c.File(outPath)
		return
	}

	// Deduplicate concurrent requests for the same clip
	shortsThumbFlight.Lock()
	if ch, busy := shortsThumbFlight.m[tKey]; busy {
		shortsThumbFlight.Unlock()
		select {
		case <-ch:
		case <-c.Request.Context().Done():
			return
		}
		if info, err := os.Stat(outPath); err == nil && info.Size() > 0 {
			c.Header("Cache-Control", "private, max-age=604800")
			c.File(outPath)
			return
		}
		c.Status(http.StatusNotFound)
		return
	}
	done := make(chan struct{})
	shortsThumbFlight.m[tKey] = done
	shortsThumbFlight.Unlock()
	defer func() {
		shortsThumbFlight.Lock()
		delete(shortsThumbFlight.m, tKey)
		shortsThumbFlight.Unlock()
		close(done)
	}()

	// Gentle 4-concurrency cap; if queue is busy for >10s return 503 so frontend retries cleanly instead of permanent 404.
	waitTimer := time.NewTimer(10 * time.Second)
	select {
	case shortsThumbSem <- struct{}{}:
		waitTimer.Stop()
		defer func() { <-shortsThumbSem }()
	case <-waitTimer.C:
		c.Header("Retry-After", "2")
		c.Status(http.StatusServiceUnavailable)
		return
	case <-c.Request.Context().Done():
		waitTimer.Stop()
		return
	}

	// Use independent 20s context so disk cache still completes even if browser scrolls past.
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		c.Status(http.StatusInternalServerError)
		return
	}

	captured := false
	// Strategy A: For larger videos (>= 35MB), try 115 Cloud HLS 0.ts segment first (avoids large direct probe).
	// For smaller clips (< 35MB), skip CloudQualities RTT and go straight to fast direct-link ffmpeg capture.
	if it.Size >= 35<<20 {
		if cloud, ok := storage.(ppeelist.CloudVideo); ok {
			if obj, err := op.Get(ctx, storage, actual); err == nil && obj != nil {
				if qs, err := cloud.CloudQualities(ctx, obj); err == nil && len(qs) > 0 {
					smallest := qs[0]
					for _, q := range qs {
						if q.Height > 0 && (smallest.Height == 0 || q.Height < smallest.Height) {
							smallest = q
						}
					}
					if pl, err := cloud.CloudPlaylist(ctx, obj, smallest.ID); err == nil && len(pl.Segments) > 0 {
						if it.Duration == 0 {
							var totalDur float64
							for _, seg := range pl.Segments {
								totalDur += seg.Duration
							}
							if totalDur > 0 {
								shortsStore().SetDuration(it.Key, totalDur)
							}
						}
						if resp, err := cloud.CloudSegmentGet(ctx, pl.Segments[0].URL, ""); err == nil {
							if resp.StatusCode == 200 || resp.StatusCode == 206 {
								if seg, err := os.CreateTemp(dir, "seg-*.ts"); err == nil {
									_, copyErr := io.Copy(seg, io.LimitReader(resp.Body, 32<<20))
									seg.Close()
									if copyErr == nil && ppeelist.Frame(ctx, seg.Name(), outPath) == nil {
										captured = true
									}
									_ = os.Remove(seg.Name())
								}
							}
							resp.Body.Close()
						}
					}
				}
			}
		}
	}

	// Strategy B: Direct signed URL ffmpeg frame capture (handles all 2MB-20MB short clips without 115 HLS)
	if !captured {
		if link, _, err := op.Link(ctx, storage, actual, model.LinkArgs{}); err == nil && link != nil && link.URL != "" {
			var hdrs strings.Builder
			hasUA := false
			for k, vals := range link.Header {
				if strings.EqualFold(k, "User-Agent") {
					hasUA = true
				}
				for _, v := range vals {
					hdrs.WriteString(k)
					hdrs.WriteString(": ")
					hdrs.WriteString(v)
					hdrs.WriteString("\r\n")
				}
			}
			if !hasUA {
				hdrs.WriteString("User-Agent: Mozilla/5.0\r\n")
			}
			tmp := outPath + ".tmp.jpg"
			for _, seek := range []string{"1", "0"} {
				args := []string{"-hide_banner", "-loglevel", "error", "-y"}
				if hdrs.Len() > 0 {
					args = append(args, "-headers", hdrs.String())
				}
				args = append(args, "-ss", seek, "-i", link.URL, "-frames:v", "1", "-vf", "scale=480:-2", "-q:v", "5", tmp)
				cmd := exec.CommandContext(ctx, "ffmpeg", args...)
				if err := cmd.Run(); err == nil {
					if info, statErr := os.Stat(tmp); statErr == nil && info.Size() > 0 {
						if os.Rename(tmp, outPath) == nil {
							captured = true
							if it.Duration == 0 {
								go probeShortDuration(it.Key, link.URL, hdrs.String())
							}
							break
						}
					}
				}
				_ = os.Remove(tmp)
			}
		}
	}

	if !captured {
		c.String(http.StatusNotFound, fmt.Sprintf("thumb unavailable for %s", tKey))
		return
	}
	if it.Width == 0 || it.Height == 0 {
		if w, h := decodeThumbDims(outPath); w > 0 && h > 0 {
			shortsStore().SetMediaMeta(it.Key, w, h, 0)
		}
	}
	c.Header("Cache-Control", "private, max-age=604800")
	c.File(outPath)
}

func probeShortDuration(key, rawURL, headers string) {
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	args := []string{"-v", "error"}
	if headers != "" {
		args = append(args, "-headers", headers)
	}
	args = append(args, "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", rawURL)
	out, err := exec.CommandContext(ctx, "ffprobe", args...).Output()
	if err != nil {
		return
	}
	if dur, err := strconv.ParseFloat(strings.TrimSpace(string(out)), 64); err == nil && dur > 0 {
		shortsStore().SetDuration(key, dur)
	}
}

// PpeelistShortsList: GET /api/tgvio/shorts/list
func PpeelistShortsList(c *gin.Context) {
	user, ok := requireAdultUnlocked(c)
	if !ok {
		return
	}
	store := shortsStore()
	shortsDimBackfillOnce.Do(func() { go backfillShortDimsFromThumbs() })
	items := store.List()
	running, scanned, total, lastErr := shortsScanStatus()

	// Auto-kick first background scan if index is completely empty and paths are configured.
	cfg := store.Config()
	if len(items) == 0 && len(cfg.Paths) > 0 && !running {
		if startShortsScan(false) {
			running = true
		}
	}

	views := make([]shortItemView, 0, len(items))
	dateSet := map[string]bool{}
	for _, it := range items {
		views = append(views, toShortView(user, it))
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

	warmRunning, warmDone, warmTotal := shortsWarmStatus()
	common.SuccessResp(c, gin.H{
		"paths":            shownPaths,
		"items":            views,
		"tags":             store.AllTags(),
		"dates":            dates,
		"scanning":         running,
		"scanned_dirs":     scanned,
		"total_dirs":       total,
		"scan_error":       lastErr,
		"pending_thumbs":   0,
		"thumb_warming":    warmRunning,
		"thumb_warm_done":  warmDone,
		"thumb_warm_total": warmTotal,
	})
}

// PpeelistShortsScan: POST /api/tgvio/shorts/scan {force?: bool}
func PpeelistShortsScan(c *gin.Context) {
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

// PpeelistShortsStar: POST /api/tgvio/shorts/star {key, starred}
func PpeelistShortsStar(c *gin.Context) {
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

// PpeelistShortsTags: POST /api/tgvio/shorts/tags {key, tags}
func PpeelistShortsTags(c *gin.Context) {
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

// PpeelistShortsDelete: POST /api/tgvio/shorts/delete {key, confirm_delete}
func PpeelistShortsDelete(c *gin.Context) {
	user, ok := requireAdultUnlocked(c)
	if !ok {
		return
	}
	if !user.CanRemove() {
		common.ErrorStrResp(c, "没有删除权限", http.StatusForbidden)
		return
	}
	var req struct {
		Key           string `json:"key"`
		ConfirmDelete bool   `json:"confirm_delete"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || req.Key == "" || !req.ConfirmDelete {
		common.ErrorStrResp(c, "请确认删除所选文件", http.StatusBadRequest)
		return
	}
	if code, err := removeIndexedShort(c.Request.Context(), shortsStore(), user, req.Key); err != nil {
		common.ErrorResp(c, err, code)
		return
	}
	common.SuccessResp(c, gin.H{"removed": req.Key})
}

// PpeelistShortsDuplicates: GET /api/tgvio/shorts/duplicates
func PpeelistShortsDuplicates(c *gin.Context) {
	user, ok := requireAdultUnlocked(c)
	if !ok {
		return
	}
	groups := shortsStore().Duplicates()
	out := make([][]shortItemView, 0, len(groups))
	for _, g := range groups {
		row := make([]shortItemView, 0, len(g))
		for _, it := range g {
			if !user.Sees(it.Key) || !shortsStore().Covers(it.Key) {
				continue
			}
			row = append(row, toShortView(user, it))
		}
		if len(row) > 1 {
			out = append(out, row)
		}
	}
	common.SuccessResp(c, gin.H{"groups": out, "preview_only": true})
}

// Refuse writes from old clients as well as the new read-only preview UI.
func PpeelistShortsDedup(c *gin.Context) {
	if _, ok := requireAdultUnlocked(c); !ok {
		return
	}
	common.ErrorStrResp(c, "重复视频仅支持预览，未删除任何文件", http.StatusConflict)
}

// PpeelistShortsWatched: POST /api/tgvio/shorts/watched {key?: string, clear?: bool, meta_only?: bool, width?: int, height?: int, duration?: float64}
func PpeelistShortsWatched(c *gin.Context) {
	if _, ok := requireAdultUnlocked(c); !ok {
		return
	}
	var req struct {
		Key      string  `json:"key"`
		Clear    bool    `json:"clear"`
		MetaOnly bool    `json:"meta_only"`
		Width    int     `json:"width"`
		Height   int     `json:"height"`
		Duration float64 `json:"duration"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	if req.Clear {
		n := shortsStore().ClearWatched()
		common.SuccessResp(c, gin.H{"cleared": n})
		return
	}
	if req.Key == "" {
		common.ErrorStrResp(c, "key is required", 400)
		return
	}
	if req.Width > 0 || req.Height > 0 || req.Duration > 0 {
		shortsStore().SetMediaMeta(req.Key, req.Width, req.Height, req.Duration)
	}
	if req.MetaOnly {
		common.SuccessResp(c, gin.H{"ok": true})
		return
	}
	ok := shortsStore().MarkWatched(req.Key)
	common.SuccessResp(c, gin.H{"ok": ok})
}

// PpeelistShortsBatch: POST /api/tgvio/shorts/batch {keys, action: "star"|"unstar"|"tag"|"folder-add"|"folder-remove"|"delete", tags?}
func PpeelistShortsBatch(c *gin.Context) {
	user, ok := requireAdultUnlocked(c)
	if !ok {
		return
	}
	var req struct {
		Keys          []string `json:"keys"`
		Action        string   `json:"action"`
		Tags          []string `json:"tags"`
		ConfirmDelete bool     `json:"confirm_delete"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || len(req.Keys) == 0 {
		common.ErrorStrResp(c, "keys and action are required", 400)
		return
	}
	store := shortsStore()
	switch req.Action {
	case "star":
		n := store.BatchStar(req.Keys, true)
		common.SuccessResp(c, gin.H{"done": n})
	case "unstar":
		n := store.BatchStar(req.Keys, false)
		common.SuccessResp(c, gin.H{"done": n})
	case "folder-add", "folder-remove":
		if len(req.Tags) != 1 || strings.TrimSpace(req.Tags[0]) == "" || len([]rune(req.Tags[0])) > 32 {
			common.ErrorStrResp(c, "收藏夹名称须为 1 至 32 个字符", 400)
			return
		}
		n := store.ChangeFolder(req.Keys, req.Tags[0], req.Action == "folder-add")
		common.SuccessResp(c, gin.H{"done": n})
	case "tag":
		n := store.BatchAddTags(req.Keys, req.Tags)
		common.SuccessResp(c, gin.H{"done": n, "all_tags": store.AllTags()})
	case "delete":
		if !user.CanRemove() {
			common.ErrorStrResp(c, "没有删除权限", http.StatusForbidden)
			return
		}
		if !req.ConfirmDelete {
			common.ErrorStrResp(c, "请确认删除所选文件", http.StatusBadRequest)
			return
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 3*time.Minute)
		defer cancel()
		result := deleteShortBatch(ctx, req.Keys, func(ctx context.Context, k string) error {
			_, err := removeIndexedShort(ctx, store, user, k)
			return err
		}, 200*time.Millisecond)
		common.SuccessResp(c, result)
	default:
		common.ErrorStrResp(c, "unsupported batch action", 400)
	}
}

// Manual deletes target an explicitly selected file. Do not remove an entry
// that is no longer visible, is now a directory, or disagrees with the index.
func removeIndexedShort(ctx context.Context, store *ppeelist.ShortsStore, user *model.User, k string) (int, error) {
	it, ok := store.Get(k)
	if !ok || !user.Sees(k) || !store.Covers(k) || it.Key != k {
		return http.StatusNotFound, fmt.Errorf("not an accessible indexed short")
	}
	obj, err := fs.Get(ctx, k, &fs.GetArgs{})
	if err != nil || obj == nil || obj.IsDir() || obj.GetSize() != it.Size || obj.ModTime().Unix() != it.ModTime {
		return http.StatusConflict, fmt.Errorf("short changed or unavailable")
	}
	for ht, want := range map[*utils.HashType]string{utils.SHA1: it.Sha1, utils.SHA256: it.Sha256} {
		if want != "" && !strings.EqualFold(want, obj.GetHash().GetHash(ht)) {
			return http.StatusConflict, fmt.Errorf("short digest changed or unavailable")
		}
	}
	if err := fs.Remove(ctx, k); err != nil {
		return http.StatusInternalServerError, err
	}
	store.Delete(k)
	return http.StatusOK, nil
}

type shortDeleteResult struct {
	Done        int      `json:"done"`
	Failed      int      `json:"failed"`
	Unprocessed int      `json:"unprocessed"`
	DeletedKeys []string `json:"deleted_keys"`
}

// Count an attempted but unconfirmed delete as failed. Leave untouched items
// unprocessed so a timeout can never look like a successful batch.
func deleteShortBatch(ctx context.Context, keys []string, remove func(context.Context, string) error, delay time.Duration) shortDeleteResult {
	seen := make(map[string]bool, len(keys))
	unique := make([]string, 0, len(keys))
	for _, k := range keys {
		if !seen[k] {
			unique = append(unique, k)
			seen[k] = true
		}
	}
	r := shortDeleteResult{DeletedKeys: []string{}}
	for i, k := range unique {
		if (i > 0 && delay > 0 && !pace115(ctx, delay)) || ctx.Err() != nil {
			r.Unprocessed = len(unique) - i
			break
		}
		if err := remove(ctx, k); err != nil {
			r.Failed++
			continue
		}
		r.Done++
		r.DeletedKeys = append(r.DeletedKeys, k)
	}
	return r
}

func warmCaptureOneShort(ctx context.Context, it ppeelist.ShortItem, dir string) bool {
	storage, actual, err := op.GetStorageAndActualPath(it.Key)
	if err != nil {
		return false
	}
	tKey := ppeelist.ThumbKey(storage.GetStorage().ID, actual, it.Size, time.Unix(it.ModTime, 0))
	if _, ok := ppeelist.VideoThumbs(flags.DataDir).File(tKey); ok {
		return true
	}
	outPath := filepath.Join(dir, tKey+".jpg")
	if info, err := os.Stat(outPath); err == nil && info.Size() > 0 {
		return true
	}
	// Already cached check done; now gently capture 1 frame.
	if it.Size >= 35<<20 {
		if cloud, ok := storage.(ppeelist.CloudVideo); ok {
			if obj, err := op.Get(ctx, storage, actual); err == nil && obj != nil {
				if qs, err := cloud.CloudQualities(ctx, obj); err == nil && len(qs) > 0 {
					smallest := qs[0]
					for _, q := range qs {
						if q.Height > 0 && (smallest.Height == 0 || q.Height < smallest.Height) {
							smallest = q
						}
					}
					if pl, err := cloud.CloudPlaylist(ctx, obj, smallest.ID); err == nil && len(pl.Segments) > 0 {
						if it.Duration == 0 {
							var totalDur float64
							for _, seg := range pl.Segments {
								totalDur += seg.Duration
							}
							if totalDur > 0 {
								shortsStore().SetDuration(it.Key, totalDur)
							}
						}
						if resp, err := cloud.CloudSegmentGet(ctx, pl.Segments[0].URL, ""); err == nil {
							if resp.StatusCode == 200 || resp.StatusCode == 206 {
								if seg, err := os.CreateTemp(dir, "wseg-*.ts"); err == nil {
									_, copyErr := io.Copy(seg, io.LimitReader(resp.Body, 32<<20))
									seg.Close()
									if copyErr == nil && ppeelist.Frame(ctx, seg.Name(), outPath) == nil {
										if it.Width == 0 || it.Height == 0 {
											if w, h := decodeThumbDims(outPath); w > 0 && h > 0 {
												shortsStore().SetMediaMeta(it.Key, w, h, 0)
											}
										}
										_ = os.Remove(seg.Name())
										resp.Body.Close()
										return true
									}
									_ = os.Remove(seg.Name())
								}
							}
							resp.Body.Close()
						}
					}
				}
			}
		}
	}
	link, _, err := op.Link(ctx, storage, actual, model.LinkArgs{})
	if err != nil || link == nil || link.URL == "" {
		return false
	}
	var hdrs strings.Builder
	hasUA := false
	for k, vals := range link.Header {
		if strings.EqualFold(k, "User-Agent") {
			hasUA = true
		}
		for _, v := range vals {
			hdrs.WriteString(k)
			hdrs.WriteString(": ")
			hdrs.WriteString(v)
			hdrs.WriteString("\r\n")
		}
	}
	if !hasUA {
		hdrs.WriteString("User-Agent: Mozilla/5.0\r\n")
	}
	tmp := outPath + ".wtmp.jpg"
	for _, seek := range []string{"1", "0"} {
		args := []string{"-hide_banner", "-loglevel", "error", "-y"}
		if hdrs.Len() > 0 {
			args = append(args, "-headers", hdrs.String())
		}
		args = append(args, "-ss", seek, "-i", link.URL, "-frames:v", "1", "-vf", "scale=480:-2", "-q:v", "5", tmp)
		cmd := exec.CommandContext(ctx, "ffmpeg", args...)
		if err := cmd.Run(); err == nil {
			if info, statErr := os.Stat(tmp); statErr == nil && info.Size() > 0 {
				if os.Rename(tmp, outPath) == nil {
					if it.Width == 0 || it.Height == 0 {
						if w, h := decodeThumbDims(outPath); w > 0 && h > 0 {
							shortsStore().SetMediaMeta(it.Key, w, h, 0)
						}
					}
					if it.Duration == 0 {
						go probeShortDuration(it.Key, link.URL, hdrs.String())
					}
					return true
				}
			}
		}
		_ = os.Remove(tmp)
	}
	return false
}

// startShortsThumbWarm starts a gentle single-concurrency background thumbnail pre-warmer (1.4s pacing).
// Safe to call repeatedly: no-op if already running or if there are no indexed items.
func startShortsThumbWarm() (running bool, done, total int) {
	shortsWarmMu.Lock()
	if shortsWarmRunning {
		done, total = shortsWarmDone, shortsWarmTotal
		shortsWarmMu.Unlock()
		return true, done, total
	}
	items := shortsStore().List()
	if len(items) == 0 {
		shortsWarmMu.Unlock()
		return false, 0, 0
	}
	ctx, cancel := context.WithCancel(context.Background())
	shortsWarmRunning = true
	shortsWarmDone = 0
	shortsWarmTotal = len(items)
	shortsWarmCancel = cancel
	shortsWarmMu.Unlock()

	go func(list []ppeelist.ShortItem) {
		defer func() {
			shortsWarmMu.Lock()
			shortsWarmRunning = false
			shortsWarmCancel = nil
			shortsWarmMu.Unlock()
		}()
		dir := ppeelist.DataDir(flags.DataDir, "shorts_thumbs")
		_ = os.MkdirAll(dir, 0o700)
		for _, it := range list {
			if ctx.Err() != nil {
				return
			}
			storage, actual, err := op.GetStorageAndActualPath(it.Key)
			alreadyCached := false
			if err == nil {
				tKey := ppeelist.ThumbKey(storage.GetStorage().ID, actual, it.Size, time.Unix(it.ModTime, 0))
				if _, ok := ppeelist.VideoThumbs(flags.DataDir).File(tKey); ok {
					alreadyCached = true
				} else if info, err := os.Stat(filepath.Join(dir, tKey+".jpg")); err == nil && info.Size() > 0 {
					alreadyCached = true
				}
			}
			if !alreadyCached {
				for recentStreamActive(15 * time.Second) {
					if !pace115(ctx, 2*time.Second) {
						return
					}
				}
				tctx, tc := context.WithTimeout(ctx, 20*time.Second)
				_ = warmCaptureOneShort(tctx, it, dir)
				tc()
				if !pace115(ctx, 1400*time.Millisecond) {
					return
				}
			}
			shortsWarmMu.Lock()
			shortsWarmDone++
			shortsWarmMu.Unlock()
		}
	}(items)

	return true, 0, len(items)
}

var shortsAutoWarmOnce sync.Once

// StartShortsAutoWarm kicks off the unattended background autopilot:
//   - 15s after boot: gently pre-warms any uncached short-video covers
//   - every 2 hours: runs incremental short-video scan (auto-warms new covers),
//     scans private long-video paths so new offline downloads auto-scrape & rename,
//     and gently checks followed private actors (internally throttled to once per 6 hours).
func StartShortsAutoWarm() {
	shortsAutoWarmOnce.Do(func() {
		go func() {
			shortsDimBackfillOnce.Do(backfillShortDimsFromThumbs)
			time.Sleep(15 * time.Second)
			startShortsThumbWarm()

			// Gentle boot-time check for followed actors (only queries actors not checked in 6h).
			time.Sleep(45 * time.Second)
			if cfg := adultStore().Config(); cfg.Enabled && len(adultStore().ListFollows()) > 0 {
				fctx, fcancel := context.WithTimeout(context.Background(), 45*time.Second)
				adultStore().CheckFollows(fctx, false)
				fcancel()
			}

			ticker := time.NewTicker(2 * time.Hour)
			defer ticker.Stop()
			for range ticker.C {
				if len(shortsStore().Config().Paths) > 0 {
					startShortsScan(false)
				}
				cfg := adultStore().Config()
				if cfg.Enabled && len(cfg.Paths) > 0 {
					pathsCopy := append([]string(nil), cfg.Paths...)
					ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
					scanAdultPaths(ctx, pathsCopy)
					cancel()
				}
				if cfg.Enabled && len(adultStore().ListFollows()) > 0 {
					fctx, fcancel := context.WithTimeout(context.Background(), 45*time.Second)
					adultStore().CheckFollows(fctx, false)
					fcancel()
				}
				autoPruneLocalCacheIfNeeded()
			}
		}()
	})
}

// PpeelistShortsThumbWarm: POST /api/tgvio/shorts/thumbs/warm {stop?: bool}
func PpeelistShortsThumbWarm(c *gin.Context) {
	if _, ok := requireAdultUnlocked(c); !ok {
		return
	}
	var req struct {
		Stop bool `json:"stop"`
	}
	_ = c.ShouldBindJSON(&req)

	if req.Stop {
		shortsWarmMu.Lock()
		if shortsWarmCancel != nil {
			shortsWarmCancel()
			shortsWarmCancel = nil
		}
		shortsWarmRunning = false
		done, total := shortsWarmDone, shortsWarmTotal
		shortsWarmMu.Unlock()
		common.SuccessResp(c, gin.H{"running": false, "done": done, "total": total})
		return
	}
	running, done, total := startShortsThumbWarm()
	common.SuccessResp(c, gin.H{"running": running, "done": done, "total": total})
}

type shortsPlayEntry struct {
	revision  string
	ticket    string
	qualities []ppeelist.CloudQuality
	expires   time.Time
}

var shortsPlayCache = struct {
	sync.Mutex
	m map[string]shortsPlayEntry
}{m: map[string]shortsPlayEntry{}}

type shortsPlayPolicy struct {
	saver bool
	fresh bool
}

func (p shortsPlayPolicy) directOrigin(q string) bool           { return !p.saver && q == "origin" }
func (p shortsPlayPolicy) readTicketCache(revision string) bool { return !p.fresh && revision != "" }
func (p shortsPlayPolicy) prewarm(ticket string) bool           { return !p.saver && ticket != "" }

// PpeelistShortsPlay: GET /api/tgvio/shorts/play?key=...&saver=1&fresh=1
// Saver skips speculative segment warming and does not return a direct source.
// Fresh revalidates the same scoped short and bypasses reuse of its old ticket.
// Resolves folder password + issues (or reuses cached) 115 cloud HLS playback ticket in one single round-trip.
func PpeelistShortsPlay(c *gin.Context) {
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

	var qualities []ppeelist.CloudQuality
	ticket := ""
	c.Header("Cache-Control", "private, no-store")
	policy := shortsPlayPolicy{saver: c.Query("saver") == "1", fresh: c.Query("fresh") == "1"}
	preferredQ := strings.TrimSpace(c.Query("q"))
	info := gin.H{
		"dir":       shownDir,
		"name":      it.Name,
		"password":  folderPwd,
		"ticket":    "",
		"qualities": []ppeelist.CloudQuality{},
	}
	if !policy.saver {
		info["origin_url"] = "/d" + utils.EncodePath(it.Key, true) + "?sign=" + sign.Sign(it.Key)
	}
	// Direct playback does not need any 115 HLS quality or segment requests.
	if policy.directOrigin(preferredQ) {
		common.SuccessResp(c, info)
		return
	}
	// Re-resolve the object before consulting the playback cache. If the driver
	// cannot supply a content digest, tickets stay isolated rather than guessing.
	storage, actual, err := op.GetStorageAndActualPath(it.Key)
	if err == nil {
		if cloud, ok := storage.(ppeelist.CloudVideo); ok {
			ctx, cancel := context.WithTimeout(c.Request.Context(), 8*time.Second)
			defer cancel()
			if obj, err := op.Get(ctx, storage, actual); err == nil && obj != nil && !obj.IsDir() {
				revision := hlsObjectRevision(storage.GetStorage().ID, it.Key, obj)
				now := time.Now()
				if policy.readTicketCache(revision) {
					shortsPlayCache.Lock()
					cached, hit := shortsPlayCache.m[it.Key]
					shortsPlayCache.Unlock()
					if hit && cached.revision == revision && now.Before(cached.expires) {
						if _, valid := lookupTicket(cached.ticket); valid {
							ticket, qualities = cached.ticket, cached.qualities
						}
					}
				}
				if ticket == "" {
					if qs, err := cloud.CloudQualities(ctx, obj); err == nil && len(qs) > 0 {
						qualities = qs
						ticket = issueTicket(it.Key)
						videoTickets.Lock()
						videoTickets.m[ticket].storage, videoTickets.m[ticket].obj, videoTickets.m[ticket].qualities = storage, obj, qs
						videoTickets.Unlock()
						if revision != "" {
							shortsPlayCache.Lock()
							if len(shortsPlayCache.m) > 1000 {
								for k, v := range shortsPlayCache.m {
									if !now.Before(v.expires) {
										delete(shortsPlayCache.m, k)
									}
								}
							}
							shortsPlayCache.m[it.Key] = shortsPlayEntry{revision: revision, ticket: ticket, qualities: qs, expires: now.Add(25 * time.Minute)}
							shortsPlayCache.Unlock()
						}
					}
				}
				if policy.prewarm(ticket) && ctx.Err() == nil {
					go prewarmCloudVideo(hlsSegmentNamespace(revision, ticket), cloud, obj, qualities, preferredQ, 2, func(d float64) {
						if it.Duration <= 0 {
							shortsStore().SetDuration(it.Key, d)
						}
					})
				}
			}
		}
	}

	info["ticket"], info["qualities"] = ticket, qualities
	common.SuccessResp(c, info)
}

// PpeelistShortsAdmin: GET/POST /api/admin/tgvio/shorts
func PpeelistShortsAdmin(c *gin.Context) {
	store := shortsStore()
	if c.Request.Method == http.MethodPost {
		var req struct {
			Paths []string `json:"paths"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			common.ErrorResp(c, err, 400)
			return
		}
		if err := store.SaveConfig(ppeelist.ShortsConfig{Paths: req.Paths}); err != nil {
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
