package handles

import (
	"encoding/json"
	"io/fs"
	"os"
	stdpath "path"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/tgvio"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
)

// Local VPS cache governance: reports disk usage across rebuildable media caches
// under data/tgvio/, cleans orphaned/stale artifacts safely, and enforces an optional
// LRU size ceiling so a shared VPS disk never fills silently.

type cachePolicy struct {
	MaxCacheMB      int64 `json:"max_cache_mb"` // 0 = unlimited; default 2048 MB (2 GB)
	LastPruneAt     int64 `json:"last_prune_at,omitempty"`
	LastPrunedBytes int64 `json:"last_pruned_bytes,omitempty"`
	LastPrunedFiles int   `json:"last_pruned_files,omitempty"`
}

type cacheBucketInfo struct {
	ID          string `json:"id"`
	Label       string `json:"label"`
	Files       int    `json:"files"`
	Bytes       int64  `json:"bytes"`
	Rebuildable bool   `json:"rebuildable"`
}

type cacheStatusResp struct {
	TotalBytes int64             `json:"total_bytes"`
	TotalFiles int               `json:"total_files"`
	Buckets    []cacheBucketInfo `json:"buckets"`
	Disk       *diskUsageInfo    `json:"disk,omitempty"`
	Policy     cachePolicy       `json:"policy"`
}

var (
	cachePolicyMu    sync.Mutex
	lastAutoCacheRun time.Time
)

func cachePolicyFile(dataDir string) string {
	return filepath.Join(dataDir, "tgvio", "cache_policy.json")
}

func loadCachePolicy(dataDir string) cachePolicy {
	p := cachePolicy{MaxCacheMB: 2048}
	if raw, err := os.ReadFile(cachePolicyFile(dataDir)); err == nil {
		_ = json.Unmarshal(raw, &p)
		if p.MaxCacheMB < 0 {
			p.MaxCacheMB = 0
		}
	}
	return p
}

func saveCachePolicy(dataDir string, p cachePolicy) {
	path := cachePolicyFile(dataDir)
	_ = os.MkdirAll(filepath.Dir(path), 0o755)
	if raw, err := json.Marshal(p); err == nil {
		tmp := path + ".tmp"
		if os.WriteFile(tmp, raw, 0o600) == nil {
			_ = os.Rename(tmp, path)
		}
	}
}

type cacheBucketSpec struct {
	ID          string
	Label       string
	Subdir      string
	Rebuildable bool
}

var cacheBucketSpecs = []cacheBucketSpec{
	{ID: "danmaku", Label: "外部弹幕缓存", Subdir: "danmaku/cache", Rebuildable: true},
	{ID: "posters", Label: "TMDB 海报图片", Subdir: "posters", Rebuildable: true},
	{ID: "thumbs", Label: "视频缩略图", Subdir: "thumbs", Rebuildable: true},
	{ID: "shorts_thumbs", Label: "短视频封面", Subdir: "shorts_thumbs", Rebuildable: true},
	{ID: "adult_posters", Label: "扩展元数据图", Subdir: "adult_posters", Rebuildable: false},
	{ID: "adult_storyboards", Label: "视频预览分镜", Subdir: "adult_storyboards", Rebuildable: true},
	{ID: "video_storyboards", Label: "进度预览缩略图", Subdir: "video_storyboards", Rebuildable: true},
	{ID: "staged", Label: "大文件续传暂存", Subdir: "staged", Rebuildable: false},
}

func measureDir(dir string) (files int, bytes int64) {
	_ = filepath.WalkDir(dir, func(_ string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if info, ierr := d.Info(); ierr == nil {
			files++
			bytes += info.Size()
		}
		return nil
	})
	return files, bytes
}

func collectCacheStatus(dataDir string) cacheStatusResp {
	root := filepath.Join(dataDir, "tgvio")
	buckets := make([]cacheBucketInfo, 0, len(cacheBucketSpecs))
	var totalBytes int64
	var totalFiles int
	for _, spec := range cacheBucketSpecs {
		f, b := measureDir(filepath.Join(root, spec.Subdir))
		buckets = append(buckets, cacheBucketInfo{
			ID:          spec.ID,
			Label:       spec.Label,
			Files:       f,
			Bytes:       b,
			Rebuildable: spec.Rebuildable,
		})
		totalBytes += b
		totalFiles += f
	}
	cachePolicyMu.Lock()
	pol := loadCachePolicy(dataDir)
	cachePolicyMu.Unlock()
	return cacheStatusResp{
		TotalBytes: totalBytes,
		TotalFiles: totalFiles,
		Buckets:    buckets,
		Disk:       readHostDiskUsage(dataDir),
		Policy:     pol,
	}
}

type cachePruneResult struct {
	RemovedFiles int   `json:"removed_files"`
	FreedBytes   int64 `json:"freed_bytes"`
}

func removeFileCounting(path string, size int64, res *cachePruneResult) {
	if err := os.Remove(path); err == nil {
		res.RemovedFiles++
		res.FreedBytes += size
	}
}

func removeEmptySubdirs(root string) {
	var dirs []string
	_ = filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err == nil && d.IsDir() && p != root {
			dirs = append(dirs, p)
		}
		return nil
	})
	// Deepest first so nested empty dirs collapse cleanly.
	sort.Slice(dirs, func(i, j int) bool { return len(dirs[i]) > len(dirs[j]) })
	for _, d := range dirs {
		entries, err := os.ReadDir(d)
		if err == nil && len(entries) == 0 {
			_ = os.Remove(d)
		}
	}
}

// pruneCacheOrphans removes only safely unreferenced / expired / zero-byte cache files.
func pruneCacheOrphans(dataDir string, now time.Time) cachePruneResult {
	var res cachePruneResult
	root := filepath.Join(dataDir, "tgvio")

	// 1. posters/: remove files not referenced by any TMDB library entry (only if index non-empty).
	if lib := posters().Library(); len(lib) > 0 {
		keep := map[string]bool{}
		for _, p := range lib {
			if f := stdpath.Base(strings.TrimSpace(p.Poster)); f != "" && f != "." && f != "/" {
				keep[f] = true
			}
			if f := stdpath.Base(strings.TrimSpace(p.Backdrop)); f != "" && f != "." && f != "/" {
				keep[f] = true
			}
		}
		postersDir := filepath.Join(root, "posters")
		_ = filepath.WalkDir(postersDir, func(p string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() {
				return nil
			}
			info, ierr := d.Info()
			if ierr != nil {
				return nil
			}
			// Keep very recent files (< 1h) in case a lookup is mid-flight.
			if now.Sub(info.ModTime()) < time.Hour {
				return nil
			}
			if !keep[d.Name()] {
				removeFileCounting(p, info.Size(), &res)
			}
			return nil
		})
		removeEmptySubdirs(postersDir)
	}

	// 2. adult_posters/: remove unreferenced covers/thumbs (only if index non-empty).
	if alib := adultStore().Library(); len(alib) > 0 {
		keep := map[string]bool{}
		for _, it := range alib {
			if it.CoverFile != "" {
				keep[filepath.Base(it.CoverFile)] = true
			}
			if it.ThumbFile != "" {
				keep[filepath.Base(it.ThumbFile)] = true
			}
		}
		apDir := filepath.Join(root, "adult_posters")
		_ = filepath.WalkDir(apDir, func(p string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() {
				return nil
			}
			info, ierr := d.Info()
			if ierr != nil || now.Sub(info.ModTime()) < time.Hour {
				return nil
			}
			if !keep[d.Name()] {
				removeFileCounting(p, info.Size(), &res)
			}
			return nil
		})
	}

	// 3. shorts_thumbs/: remove orphaned covers whose clip was deleted + stale .none markers.
	shortsList := shortsStore().List()
	liveShortThumbs := map[string]bool{}
	allShortKeysResolved := len(shortsList) > 0
	for _, it := range shortsList {
		storage, actual, err := op.GetStorageAndActualPath(it.Key)
		if err != nil {
			allShortKeysResolved = false
			break
		}
		tk := tgvio.ThumbKey(storage.GetStorage().ID, actual, it.Size, time.Unix(it.ModTime, 0))
		liveShortThumbs[tk+".jpg"] = true
	}
	stDir := filepath.Join(root, "shorts_thumbs")
	_ = filepath.WalkDir(stDir, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		info, ierr := d.Info()
		if ierr != nil {
			return nil
		}
		name := d.Name()
		if info.Size() == 0 && now.Sub(info.ModTime()) > 10*time.Minute {
			removeFileCounting(p, 0, &res)
			return nil
		}
		if strings.HasSuffix(name, ".none") && now.Sub(info.ModTime()) > 24*time.Hour {
			removeFileCounting(p, info.Size(), &res)
			return nil
		}
		if allShortKeysResolved && strings.HasSuffix(name, ".jpg") && now.Sub(info.ModTime()) > time.Hour && !liveShortThumbs[name] {
			removeFileCounting(p, info.Size(), &res)
		}
		return nil
	})

	// 4. thumbs/: remove expired .none markers and broken zero-byte files.
	thumbsDir := filepath.Join(root, "thumbs")
	_ = filepath.WalkDir(thumbsDir, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		info, ierr := d.Info()
		if ierr != nil {
			return nil
		}
		if (info.Size() == 0 && now.Sub(info.ModTime()) > 10*time.Minute) || (strings.HasSuffix(d.Name(), ".none") && now.Sub(info.ModTime()) > 24*time.Hour) {
			removeFileCounting(p, info.Size(), &res)
		}
		return nil
	})

	// 5. adult_storyboards/ & video_storyboards/: remove expired .none markers and collapse empty folders.
	for _, sub := range []string{"adult_storyboards", "video_storyboards"} {
		sbDir := filepath.Join(root, sub)
		_ = filepath.WalkDir(sbDir, func(p string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() {
				return nil
			}
			info, ierr := d.Info()
			if ierr != nil {
				return nil
			}
			if d.Name() == ".none" && now.Sub(info.ModTime()) > 24*time.Hour {
				removeFileCounting(p, info.Size(), &res)
			}
			return nil
		})
		removeEmptySubdirs(sbDir)
	}

	// Only the staged-session manager knows whether an upload is still running.
	// Its own GC handles expiry; single-file mtimes are not session lifetimes.

	return res
}

type lruFile struct {
	path  string
	size  int64
	mtime time.Time
}

// pruneCacheLRU evicts oldest rebuildable cache files until total cache <= targetBytes.
func pruneCacheLRU(dataDir string, maxBytes int64) cachePruneResult {
	res := pruneCacheOrphans(dataDir, time.Now())
	if maxBytes <= 0 {
		return res
	}
	status := collectCacheStatus(dataDir)
	if status.TotalBytes <= maxBytes {
		return res
	}
	targetBytes := int64(float64(maxBytes) * 0.85)
	excess := status.TotalBytes - targetBytes
	if excess <= 0 {
		return res
	}
	root := filepath.Join(dataDir, "tgvio")
	var files []lruFile
	for _, sub := range []string{"adult_storyboards", "video_storyboards", "thumbs", "shorts_thumbs", "posters", "danmaku/cache"} {
		dir := filepath.Join(root, sub)
		_ = filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() {
				return nil
			}
			if info, ierr := d.Info(); ierr == nil {
				files = append(files, lruFile{path: p, size: info.Size(), mtime: info.ModTime()})
			}
			return nil
		})
	}
	sort.Slice(files, func(i, j int) bool { return files[i].mtime.Before(files[j].mtime) })
	var freed int64
	for _, f := range files {
		if freed >= excess {
			break
		}
		if err := os.Remove(f.path); err == nil {
			res.RemovedFiles++
			res.FreedBytes += f.size
			freed += f.size
		}
	}
	removeEmptySubdirs(filepath.Join(root, "adult_storyboards"))
	removeEmptySubdirs(filepath.Join(root, "video_storyboards"))
	removeEmptySubdirs(filepath.Join(root, "posters"))
	return res
}

func clearCacheBucket(dataDir, bucketID string) (cachePruneResult, bool) {
	var res cachePruneResult
	var spec *cacheBucketSpec
	for i := range cacheBucketSpecs {
		if cacheBucketSpecs[i].ID == bucketID {
			spec = &cacheBucketSpecs[i]
			break
		}
	}
	if spec == nil || !spec.Rebuildable {
		return res, false
	}
	dir := filepath.Join(dataDir, "tgvio", spec.Subdir)
	_ = filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if info, ierr := d.Info(); ierr == nil {
			removeFileCounting(p, info.Size(), &res)
		}
		return nil
	})
	removeEmptySubdirs(dir)
	return res, true
}

func recordCachePrune(dataDir string, res cachePruneResult) {
	cachePolicyMu.Lock()
	pol := loadCachePolicy(dataDir)
	pol.LastPruneAt = time.Now().Unix()
	pol.LastPrunedBytes = res.FreedBytes
	pol.LastPrunedFiles = res.RemovedFiles
	saveCachePolicy(dataDir, pol)
	cachePolicyMu.Unlock()
}

// autoPruneLocalCacheIfNeeded runs inside the background autopilot at most once per 6h.
func autoPruneLocalCacheIfNeeded() {
	cachePolicyMu.Lock()
	if time.Since(lastAutoCacheRun) < 6*time.Hour {
		cachePolicyMu.Unlock()
		return
	}
	lastAutoCacheRun = time.Now()
	pol := loadCachePolicy(flags.DataDir)
	cachePolicyMu.Unlock()
	expired := prunePlaybackCache(flags.DataDir, time.Now())
	if expired.RemovedFiles > 0 {
		recordCachePrune(flags.DataDir, expired)
	}
	if pol.MaxCacheMB <= 0 {
		return
	}
	maxBytes := pol.MaxCacheMB * 1024 * 1024
	status := collectCacheStatus(flags.DataDir)
	if status.TotalBytes <= maxBytes {
		return
	}
	res := pruneCacheLRU(flags.DataDir, maxBytes)
	recordCachePrune(flags.DataDir, res)
	if res.RemovedFiles > 0 {
		log.Infof("tgvio cache auto-prune: removed %d files, freed %d bytes", res.RemovedFiles, res.FreedBytes)
	}
}

// TgvioCacheStatus: GET /api/admin/tgvio/cache
func TgvioCacheStatus(c *gin.Context) {
	common.SuccessResp(c, collectCacheStatus(flags.DataDir))
}

// TgvioCachePrune: POST /api/admin/tgvio/cache/prune {mode, bucket?, max_cache_mb?}
func TgvioCachePrune(c *gin.Context) {
	var req struct {
		Mode       string `json:"mode"` // "orphans" | "lru" | "bucket" | "policy"
		Bucket     string `json:"bucket"`
		MaxCacheMB *int64 `json:"max_cache_mb"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	if req.MaxCacheMB != nil {
		capMB := *req.MaxCacheMB
		if capMB < 0 {
			capMB = 0
		}
		cachePolicyMu.Lock()
		pol := loadCachePolicy(flags.DataDir)
		pol.MaxCacheMB = capMB
		saveCachePolicy(flags.DataDir, pol)
		cachePolicyMu.Unlock()
	}
	var res cachePruneResult
	switch req.Mode {
	case "policy", "":
		// Policy update only.
	case "orphans":
		res = pruneCacheOrphans(flags.DataDir, time.Now())
		recordCachePrune(flags.DataDir, res)
	case "lru":
		cachePolicyMu.Lock()
		capMB := loadCachePolicy(flags.DataDir).MaxCacheMB
		cachePolicyMu.Unlock()
		if capMB <= 0 {
			capMB = 2048
		}
		res = pruneCacheLRU(flags.DataDir, capMB*1024*1024)
		recordCachePrune(flags.DataDir, res)
	case "bucket":
		var ok bool
		res, ok = clearCacheBucket(flags.DataDir, req.Bucket)
		if !ok {
			common.ErrorStrResp(c, "invalid or protected cache bucket", 400)
			return
		}
		recordCachePrune(flags.DataDir, res)
	default:
		common.ErrorStrResp(c, "invalid mode", 400)
		return
	}
	common.SuccessResp(c, gin.H{
		"result": res,
		"status": collectCacheStatus(flags.DataDir),
	})
}

func prunePlaybackCache(dataDir string, now time.Time) cachePruneResult {
	var res cachePruneResult
	for _, sub := range []string{"video_storyboards", "danmaku/cache"} {
		root := filepath.Join(dataDir, "tgvio", sub)
		_ = filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
			if err != nil || !d.Type().IsRegular() {
				return nil
			}
			name := d.Name()
			ttl := 30 * 24 * time.Hour
			if sub == "danmaku/cache" {
				if !strings.HasSuffix(name, ".json.gz") {
					return nil
				}
				ttl = 12 * time.Hour
			} else if name == ".none" {
				ttl = 6 * time.Hour
			} else if name != "sprite.jpg" && name != "sprite_coarse.jpg" && name != "meta.json" {
				return nil
			}
			if info, e := d.Info(); e == nil && now.Sub(info.ModTime()) > ttl {
				removeFileCounting(p, info.Size(), &res)
			}
			return nil
		})
	}
	return res
}
