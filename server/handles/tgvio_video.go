package handles

import (
	"bytes"
	clist "container/list"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/driver"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/tgvio"
	"github.com/OpenListTeam/OpenList/v4/pkg/utils"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	"github.com/pkg/errors"
)

// Cloud playback of videos the drive transcoded itself (115).
//
// POST /api/tgvio/video checks access like /api/fs/get (or a share's code for
// share visitors) and answers with the available qualities and a ticket. The
// ticket is a random, unguessable key for the real path that expires after
// 12 hours; the player then asks /tgvio/hls/<ticket>/<quality>/index.m3u8 and
// its segments. The real path never appears in a URL, so a share does not leak
// where its files live.

const ticketTTL = 12 * time.Hour

type videoTicket struct {
	path      string
	expires   time.Time
	storage   driver.Driver
	obj       model.Obj
	qualities []tgvio.CloudQuality
}

var videoTickets = struct {
	sync.Mutex
	m map[string]*videoTicket
}{m: map[string]*videoTicket{}}

func issueTicket(path string) string {
	raw := make([]byte, 18)
	_, _ = rand.Read(raw)
	id := base64.RawURLEncoding.EncodeToString(raw)
	videoTickets.Lock()
	defer videoTickets.Unlock()
	now := time.Now()
	if len(videoTickets.m) > 2000 {
		for key, t := range videoTickets.m {
			if now.After(t.expires) {
				delete(videoTickets.m, key)
			}
		}
	}
	videoTickets.m[id] = &videoTicket{path: path, expires: now.Add(ticketTTL)}
	return id
}

func lookupTicket(id string) (*videoTicket, bool) {
	videoTickets.Lock()
	defer videoTickets.Unlock()
	t, ok := videoTickets.m[id]
	if !ok || time.Now().After(t.expires) {
		return nil, false
	}
	return t, true
}

type tgvioVideoReq struct {
	Path     string `json:"path" form:"path"`
	Password string `json:"password" form:"password"`
	Share    string `json:"share" form:"share"`
	SharePwd string `json:"share_pwd" form:"share_pwd"`
	Prewarm  bool   `json:"prewarm" form:"prewarm"`
	Quality  string `json:"quality" form:"quality"`
}

// resolveVideoPath turns the request into a real path the caller may read.
func resolveVideoPath(c *gin.Context, req *tgvioVideoReq) (string, *shareScope, int, error) {
	if req.Share != "" {
		scope, err := openShareScope(c, req.Share, req.SharePwd)
		if err != nil {
			return "", nil, shareMediaErrorCode(err), err
		}
		path := utils.FixAndCleanPath(req.Path)
		if len(scope.sharing.Files) != 1 && path == "/" {
			return "", nil, 400, errors.New("not a file")
		}
		real, err := op.GetSharingUnwrapPath(scope.sharing, path)
		return real, scope, 500, err
	}
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	if user.IsGuest() && user.Disabled {
		return "", nil, 401, errors.New("Guest user is disabled, login please")
	}
	real, err := user.JoinPath(req.Path)
	if err != nil {
		return "", nil, 403, err
	}
	if isSubProfileRequest(c) && isSubProfileBlockedRealPath(real) {
		return "", nil, 403, errors.New("password is incorrect or you have no permission")
	}
	meta, err := op.GetNearestMeta(real)
	if err != nil && !errors.Is(errors.Cause(err), errs.MetaNotFound) {
		return "", nil, 500, err
	}
	if !webCanAccess(user, meta, real, req.Password) {
		return "", nil, 403, errors.New("password is incorrect or you have no permission")
	}
	return real, nil, 200, nil
}

func shareMediaErrorCode(err error) int {
	switch {
	case errors.Is(err, errs.SharingNotFound):
		return 404
	case errors.Is(err, errs.InvalidSharing), errors.Is(err, errs.ShareVisitLimit):
		return 410
	case errors.Is(err, errs.WrongShareCode):
		return 403
	default:
		return 500
	}
}

// TgvioVideo: POST /api/tgvio/video {path, password} or {share, share_pwd, path}
func TgvioVideo(c *gin.Context) {
	var req tgvioVideoReq
	if err := c.ShouldBind(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	real, scope, code, err := resolveVideoPath(c, &req)
	if err != nil {
		common.ErrorResp(c, err, code)
		return
	}
	priv := req.Share == "" && isPrivateOrLockedRealPath(real)
	storage, actual, err := op.GetStorageAndActualPath(real)
	if err != nil {
		common.ErrorResp(c, err, 404)
		return
	}
	cloud, ok := storage.(tgvio.CloudVideo)
	if !ok {
		if scope != nil {
			obj, err := op.Get(c.Request.Context(), storage, actual)
			if err != nil {
				common.ErrorResp(c, err, 404)
				return
			}
			if obj.IsDir() {
				common.ErrorStrResp(c, "not a file", 400)
				return
			}
			if err = scope.claim(c); err != nil {
				common.ErrorResp(c, err, shareMediaErrorCode(err))
				return
			}
		}
		common.SuccessResp(c, gin.H{"qualities": []tgvio.CloudQuality{}, "private": priv})
		return
	}
	obj, err := op.Get(c.Request.Context(), storage, actual)
	if err != nil {
		common.ErrorResp(c, err, 404)
		return
	}
	qualities, err := cloud.CloudQualities(c.Request.Context(), obj)
	if claimErr := scope.claim(c); claimErr != nil {
		common.ErrorResp(c, claimErr, shareMediaErrorCode(claimErr))
		return
	}
	if err != nil || len(qualities) == 0 {
		reason := ""
		if err != nil {
			reason = err.Error()
		}
		common.SuccessResp(c, gin.H{"qualities": []tgvio.CloudQuality{}, "reason": reason, "private": priv})
		return
	}
	ticket := issueTicket(real)
	videoTickets.Lock()
	videoTickets.m[ticket].storage, videoTickets.m[ticket].obj, videoTickets.m[ticket].qualities = storage, obj, qualities
	videoTickets.Unlock()
	if req.Prewarm && req.Quality != "origin" {
		ns := hlsSegmentNamespace(hlsObjectRevision(storage.GetStorage().ID, real, obj), ticket)
		go prewarmCloudVideo(ns, cloud, obj, qualities, req.Quality, 1, nil)
	}
	common.SuccessResp(c, gin.H{"qualities": qualities, "ticket": ticket, "private": priv})
}

func qualityShortSide(q tgvio.CloudQuality) int {
	if q.Width > 0 && q.Height > 0 && q.Width < q.Height {
		return q.Width
	}
	return q.Height
}

// masterMediaPlaylist builds an ABR master playlist over the drive's qualities (capped at 1080p short-side).
func masterMediaPlaylist(qualities []tgvio.CloudQuality) string {
	var picked []tgvio.CloudQuality
	for _, q := range qualities {
		if qualityShortSide(q) <= 1080 {
			picked = append(picked, q)
		}
	}
	if len(picked) == 0 {
		picked = append(picked, qualities...)
	}
	sort.SliceStable(picked, func(i, j int) bool {
		return qualityShortSide(picked[i]) > qualityShortSide(picked[j])
	})
	var b strings.Builder
	b.WriteString("#EXTM3U\n#EXT-X-VERSION:3\n")
	for _, q := range picked {
		bw := q.Bandwidth
		if bw <= 0 {
			switch {
			case q.Height >= 1000:
				bw = 3800000
			case q.Height >= 700:
				bw = 1800000
			case q.Height >= 460:
				bw = 900000
			default:
				bw = 1500000
			}
		}
		fmt.Fprintf(&b, "#EXT-X-STREAM-INF:BANDWIDTH=%d", bw)
		if q.Width > 0 && q.Height > 0 {
			fmt.Fprintf(&b, ",RESOLUTION=%dx%d", q.Width, q.Height)
		}
		fmt.Fprintf(&b, "\n../%s/index.m3u8\n", url.PathEscape(q.ID))
	}
	return b.String()
}

// mediaPlaylist is the drive's playlist with every segment pointing back here
// by its index, so the browser never sees a drive URL.
func mediaPlaylist(playlist *tgvio.CloudPlaylist) string {
	var b strings.Builder
	fmt.Fprintf(&b, "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-TARGETDURATION:%d\n#EXT-X-MEDIA-SEQUENCE:0\n", playlist.TargetDuration)
	for i, segment := range playlist.Segments {
		fmt.Fprintf(&b, "#EXTINF:%.3f,\n%d.ts\n", segment.Duration, i)
	}
	b.WriteString("#EXT-X-ENDLIST\n")
	return b.String()
}

// lastStream: when a cloud video was last played through this server (unix
// seconds). Other videos play from the drive straight; only these break when
// the server restarts, so an upgrade waits for them (TgvioActivity).
var lastStream atomic.Int64

// TgvioActivity: GET /api/admin/tgvio/activity → {idle}: seconds since a video
// last played through the server, -1 when none has since it started.
func TgvioActivity(c *gin.Context) {
	idle := int64(-1)
	if at := lastStream.Load(); at > 0 {
		idle = time.Now().Unix() - at
	}
	common.SuccessResp(c, gin.H{"idle": idle})
}

// recentStreamActive reports whether a cloud stream was served within the given duration.
func recentStreamActive(within time.Duration) bool {
	at := lastStream.Load()
	return at > 0 && time.Now().Unix()-at <= int64(within.Seconds())
}

const (
	hotSegMaxBytes  = 96 << 20
	hotSegMaxSingle = 8 << 20
	hotSegTTL       = 10 * time.Minute
)

type segCacheEntry struct {
	key  string
	data []byte
	at   time.Time
}

type segFlight struct {
	done chan struct{}
	data []byte
	ok   bool
	err  error
}

type segLRU struct {
	mu       sync.Mutex
	ll       *clist.List
	m        map[string]*clist.Element
	size     int64
	maxBytes int64
	ttl      time.Duration
	flights  map[string]*segFlight
}

func newSegLRU(maxBytes int64, ttl time.Duration) *segLRU {
	return &segLRU{
		ll:       clist.New(),
		m:        map[string]*clist.Element{},
		maxBytes: maxBytes,
		ttl:      ttl,
		flights:  map[string]*segFlight{},
	}
}

func (c *segLRU) get(key string) ([]byte, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	el, ok := c.m[key]
	if !ok {
		return nil, false
	}
	ent := el.Value.(*segCacheEntry)
	if time.Since(ent.at) > c.ttl {
		c.removeElLocked(el)
		return nil, false
	}
	c.ll.MoveToFront(el)
	return ent.data, true
}

func (c *segLRU) put(key string, data []byte) {
	if len(data) == 0 || int64(len(data)) > hotSegMaxSingle {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if el, ok := c.m[key]; ok {
		ent := el.Value.(*segCacheEntry)
		c.size -= int64(len(ent.data))
		ent.data = data
		ent.at = time.Now()
		c.size += int64(len(data))
		c.ll.MoveToFront(el)
	} else {
		ent := &segCacheEntry{key: key, data: data, at: time.Now()}
		el := c.ll.PushFront(ent)
		c.m[key] = el
		c.size += int64(len(data))
	}
	for c.size > c.maxBytes && c.ll.Len() > 0 {
		c.removeElLocked(c.ll.Back())
	}
}

func (c *segLRU) removeElLocked(el *clist.Element) {
	if el == nil {
		return
	}
	c.ll.Remove(el)
	ent := el.Value.(*segCacheEntry)
	delete(c.m, ent.key)
	c.size -= int64(len(ent.data))
}

var (
	hotSegCache = newSegLRU(hotSegMaxBytes, hotSegTTL)
	segCopyPool = sync.Pool{New: func() any { return make([]byte, 128<<10) }}
	prewarmSem  = make(chan struct{}, 3)
)

// A path or an mtime alone can describe a replacement. Without a usable
// digest, keep bytes isolated to the specific resolved ticket.
func hlsObjectRevision(storageID uint, path string, obj model.Obj) string {
	if obj == nil {
		return ""
	}
	digest := func(ht *utils.HashType) string {
		raw := strings.TrimSpace(obj.GetHash().GetHash(ht))
		if len(raw) != ht.Width {
			return ""
		}
		if _, err := hex.DecodeString(raw); err != nil {
			return ""
		}
		return strings.ToLower(raw)
	}
	h1, h256 := digest(utils.SHA1), digest(utils.SHA256)
	if h1 == "" && h256 == "" {
		return ""
	}
	return fmt.Sprintf("rev:%d:%q:%q:%d:%d:%s:%s", storageID, path, obj.GetID(), obj.GetSize(), obj.ModTime().UnixNano(), h1, h256)
}

func hlsSegmentNamespace(revision, ticket string) string {
	if revision != "" {
		return revision
	}
	return "ticket:" + ticket
}

func segCacheKey(namespace, quality string, index int) string {
	return namespace + "\x00" + quality + "\x00" + strconv.Itoa(index)
}

func getOrFetchStartupSegment(
	ctx context.Context,
	cloud tgvio.CloudVideo,
	obj model.Obj,
	namespace, quality string,
	playlist *tgvio.CloudPlaylist,
	index int,
) ([]byte, bool, error) {
	if index < 0 || playlist == nil || index >= len(playlist.Segments) {
		return nil, false, nil
	}
	key := segCacheKey(namespace, quality, index)
	if data, ok := hotSegCache.get(key); ok {
		return data, true, nil
	}

	hotSegCache.mu.Lock()
	if fl, busy := hotSegCache.flights[key]; busy {
		hotSegCache.mu.Unlock()
		select {
		case <-fl.done:
			return fl.data, fl.ok, fl.err
		case <-ctx.Done():
			return nil, false, ctx.Err()
		}
	}
	fl := &segFlight{done: make(chan struct{})}
	hotSegCache.flights[key] = fl
	hotSegCache.mu.Unlock()

	defer func() {
		hotSegCache.mu.Lock()
		delete(hotSegCache.flights, key)
		hotSegCache.mu.Unlock()
		close(fl.done)
	}()

	fetchCtx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()

	resp, err := cloud.CloudSegmentGet(fetchCtx, playlist.Segments[index].URL, "")
	if err == nil && (resp.StatusCode == http.StatusForbidden || resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusGone) {
		resp.Body.Close()
		cloud.CloudForget(obj, quality)
		if pl2, err2 := cloud.CloudPlaylist(fetchCtx, obj, quality); err2 == nil && index < len(pl2.Segments) {
			resp, err = cloud.CloudSegmentGet(fetchCtx, pl2.Segments[index].URL, "")
		}
	}
	if err != nil {
		fl.err = err
		return nil, false, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		fl.err = fmt.Errorf("segment: HTTP %d", resp.StatusCode)
		return nil, false, fl.err
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, hotSegMaxSingle+1))
	if err != nil {
		fl.err = err
		return nil, false, err
	}
	if len(data) == 0 || int64(len(data)) > hotSegMaxSingle {
		return nil, false, nil
	}
	hotSegCache.put(key, data)
	fl.data, fl.ok = data, true
	return data, true, nil
}

func pickPrewarmQuality(qualities []tgvio.CloudQuality, preferred string) (tgvio.CloudQuality, bool) {
	if preferred == "origin" || len(qualities) == 0 {
		return tgvio.CloudQuality{}, false
	}
	if preferred != "" && preferred != "auto" {
		for _, q := range qualities {
			if q.Name == preferred || q.ID == preferred {
				return q, true
			}
		}
	}
	pick := qualities[0]
	found := false
	for _, q := range qualities {
		ss := qualityShortSide(q)
		if ss > 0 && ss <= 1080 && (!found || ss > qualityShortSide(pick)) {
			pick = q
			found = true
		}
	}
	return pick, true
}

func prewarmCloudVideo(
	namespace string,
	cloud tgvio.CloudVideo,
	obj model.Obj,
	qualities []tgvio.CloudQuality,
	preferredQuality string,
	maxSegs int,
	onDuration func(float64),
) {
	pick, ok := pickPrewarmQuality(qualities, preferredQuality)
	if !ok || maxSegs <= 0 {
		return
	}
	wait := time.NewTimer(3 * time.Second)
	select {
	case prewarmSem <- struct{}{}:
		wait.Stop()
		defer func() { <-prewarmSem }()
	case <-wait.C:
		return
	}

	bgCtx, bgCancel := context.WithTimeout(context.Background(), 18*time.Second)
	defer bgCancel()

	pl, err := cloud.CloudPlaylist(bgCtx, obj, pick.ID)
	if err != nil || len(pl.Segments) == 0 {
		return
	}
	if onDuration != nil {
		var totalDur float64
		for _, seg := range pl.Segments {
			totalDur += seg.Duration
		}
		if totalDur > 0 {
			onDuration(totalDur)
		}
	}
	for segIdx := 0; segIdx < maxSegs && segIdx < len(pl.Segments); segIdx++ {
		data, cached, err := getOrFetchStartupSegment(bgCtx, cloud, obj, namespace, pick.ID, pl, segIdx)
		if segIdx == 0 && (!cached || err != nil || len(data) > 3500<<10) {
			break
		}
	}
}

// TgvioHLS: GET /tgvio/hls/:ticket/:quality/index.m3u8 and /:n.ts
func TgvioHLS(c *gin.Context) {
	ticket, ok := lookupTicket(c.Param("ticket"))
	if !ok {
		c.String(http.StatusGone, "playback ticket expired")
		return
	}
	lastStream.Store(time.Now().Unix())
	videoTickets.Lock()
	storage, obj, ticketPath, qs := ticket.storage, ticket.obj, ticket.path, ticket.qualities
	videoTickets.Unlock()
	cloud, ok := storage.(tgvio.CloudVideo)
	if !ok || obj == nil {
		c.String(http.StatusNotFound, "no cloud video")
		return
	}
	ctx := c.Request.Context()
	quality, file := c.Param("quality"), c.Param("file")

	if quality == "auto" && file == "index.m3u8" {
		if len(qs) == 0 {
			qs, _ = cloud.CloudQualities(ctx, obj)
		}
		if len(qs) == 0 {
			c.String(http.StatusNotFound, "no qualities")
			return
		}
		c.Header("Cache-Control", "private, max-age=600")
		c.Data(http.StatusOK, "application/vnd.apple.mpegurl", []byte(masterMediaPlaylist(qs)))
		return
	}

	if file == "index.m3u8" {
		playlist, err := cloud.CloudPlaylist(ctx, obj, quality)
		if err != nil {
			c.String(http.StatusBadGateway, err.Error())
			return
		}
		c.Header("Cache-Control", "private, max-age=600")
		c.Data(http.StatusOK, "application/vnd.apple.mpegurl", []byte(mediaPlaylist(playlist)))
		return
	}

	index, err := strconv.Atoi(strings.TrimSuffix(file, ".ts"))
	if err != nil || !strings.HasSuffix(file, ".ts") || index < 0 {
		c.String(http.StatusNotFound, "no such segment")
		return
	}

	namespace := hlsSegmentNamespace(hlsObjectRevision(storage.GetStorage().ID, ticketPath, obj), c.Param("ticket"))
	if data, hit := hotSegCache.get(segCacheKey(namespace, quality, index)); hit {
		c.Header("Content-Type", "video/mp2t")
		c.Header("Cache-Control", "private, max-age=3600")
		http.ServeContent(c.Writer, c.Request, file, time.Time{}, bytes.NewReader(data))
		return
	}

	playlist, err := cloud.CloudPlaylist(ctx, obj, quality)
	if err != nil {
		c.String(http.StatusBadGateway, err.Error())
		return
	}
	if index >= len(playlist.Segments) {
		c.String(http.StatusNotFound, "no such segment")
		return
	}

	if index <= 2 && c.GetHeader("Range") == "" {
		if data, cached, err := getOrFetchStartupSegment(ctx, cloud, obj, namespace, quality, playlist, index); err == nil && cached {
			c.Header("Content-Type", "video/mp2t")
			c.Header("Cache-Control", "private, max-age=3600")
			http.ServeContent(c.Writer, c.Request, file, time.Time{}, bytes.NewReader(data))
			return
		}
	}

	resp, err := cloud.CloudSegmentGet(ctx, playlist.Segments[index].URL, c.GetHeader("Range"))
	if err == nil && (resp.StatusCode == http.StatusForbidden || resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusGone) {
		// The segment links went stale: fetch the playlist again, once.
		resp.Body.Close()
		cloud.CloudForget(obj, quality)
		if playlist, err = cloud.CloudPlaylist(ctx, obj, quality); err == nil && index < len(playlist.Segments) {
			resp, err = cloud.CloudSegmentGet(ctx, playlist.Segments[index].URL, c.GetHeader("Range"))
		}
	}
	if err != nil {
		c.String(http.StatusBadGateway, err.Error())
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		c.String(http.StatusBadGateway, "segment: HTTP %d", resp.StatusCode)
		return
	}
	for _, key := range []string{"Content-Length", "Content-Range", "Accept-Ranges"} {
		if value := resp.Header.Get(key); value != "" {
			c.Header(key, value)
		}
	}
	c.Header("Content-Type", "video/mp2t")
	c.Header("Cache-Control", "private, max-age=3600")
	c.Status(resp.StatusCode)
	buf := segCopyPool.Get().([]byte)
	_, _ = io.CopyBuffer(c.Writer, resp.Body, buf)
	segCopyPool.Put(buf)
}
