package handles

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os/exec"
	stdpath "path"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/internal/stream"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	"github.com/pkg/errors"
)

// Subtitles from Assrt, Xunlei Oracle, 115 CloudSubtitles, optional SubDL, and
// ffmpeg-extracted embedded text tracks saved beside the video.

var (
	extSubHTTPClient   = &http.Client{Timeout: 6 * time.Second}
	embeddedExtractSem = make(chan struct{}, 1)
)

func subtitles() *ppeelist.Assrt { return ppeelist.Subtitles(flags.DataDir) }

func isExternalSubID(id int) bool { return id >= ppeelist.ExternalSubIDBase }

func subFilesByID(ctx context.Context, id int) ([]ppeelist.SubtitleFile, error) {
	if isExternalSubID(id) {
		return ppeelist.ExternalSubtitles().Files(ctx, id)
	}
	return subtitles().Files(ctx, id)
}

func subDownloadByID(ctx context.Context, id int, file string) ([]byte, error) {
	if isExternalSubID(id) {
		return ppeelist.ExternalSubtitles().Download(ctx, id, file)
	}
	return subtitles().Download(ctx, id, file)
}

func subDownloadBatchByID(ctx context.Context, id int, wantFiles []string) (map[string][]byte, error) {
	if isExternalSubID(id) {
		return ppeelist.ExternalSubtitles().DownloadBatch(ctx, id, wantFiles)
	}
	return subtitles().DownloadBatch(ctx, id, wantFiles)
}

func subtitleHintsForPath(realPath, dirBase string) ppeelist.SubtitleHints {
	hints := ppeelist.SubtitleHints{}
	s, ep := ppeelist.ParseEpisode(stdpath.Base(realPath))
	if s == 0 && dirBase != "" {
		s = ppeelist.SeasonOf(dirBase)
	}
	hints.Season = s
	hints.Episode = ep
	p := posters().CachedPosterForPath(realPath)
	if p == nil || p.None {
		return hints
	}
	hints.TMDBID = p.ID
	hints.Year = p.Year
	hints.Kind = p.Kind
	if hints.Season == 0 && p.Season > 0 {
		hints.Season = p.Season
	}
	seen := map[string]bool{}
	add := func(v string) {
		t := strings.TrimSpace(v)
		if t == "" {
			return
		}
		k := strings.ToLower(t)
		if seen[k] {
			return
		}
		seen[k] = true
		hints.Titles = append(hints.Titles, t)
	}
	add(p.Title)
	add(p.Original)
	for _, a := range p.Aliases {
		add(a)
	}
	return hints
}

func isPrivateOrPasswordDir(realPath, password string) bool {
	if strings.TrimSpace(password) != "" || isPrivateOrLockedRealPath(realPath) {
		return true
	}
	dir := stdpath.Dir(realPath)
	if meta, err := op.GetNearestMeta(dir); err == nil && meta != nil && meta.Password != "" {
		return true
	}
	return false
}

func computeRemoteXunleiCID(ctx context.Context, clientIP string, reqHeader http.Header, realPath string) string {
	cidCtx, cancel := context.WithTimeout(ctx, 2500*time.Millisecond)
	defer cancel()
	obj, err := fs.Get(cidCtx, realPath, &fs.GetArgs{})
	if err != nil || obj == nil || obj.IsDir() || obj.GetSize() <= 0 {
		return ""
	}
	link, _, err := fs.Link(cidCtx, realPath, model.LinkArgs{IP: clientIP, Header: reqHeader})
	if err != nil || link == nil || link.URL == "" {
		return ""
	}
	cid, err := ppeelist.ComputeXunleiCID(obj.GetSize(), func(offset, length int64) ([]byte, error) {
		end := offset + length - 1
		req, rErr := http.NewRequestWithContext(cidCtx, http.MethodGet, link.URL, nil)
		if rErr != nil {
			return nil, rErr
		}
		for k, vs := range link.Header {
			for _, v := range vs {
				req.Header.Add(k, v)
			}
		}
		req.Header.Set("Range", "bytes="+strconv.FormatInt(offset, 10)+"-"+strconv.FormatInt(end, 10))
		resp, dErr := extSubHTTPClient.Do(req)
		if dErr != nil {
			return nil, dErr
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusPartialContent && resp.StatusCode != http.StatusOK {
			return nil, errors.New("range unsupported")
		}
		data, readErr := io.ReadAll(io.LimitReader(resp.Body, length))
		if readErr != nil {
			return nil, readErr
		}
		return data, nil
	})
	if err != nil {
		return ""
	}
	return cid
}

func cloudSubtitleHitsForPath(ctx context.Context, realPath string) []ppeelist.ExternalSubtitleCandidate {
	storage, actual, err := op.GetStorageAndActualPath(realPath)
	if err != nil || storage == nil {
		return nil
	}
	provider, ok := storage.(ppeelist.CloudSubtitles)
	if !ok {
		return nil
	}
	obj, err := op.Get(ctx, storage, actual)
	if err != nil || obj == nil || obj.IsDir() {
		return nil
	}
	cCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	list, err := provider.CloudSubtitles(cCtx, obj)
	if err != nil || len(list) == 0 {
		return nil
	}
	out := make([]ppeelist.ExternalSubtitleCandidate, 0, len(list))
	for _, cs := range list {
		if cs.URL == "" {
			continue
		}
		lang := strings.TrimSpace(cs.Language)
		if lang == "" {
			lang = "云字幕"
		}
		rawURL := cs.URL
		out = append(out, ppeelist.ExternalSubtitleCandidate{
			Provider: "115云",
			Name:     cs.Title,
			Lang:     lang,
			Format:   cs.Format,
			URL:      rawURL,
			Score:    88,
			Fetcher: func(fCtx context.Context, u string) ([]byte, error) {
				return provider.CloudSubtitleBytes(fCtx, u)
			},
		})
	}
	return out
}

// PpeelistSubtitlesStatus: GET /api/ppeelist/subtitles/status
func PpeelistSubtitlesStatus(c *gin.Context) {
	common.SuccessResp(c, gin.H{"enabled": true, "assrt_enabled": subtitles().Enabled()})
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

// PpeelistSubtitlesSearch: POST /api/ppeelist/subtitles/search {path, q}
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
	ctx := c.Request.Context()
	fileName := stdpath.Base(reqPath)
	dirBase := stdpath.Base(stdpath.Dir(reqPath))
	hints := subtitleHintsForPath(reqPath, dirBase)
	privateProtected := isPrivateOrPasswordDir(reqPath, req.Password)

	var (
		wg        sync.WaitGroup
		mu        sync.Mutex
		assrtRes  []ppeelist.SubtitleResult
		extCands  []ppeelist.ExternalSubtitleCandidate
		assrtErr  error
	)

	if subtitles().Enabled() {
		wg.Add(1)
		go func() {
			defer wg.Done()
			res, err := subtitles().SearchWithHints(ctx, fileName, dirBase, req.Query, hints)
			mu.Lock()
			assrtRes = res
			assrtErr = err
			mu.Unlock()
		}()
	}

	wg.Add(1)
	go func() {
		defer wg.Done()
		hits := cloudSubtitleHitsForPath(ctx, reqPath)
		if len(hits) > 0 {
			mu.Lock()
			extCands = append(extCands, hits...)
			mu.Unlock()
		}
	}()

	if !privateProtected {
		wg.Add(1)
		go func() {
			defer wg.Done()
			qName := fileName
			qHints := hints
			if strings.TrimSpace(req.Query) != "" {
				qName = strings.TrimSpace(req.Query)
				qHints = ppeelist.SubtitleHints{Titles: []string{qName}}
			}
			cid := ""
			if strings.TrimSpace(req.Query) == "" {
				cid = computeRemoteXunleiCID(ctx, c.ClientIP(), c.Request.Header, reqPath)
			}
			hits, err := ppeelist.SearchXunleiSubtitles(ctx, extSubHTTPClient, cid, qName, qHints)
			if err == nil && len(hits) > 0 {
				mu.Lock()
				extCands = append(extCands, hits...)
				mu.Unlock()
			}
		}()

		if apiKey := ppeelist.SubDLAPIKey(flags.DataDir); apiKey != "" && hints.TMDBID > 0 && strings.TrimSpace(req.Query) == "" {
			wg.Add(1)
			go func() {
				defer wg.Done()
				hits, err := ppeelist.SearchSubDLSubtitles(ctx, extSubHTTPClient, apiKey, hints)
				if err == nil && len(hits) > 0 {
					mu.Lock()
					extCands = append(extCands, hits...)
					mu.Unlock()
				}
			}()
		}
	}

	wg.Wait()

	reg := ppeelist.ExternalSubtitles()
	extRes := make([]ppeelist.SubtitleResult, 0, len(extCands))
	for _, cand := range extCands {
		extRes = append(extRes, reg.Register(cand))
	}

	// Keep Assrt packs ahead of single-file hits when present, followed by Xunlei / 115 Cloud / SubDL.
	results := make([]ppeelist.SubtitleResult, 0, len(assrtRes)+len(extRes))
	results = append(results, assrtRes...)
	sort.SliceStable(extRes, func(i, j int) bool {
		return extRes[i].Score > extRes[j].Score
	})
	results = append(results, extRes...)

	if len(results) == 0 && assrtErr != nil {
		common.ErrorResp(c, assrtErr, 502)
		return
	}
	common.SuccessResp(c, gin.H{"items": results})
}

// PpeelistSubtitlesFiles: POST /api/ppeelist/subtitles/files {id}
func PpeelistSubtitlesFiles(c *gin.Context) {
	var req subtitleReq
	if err := c.ShouldBindJSON(&req); err != nil || req.ID <= 0 {
		common.ErrorStrResp(c, "id is required", 400)
		return
	}
	files, err := subFilesByID(c.Request.Context(), req.ID)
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
	data, err := subDownloadByID(ctx, req.ID, req.File)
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
	blobs, err := subDownloadBatchByID(ctx, id, filesWant)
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
	hints := subtitleHintsForPath(stdpath.Join(realDir, allVideos[0]), dirBase)
	privateProtected := isPrivateOrPasswordDir(stdpath.Join(realDir, allVideos[0]), req.Password)

	var results []ppeelist.SubtitleResult
	if subtitles().Enabled() {
		if r, sErr := subtitles().SearchWithHints(ctx, allVideos[0], dirBase, req.Query, hints); sErr == nil {
			results = append(results, r...)
		}
	}
	if !privateProtected {
		if apiKey := ppeelist.SubDLAPIKey(flags.DataDir); apiKey != "" && hints.TMDBID > 0 && strings.TrimSpace(req.Query) == "" {
			if hits, sErr := ppeelist.SearchSubDLSubtitles(ctx, extSubHTTPClient, apiKey, hints); sErr == nil {
				for _, hit := range hits {
					results = append(results, ppeelist.ExternalSubtitles().Register(hit))
				}
			}
		}
	}

	var bestRes *ppeelist.SubtitleResult
	var bestMatches []ppeelist.SeasonSubMatch
	scanned := 0
	for i := 0; i < len(results) && scanned < 6; i++ {
		if results[i].ID <= 0 {
			continue
		}
		if len(targetVideos) > 1 {
			if _, candEp := ppeelist.ParseEpisode(results[i].Name + " " + results[i].Video); candEp > 0 {
				continue
			}
		}
		scanned++
		files, fErr := subFilesByID(ctx, results[i].ID)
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
	if bestRes != nil && len(bestMatches) > 0 {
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
		return
	}

	// Fallback: match each missing episode individually via 115 CloudSubtitles and Xunlei.
	limit := len(targetVideos)
	if limit > 20 {
		limit = 20
	}
	type epResult struct {
		video string
		file  string
		lang  string
		data  []byte
		err   string
	}
	epOut := make([]epResult, limit)
	sem := make(chan struct{}, 3)
	var wg sync.WaitGroup
	for idx := 0; idx < limit; idx++ {
		videoName := targetVideos[idx]
		wg.Add(1)
		go func(i int, vName string) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			epPath := stdpath.Join(realDir, vName)
			epHints := subtitleHintsForPath(epPath, dirBase)
			var cands []ppeelist.ExternalSubtitleCandidate
			cands = append(cands, cloudSubtitleHitsForPath(ctx, epPath)...)
			if !privateProtected {
				cid := computeRemoteXunleiCID(ctx, c.ClientIP(), c.Request.Header, epPath)
				if xHits, xErr := ppeelist.SearchXunleiSubtitles(ctx, extSubHTTPClient, cid, vName, epHints); xErr == nil {
					cands = append(cands, xHits...)
				}
			}
			if len(cands) == 0 {
				return
			}
			sort.SliceStable(cands, func(a, b int) bool { return cands[a].Score > cands[b].Score })
			best := cands[0]
			regRes := ppeelist.ExternalSubtitles().Register(best)
			if regRes.DirectFile == "" {
				return
			}
			raw, dErr := ppeelist.ExternalSubtitles().Download(ctx, regRes.ID, regRes.DirectFile)
			if dErr != nil {
				epOut[i] = epResult{video: vName, err: vName + ": " + dErr.Error()}
				return
			}
			epOut[i] = epResult{video: vName, file: regRes.DirectFile, lang: best.Lang, data: raw}
		}(idx, videoName)
	}
	wg.Wait()

	w := newSubtitleWriter(ctx, realDir, objs)
	var saved []gin.H
	var pairs []ppeelist.SeasonSubMatch
	var errsList []string
	skipped := 0
	for _, item := range epOut {
		if item.err != "" {
			errsList = append(errsList, item.err)
			continue
		}
		if len(item.data) == 0 {
			continue
		}
		name, sErr := w.save(ppeelist.SubtitleName(item.video, item.file, item.lang), item.data, req.ReplaceExisting, false)
		if sErr != nil {
			if !req.ReplaceExisting && errs.IsObjectAlreadyExists(sErr) {
				skipped++
				continue
			}
			errsList = append(errsList, item.video+": "+sErr.Error())
			continue
		}
		saved = append(saved, gin.H{"video": item.video, "name": name})
		pairs = append(pairs, ppeelist.SeasonSubMatch{Video: item.video, File: item.file})
	}
	if len(saved) == 0 && skipped == 0 {
		common.ErrorStrResp(c, "没有找到可对应本季集数的字幕包或单集字幕，请手动点选或提取内封字幕", 404)
		return
	}
	common.SuccessResp(c, gin.H{
		"pairs":        pairs,
		"pack_id":      0,
		"pack_name":    "多源单集自动匹配",
		"matched":      len(pairs),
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

// PpeelistSubtitlesTest: POST /api/admin/ppeelist/subtitles/test
func PpeelistSubtitlesTest(c *gin.Context) {
	quota, err := subtitles().Quota(c.Request.Context())
	if err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	common.SuccessResp(c, gin.H{"quota": quota})
}

func probeTextSubtitleStreams(ctx context.Context, clientIP string, reqHeader http.Header, realPath string) ([]embeddedSubStream, error) {
	streamProbeCache.Lock()
	cached := streamProbeCache.m[realPath]
	streamProbeCache.Unlock()
	var all []embeddedSubStream
	if cached != nil && time.Since(cached.at) < 30*time.Minute {
		all = cached.streams
	} else {
		pCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
		defer cancel()
		link, _, err := fs.Link(pCtx, realPath, model.LinkArgs{IP: clientIP, Header: reqHeader})
		if err != nil || link == nil || link.URL == "" {
			return nil, errors.New("无法读取视频链接以探测内封字幕")
		}
		ua, hdrs := streamUserAgentAndHeaders(link.Header, reqHeader)
		args := []string{"-v", "quiet", "-rw_timeout", "10000000", "-user_agent", ua, "-analyzeduration", "1500000", "-probesize", "2000000", "-select_streams", "s", "-print_format", "json", "-show_streams"}
		if hdrs != "" {
			args = append(args, "-headers", hdrs)
		}
		args = append(args, link.URL)
		out, err := exec.CommandContext(pCtx, "ffprobe", args...).Output()
		if err != nil {
			return []embeddedSubStream{}, nil
		}
		var parsed struct {
			Streams []struct {
				Index     int    `json:"index"`
				CodecName string `json:"codec_name"`
				Tags      struct {
					Language string `json:"language"`
					Title    string `json:"title"`
				} `json:"tags"`
			} `json:"streams"`
		}
		if json.Unmarshal(out, &parsed) != nil {
			return []embeddedSubStream{}, nil
		}
		all = make([]embeddedSubStream, 0, len(parsed.Streams))
		for _, s := range parsed.Streams {
			bitmap, format := classifySubtitleCodec(s.CodecName)
			all = append(all, embeddedSubStream{
				Index:       s.Index,
				Codec:       s.CodecName,
				Lang:        s.Tags.Language,
				Title:       s.Tags.Title,
				Label:       buildEmbeddedLabel(s.Tags.Language, s.Tags.Title, bitmap, s.Index),
				Bitmap:      bitmap,
				Format:      format,
				Extractable: !bitmap && format != "",
			})
		}
		streamProbeCache.Lock()
		streamProbeCache.m[realPath] = &streamProbeEntry{at: time.Now(), streams: all}
		streamProbeCache.Unlock()
	}
	textOnly := make([]embeddedSubStream, 0, len(all))
	for _, s := range all {
		if !s.Bitmap && s.Format != "" {
			cp := s
			cp.Extractable = true
			textOnly = append(textOnly, cp)
		}
	}
	return textOnly, nil
}

// PpeelistSubtitlesEmbedded: POST /api/ppeelist/subtitles/embedded {path, password}
func PpeelistSubtitlesEmbedded(c *gin.Context) {
	var req subtitleReq
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	reqPath, ok := subtitleVideo(c, &req, false)
	if !ok {
		return
	}
	streams, err := probeTextSubtitleStreams(c.Request.Context(), c.ClientIP(), c.Request.Header, reqPath)
	if err != nil {
		common.SuccessResp(c, gin.H{"streams": []embeddedSubStream{}})
		return
	}
	common.SuccessResp(c, gin.H{"streams": streams})
}

type extractEmbeddedReq struct {
	Path            string `json:"path"`
	Password        string `json:"password"`
	Index           int    `json:"index"`
	ReplaceExisting bool   `json:"replace_existing"`
}

// PpeelistSubtitlesExtractEmbedded: POST /api/ppeelist/subtitles/extract-embedded
// extracts one embedded text subtitle track via ffmpeg and saves it beside the video.
func PpeelistSubtitlesExtractEmbedded(c *gin.Context) {
	var req extractEmbeddedReq
	if err := c.ShouldBindJSON(&req); err != nil || req.Index < 0 {
		common.ErrorStrResp(c, "path and valid stream index are required", 400)
		return
	}
	sreq := subtitleReq{Path: req.Path, Password: req.Password}
	reqPath, ok := subtitleVideo(c, &sreq, true)
	if !ok {
		return
	}
	select {
	case embeddedExtractSem <- struct{}{}:
		defer func() { <-embeddedExtractSem }()
	default:
		common.ErrorStrResp(c, "已有内封字幕提取任务正在运行，请稍后重试", 429)
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), 120*time.Second)
	defer cancel()
	streams, err := probeTextSubtitleStreams(ctx, c.ClientIP(), c.Request.Header, reqPath)
	if err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	var target *embeddedSubStream
	for i := range streams {
		if streams[i].Index == req.Index {
			target = &streams[i]
			break
		}
	}
	if target == nil {
		common.ErrorStrResp(c, "未找到可提取的文本内封字幕轨", 404)
		return
	}

	link, _, err := fs.Link(ctx, reqPath, model.LinkArgs{IP: c.ClientIP(), Header: c.Request.Header})
	if err != nil || link == nil || link.URL == "" {
		common.ErrorStrResp(c, "无法获取视频链接", 502)
		return
	}
	outFmt := "srt"
	if target.Format == "ass" {
		outFmt = "ass"
	}
	ua, hdrs := streamUserAgentAndHeaders(link.Header, c.Request.Header)
	args := []string{"-v", "error", "-user_agent", ua}
	if hdrs != "" {
		args = append(args, "-headers", hdrs)
	}
	args = append(args, "-i", link.URL, "-map", "0:"+strconv.Itoa(target.Index), "-f", outFmt, "pipe:1")
	out, err := exec.CommandContext(ctx, "ffmpeg", args...).Output()
	if err != nil || len(out) == 0 {
		common.ErrorStrResp(c, "提取内封字幕失败", 502)
		return
	}
	norm := ppeelist.NormalizeSubtitleUTF8(out)
	dir := stdpath.Dir(reqPath)
	videoName := stdpath.Base(reqPath)
	langTag := strings.TrimSpace(target.Lang)
	if langTag == "" {
		langTag = target.Label
	}
	fileName := ppeelist.SubtitleName(videoName, "embedded."+outFmt, langTag)
	objs, err := fs.List(ctx, dir, &fs.ListArgs{Refresh: true})
	if err != nil {
		common.ErrorResp(c, err, 500)
		return
	}
	savedName, err := newSubtitleWriter(ctx, dir, objs).save(fileName, []byte(norm), req.ReplaceExisting, false)
	if err != nil {
		common.ErrorResp(c, err, 500)
		return
	}
	common.SuccessResp(c, gin.H{"name": savedName})
}
