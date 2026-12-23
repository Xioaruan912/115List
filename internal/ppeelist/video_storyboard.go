package ppeelist

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/draw"
	"image/jpeg"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	sbTileW         = 240
	sbTileH         = 135
	sbCoarseCols    = 4
	sbFullCols      = 6
	sbTargetTotal   = 36
	sbAnchorCount   = 12
	sbWorkersHi     = 2
	sbWorkersLo     = 1
	sbFetchConc     = 3
	sbNoneTTL       = 6 * time.Hour
	sbRangeSmallEnd = 655359 // 640 KB
	sbLimitSmall    = 768 << 10
	sbRangeLargeEnd = 3145727 // 3 MB
	sbLimitLarge    = 3200 << 10
)

// StoryboardTile describes one frame inside a sprite sheet.
type StoryboardTile struct {
	Idx int     `json:"idx"`
	At  float64 `json:"at"`
	Col int     `json:"col"`
	Row int     `json:"row"`
}

// StoryboardSpriteMeta describes a generated sprite sheet storyboard for scrubbing.
type StoryboardSpriteMeta struct {
	Key        string           `json:"key"`
	Dur        float64          `json:"dur"`
	Partial    bool             `json:"partial"`
	Cols       int              `json:"cols"`
	Rows       int              `json:"rows"`
	TileW      int              `json:"tile_w"`
	TileH      int              `json:"tile_h"`
	SpriteFile string           `json:"sprite_file"`
	Frames     []StoryboardTile `json:"frames"`
}

// DirectLinkFn resolves a direct playable URL and optional HTTP headers for
// origin-only videos that lack cloud HLS transcoding.
type DirectLinkFn func(ctx context.Context) (rawURL string, headers http.Header, err error)

type vsbJob struct {
	key    string
	cloud  CloudVideo
	file   any
	direct DirectLinkFn
}

// VideoStoryboardStore generates and caches progressive JPEG sprite sheets for cloud videos.
type VideoStoryboardStore struct {
	dir      string
	mu       sync.Mutex
	hiQueue  chan vsbJob
	loQueue  chan vsbJob
	queued   map[string]bool
	inflight map[string]bool
}

var (
	vsbOnce     sync.Once
	vsbInstance *VideoStoryboardStore
)

// VideoStoryboards returns the process-wide video storyboard sprite store.
func VideoStoryboards(dataDir string) *VideoStoryboardStore {
	vsbOnce.Do(func() {
		vsbInstance = newVideoStoryboardStore(DataDir(dataDir, "video_storyboards"))
		vsbInstance.start()
	})
	return vsbInstance
}

func newVideoStoryboardStore(dir string) *VideoStoryboardStore {
	return &VideoStoryboardStore{
		dir:      dir,
		hiQueue:  make(chan vsbJob, 32),
		loQueue:  make(chan vsbJob, 128),
		queued:   map[string]bool{},
		inflight: map[string]bool{},
	}
}

func (s *VideoStoryboardStore) start() {
	for i := 0; i < sbWorkersHi; i++ {
		go s.work(s.hiQueue)
	}
	for i := 0; i < sbWorkersLo; i++ {
		go s.work(s.loQueue)
	}
}

func (s *VideoStoryboardStore) folder(key string) string {
	return filepath.Join(s.dir, filepath.Base(key))
}

// Get returns cached sprite storyboard metadata if present on disk.
func (s *VideoStoryboardStore) Get(key string) (*StoryboardSpriteMeta, bool) {
	if key == "" {
		return nil, false
	}
	raw, err := os.ReadFile(filepath.Join(s.folder(key), "meta.json"))
	if err != nil {
		return nil, false
	}
	var m StoryboardSpriteMeta
	if err := json.Unmarshal(raw, &m); err != nil || len(m.Frames) == 0 || m.SpriteFile == "" {
		return nil, false
	}
	if _, err := os.Stat(filepath.Join(s.folder(key), m.SpriteFile)); err != nil {
		return nil, false
	}
	return &m, true
}

func (s *VideoStoryboardStore) hasNone(key string) bool {
	info, err := os.Stat(filepath.Join(s.folder(key), ".none"))
	return err == nil && time.Since(info.ModTime()) < sbNoneTTL
}

// SpritePath returns the safe on-disk path for a sprite image ("sprite.jpg" or "sprite_coarse.jpg").
func (s *VideoStoryboardStore) SpritePath(key, filename string) (string, bool) {
	if key == "" || (filename != "sprite.jpg" && filename != "sprite_coarse.jpg") {
		return "", false
	}
	p := filepath.Join(s.folder(key), filename)
	if info, err := os.Stat(p); err == nil && info.Size() > 0 {
		return p, true
	}
	return "", false
}

// Trigger queues storyboard generation if not already complete or in flight.
func (s *VideoStoryboardStore) Trigger(key string, cloud CloudVideo, file any, highPriority bool) {
	if key == "" || cloud == nil || file == nil {
		return
	}
	if m, ok := s.Get(key); ok && !m.Partial {
		return
	}
	if s.hasNone(key) || DriveBusy() {
		return
	}
	s.enqueue(key, cloud, file, highPriority)
}

// Want returns cached storyboard metadata if ready, and whether background generation/upgrade is pending.
func (s *VideoStoryboardStore) Want(key string, cloud CloudVideo, file any) (*StoryboardSpriteMeta, bool) {
	return s.WantWithDirect(key, cloud, file, nil)
}

// WantWithDirect returns cached storyboard metadata if ready, otherwise queues
// generation via cloud HLS or direct HTTP range seeking fallback.
func (s *VideoStoryboardStore) WantWithDirect(key string, cloud CloudVideo, file any, direct DirectLinkFn) (*StoryboardSpriteMeta, bool) {
	if key == "" {
		return nil, false
	}
	m, ok := s.Get(key)
	if ok && !m.Partial {
		return m, false
	}
	if s.hasNone(key) {
		return m, false
	}
	if ((cloud != nil && file != nil) || direct != nil) && !DriveBusy() {
		s.enqueueJob(vsbJob{key: key, cloud: cloud, file: file, direct: direct}, true)
	}
	s.mu.Lock()
	busy := s.queued[key] || s.inflight[key]
	s.mu.Unlock()
	return m, busy
}

func (s *VideoStoryboardStore) enqueue(key string, cloud CloudVideo, file any, highPriority bool) {
	s.enqueueJob(vsbJob{key: key, cloud: cloud, file: file}, highPriority)
}

func (s *VideoStoryboardStore) enqueueJob(job vsbJob, highPriority bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.queued[job.key] || s.inflight[job.key] {
		return
	}
	if highPriority {
		select {
		case s.hiQueue <- job:
			s.queued[job.key] = true
			return
		default:
		}
	}
	select {
	case s.loQueue <- job:
		s.queued[job.key] = true
	default:
	}
}

func (s *VideoStoryboardStore) work(ch <-chan vsbJob) {
	for job := range ch {
		s.mu.Lock()
		delete(s.queued, job.key)
		if s.inflight[job.key] {
			s.mu.Unlock()
			continue
		}
		s.inflight[job.key] = true
		s.mu.Unlock()

		if m, ok := s.Get(job.key); !ok || m.Partial {
			if !DriveBusy() {
				ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
				err := s.build(ctx, job)
				cancel()
				if errors.Is(err, errNoTranscode) {
					_ = os.MkdirAll(s.folder(job.key), 0o700)
					_ = os.WriteFile(filepath.Join(s.folder(job.key), ".none"), nil, 0o600)
				}
			}
		}

		s.mu.Lock()
		delete(s.inflight, job.key)
		s.mu.Unlock()
	}
}

type extractedFrame struct {
	segIdx int
	at     float64
	img    image.Image
}

func selectTargetSegments(totalSegs int, totalDur float64, starts []float64) []int {
	if totalSegs <= 0 || totalDur <= 0 {
		return nil
	}
	want := sbTargetTotal
	if totalSegs < want {
		want = totalSegs
	}
	seen := map[int]bool{}
	out := make([]int, 0, want)
	for i := 0; i < want; i++ {
		frac := 0.02
		if want > 1 {
			frac = 0.02 + 0.95*float64(i)/float64(want-1)
		}
		targetAt := totalDur * frac
		segIdx := sort.Search(len(starts), func(j int) bool { return starts[j] > targetAt }) - 1
		if segIdx < 0 {
			segIdx = 0
		}
		if segIdx >= totalSegs {
			segIdx = totalSegs - 1
		}
		if !seen[segIdx] {
			seen[segIdx] = true
			out = append(out, segIdx)
		}
	}
	return out
}

func pickAnchorIndices(targets []int) (anchors []int, rest []int) {
	if len(targets) <= sbAnchorCount {
		return targets, nil
	}
	picked := map[int]bool{}
	for i := 0; i < sbAnchorCount; i++ {
		pos := i * (len(targets) - 1) / (sbAnchorCount - 1)
		idx := targets[pos]
		if !picked[idx] {
			picked[idx] = true
			anchors = append(anchors, idx)
		}
	}
	for _, idx := range targets {
		if !picked[idx] {
			rest = append(rest, idx)
		}
	}
	return anchors, rest
}

func (s *VideoStoryboardStore) build(ctx context.Context, job vsbJob) error {
	if job.cloud != nil && job.file != nil {
		err := s.buildCloud(ctx, job)
		if err == nil || job.direct == nil {
			return err
		}
		log.Printf("[storyboard] cloud build fallback to direct key=%s err=%v", job.key[:min(12, len(job.key))], err)
	}
	if job.direct != nil {
		return s.buildDirect(ctx, job)
	}
	return errNoTranscode
}

func (s *VideoStoryboardStore) buildCloud(ctx context.Context, job vsbJob) error {
	qualities, err := job.cloud.CloudQualities(ctx, job.file)
	if err != nil {
		return err
	}
	if len(qualities) == 0 {
		return errNoTranscode
	}
	smallest := qualities[0]
	for _, q := range qualities {
		if q.Height > 0 && (smallest.Height == 0 || q.Height < smallest.Height) {
			smallest = q
		}
	}
	playlist, err := job.cloud.CloudPlaylist(ctx, job.file, smallest.ID)
	if err != nil {
		return err
	}
	if len(playlist.Segments) == 0 {
		return errNoTranscode
	}
	total := 0.0
	starts := make([]float64, len(playlist.Segments))
	for i, seg := range playlist.Segments {
		starts[i] = total
		total += seg.Duration
	}
	if total <= 0 {
		return errNoTranscode
	}

	targets := selectTargetSegments(len(playlist.Segments), total, starts)
	if len(targets) == 0 {
		return errNoTranscode
	}
	outDir := s.folder(job.key)
	if err := os.MkdirAll(outDir, 0o700); err != nil {
		return err
	}

	anchors, rest := pickAnchorIndices(targets)
	stage1Frames := s.fetchFrames(ctx, job.cloud, playlist.Segments, starts, anchors, outDir)
	if len(stage1Frames) == 0 && len(rest) > 0 {
		// If anchors failed transiently, do not give up before trying rest.
		stage1Frames = s.fetchFrames(ctx, job.cloud, playlist.Segments, starts, rest, outDir)
		rest = nil
	}
	if len(stage1Frames) == 0 {
		return errors.New("preview frames temporarily unavailable")
	}

	if err := writeSpriteMeta(outDir, job.key, total, len(rest) > 0, sbCoarseCols, "sprite_coarse.jpg", stage1Frames); err != nil {
		return err
	}
	if len(rest) == 0 {
		return writeSpriteMeta(outDir, job.key, total, false, sbFullCols, "sprite.jpg", stage1Frames)
	}

	stage2Extra := s.fetchFrames(ctx, job.cloud, playlist.Segments, starts, rest, outDir)
	combined := append(stage1Frames, stage2Extra...)
	sort.Slice(combined, func(i, j int) bool { return combined[i].at < combined[j].at })
	return writeSpriteMeta(outDir, job.key, total, false, sbFullCols, "sprite.jpg", combined)
}

func extractFFmpegUA(h http.Header) string {
	if ua := strings.TrimSpace(h.Get("User-Agent")); ua != "" {
		return ua
	}
	return danmakuDefaultUA
}

func formatFFmpegHeaders(h http.Header) string {
	if len(h) == 0 {
		return ""
	}
	var b strings.Builder
	for k, vals := range h {
		if strings.EqualFold(k, "User-Agent") {
			continue
		}
		for _, v := range vals {
			k = strings.TrimSpace(k)
			v = strings.TrimSpace(v)
			if k == "" || v == "" || strings.ContainsAny(k+v, "\r\n") {
				continue
			}
			b.WriteString(k)
			b.WriteString(": ")
			b.WriteString(v)
			b.WriteString("\r\n")
		}
	}
	return b.String()
}

func isRemoteMediaURL(raw string) bool {
	low := strings.ToLower(strings.TrimSpace(raw))
	return strings.HasPrefix(low, "http://") || strings.HasPrefix(low, "https://")
}

func probeDirectDuration(ctx context.Context, rawURL, ua, hdrStr string) (float64, error) {
	pCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	args := []string{"-v", "error"}
	if isRemoteMediaURL(rawURL) {
		args = append(args, "-rw_timeout", "10000000", "-user_agent", ua)
		if hdrStr != "" {
			args = append(args, "-headers", hdrStr)
		}
	}
	args = append(args, "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", rawURL)
	out, err := exec.CommandContext(pCtx, "ffprobe", args...).Output()
	if err != nil {
		return 0, err
	}
	dur, err := strconv.ParseFloat(strings.TrimSpace(string(out)), 64)
	if err != nil || dur <= 1 {
		return 0, errors.New("invalid duration")
	}
	return dur, nil
}

func fetchDirectFrames(ctx context.Context, rawURL, ua, hdrStr string, times []float64) []extractedFrame {
	if len(times) == 0 {
		return nil
	}
	vf := "scale=240:135:force_original_aspect_ratio=increase,crop=240:135"
	var (
		wg  sync.WaitGroup
		mu  sync.Mutex
		sem = make(chan struct{}, sbFetchConc)
		out = make([]extractedFrame, 0, len(times))
	)
	for i, at := range times {
		if ctx.Err() != nil {
			break
		}
		idx, ts := i, at
		wg.Add(1)
		go func() {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				return
			}
			fCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
			defer cancel()
			args := []string{"-hide_banner", "-loglevel", "error"}
			if isRemoteMediaURL(rawURL) {
				args = append(args, "-rw_timeout", "10000000", "-user_agent", ua)
				if hdrStr != "" {
					args = append(args, "-headers", hdrStr)
				}
			}
			args = append(args,
				"-ss", fmt.Sprintf("%.2f", ts),
				"-i", rawURL,
				"-frames:v", "1",
				"-vf", vf,
				"-f", "image2pipe", "-vcodec", "mjpeg", "-q:v", "5", "pipe:1",
			)
			jpg, err := exec.CommandContext(fCtx, "ffmpeg", args...).Output()
			if err != nil || len(jpg) == 0 {
				return
			}
			img, err := jpeg.Decode(bytes.NewReader(jpg))
			if err != nil {
				return
			}
			mu.Lock()
			out = append(out, extractedFrame{segIdx: idx, at: ts, img: img})
			mu.Unlock()
		}()
	}
	wg.Wait()
	sort.Slice(out, func(i, j int) bool { return out[i].at < out[j].at })
	return out
}

func (s *VideoStoryboardStore) buildDirect(ctx context.Context, job vsbJob) error {
	rawURL, hdrs, err := job.direct(ctx)
	if err != nil || strings.TrimSpace(rawURL) == "" {
		log.Printf("[storyboard] direct link failed key=%s err=%v", job.key[:min(12, len(job.key))], err)
		return errors.New("direct video link unavailable")
	}
	ua := extractFFmpegUA(hdrs)
	hdrStr := formatFFmpegHeaders(hdrs)
	total, err := probeDirectDuration(ctx, rawURL, ua, hdrStr)
	if err != nil || total <= 1 {
		log.Printf("[storyboard] direct ffprobe failed key=%s err=%v", job.key[:min(12, len(job.key))], err)
		return errors.New("direct video duration probe failed")
	}
	want := sbTargetTotal
	if total < 60 {
		want = sbAnchorCount
	}
	allTimes := make([]float64, 0, want)
	for i := 0; i < want; i++ {
		frac := 0.02
		if want > 1 {
			frac = 0.02 + 0.95*float64(i)/float64(want-1)
		}
		allTimes = append(allTimes, total*frac)
	}
	indices := make([]int, len(allTimes))
	for i := range allTimes {
		indices[i] = i
	}
	anchorIdx, restIdx := pickAnchorIndices(indices)
	anchorTimes := make([]float64, 0, len(anchorIdx))
	for _, i := range anchorIdx {
		anchorTimes = append(anchorTimes, allTimes[i])
	}
	restTimes := make([]float64, 0, len(restIdx))
	for _, i := range restIdx {
		restTimes = append(restTimes, allTimes[i])
	}
	outDir := s.folder(job.key)
	if err := os.MkdirAll(outDir, 0o700); err != nil {
		return err
	}
	stage1Frames := fetchDirectFrames(ctx, rawURL, ua, hdrStr, anchorTimes)
	if len(stage1Frames) == 0 {
		log.Printf("[storyboard] direct stage1 extracted 0 frames key=%s dur=%.1f", job.key[:min(12, len(job.key))], total)
		return errors.New("direct preview frames unavailable")
	}
	if err := writeSpriteMeta(outDir, job.key, total, len(restTimes) > 0, sbCoarseCols, "sprite_coarse.jpg", stage1Frames); err != nil {
		return err
	}
	if len(restTimes) == 0 {
		return writeSpriteMeta(outDir, job.key, total, false, sbFullCols, "sprite.jpg", stage1Frames)
	}
	stage2Extra := fetchDirectFrames(ctx, rawURL, ua, hdrStr, restTimes)
	combined := append(stage1Frames, stage2Extra...)
	sort.Slice(combined, func(i, j int) bool { return combined[i].at < combined[j].at })
	return writeSpriteMeta(outDir, job.key, total, false, sbFullCols, "sprite.jpg", combined)
}

func (s *VideoStoryboardStore) fetchFrames(
	ctx context.Context,
	cloud CloudVideo,
	segments []CloudSegment,
	starts []float64,
	indices []int,
	outDir string,
) []extractedFrame {
	if len(indices) == 0 {
		return nil
	}
	var (
		wg  sync.WaitGroup
		mu  sync.Mutex
		sem = make(chan struct{}, sbFetchConc)
		out = make([]extractedFrame, 0, len(indices))
	)
	for _, segIdx := range indices {
		if ctx.Err() != nil {
			break
		}
		segIdx := segIdx
		wg.Add(1)
		go func() {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				return
			}
			img := fetchSegmentFrame(ctx, cloud, segments[segIdx].URL, outDir)
			if img != nil {
				mu.Lock()
				out = append(out, extractedFrame{segIdx: segIdx, at: starts[segIdx], img: img})
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	sort.Slice(out, func(i, j int) bool { return out[i].at < out[j].at })
	return out
}

func fetchSegmentFrame(ctx context.Context, cloud CloudVideo, segURL, outDir string) image.Image {
	attempts := []struct {
		rng   string
		limit int64
	}{
		{rng: "bytes=0-655359", limit: sbLimitSmall},
		{rng: "bytes=0-3145727", limit: sbLimitLarge},
	}
	for _, att := range attempts {
		if ctx.Err() != nil {
			return nil
		}
		resp, err := cloud.CloudSegmentGet(ctx, segURL, att.rng)
		if err != nil {
			return nil
		}
		if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusPartialContent {
			resp.Body.Close()
			return nil
		}
		data, readErr := io.ReadAll(io.LimitReader(resp.Body, att.limit))
		resp.Body.Close()
		if readErr != nil || len(data) == 0 {
			continue
		}
		if img := decodeSegmentThumb(ctx, data, outDir); img != nil {
			return img
		}
	}
	return nil
}

func decodeSegmentThumb(ctx context.Context, data []byte, outDir string) image.Image {
	isTS := len(data) > 0 && data[0] == 0x47
	vf := "scale=240:135:force_original_aspect_ratio=increase,crop=240:135"
	var cmd *exec.Cmd
	if isTS {
		cmd = exec.CommandContext(ctx, "ffmpeg", "-hide_banner", "-loglevel", "error",
			"-f", "mpegts", "-i", "pipe:0", "-frames:v", "1", "-vf", vf,
			"-f", "image2pipe", "-vcodec", "mjpeg", "-q:v", "5", "pipe:1")
		cmd.Stdin = bytes.NewReader(data)
	} else {
		tmp, err := os.CreateTemp(outDir, "sb-seg-*.bin")
		if err != nil {
			return nil
		}
		tmpName := tmp.Name()
		_, _ = tmp.Write(data)
		_ = tmp.Close()
		defer os.Remove(tmpName)
		cmd = exec.CommandContext(ctx, "ffmpeg", "-hide_banner", "-loglevel", "error",
			"-i", tmpName, "-frames:v", "1", "-vf", vf,
			"-f", "image2pipe", "-vcodec", "mjpeg", "-q:v", "5", "pipe:1")
	}
	jpgBytes, err := cmd.Output()
	if err != nil || len(jpgBytes) == 0 {
		return nil
	}
	img, err := jpeg.Decode(bytes.NewReader(jpgBytes))
	if err != nil {
		return nil
	}
	return img
}

func writeSpriteMeta(
	outDir, key string,
	dur float64,
	partial bool,
	cols int,
	spriteFile string,
	frames []extractedFrame,
) error {
	if len(frames) == 0 {
		return errNoTranscode
	}
	if cols <= 0 {
		cols = sbFullCols
	}
	if len(frames) < cols {
		cols = len(frames)
	}
	rows := (len(frames) + cols - 1) / cols
	sheet := image.NewRGBA(image.Rect(0, 0, cols*sbTileW, rows*sbTileH))
	tiles := make([]StoryboardTile, 0, len(frames))
	for i, fr := range frames {
		col := i % cols
		row := i / cols
		dst := image.Rect(col*sbTileW, row*sbTileH, (col+1)*sbTileW, (row+1)*sbTileH)
		draw.Draw(sheet, dst, fr.img, fr.img.Bounds().Min, draw.Src)
		tiles = append(tiles, StoryboardTile{
			Idx: i,
			At:  fr.at,
			Col: col,
			Row: row,
		})
	}

	tmpSprite := filepath.Join(outDir, spriteFile+".tmp")
	f, err := os.Create(tmpSprite)
	if err != nil {
		return err
	}
	encErr := jpeg.Encode(f, sheet, &jpeg.Options{Quality: 76})
	closeErr := f.Close()
	if encErr != nil || closeErr != nil {
		_ = os.Remove(tmpSprite)
		if encErr != nil {
			return encErr
		}
		return closeErr
	}
	if err := os.Rename(tmpSprite, filepath.Join(outDir, spriteFile)); err != nil {
		_ = os.Remove(tmpSprite)
		return err
	}

	meta := StoryboardSpriteMeta{
		Key:        key,
		Dur:        dur,
		Partial:    partial,
		Cols:       cols,
		Rows:       rows,
		TileW:      sbTileW,
		TileH:      sbTileH,
		SpriteFile: spriteFile,
		Frames:     tiles,
	}
	raw, err := json.Marshal(meta)
	if err != nil {
		return err
	}
	tmpMeta := filepath.Join(outDir, "meta.json.tmp")
	if err := os.WriteFile(tmpMeta, raw, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmpMeta, filepath.Join(outDir, "meta.json")); err != nil {
		return err
	}
	if !partial && spriteFile == "sprite.jpg" {
		_ = os.Remove(filepath.Join(outDir, "sprite_coarse.jpg"))
	}
	return nil
}
