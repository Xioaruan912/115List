package handles

import (
	"bytes"
	"context"
	stdpath "path"
	"strconv"
	"strings"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/stream"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	"github.com/pkg/errors"
)

// TGVIO: subtitles from 射手网 (internal/tgvio/assrt.go) for a video without
// one: search, pick a file, and it is saved beside the video.

func subtitles() *ppeelist.Assrt { return ppeelist.Subtitles(flags.DataDir) }

// PpeelistSubtitlesStatus: GET /api/tgvio/subtitles/status
func PpeelistSubtitlesStatus(c *gin.Context) {
	common.SuccessResp(c, gin.H{"enabled": subtitles().Enabled()})
}

type subtitleReq struct {
	Path            string `json:"path"` // the video, as the user sees it
	Password        string `json:"password"`
	Query           string `json:"q"`
	ID              int    `json:"id"`
	File            string `json:"file"`
	Lang            string `json:"lang"`
	ReplaceExisting *bool  `json:"replace_existing"`
}

// subtitleVideo checks the user may read (and for saving, write) the video's
// folder and returns the video's real path.
func subtitleVideo(c *gin.Context, req *subtitleReq, write bool) (string, bool) {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	reqPath, err := user.JoinPath(req.Path)
	if err != nil || reqPath == "/" {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return "", false
	}
	dir := stdpath.Dir(reqPath)
	meta, err := op.GetNearestMeta(dir)
	if err != nil && !errors.Is(errors.Cause(err), errs.MetaNotFound) {
		common.ErrorResp(c, err, 500, true)
		return "", false
	}
	if !webCanAccess(user, meta, dir, req.Password) {
		common.ErrorStrResp(c, "password is incorrect or you have no permission", 403)
		return "", false
	}
	if write && !common.CanWrite(user, meta, dir) {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return "", false
	}
	return reqPath, true
}

// PpeelistSubtitlesSearch: POST /api/tgvio/subtitles/search {path, q}
func PpeelistSubtitlesSearch(c *gin.Context) {
	var req subtitleReq
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	reqPath, ok := subtitleVideo(c, &req, false)
	if !ok {
		return
	}
	results, err := subtitles().SearchInDir(c.Request.Context(), stdpath.Base(reqPath), stdpath.Base(stdpath.Dir(reqPath)), req.Query)
	if err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	common.SuccessResp(c, gin.H{"items": results})
}

// PpeelistSubtitlesFiles: POST /api/tgvio/subtitles/files {id}
func PpeelistSubtitlesFiles(c *gin.Context) {
	var req subtitleReq
	if err := c.ShouldBindJSON(&req); err != nil || req.ID <= 0 {
		common.ErrorStrResp(c, "id is required", 400)
		return
	}
	files, err := subtitles().Files(c.Request.Context(), req.ID)
	if err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	common.SuccessResp(c, gin.H{"items": files})
}

// Prefer a new version instead of deleting or renaming the original. Providers
// such as 115 cannot atomically replace an existing track. Keep all previous
// versions selectable, including sidecars in other languages and bitmap pairs.
type subtitleWriter struct {
	taken map[string]bool
	put   func(*stream.FileStream) error
}

func newSubtitleWriter(ctx context.Context, dir string, existing []model.Obj) *subtitleWriter {
	taken := make(map[string]bool, len(existing))
	for _, obj := range existing {
		taken[strings.ToLower(obj.GetName())] = true
	}
	return &subtitleWriter{taken: taken, put: func(file *stream.FileStream) error {
		storage, actual, err := op.GetStorageAndActualPath(dir)
		if err != nil {
			return err
		}
		if storage.Config().NoUpload {
			return errs.UploadNotSupported
		}
		// Recheck the physical target at write time, not just the listing
		// from before a season pack download. Never use Put's overwrite path.
		return op.PutNoReplace(ctx, storage, actual, file, nil)
	}}
}

func (w *subtitleWriter) save(name string, data []byte, replace, local bool) (string, error) {
	ext := strings.ToLower(stdpath.Ext(name))
	text := isTextSubExt(ext)
	if !text && ext != ".sub" && ext != ".sup" && ext != ".idx" {
		return "", errors.New("不支持的字幕格式")
	}
	mime := "application/octet-stream"
	if text {
		content := ppeelist.NormalizeSubtitleUTF8(data)
		if strings.TrimSpace(content) == "" || (replace && len(ppeelist.ParseSubtitleCues(content, ext[1:])) == 0) {
			return "", errors.New("未解析到有效字幕，已保留原文件")
		}
		data = []byte(content)
		mime = "text/plain; charset=utf-8"
	}
	if len(data) == 0 {
		return "", errors.New("字幕文件为空")
	}
	exists := func(n string) bool { return w.taken[strings.ToLower(n)] }
	now := time.Now()
	stem := subtitleRevisionRe.ReplaceAllString(videoStem(name), "")
	if replace && text {
		// The web player ranks explicit revisions by creation order, even on
		// drives with coarse timestamps. Size lets it ignore partial writes.
		name = stem + ".assrt-r" + strconv.FormatInt(now.UnixNano(), 10) + "-" + strconv.Itoa(len(data)) + ext
	} else {
		if local && exists(name) {
			name = stem + ".local" + ext
		}
		name = uniqueSubtitleFallbackName(name, exists)
	}
	if name == "" || exists(name) {
		return "", errs.ObjectAlreadyExists
	}
	// Reserve even on error: the remote upload may have committed before
	// the response was lost. Do not reuse its target later in this batch.
	w.taken[strings.ToLower(name)] = true
	file := &stream.FileStream{
		Obj:      &model.Object{Name: name, Size: int64(len(data)), Modified: now},
		Reader:   bytes.NewReader(data),
		Mimetype: mime,
	}
	if err := w.put(file); err != nil {
		return "", err
	}
	return name, nil
}

func uniqueSubtitleFallbackName(baseName string, exists func(string) bool) string {
	if !exists(baseName) {
		return baseName
	}
	ext := stdpath.Ext(baseName)
	stem := strings.TrimSuffix(baseName, ext)
	alt := stem + ".assrt" + ext
	if !exists(alt) {
		return alt
	}
	for i := 2; i < 100; i++ {
		cand := stem + ".assrt-" + strconv.Itoa(i) + ext
		if !exists(cand) {
			return cand
		}
	}
	return ""
}

// PpeelistSubtitlesSave: POST /api/tgvio/subtitles/save {path, id, file, lang, replace_existing}
// downloads the file and saves it beside the video, preferring a new version when requested.
func PpeelistSubtitlesSave(c *gin.Context) {
	var req subtitleReq
	if err := c.ShouldBindJSON(&req); err != nil || req.ID <= 0 || req.File == "" {
		common.ErrorStrResp(c, "id and file are required", 400)
		return
	}
	reqPath, ok := subtitleVideo(c, &req, true)
	if !ok {
		return
	}
	ctx := c.Request.Context()
	data, err := subtitles().Download(ctx, req.ID, req.File)
	if err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	dir := stdpath.Dir(reqPath)
	videoName := stdpath.Base(reqPath)
	name := ppeelist.SubtitleName(videoName, req.File, req.Lang)
	replace := req.ReplaceExisting == nil || *req.ReplaceExisting
	objs, err := fs.List(ctx, dir, &fs.ListArgs{Refresh: true})
	if err != nil {
		common.ErrorResp(c, err, 500)
		return
	}
	name, err = newSubtitleWriter(ctx, dir, objs).save(name, data, replace, false)
	if err != nil {
		common.ErrorResp(c, err, 500)
		return
	}
	common.SuccessResp(c, gin.H{"name": name})
}

func subtitleDir(c *gin.Context, dir, password string, write bool) (string, bool) {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	realDir, err := user.JoinPath(dir)
	if err != nil {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return "", false
	}
	meta, err := op.GetNearestMeta(realDir)
	if err != nil && !errors.Is(errors.Cause(err), errs.MetaNotFound) {
		common.ErrorResp(c, err, 500, true)
		return "", false
	}
	if !webCanAccess(user, meta, realDir, password) {
		common.ErrorStrResp(c, "password is incorrect or you have no permission", 403)
		return "", false
	}
	if write && !common.CanWrite(user, meta, realDir) {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return "", false
	}
	return realDir, true
}

func isTextSubExt(ext string) bool {
	switch strings.ToLower(ext) {
	case ".srt", ".vtt", ".ass", ".ssa":
		return true
	}
	return false
}

func videoStem(name string) string {
	ext := stdpath.Ext(name)
	if ext == "" {
		return name
	}
	return strings.TrimSuffix(name, ext)
}

func writeSeasonSubtitles(ctx context.Context, realDir string, existing []model.Obj, id int, lang string, replaceExisting bool, pairs []ppeelist.SeasonSubMatch) ([]gin.H, int, []string, error) {
	filesWant := make([]string, 0, len(pairs))
	seenFile := map[string]bool{}
	for _, p := range pairs {
		if p.File != "" && !seenFile[p.File] {
			seenFile[p.File] = true
			filesWant = append(filesWant, p.File)
		}
	}
	blobs, err := subtitles().DownloadBatch(ctx, id, filesWant)
	if err != nil {
		return nil, 0, nil, err
	}

	w := newSubtitleWriter(ctx, realDir, existing)
	saved, skipped, errList := w.saveSeason(pairs, blobs, lang, replaceExisting)
	return saved, skipped, errList, nil
}

func (w *subtitleWriter) saveSeason(pairs []ppeelist.SeasonSubMatch, blobs map[string][]byte, lang string, replaceExisting bool) ([]gin.H, int, []string) {
	saved := make([]gin.H, 0, len(pairs))
	skipped := 0
	var errList []string
	for _, pair := range pairs {
		raw := blobs[pair.File]
		if len(raw) == 0 {
			errList = append(errList, pair.Video+": 字幕文件缺失")
			continue
		}
		name, err := w.save(ppeelist.SubtitleName(pair.Video, pair.File, lang), raw, replaceExisting, false)
		if err != nil {
			if !replaceExisting && errs.IsObjectAlreadyExists(err) {
				skipped++
				continue
			}
			errList = append(errList, pair.Video+": "+err.Error())
			continue
		}
		saved = append(saved, gin.H{"video": pair.Video, "name": name})
	}
	return saved, skipped, errList
}

// PpeelistSubtitlesSaveBatch: POST /api/tgvio/subtitles/save-batch
func PpeelistSubtitlesSaveBatch(c *gin.Context) {
	var req struct {
		Dir             string `json:"dir"`
		Password        string `json:"password"`
		ID              int    `json:"id"`
		Lang            string `json:"lang"`
		ReplaceExisting bool   `json:"replace_existing"`
		Items           []struct {
			Video string `json:"video"`
			File  string `json:"file"`
		} `json:"items"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || req.ID <= 0 || len(req.Items) == 0 {
		common.ErrorStrResp(c, "dir, id, and items are required", 400)
		return
	}
	realDir, ok := subtitleDir(c, req.Dir, req.Password, true)
	if !ok {
		return
	}
	ctx := c.Request.Context()
	objs, err := fs.List(ctx, realDir, &fs.ListArgs{Refresh: req.ReplaceExisting})
	if err != nil {
		common.ErrorResp(c, err, 500)
		return
	}
	videoSet := map[string]bool{}
	for _, o := range objs {
		if !o.IsDir() {
			videoSet[o.GetName()] = true
		}
	}
	var pairs []ppeelist.SeasonSubMatch
	for _, it := range req.Items {
		v := stdpath.Base(strings.TrimSpace(it.Video))
		f := stdpath.Base(strings.TrimSpace(it.File))
		if v == "" || v == "." || f == "" || strings.Contains(it.Video, "/") || strings.Contains(it.Video, "..") || !videoSet[v] {
			continue
		}
		pairs = append(pairs, ppeelist.SeasonSubMatch{Video: v, File: f})
	}
	if len(pairs) == 0 {
		common.ErrorStrResp(c, "no matching videos in directory", 400)
		return
	}
	saved, skipped, errsList, err := writeSeasonSubtitles(ctx, realDir, objs, req.ID, req.Lang, req.ReplaceExisting, pairs)
	if err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	common.SuccessResp(c, gin.H{"saved": saved, "skipped": skipped, "errors": errsList})
}

// PpeelistSubtitlesAutoSeason: POST /api/tgvio/subtitles/auto-season
func PpeelistSubtitlesAutoSeason(c *gin.Context) {
	var req struct {
		Dir             string `json:"dir"`
		Password        string `json:"password"`
		Query           string `json:"q"`
		ReplaceExisting bool   `json:"replace_existing"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.Dir) == "" {
		common.ErrorStrResp(c, "dir is required", 400)
		return
	}
	realDir, ok := subtitleDir(c, req.Dir, req.Password, true)
	if !ok {
		return
	}
	ctx := c.Request.Context()
	objs, err := fs.List(ctx, realDir, &fs.ListArgs{Refresh: req.ReplaceExisting})
	if err != nil {
		common.ErrorResp(c, err, 500)
		return
	}
	var allVideos []string
	var subStems []string
	for _, o := range objs {
		if o.IsDir() {
			continue
		}
		name := o.GetName()
		if ppeelist.IsMediaFile(name) && !strings.HasSuffix(strings.ToLower(name), ".iso") {
			allVideos = append(allVideos, name)
		} else if isTextSubExt(stdpath.Ext(name)) {
			subStems = append(subStems, strings.ToLower(name))
		}
	}
	if len(allVideos) == 0 {
		common.ErrorStrResp(c, "no videos found in directory", 400)
		return
	}
	targetVideos := allVideos
	if !req.ReplaceExisting {
		var need []string
		for _, v := range allVideos {
			st := strings.ToLower(videoStem(v))
			hasSub := false
			for _, sn := range subStems {
				if strings.HasPrefix(sn, st+".") {
					hasSub = true
					break
				}
			}
			if !hasSub {
				need = append(need, v)
			}
		}
		if len(need) > 0 {
			targetVideos = need
		}
	}

	dirBase := stdpath.Base(realDir)
	defaultSeason := ppeelist.SeasonOf(dirBase)
	results, err := subtitles().SearchInDir(ctx, allVideos[0], dirBase, req.Query)
	if err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	if len(results) == 0 {
		common.ErrorStrResp(c, "没有找到匹配的整季字幕包", 404)
		return
	}

	var bestRes *ppeelist.SubtitleResult
	var bestMatches []ppeelist.SeasonSubMatch
	for i := 0; i < len(results) && i < 3; i++ {
		if results[i].ID <= 0 {
			continue
		}
		files, fErr := subtitles().Files(ctx, results[i].ID)
		if fErr != nil || len(files) == 0 {
			continue
		}
		matched := ppeelist.MatchSeasonSubtitles(targetVideos, files, defaultSeason)
		if len(matched) > len(bestMatches) {
			cp := results[i]
			bestRes = &cp
			bestMatches = matched
			if len(matched) == len(targetVideos) {
				break
			}
		}
	}
	if bestRes == nil || len(bestMatches) == 0 {
		common.ErrorStrResp(c, "前几条搜索结果里没有可对应本季集数的字幕包，请手动点选字幕包查看", 404)
		return
	}

	saved, skipped, errsList, err := writeSeasonSubtitles(ctx, realDir, objs, bestRes.ID, bestRes.Lang, req.ReplaceExisting, bestMatches)
	if err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	common.SuccessResp(c, gin.H{
		"pairs": bestMatches, "lang": bestRes.Lang,
		"pack_id":      bestRes.ID,
		"pack_name":    bestRes.Name,
		"matched":      len(bestMatches),
		"total_videos": len(allVideos),
		"saved":        saved,
		"skipped":      skipped,
		"errors":       errsList,
	})
}

type subtitleUploadReq struct {
	Path            string `json:"path"`
	Password        string `json:"password"`
	Filename        string `json:"filename"`
	Content         string `json:"content"`
	ReplaceExisting bool   `json:"replace_existing"`
}

// PpeelistSubtitlesUpload: POST /api/tgvio/subtitles/upload {path, password, filename, content, replace_existing}
// saves a user-supplied or calibrated subtitle file beside the video without overwriting existing files.
func PpeelistSubtitlesUpload(c *gin.Context) {
	var req subtitleUploadReq
	if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.Filename) == "" || len(req.Content) == 0 {
		common.ErrorStrResp(c, "filename and content are required", 400)
		return
	}
	if len(req.Content) > 4*1024*1024 {
		common.ErrorStrResp(c, "subtitle file too large (max 4MB)", 400)
		return
	}
	ext := strings.ToLower(stdpath.Ext(strings.TrimSpace(req.Filename)))
	switch ext {
	case ".srt", ".vtt", ".ass", ".ssa", ".sub":
	default:
		common.ErrorStrResp(c, "unsupported subtitle format", 400)
		return
	}
	sreq := subtitleReq{Path: req.Path, Password: req.Password}
	reqPath, ok := subtitleVideo(c, &sreq, true)
	if !ok {
		return
	}
	ctx := c.Request.Context()
	dir := stdpath.Dir(reqPath)
	rawName := strings.TrimSpace(req.Filename)
	cleanStem := subtitleRevisionRe.ReplaceAllString(videoStem(rawName), "")
	cleanFilename := cleanStem + stdpath.Ext(rawName)
	name := ppeelist.SubtitleName(stdpath.Base(reqPath), cleanFilename, "")
	objs, err := fs.List(ctx, dir, &fs.ListArgs{Refresh: true})
	if err != nil {
		common.ErrorResp(c, err, 500)
		return
	}
	name, err = newSubtitleWriter(ctx, dir, objs).save(name, []byte(req.Content), req.ReplaceExisting, !req.ReplaceExisting)
	if err != nil {
		common.ErrorResp(c, err, 500)
		return
	}
	common.SuccessResp(c, gin.H{"name": name})
}

type subtitleAdminReq struct {
	Token *string `json:"token"`
}

// PpeelistSubtitlesAdmin: GET/POST /api/admin/tgvio/subtitles {token}
func PpeelistSubtitlesAdmin(c *gin.Context) {
	if c.Request.Method == "POST" {
		var req subtitleAdminReq
		if err := c.ShouldBindJSON(&req); err != nil {
			common.ErrorResp(c, err, 400)
			return
		}
		if req.Token != nil {
			if err := subtitles().SetToken(*req.Token); err != nil {
				common.ErrorResp(c, err, 500)
				return
			}
		}
	}
	common.SuccessResp(c, gin.H{"token_set": subtitles().Enabled(), "token_hint": subtitles().TokenHint()})
}

// PpeelistSubtitlesTest: POST /api/admin/tgvio/subtitles/test
func PpeelistSubtitlesTest(c *gin.Context) {
	quota, err := subtitles().Quota(c.Request.Context())
	if err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	common.SuccessResp(c, gin.H{"quota": quota})
}
