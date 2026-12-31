package handles

import (
	"bytes"
	clist "container/list"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/driver"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/pkg/utils"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	"github.com/pkg/errors"
	log "github.com/sirupsen/logrus"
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
	actual    string
	sbKey     string
	expires   time.Time
	storage   driver.Driver
	obj       model.Obj
	qualities []ppeelist.CloudQuality
	cloudSubs []ppeelist.CloudSubtitle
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
	Lazy     bool   `json:"lazy" form:"lazy"`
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

// PpeelistVideo: POST /api/tgvio/video {path, password} or {share, share_pwd, path}
func PpeelistVideo(c *gin.Context) {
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
	cloud, ok := storage.(ppeelist.CloudVideo)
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
		common.SuccessResp(c, gin.H{"qualities": []ppeelist.CloudQuality{}, "private": priv})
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
	var cloudSubs []ppeelist.CloudSubtitle
	if subProvider, ok := storage.(ppeelist.CloudSubtitles); ok && !req.Lazy && !req.Prewarm && err == nil && len(qualities) > 0 {
		subCtx, cancel := context.WithTimeout(c.Request.Context(), 4*time.Second)
		if cs, sErr := subProvider.CloudSubtitles(subCtx, obj); sErr == nil && len(cs) > 0 {
			cloudSubs = cs
		}
		cancel()
	}
	if err != nil || len(qualities) == 0 {
		reason := ""
		if err != nil {
			reason = err.Error()
		}
		ticket := issueTicket(real)
		sbKey := ppeelist.ThumbKey(storage.GetStorage().ID, utils.FixAndCleanPath(actual), obj.GetSize(), obj.ModTime())
		videoTickets.Lock()
		if entry := videoTickets.m[ticket]; entry != nil {
			entry.storage, entry.obj, entry.actual, entry.sbKey = storage, obj, actual, sbKey
		}
		videoTickets.Unlock()
		reply := gin.H{"qualities": []ppeelist.CloudQuality{}, "ticket": ticket, "reason": reason, "private": priv}
		if cached, ok := ppeelist.VideoStoryboards(flags.DataDir).Get(sbKey); ok && !cached.Partial {
			reply["storyboard"] = buildStoryboardPayload(ticket, cached, false)
		}
		common.SuccessResp(c, reply)
		return
	}
	ticket := issueTicket(real)
	sbKey := ppeelist.ThumbKey(storage.GetStorage().ID, utils.FixAndCleanPath(actual), obj.GetSize(), obj.ModTime())
	videoTickets.Lock()
	if entry := videoTickets.m[ticket]; entry != nil {
		entry.storage, entry.obj, entry.actual, entry.qualities, entry.cloudSubs, entry.sbKey = storage, obj, actual, qualities, cloudSubs, sbKey
	}
	videoTickets.Unlock()
	if req.Prewarm && req.Quality != "origin" {
		ns := hlsSegmentNamespace(hlsObjectRevision(storage.GetStorage().ID, real, obj), ticket)
		logTicket := ""
		if !priv {
			logTicket = ticket
		}
		go prewarmCloudVideoWithLog(ns, cloud, obj, qualities, req.Quality, 2, nil, logTicket)
	}
	if req.Prewarm {
		if subProvider, ok := storage.(ppeelist.CloudSubtitles); ok {
			go warmTicketCloudSubs(ticket, subProvider, obj)
		}
	}
	var replyPreview gin.H
	sbStore := ppeelist.VideoStoryboards(flags.DataDir)
	if req.Lazy || req.Prewarm {
		// Only read an existing preview. Clients request generation after buffering.
		if cached, ok := sbStore.Get(sbKey); ok && !cached.Partial {
			replyPreview = buildStoryboardPayload(ticket, cached, false)
		}
	}
	reply := gin.H{"qualities": qualities, "ticket": ticket, "private": priv, "subtitles": cloudSubs}
	if replyPreview != nil {
		reply["storyboard"] = replyPreview
	}
	if !req.Prewarm && !req.Lazy {
		if sbMeta, sbPending := sbStore.Want(sbKey, cloud, obj); sbMeta != nil {
			reply["storyboard"] = buildStoryboardPayload(ticket, sbMeta, sbPending)
		}
	}
	common.SuccessResp(c, reply)
}

func qualityShortSide(q ppeelist.CloudQuality) int {
	if q.Width > 0 && q.Height > 0 && q.Width < q.Height {
		return q.Width
	}
	return q.Height
}

// masterMediaPlaylist builds an ABR master playlist over the drive's qualities (capped at 1080p short-side).
func masterMediaPlaylist(qualities []ppeelist.CloudQuality) string {
	var picked []ppeelist.CloudQuality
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
func mediaPlaylist(playlist *ppeelist.CloudPlaylist) string {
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
// the server restarts, so an upgrade waits for them (PpeelistActivity).
var lastStream atomic.Int64

// PpeelistActivity: GET /api/admin/tgvio/activity → {idle}: seconds since a video
// last played through the server, -1 when none has since it started.
func PpeelistActivity(c *gin.Context) {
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
	cloud ppeelist.CloudVideo,
	obj model.Obj,
	namespace, quality string,
	playlist *ppeelist.CloudPlaylist,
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

func pickPrewarmQuality(qualities []ppeelist.CloudQuality, preferred string) (ppeelist.CloudQuality, bool) {
	if preferred == "origin" || len(qualities) == 0 {
		return ppeelist.CloudQuality{}, false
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

func warmTicketCloudSubs(ticketID string, provider ppeelist.CloudSubtitles, obj model.Obj) {
	if ticketID == "" || provider == nil || obj == nil {
		return
	}
	if _, ok := lookupTicket(ticketID); !ok {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	subs, err := provider.CloudSubtitles(ctx, obj)
	if err != nil || len(subs) == 0 {
		return
	}
	videoTickets.Lock()
	if entry, ok := videoTickets.m[ticketID]; ok && !time.Now().After(entry.expires) && entry.cloudSubs == nil {
		entry.cloudSubs = subs
	}
	videoTickets.Unlock()
}

func prewarmCloudVideo(
	namespace string,
	cloud ppeelist.CloudVideo,
	obj model.Obj,
	qualities []ppeelist.CloudQuality,
	preferredQuality string,
	maxSegs int,
	onDuration func(float64),
) {
	prewarmCloudVideoWithLog(namespace, cloud, obj, qualities, preferredQuality, maxSegs, onDuration, "")
}

func prewarmCloudVideoWithLog(
	namespace string,
	cloud ppeelist.CloudVideo,
	obj model.Obj,
	qualities []ppeelist.CloudQuality,
	preferredQuality string,
	maxSegs int,
	onDuration func(float64),
	logTicket string,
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
	warmed := 0
	for segIdx := 0; segIdx < maxSegs && segIdx < len(pl.Segments); segIdx++ {
		data, cached, err := getOrFetchStartupSegment(bgCtx, cloud, obj, namespace, pick.ID, pl, segIdx)
		if cached && err == nil {
			warmed++
		}
		if segIdx == 0 && (!cached || err != nil || len(data) > 3500<<10) {
			break
		}
	}
	if logTicket != "" && warmed > 0 {
		log.Infof("[ppeelist] prewarm ready ticket=%s quality=%s segs=%d", logTicket, pick.ID, warmed)
	}
}

// PpeelistHLS: GET /tgvio/hls/:ticket/:quality/index.m3u8 and /:n.ts
func PpeelistHLS(c *gin.Context) {
	ticket, ok := lookupTicket(c.Param("ticket"))
	if !ok {
		c.String(http.StatusGone, "playback ticket expired")
		return
	}
	lastStream.Store(time.Now().Unix())
	videoTickets.Lock()
	storage, obj, ticketPath, qs := ticket.storage, ticket.obj, ticket.path, ticket.qualities
	videoTickets.Unlock()
	cloud, ok := storage.(ppeelist.CloudVideo)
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

	if (index <= 2 || c.GetHeader("X-Ppeelist-Prewarm") == "1") && c.GetHeader("Range") == "" {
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

// PpeelistCloudSub: GET /tgvio/hls/:ticket/sub/:id
func PpeelistCloudSub(c *gin.Context) {
	ticket, ok := lookupTicket(c.Param("ticket"))
	if !ok {
		c.String(http.StatusGone, "playback ticket expired")
		return
	}
	id := c.Param("id")
	videoTickets.Lock()
	storage, obj, subs := ticket.storage, ticket.obj, ticket.cloudSubs
	videoTickets.Unlock()
	subProvider, ok := storage.(ppeelist.CloudSubtitles)
	if !ok {
		c.Status(http.StatusNotFound)
		return
	}
	findSubURL := func(list []ppeelist.CloudSubtitle) string {
		for _, s := range list {
			if s.ID == id {
				return s.URL
			}
		}
		return ""
	}
	targetURL := findSubURL(subs)
	if targetURL == "" && obj != nil {
		if fresh, fErr := subProvider.CloudSubtitles(c.Request.Context(), obj); fErr == nil && len(fresh) > 0 {
			videoTickets.Lock()
			ticket.cloudSubs = fresh
			videoTickets.Unlock()
			targetURL = findSubURL(fresh)
		}
	}
	if targetURL == "" {
		c.Status(http.StatusNotFound)
		return
	}
	raw, err := subProvider.CloudSubtitleBytes(c.Request.Context(), targetURL)
	if (err != nil || len(raw) == 0) && obj != nil {
		// Signed cloud subtitle URL may have expired after a long pause; refresh once.
		if fresh, fErr := subProvider.CloudSubtitles(c.Request.Context(), obj); fErr == nil && len(fresh) > 0 {
			videoTickets.Lock()
			ticket.cloudSubs = fresh
			videoTickets.Unlock()
			if nextURL := findSubURL(fresh); nextURL != "" && nextURL != targetURL {
				raw, err = subProvider.CloudSubtitleBytes(c.Request.Context(), nextURL)
			}
		}
	}
	if err != nil || len(raw) == 0 {
		c.Status(http.StatusBadGateway)
		return
	}
	c.Header("Cache-Control", "private, max-age=1800")
	c.String(http.StatusOK, ppeelist.NormalizeSubtitleUTF8(raw))
}

type embeddedSubStream struct {
	Index       int    `json:"index"`
	Codec       string `json:"codec"`
	Lang        string `json:"lang,omitempty"`
	Title       string `json:"title,omitempty"`
	Label       string `json:"label"`
	Bitmap      bool   `json:"bitmap"`
	Format      string `json:"format,omitempty"`
	Extractable bool   `json:"extractable"`
}

type streamProbeEntry struct {
	at       time.Time
	streams  []embeddedSubStream
	chapters []ppeelist.ChapterMark
	duration float64
}

var streamProbeCache = struct {
	sync.Mutex
	m map[string]*streamProbeEntry
}{m: map[string]*streamProbeEntry{}}

func isHTTPMediaInput(input string) bool {
	low := strings.ToLower(strings.TrimSpace(input))
	return strings.HasPrefix(low, "http://") || strings.HasPrefix(low, "https://")
}

func appendFFmpegHTTPArgs(args []string, input, ua, hdrs string) []string {
	if !isHTTPMediaInput(input) {
		return args
	}
	args = append(args, "-rw_timeout", "10000000", "-user_agent", ua)
	if hdrs != "" {
		args = append(args, "-headers", hdrs)
	}
	return args
}

// resolveMediaFFmpegInput resolves either a direct on-disk local path (for Local
// storage, avoiding opening unused RangeReader descriptors) or a signed remote HTTP URL.
func resolveMediaFFmpegInput(ctx context.Context, storage driver.Driver, actual, clientIP string, reqHdr http.Header) (input, ua, hdrs string, rawHdr http.Header, ok bool) {
	if storage == nil || actual == "" {
		return "", "", "", nil, false
	}
	if storage.Config().Name == "Local" {
		if obj, err := op.Get(ctx, storage, actual); err == nil && obj != nil && !obj.IsDir() {
			if p := strings.TrimSpace(obj.GetPath()); p != "" {
				if info, sErr := os.Stat(p); sErr == nil && !info.IsDir() {
					return p, "", "", nil, true
				}
			}
		}
	}
	link, _, err := op.Link(ctx, storage, actual, model.LinkArgs{IP: clientIP, Header: reqHdr})
	if link != nil {
		defer link.Close()
	}
	if err != nil || link == nil || strings.TrimSpace(link.URL) == "" {
		return "", "", "", nil, false
	}
	u, h := streamUserAgentAndHeaders(link.Header, reqHdr)
	return link.URL, u, h, link.Header, true
}

func streamUserAgentAndHeaders(linkHdr, reqHdr http.Header) (string, string) {
	ua := strings.TrimSpace(linkHdr.Get("User-Agent"))
	if ua == "" {
		ua = strings.TrimSpace(reqHdr.Get("User-Agent"))
	}
	if ua == "" {
		ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
	}
	var b strings.Builder
	for k, vs := range linkHdr {
		if strings.EqualFold(k, "User-Agent") {
			continue
		}
		for _, v := range vs {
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
	return ua, b.String()
}

func classifySubtitleCodec(codec string) (bitmap bool, format string) {
	switch strings.ToLower(strings.TrimSpace(codec)) {
	case "hdmv_pgs_subtitle", "dvd_subtitle", "dvb_subtitle", "xsub":
		return true, ""
	case "ass", "ssa":
		return false, "ass"
	case "webvtt":
		return false, "vtt"
	case "subrip", "srt", "mov_text", "text":
		return false, "srt"
	default:
		return false, ""
	}
}

func buildEmbeddedLabel(lang, title string, bitmap bool, idx int) string {
	l := strings.ToLower(strings.TrimSpace(lang))
	base := strings.TrimSpace(title)
	if base == "" {
		switch l {
		case "chi", "zho", "zh", "chs", "cht":
			base = "中文"
		case "eng", "en":
			base = "English"
		case "jpn", "ja":
			base = "日本語"
		default:
			if l != "" && l != "und" {
				base = strings.ToUpper(l)
			} else {
				base = fmt.Sprintf("内封轨 #%d", idx)
			}
		}
	}
	if bitmap {
		return base + " (图形字幕)"
	}
	return base
}

// PpeelistVideoStreams: GET /api/tgvio/video/streams?ticket=<ticket>
func PpeelistVideoStreams(c *gin.Context) {
	ticketID := strings.TrimSpace(c.Query("ticket"))
	ticket, ok := lookupTicket(ticketID)
	if !ok {
		common.ErrorStrResp(c, "playback ticket expired", 410)
		return
	}
	videoTickets.Lock()
	realPath, storage, obj := ticket.path, ticket.storage, ticket.obj
	videoTickets.Unlock()

	isLocal := storage != nil && storage.Config().Name == "Local"
	fileSize := int64(0)
	if obj != nil {
		fileSize = obj.GetSize()
	}
	canExtract := isLocal || (fileSize > 0 && fileSize <= 600<<20)

	streamProbeCache.Lock()
	cached := streamProbeCache.m[realPath]
	streamProbeCache.Unlock()
	if cached != nil && time.Since(cached.at) < 30*time.Minute {
		outStreams := make([]embeddedSubStream, len(cached.streams))
		for i, s := range cached.streams {
			s.Extractable = !s.Bitmap && s.Format != "" && canExtract
			outStreams[i] = s
		}
		common.SuccessResp(c, gin.H{"streams": outStreams, "chapters": cached.chapters})
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
	defer cancel()
	actual := ""
	if storage == nil {
		var sErr error
		storage, actual, sErr = op.GetStorageAndActualPath(realPath)
		if sErr != nil {
			common.SuccessResp(c, gin.H{"streams": []embeddedSubStream{}, "chapters": []ppeelist.ChapterMark{}})
			return
		}
	} else {
		_, actual, _ = op.GetStorageAndActualPath(realPath)
	}
	input, ua, hdrs, _, hasInput := resolveMediaFFmpegInput(ctx, storage, actual, c.ClientIP(), c.Request.Header)
	if !hasInput {
		common.SuccessResp(c, gin.H{"streams": []embeddedSubStream{}, "chapters": []ppeelist.ChapterMark{}})
		return
	}

	args := appendFFmpegHTTPArgs([]string{"-v", "quiet"}, input, ua, hdrs)
	args = append(args, "-analyzeduration", "1500000", "-probesize", "2000000", "-print_format", "json", "-show_streams", "-show_chapters", "-show_format", input)
	out, err := exec.CommandContext(ctx, "ffprobe", args...).Output()
	if err != nil {
		common.SuccessResp(c, gin.H{"streams": []embeddedSubStream{}, "chapters": []ppeelist.ChapterMark{}})
		return
	}
	var parsed struct {
		Streams []struct {
			Index     int    `json:"index"`
			CodecType string `json:"codec_type"`
			CodecName string `json:"codec_name"`
			Tags      struct {
				Language string `json:"language"`
				Title    string `json:"title"`
			} `json:"tags"`
		} `json:"streams"`
		Chapters []ppeelist.RawProbeChapter `json:"chapters"`
		Format   struct {
			Duration string `json:"duration"`
		} `json:"format"`
	}
	if json.Unmarshal(out, &parsed) != nil {
		common.SuccessResp(c, gin.H{"streams": []embeddedSubStream{}, "chapters": []ppeelist.ChapterMark{}})
		return
	}

	streams := make([]embeddedSubStream, 0, len(parsed.Streams))
	for _, s := range parsed.Streams {
		if s.CodecType != "" && !strings.EqualFold(s.CodecType, "subtitle") {
			continue
		}
		bitmap, format := classifySubtitleCodec(s.CodecName)
		streams = append(streams, embeddedSubStream{
			Index:       s.Index,
			Codec:       s.CodecName,
			Lang:        s.Tags.Language,
			Title:       s.Tags.Title,
			Label:       buildEmbeddedLabel(s.Tags.Language, s.Tags.Title, bitmap, s.Index),
			Bitmap:      bitmap,
			Format:      format,
			Extractable: !bitmap && format != "" && canExtract,
		})
	}
	probedDur, _ := strconv.ParseFloat(strings.TrimSpace(parsed.Format.Duration), 64)
	var chapters []ppeelist.ChapterMark
	if !isPrivateOrLockedRealPath(realPath) {
		poster := posters().CachedPosterForPath(realPath)
		isAnime := poster != nil && poster.Cat == "anime"
		seg := ppeelist.Segments(flags.DataDir).RecordProbedChapters(realPath, parsed.Chapters, probedDur, isAnime)
		chapters = seg.Chapters
	} else {
		parsedCh := ppeelist.ParseProbeChapters(parsed.Chapters, probedDur, false)
		chapters = parsedCh.Chapters
	}
	if chapters == nil {
		chapters = []ppeelist.ChapterMark{}
	}
	streamProbeCache.Lock()
	if len(streamProbeCache.m) > 200 {
		for k, v := range streamProbeCache.m {
			if time.Since(v.at) >= 30*time.Minute {
				delete(streamProbeCache.m, k)
			}
		}
	}
	streamProbeCache.m[realPath] = &streamProbeEntry{at: time.Now(), streams: streams, chapters: chapters, duration: probedDur}
	streamProbeCache.Unlock()
	common.SuccessResp(c, gin.H{"streams": streams, "chapters": chapters})
}

// PpeelistVideoEmbeddedSub: GET /tgvio/hls/:ticket/embed-sub/:index
func PpeelistVideoEmbeddedSub(c *gin.Context) {
	ticket, ok := lookupTicket(c.Param("ticket"))
	if !ok {
		c.String(http.StatusGone, "playback ticket expired")
		return
	}
	idx, err := strconv.Atoi(c.Param("index"))
	if err != nil || idx < 0 {
		c.Status(http.StatusBadRequest)
		return
	}
	videoTickets.Lock()
	realPath, storage, obj := ticket.path, ticket.storage, ticket.obj
	videoTickets.Unlock()
	isLocal := storage != nil && storage.Config().Name == "Local"
	if !isLocal && (obj == nil || obj.GetSize() > 600<<20) {
		c.String(http.StatusRequestEntityTooLarge, "file too large for remote subtitle extraction")
		return
	}

	outFmt := "srt"
	if qFmt := strings.ToLower(strings.TrimSpace(c.Query("fmt"))); qFmt == "ass" || qFmt == "srt" {
		outFmt = qFmt
	}
	streamProbeCache.Lock()
	if cached := streamProbeCache.m[realPath]; cached != nil {
		for _, s := range cached.streams {
			if s.Index == idx && (s.Format == "ass" || s.Format == "srt") {
				outFmt = s.Format
				break
			}
		}
	}
	streamProbeCache.Unlock()

	cacheDir := ppeelist.DataDir(flags.DataDir, "embedded_subs")
	_ = os.MkdirAll(cacheDir, 0o700)
	sum := sha256.Sum256([]byte(realPath))
	prefix := fmt.Sprintf("%s_%d", hex.EncodeToString(sum[:8]), idx)
	cacheFile := filepath.Join(cacheDir, prefix+"."+outFmt)
	if raw, rErr := os.ReadFile(cacheFile); rErr == nil && len(raw) > 0 {
		c.Header("Cache-Control", "private, max-age=3600")
		c.String(http.StatusOK, string(raw))
		return
	}
	if outFmt == "srt" {
		assFile := filepath.Join(cacheDir, prefix+".ass")
		if raw, rErr := os.ReadFile(assFile); rErr == nil && len(raw) > 0 {
			c.Header("Cache-Control", "private, max-age=3600")
			c.String(http.StatusOK, string(raw))
			return
		}
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), 25*time.Second)
	defer cancel()
	actual := ""
	if storage == nil {
		var sErr error
		storage, actual, sErr = op.GetStorageAndActualPath(realPath)
		if sErr != nil {
			c.Status(http.StatusBadGateway)
			return
		}
	} else {
		_, actual, _ = op.GetStorageAndActualPath(realPath)
	}
	input, ua, hdrs, _, hasInput := resolveMediaFFmpegInput(ctx, storage, actual, c.ClientIP(), c.Request.Header)
	if !hasInput {
		c.Status(http.StatusBadGateway)
		return
	}
	args := appendFFmpegHTTPArgs([]string{"-v", "error"}, input, ua, hdrs)
	args = append(args, "-i", input, "-map", fmt.Sprintf("0:%d", idx), "-f", outFmt, "pipe:1")
	out, err := exec.CommandContext(ctx, "ffmpeg", args...).Output()
	if err != nil || len(out) == 0 {
		c.Status(http.StatusBadGateway)
		return
	}
	norm := ppeelist.NormalizeSubtitleUTF8(out)
	tmpFile := cacheFile + ".tmp"
	if os.WriteFile(tmpFile, []byte(norm), 0o600) == nil {
		_ = os.Rename(tmpFile, cacheFile)
	}
	c.Header("Cache-Control", "private, max-age=3600")
	c.String(http.StatusOK, norm)
}

func buildStoryboardPayload(ticketID string, meta *ppeelist.StoryboardSpriteMeta, pending bool) gin.H {
	if meta == nil {
		return gin.H{
			"ready":   false,
			"partial": false,
			"pending": pending,
			"frames":  []any{},
		}
	}
	return gin.H{
		"ready":      true,
		"partial":    meta.Partial,
		"pending":    pending,
		"dur":        meta.Dur,
		"cols":       meta.Cols,
		"rows":       meta.Rows,
		"tile_w":     meta.TileW,
		"tile_h":     meta.TileH,
		"sprite_url": "/ppeelist/hls/" + url.PathEscape(ticketID) + "/storyboard/" + meta.SpriteFile + "?n=" + strconv.Itoa(len(meta.Frames)),
		"frames":     meta.Frames,
	}
}

// PpeelistVideoStoryboard: GET /api/tgvio/video/storyboard?ticket=<ticket>
func PpeelistVideoStoryboard(c *gin.Context) {
	ticketID := strings.TrimSpace(c.Query("ticket"))
	ticket, ok := lookupTicket(ticketID)
	if !ok {
		common.ErrorStrResp(c, "playback ticket expired", 410)
		return
	}
	videoTickets.Lock()
	storage, obj, actual, sbKey := ticket.storage, ticket.obj, ticket.actual, ticket.sbKey
	videoTickets.Unlock()
	if storage == nil || obj == nil || sbKey == "" {
		common.SuccessResp(c, buildStoryboardPayload(ticketID, nil, false))
		return
	}
	cloud, _ := storage.(ppeelist.CloudVideo)
	clientIP := c.ClientIP()
	reqUA := strings.TrimSpace(c.GetHeader("User-Agent"))
	if reqUA == "" {
		reqUA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
	}
	linkHdr := http.Header{"User-Agent": {reqUA}}
	var directFn ppeelist.DirectLinkFn
	if actual != "" {
		directFn = func(ctx context.Context) (string, http.Header, error) {
			input, _, _, rawHdr, hasInput := resolveMediaFFmpegInput(ctx, storage, actual, clientIP, linkHdr)
			if !hasInput {
				return "", nil, errors.New("direct media input unavailable")
			}
			mergedHdr := http.Header{}
			for k, vals := range rawHdr {
				mergedHdr[k] = append([]string(nil), vals...)
			}
			if isHTTPMediaInput(input) && mergedHdr.Get("User-Agent") == "" {
				mergedHdr.Set("User-Agent", reqUA)
			}
			return input, mergedHdr, nil
		}
	}
	meta, pending := ppeelist.VideoStoryboards(flags.DataDir).WantWithDirect(sbKey, cloud, obj, directFn)
	common.SuccessResp(c, buildStoryboardPayload(ticketID, meta, pending))
}

// PpeelistVideoStoryboardImage: GET /tgvio/hls/:ticket/storyboard/:file
func PpeelistVideoStoryboardImage(c *gin.Context) {
	ticket, ok := lookupTicket(c.Param("ticket"))
	if !ok {
		c.String(http.StatusGone, "playback ticket expired")
		return
	}
	videoTickets.Lock()
	sbKey := ticket.sbKey
	videoTickets.Unlock()
	p, ok := ppeelist.VideoStoryboards(flags.DataDir).SpritePath(sbKey, c.Param("file"))
	if !ok {
		c.Status(http.StatusNotFound)
		return
	}
	c.Header("Cache-Control", "private, max-age=86400")
	c.File(p)
}

// Ticket ownership has already been checked by the playback endpoint.
func PpeelistVideoCloudSubs(c *gin.Context) {
	t, ok := lookupTicket(c.Query("ticket"))
	if !ok {
		common.ErrorStrResp(c, "playback ticket expired", 410)
		return
	}
	videoTickets.Lock()
	provider, ok := t.storage.(ppeelist.CloudSubtitles)
	obj, subs := t.obj, t.cloudSubs
	videoTickets.Unlock()
	if ok && obj != nil && subs == nil {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 4*time.Second)
		defer cancel()
		var err error
		subs, err = provider.CloudSubtitles(ctx, obj)
		if err != nil {
			common.ErrorStrResp(c, "cloud subtitles unavailable", 502)
			return
		}
		videoTickets.Lock()
		t.cloudSubs = subs
		videoTickets.Unlock()
	}
	common.SuccessResp(c, gin.H{"subtitles": subs})
}
