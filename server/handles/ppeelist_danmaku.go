package handles

import (
	"context"
	stdpath "path"
	"strings"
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
	log "github.com/sirupsen/logrus"
)

var danmakuStoreOverride *ppeelist.DanmakuStore

func danmakuStore() *ppeelist.DanmakuStore {
	if danmakuStoreOverride != nil {
		return danmakuStoreOverride
	}
	return ppeelist.Danmaku(flags.DataDir)
}

type danmakuPathReq struct {
	Path     string   `json:"path"`
	Password string   `json:"password"`
	Query    string   `json:"q"`
	Key      string   `json:"key"`
	Keys     []string `json:"keys"`
	Bind     bool     `json:"bind"`
	Duration float64  `json:"duration"`
}

type danmakuSendReq struct {
	Path     string  `json:"path"`
	Password string  `json:"password"`
	Time     float64 `json:"t"`
	Mode     int     `json:"m"`
	Color    int     `json:"c"`
	Text     string  `json:"text"`
}

func danmakuAccess(c *gin.Context, userPath, password string) (string, *model.User, bool, bool) {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	realPath, err := user.JoinPath(userPath)
	if err != nil || realPath == "/" {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return "", nil, false, false
	}
	dir := stdpath.Dir(realPath)
	meta, err := op.GetNearestMeta(dir)
	if err != nil && !errors.Is(errors.Cause(err), errs.MetaNotFound) {
		common.ErrorResp(c, err, 500, true)
		return "", nil, false, false
	}
	if !webCanAccess(user, meta, dir, password) {
		common.ErrorStrResp(c, "password is incorrect or you have no permission", 403)
		return "", nil, false, false
	}
	isPrivate := isPrivateOrLockedRealPath(realPath) || (meta != nil && meta.Password != "") || strings.TrimSpace(password) != ""
	return realPath, user, isPrivate, true
}

// PpeelistDanmakuStatus: GET /api/tgvio/danmaku/status
func PpeelistDanmakuStatus(c *gin.Context) {
	cfg := danmakuStore().Config()
	common.SuccessResp(c, gin.H{"enabled": cfg.Enabled})
}

// PpeelistDanmakuMatch: POST /api/tgvio/danmaku/match {path, password}
func PpeelistDanmakuMatch(c *gin.Context) {
	var req danmakuPathReq
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	realPath, _, isPrivate, ok := danmakuAccess(c, req.Path, req.Password)
	if !ok {
		return
	}
	if isPrivate {
		common.SuccessResp(c, gin.H{
			"enabled":  false,
			"private":  true,
			"comments": []ppeelist.DanmakuItem{},
		})
		return
	}
	store := danmakuStore()
	if !store.Config().Enabled {
		common.SuccessResp(c, gin.H{
			"enabled":  false,
			"comments": []ppeelist.DanmakuItem{},
		})
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
	defer cancel()
	poster := posters().CachedPosterForPath(realPath)
	id := ppeelist.ParseDanmakuIdentity(realPath, poster)
	horrorMode := ppeelist.SupportsScareWarnings(poster)

	// Fetch curated jump-scare timestamps in parallel with danmaku matching using an
	// independent timeout so slow danmaku providers never starve wheresthejump.com.
	curatedCh := make(chan []ppeelist.HighEnergyMarker, 1)
	if horrorMode && poster != nil && poster.Kind == "movie" {
		go func() {
			jCtx, jCancel := context.WithTimeout(c.Request.Context(), 6*time.Second)
			defer jCancel()
			curatedCh <- ppeelist.FetchNotScareMarkers(jCtx, flags.DataDir, nil, poster)
		}()
	} else {
		curatedCh <- nil
	}

	meta, items, err := store.MatchWithDuration(ctx, realPath, poster, req.Duration)
	if err != nil {
		log.Warnf("[danmaku] match title=%q S%02dE%02d movie=%v -> source=%s anime=%q ep=%q count=%d err=%v",
			id.Title, id.Season, id.Episode, id.IsMovie, meta.Source, meta.Anime, meta.EpisodeTitle, len(items), err)
	} else {
		log.Infof("[danmaku] match title=%q S%02dE%02d movie=%v -> source=%s anime=%q ep=%q count=%d",
			id.Title, id.Season, id.Episode, id.IsMovie, meta.Source, meta.Anime, meta.EpisodeTitle, len(items))
	}
	if items == nil {
		items = []ppeelist.DanmakuItem{}
	}
	curated := <-curatedCh
	highEnergy := ppeelist.BuildHighEnergyTimelineWithCurated(poster, curated, items)
	if highEnergy == nil {
		highEnergy = []ppeelist.HighEnergyMarker{}
	}
	var segOut *ppeelist.MediaSegments
	if !id.IsMovie && len(items) > 0 {
		inferred := ppeelist.InferSegmentsFromDanmaku(items, req.Duration)
		store := ppeelist.Segments(flags.DataDir)
		store.RecordInferred(realPath, inferred)
		resolved := store.ResolveForScope(segmentScopeKey(c), realPath, req.Duration)
		resolved.Episodic = true
		segOut = &resolved
	}
	log.Infof("[danmaku] high_energy title=%q horror=%v markers=%d", id.Title, horrorMode, len(highEnergy))
	resp := gin.H{
		"enabled":     true,
		"matched":     meta,
		"comments":    items,
		"horror_mode": horrorMode,
		"high_energy": highEnergy,
	}
	if segOut != nil {
		resp["segments"] = segOut
	}
	common.SuccessResp(c, resp)
}

// PpeelistDanmakuSearch: POST /api/tgvio/danmaku/search {path, password, q}
func PpeelistDanmakuSearch(c *gin.Context) {
	var req danmakuPathReq
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	realPath, _, isPrivate, ok := danmakuAccess(c, req.Path, req.Password)
	if !ok {
		return
	}
	if isPrivate {
		common.ErrorStrResp(c, "私密或加密目录已禁用在线弹幕搜索", 403)
		return
	}
	q := strings.TrimSpace(req.Query)
	if q == "" {
		poster := posters().CachedPosterForPath(realPath)
		q = ppeelist.ParseDanmakuIdentity(realPath, poster).Title
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
	defer cancel()
	animes, err := danmakuStore().SearchManual(ctx, q, 0)
	log.Infof("[danmaku] search q=%q -> animes=%d err=%v", q, len(animes), err)
	if err != nil && len(animes) == 0 {
		common.ErrorResp(c, err, 502)
		return
	}
	if animes == nil {
		animes = []ppeelist.DanmakuAnime{}
	}
	common.SuccessResp(c, gin.H{"animes": animes})
}

// PpeelistDanmakuComments: POST /api/tgvio/danmaku/comments {path, password, key, bind}
func PpeelistDanmakuComments(c *gin.Context) {
	var req danmakuPathReq
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	realPath, _, isPrivate, ok := danmakuAccess(c, req.Path, req.Password)
	if !ok {
		return
	}
	if isPrivate {
		common.ErrorStrResp(c, "私密或加密目录已禁用在线弹幕", 403)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
	defer cancel()
	poster := posters().CachedPosterForPath(realPath)
	var (
		items []ppeelist.DanmakuItem
		meta  ppeelist.DanmakuMatch
		err   error
	)
	if len(req.Keys) > 0 {
		items, meta, err = danmakuStore().CommentsByKeys(ctx, realPath, req.Keys, req.Bind)
	} else {
		items, meta, err = danmakuStore().CommentsByKey(ctx, realPath, req.Key, req.Bind)
	}
	if err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	if items == nil {
		items = []ppeelist.DanmakuItem{}
	}
	horrorMode := ppeelist.SupportsScareWarnings(poster)
	highEnergy := ppeelist.BuildHighEnergyTimeline(ctx, flags.DataDir, nil, poster, items)
	if highEnergy == nil {
		highEnergy = []ppeelist.HighEnergyMarker{}
	}
	log.Infof("[danmaku] comments source=%s anime=%q count=%d horror=%v markers=%d", meta.Source, meta.Anime, len(items), horrorMode, len(highEnergy))
	common.SuccessResp(c, gin.H{
		"matched":     meta,
		"comments":    items,
		"horror_mode": horrorMode,
		"high_energy": highEnergy,
	})
}

// PpeelistDanmakuSend: POST /api/tgvio/danmaku/send {path, password, t, m, c, text}
func PpeelistDanmakuSend(c *gin.Context) {
	var req danmakuSendReq
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	realPath, user, isPrivate, ok := danmakuAccess(c, req.Path, req.Password)
	if !ok {
		return
	}
	if isPrivate {
		common.ErrorStrResp(c, "私密或加密目录不支持发送共享弹幕", 403)
		return
	}
	author := user.Username
	if pid := strings.TrimSpace(c.GetHeader("X-Profile-Id")); pid != "" {
		snap, _ := profilesStore().Snapshot(user.ID)
		for _, p := range snap.Items {
			if p.ID == pid && p.Name != "" {
				author = p.Name
				break
			}
		}
	}
	item, err := danmakuStore().AppendRoom(realPath, ppeelist.DanmakuItem{
		Time:   req.Time,
		Mode:   req.Mode,
		Color:  req.Color,
		Text:   req.Text,
		Author: author,
	})
	if err != nil {
		common.ErrorStrResp(c, err.Error(), 400)
		return
	}
	common.SuccessResp(c, gin.H{"item": item})
}

// PpeelistDanmakuAdmin: GET/POST /api/admin/tgvio/danmaku
func PpeelistDanmakuAdmin(c *gin.Context) {
	if c.Request.Method == "GET" {
		common.SuccessResp(c, danmakuStore().Status())
		return
	}
	var patch ppeelist.DanmakuPatch
	if err := c.ShouldBindJSON(&patch); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	st, err := danmakuStore().UpdateConfig(patch)
	if err != nil {
		common.ErrorStrResp(c, err.Error(), 400)
		return
	}
	common.SuccessResp(c, st)
}

// PpeelistDanmakuAdminTest: POST /api/admin/tgvio/danmaku/test
func PpeelistDanmakuAdminTest(c *gin.Context) {
	ctx, cancel := context.WithTimeout(c.Request.Context(), 8*time.Second)
	defer cancel()
	msg, err := danmakuStore().TestConnection(ctx)
	if err != nil {
		common.ErrorStrResp(c, err.Error(), 502)
		return
	}
	common.SuccessResp(c, gin.H{"message": msg})
}
