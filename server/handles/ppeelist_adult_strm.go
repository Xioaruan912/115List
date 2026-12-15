package handles

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/base64"
	"encoding/xml"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	stdpath "path"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/stream"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
)

func requestExternalBase(c *gin.Context) string {
	scheme := "http"
	if c.Request.TLS != nil || strings.EqualFold(c.GetHeader("X-Forwarded-Proto"), "https") {
		scheme = "https"
	}
	return scheme + "://" + c.Request.Host
}

func verifyStrmToken(token string) bool {
	cfg := adultStore().Config()
	if !cfg.Enabled || strings.TrimSpace(token) == "" {
		return false
	}
	expected := adultStore().EnsureStrmToken()
	if expected == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(token), []byte(expected)) == 1
}

func resolveAdultMainVideo(ctx context.Context, it ppeelist.AdultItem) (dir string, name string, obj model.Obj, err error) {
	targetDir := it.Dir
	videoName := it.Name
	if it.IsDir {
		targetDir = stdpath.Join(it.Dir, it.Name)
		objs, listErr := fs.List(ctx, targetDir, &fs.ListArgs{NoLog: true})
		if listErr != nil {
			return "", "", nil, listErr
		}
		var best model.Obj
		for _, o := range objs {
			if !o.IsDir() && ppeelist.IsVideo(o.GetName()) && (best == nil || o.GetSize() > best.GetSize()) {
				best = o
			}
		}
		if best == nil {
			return "", "", nil, fmt.Errorf("no playable video in folder")
		}
		return targetDir, best.GetName(), best, nil
	}
	got, getErr := fs.Get(ctx, stdpath.Join(targetDir, videoName), &fs.GetArgs{NoLog: true})
	if getErr != nil {
		return "", "", nil, getErr
	}
	return targetDir, videoName, got, nil
}

func findAdultSubtitleInDir(ctx context.Context, dir string) string {
	objs, err := fs.List(ctx, dir, &fs.ListArgs{NoLog: true})
	if err != nil {
		return ""
	}
	fallback := ""
	for _, o := range objs {
		if o.IsDir() || !ppeelist.IsAdultSubtitle(o.GetName()) {
			continue
		}
		lower := strings.ToLower(o.GetName())
		if strings.Contains(lower, ".zh.") || strings.Contains(lower, "中字") || strings.Contains(lower, ".chs.") || strings.Contains(lower, ".cht.") {
			return o.GetName()
		}
		if fallback == "" {
			fallback = o.GetName()
		}
	}
	return fallback
}

// PpeelistAdultMPV: GET /api/tgvio/adult/mpv?key=... — returns external player deep links & stream URLs.
func PpeelistAdultMPV(c *gin.Context) {
	user, ok := requireAdultUnlocked(c)
	if !ok {
		return
	}
	key := strings.TrimSpace(c.Query("key"))
	if key == "" {
		common.ErrorStrResp(c, "key is required", 400)
		return
	}
	it, found := adultStore().Get(key)
	if !found {
		common.ErrorStrResp(c, "item not found", 404)
		return
	}
	if _, visible := user.ShowPath(it.Dir); !visible || !adultStore().Covers(it.Dir) {
		common.ErrorStrResp(c, "forbidden", 403)
		return
	}

	tok := adultStore().EnsureStrmToken()
	base := requestExternalBase(c)
	streamURL := fmt.Sprintf("%s/api/tgvio/adult/strm/play?key=%s&token=%s", base, url.QueryEscape(it.Key), url.QueryEscape(tok))

	subURL := ""
	targetDir := it.Dir
	if it.IsDir {
		targetDir = stdpath.Join(it.Dir, it.Name)
	}
	if subName := findAdultSubtitleInDir(c.Request.Context(), targetDir); subName != "" {
		subURL = fmt.Sprintf("%s/api/tgvio/adult/strm/sub?key=%s&token=%s", base, url.QueryEscape(it.Key), url.QueryEscape(tok))
	}

	mpvB64 := base64.RawURLEncoding.EncodeToString([]byte(streamURL))
	mpvLink := "mpv://play/" + mpvB64
	mpvCmd := fmt.Sprintf(`mpv "%s"`, streamURL)
	if subURL != "" {
		mpvLink += "?subfile=" + base64.RawURLEncoding.EncodeToString([]byte(subURL))
		mpvCmd += fmt.Sprintf(` --sub-file="%s"`, subURL)
	}

	common.SuccessResp(c, gin.H{
		"stream_url":    streamURL,
		"sub_url":       subURL,
		"iina_url":      "iina://weblink?url=" + url.QueryEscape(streamURL),
		"potplayer_url": "potplayer://" + streamURL,
		"vlc_url":       "vlc://" + streamURL,
		"mpv_url":       mpvLink,
		"mpv_cmd":       mpvCmd,
	})
}

// PpeelistAdultStrmPlay: GET /api/tgvio/adult/strm/play?key=...&token=... — token-authenticated relay for MPV/Emby/Infuse.
func PpeelistAdultStrmPlay(c *gin.Context) {
	if isSubProfileRequest(c) || !verifyStrmToken(c.Query("token")) {
		c.Status(http.StatusNotFound)
		return
	}
	key := strings.TrimSpace(c.Query("key"))
	it, found := adultStore().Get(key)
	if !found || !adultStore().Covers(it.Dir) {
		c.Status(http.StatusNotFound)
		return
	}
	ctx := c.Request.Context()
	targetDir, videoName, obj, err := resolveAdultMainVideo(ctx, it)
	if err != nil || obj == nil {
		c.Status(http.StatusNotFound)
		return
	}
	realPath := stdpath.Join(targetDir, videoName)
	storage, _, err := op.GetStorageAndActualPath(realPath)
	if err != nil {
		c.Status(http.StatusNotFound)
		return
	}

	// Prefer 115 Cloud HLS proxy so external players never hit 115 UA/Cookie 403 restrictions.
	if cloud, ok := storage.(ppeelist.CloudVideo); ok {
		qualities, qErr := cloud.CloudQualities(ctx, obj)
		if qErr == nil && len(qualities) > 0 {
			best := qualities[0]
			for _, q := range qualities {
				if q.Height > best.Height {
					best = q
				}
			}
			ticket := issueTicket(realPath)
			videoTickets.Lock()
			if t := videoTickets.m[ticket]; t != nil {
				t.storage = storage
				t.obj = obj
				t.qualities = qualities
			}
			videoTickets.Unlock()
			c.Header("Cache-Control", "no-store")
			c.Redirect(http.StatusFound, requestExternalBase(c)+"/ppeelist/hls/"+ticket+"/"+url.PathEscape(best.ID)+"/index.m3u8")
			return
		}
	}

	link, _, err := fs.Link(ctx, realPath, model.LinkArgs{IP: c.ClientIP(), Header: c.Request.Header})
	if err != nil || link == nil || link.URL == "" {
		c.Status(http.StatusBadGateway)
		return
	}
	c.Header("Cache-Control", "no-store")
	c.Redirect(http.StatusFound, link.URL)
}

// PpeelistAdultStrmSub: GET /api/tgvio/adult/strm/sub?key=...&token=... — serves UTF-8 subtitle beside video.
func PpeelistAdultStrmSub(c *gin.Context) {
	if isSubProfileRequest(c) || !verifyStrmToken(c.Query("token")) {
		c.Status(http.StatusNotFound)
		return
	}
	key := strings.TrimSpace(c.Query("key"))
	it, found := adultStore().Get(key)
	if !found || !adultStore().Covers(it.Dir) {
		c.Status(http.StatusNotFound)
		return
	}
	ctx := c.Request.Context()
	targetDir := it.Dir
	if it.IsDir {
		targetDir = stdpath.Join(it.Dir, it.Name)
	}
	subName := findAdultSubtitleInDir(ctx, targetDir)
	if subName == "" {
		c.Status(http.StatusNotFound)
		return
	}
	subPath := stdpath.Join(targetDir, subName)
	storage, actual, err := op.GetStorageAndActualPath(subPath)
	if err != nil {
		c.Status(http.StatusNotFound)
		return
	}
	obj, err := op.Get(ctx, storage, actual)
	if err != nil {
		c.Status(http.StatusNotFound)
		return
	}
	link, _, err := fs.Link(ctx, subPath, model.LinkArgs{IP: c.ClientIP(), Header: c.Request.Header})
	if err != nil || link == nil || link.URL == "" {
		c.Status(http.StatusBadGateway)
		return
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, link.URL, nil)
	if err != nil {
		c.Status(http.StatusBadGateway)
		return
	}
	for k, vs := range link.Header {
		for _, v := range vs {
			req.Header.Add(k, v)
		}
	}
	resp, err := (&http.Client{Timeout: 15 * time.Second}).Do(req)
	if err != nil {
		c.Status(http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		c.Status(http.StatusBadGateway)
		return
	}
	_ = obj
	c.Header("Content-Type", "text/plain; charset=utf-8")
	c.Header("Cache-Control", "no-store")
	c.String(http.StatusOK, ppeelist.NormalizeSubtitleUTF8(raw))
}

type nfoActorXML struct {
	Name string `xml:"name"`
}

type nfoMovieXML struct {
	XMLName   xml.Name      `xml:"movie"`
	Num       string        `xml:"num"`
	Title     string        `xml:"title"`
	Premiered string        `xml:"premiered,omitempty"`
	Year      int           `xml:"year,omitempty"`
	Runtime   int           `xml:"runtime,omitempty"`
	Studio    string        `xml:"studio,omitempty"`
	Set       string        `xml:"set,omitempty"`
	Rating    float64       `xml:"rating,omitempty"`
	Actors    []nfoActorXML `xml:"actor,omitempty"`
	Genres    []string      `xml:"genre,omitempty"`
}

func buildAdultNFOBytes(it ppeelist.AdultItem) []byte {
	nfo := nfoMovieXML{
		Num:       it.Code,
		Title:     firstNonEmptyStr(it.Title, it.Code, it.Name),
		Premiered: it.Date,
		Year:      it.Year,
		Runtime:   it.Runtime,
		Studio:    it.Studio,
		Set:       it.Series,
		Rating:    it.Rating,
		Genres:    it.Genres,
	}
	for _, a := range it.Actors {
		nfo.Actors = append(nfo.Actors, nfoActorXML{Name: a})
	}
	raw, _ := xml.MarshalIndent(nfo, "", "  ")
	return append([]byte(xml.Header), raw...)
}

func firstNonEmptyStr(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

func isSafeLocalStrmDir(p string) bool {
	clean := filepath.Clean(strings.TrimSpace(p))
	if !filepath.IsAbs(clean) || clean == "/" {
		return false
	}
	for _, forbidden := range []string{"/bin", "/sbin", "/usr", "/etc", "/var", "/boot", "/dev", "/proc", "/sys", "/root/.ssh"} {
		if clean == forbidden || strings.HasPrefix(clean, forbidden+"/") {
			return false
		}
	}
	return true
}

// PpeelistAdultStrmExport: POST /api/tgvio/adult/strm/export {mode, local_dir, with_nfo}
func PpeelistAdultStrmExport(c *gin.Context) {
	user, ok := requireAdultUnlocked(c)
	if !ok {
		return
	}
	var req struct {
		Mode     string `json:"mode"` // "cloud" | "local"
		LocalDir string `json:"local_dir"`
		WithNFO  bool   `json:"with_nfo"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		req.Mode = "cloud"
	}
	if req.Mode == "" {
		req.Mode = "cloud"
	}
	cfg := adultStore().Config()
	if len(cfg.Paths) == 0 {
		common.ErrorStrResp(c, "no adult library path configured", 400)
		return
	}
	if req.Mode == "local" {
		if !user.IsAdmin() {
			common.ErrorStrResp(c, "admin required for local export", 403)
			return
		}
		if !isSafeLocalStrmDir(req.LocalDir) {
			common.ErrorStrResp(c, "unsafe local_dir path", 400)
			return
		}
	}

	tok := adultStore().EnsureStrmToken()
	base := requestExternalBase(c)
	items := adultStore().Library()
	ctx := c.Request.Context()
	exported := 0
	var errsList []string

	cloudRoot := stdpath.Join(stdpath.Clean(cfg.Paths[0]), "_strm")
	if req.Mode == "cloud" {
		if _, err := fs.Get(ctx, cloudRoot, &fs.GetArgs{NoLog: true}); err != nil {
			if mkErr := fs.MakeDir(ctx, cloudRoot); mkErr != nil {
				common.ErrorResp(c, mkErr, 500)
				return
			}
		}
	}

	for _, it := range items {
		baseName := ppeelist.SafeName(firstNonEmptyStr(it.Code, strings.TrimSuffix(it.Name, stdpath.Ext(it.Name))))
		if baseName == "" {
			baseName = strconv.FormatInt(it.At, 10)
		}
		streamURL := fmt.Sprintf("%s/api/tgvio/adult/strm/play?key=%s&token=%s", base, url.QueryEscape(it.Key), url.QueryEscape(tok))
		if req.Mode == "local" {
			sub := ""
			if len(it.Actors) > 0 && it.Actors[0] != "" {
				sub = ppeelist.SafeName(it.Actors[0])
			}
			dir := filepath.Join(filepath.Clean(req.LocalDir), sub)
			if err := os.MkdirAll(dir, 0o755); err != nil {
				errsList = append(errsList, baseName+": "+err.Error())
				continue
			}
			if err := os.WriteFile(filepath.Join(dir, baseName+".strm"), []byte(streamURL+"\n"), 0o644); err != nil {
				errsList = append(errsList, baseName+": "+err.Error())
				continue
			}
			if req.WithNFO {
				_ = os.WriteFile(filepath.Join(dir, baseName+".nfo"), buildAdultNFOBytes(it), 0o644)
			}
			exported++
			continue
		}

		strmName := baseName + ".strm"
		strmData := []byte(streamURL + "\n")
		file := &stream.FileStream{
			Obj:      &model.Object{Name: strmName, Size: int64(len(strmData)), Modified: time.Now()},
			Reader:   bytes.NewReader(strmData),
			Mimetype: "text/plain",
		}
		if err := fs.PutDirectly(ctx, cloudRoot, file); err != nil {
			errsList = append(errsList, strmName+": "+err.Error())
			continue
		}
		if req.WithNFO {
			nfoBytes := buildAdultNFOBytes(it)
			nfoFile := &stream.FileStream{
				Obj:      &model.Object{Name: baseName + ".nfo", Size: int64(len(nfoBytes)), Modified: time.Now()},
				Reader:   bytes.NewReader(nfoBytes),
				Mimetype: "application/xml",
			}
			_ = fs.PutDirectly(ctx, cloudRoot, nfoFile)
		}
		exported++
	}

	target := req.LocalDir
	if req.Mode == "cloud" {
		if shown, ok := user.ShowPath(cloudRoot); ok {
			target = shown
		} else {
			target = cloudRoot
		}
	}
	common.SuccessResp(c, gin.H{"exported": exported, "target": target, "errors": errsList})
}

// PpeelistAdultStrmRotate: POST /api/tgvio/adult/strm/rotate — revokes all existing STRM/MPV URLs.
func PpeelistAdultStrmRotate(c *gin.Context) {
	if _, ok := requireAdultUnlocked(c); !ok {
		return
	}
	adultStore().RotateStrmToken()
	common.SuccessResp(c, gin.H{"rotated": true})
}
