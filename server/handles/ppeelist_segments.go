package handles

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	"github.com/pkg/errors"
)

type segmentsReq struct {
	Path     string  `json:"path"`
	Password string  `json:"password"`
	Share    string  `json:"share"`
	SharePwd string  `json:"share_pwd"`
	Ticket   string  `json:"ticket"`
	Duration float64 `json:"duration"`
}

type segmentsMarkReq struct {
	Path     string  `json:"path"`
	Kind     string  `json:"kind"`
	Start    float64 `json:"start"`
	End      float64 `json:"end"`
	Remain   float64 `json:"remain"`
	Duration float64 `json:"duration"`
}

func segmentScopeKey(c *gin.Context) string {
	if c == nil || c.Request == nil {
		return ""
	}
	userVal := c.Request.Context().Value(conf.UserKey)
	user, _ := userVal.(*model.User)
	if user == nil || user.IsGuest() || user.ID == 0 {
		return ""
	}
	profID := ""
	if pVal := c.Request.Context().Value(conf.ProfileKey); pVal != nil {
		if prof, ok := pVal.(*ppeelist.Profile); ok && prof != nil {
			profID = strings.TrimSpace(prof.ID)
		}
	}
	return fmt.Sprintf("u:%d:p:%s", user.ID, profID)
}

func isSegmentPathPrivateOrLocked(realPath string, meta *model.Meta) bool {
	cleaned := strings.TrimSpace(realPath)
	if cleaned == "/@private" || strings.HasPrefix(cleaned, "/@private/") {
		return true
	}
	if isPrivateOrLockedRealPath(cleaned) {
		return true
	}
	return meta != nil && meta.Password != ""
}
func isPosterAnime(p *ppeelist.Poster) bool {
	if p == nil {
		return false
	}
	if p.Cat == "anime" {
		return true
	}
	for _, g := range p.Genres {
		if strings.EqualFold(g, "动画") || strings.EqualFold(g, "Animation") {
			return true
		}
	}
	return false
}

var chapterProbeInFlight sync.Map

func probeChaptersFromTicket(parent context.Context, ticketID, realPath, clientIP string, reqHdr http.Header, isAnime bool) {
	store := ppeelist.Segments(flags.DataDir)
	if store.HasFreshChapterProbe(realPath) {
		return
	}
	if _, loaded := chapterProbeInFlight.LoadOrStore(realPath, struct{}{}); loaded {
		return
	}
	defer chapterProbeInFlight.Delete(realPath)
	ticket, ok := lookupTicket(strings.TrimSpace(ticketID))
	if !ok || ticket == nil {
		return
	}
	videoTickets.Lock()
	tPath, storage := ticket.path, ticket.storage
	videoTickets.Unlock()
	if tPath != realPath {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(parent), 4*time.Second)
	defer cancel()
	actual := ""
	if storage == nil {
		var sErr error
		storage, actual, sErr = op.GetStorageAndActualPath(realPath)
		if sErr != nil {
			return
		}
	} else {
		_, actual, _ = op.GetStorageAndActualPath(realPath)
	}
	input, ua, hdrs, _, hasInput := resolveMediaFFmpegInput(ctx, storage, actual, clientIP, reqHdr)
	if !hasInput {
		return
	}
	args := appendFFmpegHTTPArgs([]string{"-v", "quiet"}, input, ua, hdrs)
	args = append(args, "-analyzeduration", "1000000", "-probesize", "2000000", "-print_format", "json", "-show_chapters", "-show_format", input)
	out, err := exec.CommandContext(ctx, "ffprobe", args...).Output()
	if err != nil {
		return
	}
	var parsed struct {
		Chapters []ppeelist.RawProbeChapter `json:"chapters"`
		Format   struct {
			Duration string `json:"duration"`
		} `json:"format"`
	}
	if json.Unmarshal(out, &parsed) != nil {
		return
	}
	dur, _ := strconv.ParseFloat(strings.TrimSpace(parsed.Format.Duration), 64)
	store.RecordProbedChapters(realPath, parsed.Chapters, dur, isAnime)
}

func buildCloudSegmentQuery(ctx context.Context, realPath string, poster *ppeelist.Poster, duration float64) ppeelist.CloudSegmentQuery {
	id := ppeelist.ParseDanmakuIdentity(realPath, poster)
	q := ppeelist.CloudSegmentQuery{
		Kind:     poster.Kind,
		TMDBID:   poster.ID,
		Title:    poster.Title,
		Original: poster.Original,
		Year:     poster.Year,
		IsAnime:  isPosterAnime(poster),
		Season:   id.Season,
		Episode:  id.Episode,
		Duration: duration,
	}
	if q.Season <= 0 {
		q.Season = 1
	}
	t := posters()
	if t != nil && t.Enabled() && poster.ID > 0 && poster.Kind == "tv" {
		mCtx, cancel := context.WithTimeout(ctx, 2500*time.Millisecond)
		defer cancel()
		if meta, err := t.TitleMeta(mCtx, poster.Kind, poster.ID); err == nil && meta != nil {
			q.IMDbID = meta.IMDbID
		}
		if enTitle, _ := t.SearchIdentity(mCtx, poster.Kind, poster.ID, poster); enTitle != "" {
			q.EnTitle = enTitle
		}
	}
	return q
}

// PpeelistVideoSegments: POST /api/ppeelist/video/segments
func PpeelistVideoSegments(c *gin.Context) {
	var req segmentsReq
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	realPath, _, code, err := resolveVideoPath(c, &tgvioVideoReq{
		Path:     req.Path,
		Password: req.Password,
		Share:    req.Share,
		SharePwd: req.SharePwd,
	})
	if err != nil {
		common.ErrorResp(c, err, code)
		return
	}
	meta, mErr := op.GetNearestMeta(realPath)
	if mErr != nil && !errors.Is(errors.Cause(mErr), errs.MetaNotFound) {
		common.ErrorResp(c, mErr, 500)
		return
	}
	isPrivate := isSegmentPathPrivateOrLocked(realPath, meta) || strings.TrimSpace(req.Password) != ""
	if isPrivate {
		common.SuccessResp(c, gin.H{"episodic": false, "private": true})
		return
	}
	poster := posters().CachedPosterForPath(realPath)
	if !ppeelist.IsEpisodicMediaPath(realPath, poster) {
		common.SuccessResp(c, ppeelist.MediaSegments{Episodic: false, Duration: req.Duration})
		return
	}

	isAnime := isPosterAnime(poster)
	store := ppeelist.Segments(flags.DataDir)
	scopeKey := segmentScopeKey(c)

	// Tier 2 first: Cloud databases (AniSkip / IntroDB) return quickly without blocking on 115 ffprobe.
	cur := store.ResolveForScope(scopeKey, realPath, req.Duration)
	needCloud := cur.Intro == nil || (isAnime && cur.Outro == nil)
	if needCloud && poster != nil && poster.ID > 0 {
		cCtx, cancel := context.WithTimeout(context.WithoutCancel(c.Request.Context()), 4*time.Second)
		q := buildCloudSegmentQuery(cCtx, realPath, poster, req.Duration)
		store.ResolveAndCacheCloud(cCtx, realPath, q)
		cancel()
		cur = store.ResolveForScope(scopeKey, realPath, req.Duration)
	}

	// Tier 1: Container chapter probe (async when cloud already resolved full segments, sync fallback otherwise).
	if strings.TrimSpace(req.Ticket) != "" && !store.HasFreshChapterProbe(realPath) {
		if cur.Intro != nil && (!isAnime || cur.Outro != nil) {
			hdrClone := c.Request.Header.Clone()
			clientIP := c.ClientIP()
			ticketID := req.Ticket
			go probeChaptersFromTicket(context.Background(), ticketID, realPath, clientIP, hdrClone, isAnime)
		} else {
			probeChaptersFromTicket(c.Request.Context(), req.Ticket, realPath, c.ClientIP(), c.Request.Header, isAnime)
			cur = store.ResolveForScope(scopeKey, realPath, req.Duration)
		}
	}

	cur.Episodic = true
	common.SuccessResp(c, cur)
}

// PpeelistVideoSegmentsMark: POST /api/ppeelist/video/segments/mark
func PpeelistVideoSegmentsMark(c *gin.Context) {
	var req segmentsMarkReq
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	realPath, err := user.JoinPath(req.Path)
	if err != nil || realPath == "/" {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return
	}
	meta, mErr := op.GetNearestMeta(realPath)
	if mErr != nil && !errors.Is(errors.Cause(mErr), errs.MetaNotFound) {
		common.ErrorResp(c, mErr, 500)
		return
	}
	if isSegmentPathPrivateOrLocked(realPath, meta) {
		common.ErrorStrResp(c, "私密或加密目录不支持保存片头片尾标记", 403)
		return
	}
	scopeKey := segmentScopeKey(c)
	out := ppeelist.Segments(flags.DataDir).SetManual(scopeKey, realPath, req.Kind, req.Start, req.End, req.Remain, req.Duration)
	out.Episodic = true
	common.SuccessResp(c, out)
}
