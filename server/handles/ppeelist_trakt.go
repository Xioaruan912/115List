package handles

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"os"
	stdpath "path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
)

// TGVIO: Trakt — the library reports what is being watched there. The app is a
// public Trakt application (PKCE, no client secret): the person approves it in
// the browser and the code comes back to /api/tgvio/trakt/callback.

const traktAPI = "https://api.trakt.tv"

// traktRedirect must be the redirect URI registered in the Trakt application.
var traktRedirect = func() string {
	if v := ppeelist.Env("TRAKT_REDIRECT"); v != "" {
		return v
	}
	return "https://file.722225.xyz/api/tgvio/trakt/callback"
}()

type traktConfig struct {
	Epoch          uint64 `json:"epoch,omitempty"`
	ClientID       string `json:"client_id"`
	AccessToken    string `json:"access_token,omitempty"`
	RefreshToken   string `json:"refresh_token,omitempty"`
	ExpiresAt      int64  `json:"expires_at,omitempty"`
	Scope          string `json:"scope,omitempty"`
	At             int64  `json:"at,omitempty"`
	AutoSync       *bool  `json:"auto_sync,omitempty"`
	LastSyncAt     int64  `json:"last_sync_at,omitempty"`
	LastSyncDetail string `json:"last_sync_detail,omitempty"`
	LastActivity   string `json:"last_activity,omitempty"`
}

func (c traktConfig) autoSyncOn() bool {
	return c.AutoSync == nil || *c.AutoSync
}

type traktStore struct {
	path string
	mu   sync.Mutex
	cfg  traktConfig
}

var (
	traktOnce sync.Once
	traktInst *traktStore
)

func trakt() *traktStore {
	traktOnce.Do(func() {
		traktInst = &traktStore{path: ppeelist.DataDir(flags.DataDir, "trakt.json")}
		if raw, err := os.ReadFile(traktInst.path); err == nil {
			_ = json.Unmarshal(raw, &traktInst.cfg)
		}
	})
	return traktInst
}

// Write alongside the target so a failed save leaves the previous file intact.
func writeTraktJSON(path string, value any) error {
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".trakt-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(raw); err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

func (s *traktStore) commitLocked(next traktConfig) error {
	if err := writeTraktJSON(s.path, next); err != nil {
		return fmt.Errorf("Trakt 设置未能写入磁盘")
	}
	s.cfg = next
	return nil
}

func (c traktConfig) disconnected() traktConfig {
	return traktConfig{ClientID: c.ClientID, AutoSync: c.AutoSync, Epoch: c.Epoch + 1}
}

// GET /api/admin/tgvio/trakt
func PpeelistTraktGet(c *gin.Context) {
	s := trakt()
	s.mu.Lock()
	cfg := s.cfg
	s.mu.Unlock()
	common.SuccessResp(c, gin.H{
		"client_id":        cfg.ClientID,
		"redirect":         traktRedirect,
		"connected":        cfg.AccessToken != "",
		"expires_at":       cfg.ExpiresAt,
		"auto_sync":        cfg.autoSyncOn(),
		"last_sync_at":     cfg.LastSyncAt,
		"last_sync_detail": cfg.LastSyncDetail,
	})
}

type traktSetReq struct {
	ClientID *string `json:"client_id"`
	AutoSync *bool   `json:"auto_sync"`
}

// POST /api/admin/tgvio/trakt {client_id?, auto_sync?}
func PpeelistTraktSet(c *gin.Context) {
	var req traktSetReq
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorStrResp(c, "invalid request", 400)
		return
	}
	if req.ClientID == nil && req.AutoSync == nil {
		common.ErrorStrResp(c, "client_id or auto_sync is required", 400)
		return
	}
	s := trakt()
	s.mu.Lock()
	cfg := s.cfg
	if req.ClientID != nil {
		id := strings.TrimSpace(*req.ClientID)
		if id == "" {
			s.mu.Unlock()
			common.ErrorStrResp(c, "client_id is required", 400)
			return
		}
		if cfg.ClientID != id {
			cfg = cfg.disconnected()
			cfg.ClientID = id
		}
	}
	if req.AutoSync != nil {
		v := *req.AutoSync
		cfg.AutoSync = &v
	}
	err := s.commitLocked(cfg)
	s.mu.Unlock()
	if err != nil {
		common.ErrorResp(c, err, 500)
		return
	}
	common.SuccessResp(c, gin.H{
		"client_id": cfg.ClientID,
		"auto_sync": cfg.autoSyncOn(),
	})
}

type traktPending struct {
	Epoch    uint64 `json:"epoch,omitempty"`
	Verifier string `json:"verifier"`
	At       int64  `json:"at"`
}

var (
	traktStatesMu    sync.Mutex
	traktStates      = map[string]traktPending{}
	traktStatesReady bool
)

// The pending authorizations outlive a restart (a deploy in the middle of a
// sign-in would otherwise lose the verifier the token exchange needs).
func traktStatesFile() string { return ppeelist.DataDir(flags.DataDir, "trakt-pending.json") }

func traktStatesLoadLocked() {
	if traktStatesReady {
		return
	}
	traktStatesReady = true
	if raw, err := os.ReadFile(traktStatesFile()); err == nil {
		_ = json.Unmarshal(raw, &traktStates)
	}
}

func traktStatesSaveLocked() error {
	return writeTraktJSON(traktStatesFile(), traktStates)
}

// POST /api/admin/tgvio/trakt/connect — the browser goes to the returned URL.
func PpeelistTraktConnect(c *gin.Context) {
	s := trakt()
	s.mu.Lock()
	id, epoch := s.cfg.ClientID, s.cfg.Epoch
	s.mu.Unlock()
	if id == "" {
		common.ErrorStrResp(c, "先填 Client ID", 400)
		return
	}
	verifier := randomURL(48)
	sum := sha256.Sum256([]byte(verifier))
	challenge := base64.RawURLEncoding.EncodeToString(sum[:])
	state := randomURL(16)
	traktStatesMu.Lock()
	traktStatesLoadLocked()
	now := time.Now().Unix()
	for k, v := range traktStates {
		if now-v.At > 15*60 {
			delete(traktStates, k)
		}
	}
	traktStates[state] = traktPending{Verifier: verifier, At: now, Epoch: epoch}
	if err := traktStatesSaveLocked(); err != nil {
		delete(traktStates, state)
		traktStatesMu.Unlock()
		common.ErrorStrResp(c, "Trakt 授权状态保存失败", 500)
		return
	}
	traktStatesMu.Unlock()
	q := url.Values{
		"response_type":         {"code"},
		"client_id":             {id},
		"redirect_uri":          {traktRedirect},
		"state":                 {state},
		"code_challenge":        {challenge},
		"code_challenge_method": {"S256"},
	}
	common.SuccessResp(c, gin.H{"url": "https://trakt.tv/oauth/authorize?" + q.Encode()})
}

// GET /api/tgvio/trakt/callback?code&state — Trakt sends the person back here.
func PpeelistTraktCallback(c *gin.Context) {
	code, state := c.Query("code"), c.Query("state")
	errMsg := ""
	if code == "" {
		errMsg = c.Query("error_description")
		if errMsg == "" {
			errMsg = "Trakt 没有返回授权码"
		}
	}
	var pend traktPending
	if errMsg == "" {
		traktStatesMu.Lock()
		traktStatesLoadLocked()
		p, ok := traktStates[state]
		if ok {
			delete(traktStates, state)
			if traktStatesSaveLocked() != nil {
				ok = false
			}
		}
		traktStatesMu.Unlock()
		if !ok || time.Now().Unix()-p.At > 15*60 {
			errMsg = "授权已过期，请回到设置页重新连接"
		}
		pend = p
	}
	if errMsg == "" {
		if err := finishTraktAuth(c.Request.Context(), pend, code); err != nil {
			errMsg = err.Error()
		} else {
			go func() {
				ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
				defer cancel()
				_, _ = runTraktAutoPull(ctx, true)
			}()
		}
	}
	title, body := "Trakt 已连接", "可以关闭这个页面，回到设置里查看。"
	if errMsg != "" {
		title, body = "Trakt 连接失败", errMsg
	}
	c.Header("Content-Type", "text/html; charset=utf-8")
	_, _ = c.Writer.WriteString("<!doctype html><meta charset=utf-8><title>" + title + "</title>" +
		"<body style=\"font-family:system-ui;padding:40px;max-width:40em;margin:auto\"><h2>" + title + "</h2><p>" +
		htmlEscape(body) + "</p><p><a href=\"/@manage/trakt\">返回设置</a></p></body>")
}

func finishTraktAuth(ctx context.Context, pend traktPending, code string) error {
	s := trakt()
	s.mu.Lock()
	id, epoch := s.cfg.ClientID, s.cfg.Epoch
	s.mu.Unlock()
	if epoch != pend.Epoch || id == "" {
		return fmt.Errorf("授权已过期，请重新连接")
	}
	tok, err := traktToken(ctx, map[string]string{"code": code, "client_id": id, "redirect_uri": traktRedirect, "grant_type": "authorization_code", "code_verifier": pend.Verifier})
	if err != nil {
		return fmt.Errorf("Trakt 授权失败，请重新连接")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cfg.Epoch != epoch || s.cfg.ClientID != id {
		return fmt.Errorf("授权已过期，请重新连接")
	}
	next := s.cfg.disconnected()
	next.AccessToken, next.RefreshToken, next.Scope = tok.AccessToken, tok.RefreshToken, tok.Scope
	next.At = time.Now().Unix()
	next.ExpiresAt = next.At + int64(tok.ExpiresIn)
	return s.commitLocked(next)
}

func htmlEscape(s string) string {
	r := strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", "\"", "&quot;")
	return r.Replace(s)
}

func randomURL(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return strconv.FormatInt(time.Now().UnixNano(), 36)
	}
	return base64.RawURLEncoding.EncodeToString(b)
}

type traktTokenOut struct {
	AccessToken  string `json:"access_token"`
	RefreshToken string `json:"refresh_token"`
	ExpiresIn    int    `json:"expires_in"`
	Scope        string `json:"scope"`
}

func traktToken(ctx context.Context, body map[string]string) (*traktTokenOut, error) {
	raw, _ := json.Marshal(body)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, traktAPI+"/oauth/token", strings.NewReader(string(raw)))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "OpenList-TGVIO/1.0")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("Trakt: %s", strings.TrimSpace(string(data)))
	}
	var out traktTokenOut
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, err
	}
	if out.AccessToken == "" {
		return nil, fmt.Errorf("Trakt 未返回访问令牌")
	}
	return &out, nil
}

// POST /api/admin/tgvio/trakt/disconnect
func PpeelistTraktDisconnect(c *gin.Context) {
	s := trakt()
	s.mu.Lock()
	err := s.commitLocked(s.cfg.disconnected())
	s.mu.Unlock()
	if err != nil {
		common.ErrorResp(c, err, 500)
		return
	}
	common.SuccessResp(c)
}

// traktTokenNow: the access token, refreshed when it is close to expiring.
func traktTokenNow(ctx context.Context) (string, error) {
	s := trakt()
	s.mu.Lock()
	id, at, exp, rt, epoch := s.cfg.ClientID, s.cfg.AccessToken, s.cfg.ExpiresAt, s.cfg.RefreshToken, s.cfg.Epoch
	s.mu.Unlock()
	if id == "" || at == "" {
		return "", fmt.Errorf("Trakt 未连接")
	}
	if exp > 0 && time.Now().Unix() > exp-3600 && rt != "" {
		tok, err := traktToken(ctx, map[string]string{
			"refresh_token": rt,
			"client_id":     id,
			"redirect_uri":  traktRedirect,
			"grant_type":    "refresh_token",
		})
		if err != nil {
			return "", err
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.cfg.Epoch != epoch || s.cfg.ClientID != id || s.cfg.RefreshToken != rt || s.cfg.AccessToken != at {
			return "", fmt.Errorf("Trakt 连接已变更")
		}
		next := s.cfg
		next.AccessToken, next.RefreshToken = tok.AccessToken, tok.RefreshToken
		next.ExpiresAt = time.Now().Unix() + int64(tok.ExpiresIn)
		if err := s.commitLocked(next); err != nil {
			return "", err
		}
		at = tok.AccessToken
	}
	return at + "\x00" + id, nil
}

// traktCall: POST a JSON body with the stored token (start/stop, sync…).
func traktCall(ctx context.Context, path string, body any) error {
	_, err := traktRequest(ctx, http.MethodPost, path, body, nil)
	return err
}

// traktRequest also exposes pagination headers and, when requested, the JSON acknowledgment.
func traktRequest(ctx context.Context, method, path string, body, out any) (http.Header, error) {
	tok, err := traktTokenNow(ctx)
	if err != nil {
		return nil, err
	}
	parts := strings.SplitN(tok, "\x00", 2)
	var payload io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		payload = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, traktAPI+path, payload)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("trakt-api-version", "2")
	req.Header.Set("trakt-api-key", parts[1])
	req.Header.Set("Authorization", "Bearer "+parts[0])
	req.Header.Set("User-Agent", "OpenList-TGVIO/1.0")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		data, _ := io.ReadAll(io.LimitReader(resp.Body, 8<<10))
		return nil, fmt.Errorf("Trakt %s: HTTP %d: %s", path, resp.StatusCode, strings.TrimSpace(string(data)))
	}
	if out != nil {
		err = json.NewDecoder(resp.Body).Decode(out)
	}
	return resp.Header, err
}

// isBonusOrSpecialMediaPath reports whether realPath refers to a bonus, extra,
// SP, OVA, OAD, or Season 0 item that must never map onto a regular TV season/episode.
func isBonusOrSpecialMediaPath(realPath string) bool {
	clean := stdpath.Clean(realPath)
	if clean == "" || clean == "/" || clean == "." {
		return false
	}
	base := stdpath.Base(clean)
	if ppeelist.HasAuxPath(clean) || ppeelist.IsSeriesBonus(base) || ppeelist.IsExplicitSpecialEpisode(base) {
		return true
	}
	dir := stdpath.Dir(clean)
	for i := 0; i < 6 && dir != "/" && dir != "."; i++ {
		seg := stdpath.Base(dir)
		if ppeelist.IsInternalName(seg) || ppeelist.SkipDir(seg) || ppeelist.IsSpecialsFolder(seg) {
			return true
		}
		parent := stdpath.Dir(dir)
		if parent == dir {
			break
		}
		dir = parent
	}
	return false
}

// traktIdentity resolves what a playing file is on Trakt (a film, or a series' episode)
// using the real storage path.
func traktIdentity(ctx context.Context, realPath string) (movie int, series, season, episode int) {
	_ = ctx
	clean := stdpath.Clean(realPath)
	if isBonusOrSpecialMediaPath(clean) {
		return 0, 0, 0, 0
	}
	fileName := stdpath.Base(clean)
	dir := stdpath.Dir(clean)
	resolvePoster := func(p *ppeelist.Poster) (int, int, int, int) {
		if p == nil || p.None || p.ID <= 0 {
			return 0, 0, 0, 0
		}
		if p.Kind == "movie" {
			return p.ID, 0, 0, 0
		}
		if p.Kind == "tv" {
			s, ep := ppeelist.ParseEpisode(fileName)
			if s == 0 {
				s = ppeelist.SeasonOf(stdpath.Base(dir))
			}
			if s == 0 {
				s = p.Season
			}
			if s == 0 && ep > 0 {
				s = 1
			}
			if s <= 0 || ep <= 0 {
				return 0, 0, 0, 0
			}
			return 0, p.ID, s, ep
		}
		return 0, 0, 0, 0
	}

	if p := posters().CachedPosterForPath(clean); p != nil {
		if m, sh, s, ep := resolvePoster(p); m > 0 || sh > 0 {
			return m, sh, s, ep
		}
	}

	// Fallback for unindexed files/folders: inspect file, parent dir, and grandparent dir.
	isFile := false
	isDir := true
	candidates := []struct {
		parent string
		name   string
		isDir  *bool
	}{
		{parent: dir, name: fileName, isDir: &isFile},
	}
	if dir != "/" && dir != "." {
		grand := stdpath.Dir(dir)
		candidates = append(candidates, struct {
			parent string
			name   string
			isDir  *bool
		}{parent: grand, name: stdpath.Base(dir), isDir: &isDir})
		if grand != "/" && grand != "." {
			candidates = append(candidates, struct {
				parent string
				name   string
				isDir  *bool
			}{parent: stdpath.Dir(grand), name: stdpath.Base(grand), isDir: &isDir})
		}
	}
	for _, cand := range candidates {
		found, _ := posters().LookupWithOptions(cand.parent, []ppeelist.PosterEntryInput{{Name: cand.name, IsDir: cand.isDir}}, ppeelist.LookupOptions{FullListing: false})
		if m, sh, s, ep := resolvePoster(found[cand.name]); m > 0 || sh > 0 {
			return m, sh, s, ep
		}
	}
	return 0, 0, 0, 0
}

type traktSession struct {
	startedAt   int64
	lastPauseAt int64
	lastPct     float64
}

var (
	traktWatchMu sync.Mutex
	traktStarted = map[string]traktSession{} // realPath -> active scrobble session
)

// traktCanScrobblePause returns true only when playback progress meets Trakt's
// >= 1.0% threshold for /scrobble/pause (otherwise Trakt returns HTTP 422 progress_too_low).
func traktCanScrobblePause(pct float64) bool {
	return !math.IsNaN(pct) && pct >= 0.01
}

// scrobbleProgress reports playback to Trakt: start once, throttled pause while
// watching mid-stream, stop when finished, and stateless history push when a
// completion arrives without an in-memory started session.
func scrobbleProgress(ctx context.Context, realPath string, entry ppeelist.WatchEntry) {
	s := trakt()
	s.mu.Lock()
	connected := s.cfg.AccessToken != ""
	s.mu.Unlock()
	if !connected || entry.Duration <= 0 {
		return
	}
	pct := math.Min(1, math.Max(0, entry.Time/entry.Duration))
	if entry.Done && pct < 1 {
		pct = 1.0
	}
	done := entry.Done || pct >= 0.8
	movie, series, season, episode := traktIdentity(ctx, realPath)
	if movie == 0 && (series == 0 || season == 0 || episode == 0) {
		return
	}
	body := map[string]any{"progress": pct * 100} // Trakt takes a percentage
	if movie > 0 {
		body["movie"] = map[string]any{"ids": map[string]int{"tmdb": movie}}
	} else {
		// The episode is named by its show and its season/number: the show's
		// TMDB id is no episode id (it matched another series' episode).
		body["show"] = map[string]any{"ids": map[string]int{"tmdb": series}}
		body["episode"] = map[string]any{"season": season, "number": episode}
	}
	now := time.Now().Unix()
	traktWatchMu.Lock()
	sess, started := traktStarted[realPath]
	traktWatchMu.Unlock()

	if !done && entry.Time < 15 {
		if started {
			traktWatchMu.Lock()
			delete(traktStarted, realPath)
			traktWatchMu.Unlock()
			// Trakt /scrobble/pause rejects progress < 1.0% with HTTP 422 progress_too_low.
			if traktCanScrobblePause(pct) {
				if err := traktCall(ctx, "/scrobble/pause", body); err != nil {
					log.Warnf("[ppeelist] trakt pause reset %s: %v", realPath, err)
				}
			}
		}
		return
	}

	switch {
	case !started && !done:
		if err := traktCall(ctx, "/scrobble/start", body); err == nil {
			log.Infof("[ppeelist] trakt watching %s (%.0f%%)", realPath, pct*100)
			traktWatchMu.Lock()
			traktStarted[realPath] = traktSession{startedAt: now, lastPauseAt: now, lastPct: pct}
			traktWatchMu.Unlock()
		} else {
			log.Warnf("[ppeelist] trakt start %s: %v", realPath, err)
		}
	case started && !done:
		if !traktCanScrobblePause(pct) {
			return
		}
		if now-sess.lastPauseAt >= 45 || math.Abs(pct-sess.lastPct) >= 0.03 {
			if err := traktCall(ctx, "/scrobble/pause", body); err == nil {
				traktWatchMu.Lock()
				if cur, ok := traktStarted[realPath]; ok {
					cur.lastPauseAt = now
					cur.lastPct = pct
					traktStarted[realPath] = cur
				}
				traktWatchMu.Unlock()
			} else {
				log.Warnf("[ppeelist] trakt pause %s: %v", realPath, err)
			}
		}
	case done && started:
		body["progress"] = math.Max(80, pct*100)
		if err := traktCall(ctx, "/scrobble/stop", body); err == nil {
			log.Infof("[ppeelist] trakt watched %s", realPath)
			traktWatchMu.Lock()
			delete(traktStarted, realPath)
			traktWatchMu.Unlock()
		} else {
			log.Warnf("[ppeelist] trakt stop %s: %v", realPath, err)
		}
	case done && !started:
		at := entry.At
		if at <= 0 {
			at = time.Now().UnixMilli()
		}
		key := traktWatchKey{movie: movie, show: series, season: season, episode: episode}
		if out, err := pushTraktHistory(ctx, map[traktWatchKey]int64{key: at}); err != nil {
			log.Warnf("[ppeelist] trakt history %s: %v", realPath, err)
		} else if out.Movies > 0 || out.Episodes > 0 {
			log.Infof("[ppeelist] trakt marked watched %s", realPath)
		}
	}
}

// traktOnProgress: called after progress is merged, for what was just sent.
func traktOnProgress(ctx context.Context, items map[string]ppeelist.WatchEntry) {
	now := time.Now().UnixMilli()
	for path, entry := range items {
		if now-entry.At > 5*60*1000 {
			continue // old entries re-sent by a new device
		}
		scrobbleProgress(ctx, path, entry)
	}
}

// autoRefreshTraktToken keeps the token fresh in the background.
var (
	lastTraktRefresh   time.Time
	lastTraktAutoSync  time.Time
	lastExternalPlayAt time.Time
	traktExternalMu    sync.Mutex
	traktSyncRunning   sync.Mutex
)

func noteExternalPlayForTrakt() {
	traktExternalMu.Lock()
	lastExternalPlayAt = time.Now()
	traktExternalMu.Unlock()
}

func traktAutoSyncInterval() time.Duration {
	traktExternalMu.Lock()
	last := lastExternalPlayAt
	traktExternalMu.Unlock()
	if !last.IsZero() && time.Since(last) < 30*time.Minute {
		return 2 * time.Minute
	}
	return 10 * time.Minute
}

func autoRefreshTraktToken() {
	if time.Since(lastTraktRefresh) < time.Hour {
		return
	}
	lastTraktRefresh = time.Now()
	s := trakt()
	s.mu.Lock()
	rt := s.cfg.RefreshToken
	s.mu.Unlock()
	if rt == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if _, err := traktTokenNow(ctx); err != nil {
		log.Warnf("tgvio trakt: %v", err)
	}
}

type traktLastActivities struct {
	Movies struct {
		WatchedAt string `json:"watched_at"`
		PausedAt  string `json:"paused_at"`
	} `json:"movies"`
	Episodes struct {
		WatchedAt string `json:"watched_at"`
		PausedAt  string `json:"paused_at"`
	} `json:"episodes"`
}

func (a traktLastActivities) watermark() string {
	return a.Movies.WatchedAt + "|" + a.Movies.PausedAt + "|" + a.Episodes.WatchedAt + "|" + a.Episodes.PausedAt
}

// autoSyncTrakt runs a bidirectional sync every 10 minutes (2 minutes right
// after external player activity): push local watched history first, then pull
// watched + in-progress updates whenever Trakt changes.
func autoSyncTrakt() {
	if time.Since(lastTraktAutoSync) < traktAutoSyncInterval() {
		return
	}
	s := trakt()
	s.mu.Lock()
	ready := s.cfg.AccessToken != "" && s.cfg.autoSyncOn()
	s.mu.Unlock()
	if !ready {
		return
	}
	lastTraktAutoSync = time.Now()
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	if pushed, err := traktPush(ctx); err != nil {
		log.Warnf("[ppeelist] trakt auto push: %v", err)
	} else if pushed.Movies > 0 || pushed.Episodes > 0 {
		log.Infof("[ppeelist] trakt auto push: movies=%d episodes=%d", pushed.Movies, pushed.Episodes)
	}
	if out, err := runTraktAutoPull(ctx, false); err != nil {
		log.Warnf("[ppeelist] trakt auto sync: %v", err)
	} else if out.Marked > 0 || out.InProgress > 0 {
		log.Infof("[ppeelist] trakt auto sync: marked=%d in_progress=%d", out.Marked, out.InProgress)
	}
}

func runTraktAutoPull(ctx context.Context, force bool) (traktSyncOut, error) {
	if !traktSyncRunning.TryLock() {
		if force {
			return traktSyncOut{}, fmt.Errorf("已有 Trakt 同步正在进行，请稍后重试")
		}
		return traktSyncOut{}, nil
	}
	defer traktSyncRunning.Unlock()

	var act traktLastActivities
	if err := traktGet(ctx, "/sync/last_activities", &act); err != nil {
		return traktSyncOut{}, err
	}
	wm := act.watermark()
	s := trakt()
	s.mu.Lock()
	prev, epoch := s.cfg.LastActivity, s.cfg.Epoch
	s.mu.Unlock()
	if !force && wm != "" && wm == prev {
		return traktSyncOut{}, nil
	}
	out, err := traktPull(ctx)
	if err != nil {
		return out, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cfg.Epoch != epoch {
		return out, fmt.Errorf("Trakt 连接已变更")
	}
	next := s.cfg
	next.LastActivity = wm
	next.LastSyncAt = time.Now().Unix()
	next.LastSyncDetail = formatTraktPullSummary(out)
	return out, s.commitLocked(next)
}

func formatTraktPullSummary(out traktSyncOut) string {
	if out.TotalMovies > 0 || out.TotalEpisodes > 0 || out.TotalInProgress > 0 {
		base := fmt.Sprintf("本库已对齐：电影 %d 部、剧集 %d 集、进行中 %d 个", out.TotalMovies, out.TotalEpisodes, out.TotalInProgress)
		if delta := out.Marked + out.InProgress; delta > 0 {
			return fmt.Sprintf("%s（本次新增 %d 个）", base, delta)
		}
		return base
	}
	return "已同步 0 个已看、0 个进行中（本库暂无匹配记录）"
}

// ---------------------------------------------------------------- sync

type traktSyncOut struct {
	Movies          int `json:"movies,omitempty"`
	Shows           int `json:"shows,omitempty"`
	Episodes        int `json:"episodes,omitempty"`
	Marked          int `json:"marked,omitempty"`
	InProgress      int `json:"in_progress,omitempty"`
	TotalMovies     int `json:"total_movies,omitempty"`
	TotalShows      int `json:"total_shows,omitempty"`
	TotalEpisodes   int `json:"total_episodes,omitempty"`
	TotalInProgress int `json:"total_in_progress,omitempty"`
}

// POST /api/admin/ppeelist/trakt/sync {direction: push|pull|both}
func PpeelistTraktSync(c *gin.Context) {
	var req struct {
		Direction string `json:"direction"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorStrResp(c, "direction is push, pull or both", 400)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 180*time.Second)
	defer cancel()
	var out traktSyncOut
	var err error
	s := trakt()
	s.mu.Lock()
	epoch := s.cfg.Epoch
	s.mu.Unlock()
	switch req.Direction {
	case "push":
		out, err = traktPush(ctx)
	case "pull":
		out, err = runTraktAutoPull(ctx, true)
	case "both":
		var pushOut, pullOut traktSyncOut
		pushOut, err = traktPush(ctx)
		if err != nil {
			err = fmt.Errorf("推送失败，尚未拉取：%w", err)
		} else {
			pullOut, err = runTraktAutoPull(ctx, true)
			if err != nil {
				err = fmt.Errorf("已推送电影 %d 部、剧集 %d 集，拉取失败，请单独重试拉取：%w", pushOut.Movies, pushOut.Episodes, err)
			}
			out = pullOut
			out.Movies = pushOut.Movies
			out.Shows = pushOut.Shows
			out.Episodes = pushOut.Episodes
		}
	default:
		common.ErrorStrResp(c, "direction is push, pull or both", 400)
		return
	}
	if err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	if req.Direction == "push" || req.Direction == "both" {
		s.mu.Lock()
		if s.cfg.Epoch != epoch {
			s.mu.Unlock()
			common.ErrorStrResp(c, "Trakt 连接已变更", 409)
			return
		}
		next := s.cfg
		next.LastSyncAt = time.Now().Unix()
		next.LastSyncDetail = fmt.Sprintf("已推送电影 %d 部、剧集 %d 集", out.Movies, out.Episodes)
		if req.Direction == "both" {
			next.LastSyncDetail += "；" + formatTraktPullSummary(out)
		}
		err = s.commitLocked(next)
		s.mu.Unlock()
		if err != nil {
			common.ErrorResp(c, err, 500)
			return
		}
	}
	common.SuccessResp(c, out)
}

// traktPush: what is watched here goes into the Trakt history.
func traktPush(ctx context.Context) (traktSyncOut, error) {
	out := traktSyncOut{}
	admin, err := op.GetAdmin()
	if err != nil {
		return out, err
	}
	marks := make(map[traktWatchKey]int64)
	for shown, e := range watching().All(admin.ID) {
		if !(e.Done || e.Duration > 0 && e.Time/e.Duration >= 0.8) {
			continue
		}
		real, err := admin.JoinPath(shown)
		if err != nil || isPrivateOrLockedRealPath(real) {
			continue
		}
		movie, series, season, ep := traktIdentity(ctx, real)
		if movie <= 0 && (series <= 0 || season <= 0 || ep <= 0) {
			continue
		}
		k := traktWatchKey{movie: movie, show: series, season: season, episode: ep}
		if prev, ok := marks[k]; !ok || e.At > prev {
			marks[k] = e.At
		}
	}
	return pushTraktHistory(ctx, marks)
}

type traktWatchKey struct {
	movie, show, season, episode int
}

// The local store tracks watched *state*, not a play log. Trakt adds a new
// history event on every POST, even for the same timestamp. Read all the pages
// first and only submit missing marks. Never post an entire show or season.
func pushTraktHistory(ctx context.Context, marks map[traktWatchKey]int64) (traktSyncOut, error) {
	var out traktSyncOut
	if len(marks) == 0 {
		return out, nil
	}
	if !traktSyncRunning.TryLock() {
		return out, fmt.Errorf("已有 Trakt 同步正在进行，请稍后重试")
	}
	defer traktSyncRunning.Unlock()
	needMovies, needShows := false, false
	for k := range marks {
		if k.movie > 0 {
			needMovies = true
		} else {
			needShows = true
		}
	}
	if needMovies {
		movies, err := traktWatchedPages[traktWatchedMovie](ctx, "movies")
		if err != nil {
			return out, err
		}
		for _, m := range movies {
			delete(marks, traktWatchKey{movie: m.Movie.IDs.TMDb})
		}
	}
	if needShows {
		shows, err := traktWatchedShows(ctx)
		if err != nil {
			return out, err
		}
		for _, s := range shows {
			for _, season := range s.Seasons {
				for _, ep := range season.Episodes {
					delete(marks, traktWatchKey{show: s.Show.IDs.TMDb, season: season.Number, episode: ep.Number})
				}
			}
		}
	}
	if len(marks) == 0 {
		return out, nil
	}

	var movies []any
	shows := make(map[int]map[int][]any)
	for k, at := range marks {
		watchedAt := "unknown"
		if at > 0 {
			watchedAt = time.UnixMilli(at).UTC().Format(time.RFC3339Nano)
		}
		if k.movie > 0 {
			movies = append(movies, map[string]any{"ids": map[string]int{"tmdb": k.movie}, "watched_at": watchedAt})
		} else {
			if shows[k.show] == nil {
				shows[k.show] = make(map[int][]any)
			}
			shows[k.show][k.season] = append(shows[k.show][k.season], map[string]any{"number": k.episode, "watched_at": watchedAt})
		}
	}
	payload := map[string]any{}
	if len(movies) > 0 {
		payload["movies"] = movies
	}
	var showList []any
	for id, ss := range shows {
		var seasons []any
		for n, eps := range ss {
			seasons = append(seasons, map[string]any{"number": n, "episodes": eps})
		}
		showList = append(showList, map[string]any{"ids": map[string]int{"tmdb": id}, "seasons": seasons})
	}
	if len(showList) > 0 {
		payload["shows"] = showList
	}
	var ack struct {
		Added *struct{ Movies, Episodes int }
	}
	if _, err := traktRequest(ctx, http.MethodPost, "/sync/history", payload, &ack); err != nil {
		return out, err
	}
	if ack.Added == nil || ack.Added.Movies != len(movies) || ack.Added.Episodes != len(marks)-len(movies) {
		return out, fmt.Errorf("Trakt 未确认全部观看记录；部分记录可能已写入，下次推送前会重新核对")
	}
	out.Movies, out.Episodes, out.Shows = ack.Added.Movies, ack.Added.Episodes, len(showList)
	return out, nil
}

func traktWatchedShows(ctx context.Context) ([]traktWatchedShow, error) {
	shows, err := traktWatchedPages[traktWatchedShow](ctx, "shows")
	if err != nil {
		return nil, err
	}
	for _, show := range shows {
		if show.Seasons == nil {
			return nil, fmt.Errorf("Trakt 未返回分季观看进度")
		}
		for _, season := range show.Seasons {
			if season.Episodes == nil {
				return nil, fmt.Errorf("Trakt 未返回分集观看进度")
			}
		}
	}
	return shows, nil
}

// Trakt caps watched pages (including a lower limit for season progress).
// Never infer that a short page is the end, or POST against a partial view.
func traktWatchedPages[T any](ctx context.Context, kind string) ([]T, error) {
	var all []T
	expectedPages := -1
	for page := 1; ; page++ {
		path := fmt.Sprintf("/sync/watched/%s?page=%d&limit=100", kind, page)
		if kind == "shows" {
			path += "&extended=progress"
		}
		var part []T
		h, err := traktRequest(ctx, http.MethodGet, path, nil, &part)
		if err != nil {
			return nil, err
		}
		n, errN := strconv.Atoi(h.Get("X-Pagination-Page"))
		count, errCount := strconv.Atoi(h.Get("X-Pagination-Page-Count"))
		if expectedPages == -1 {
			expectedPages = count
		}
		if part == nil || n != page || count != expectedPages || errN != nil || errCount != nil || count < 0 ||
			(count == 0 && (page != 1 || len(part) != 0)) ||
			(count > 0 && (page > count || (page < count && len(part) == 0))) {
			return nil, fmt.Errorf("Trakt %s: 观看记录分页不完整", kind)
		}
		all = append(all, part...)
		if page >= count {
			return all, nil
		}
	}
}

type traktWatchedMovie struct {
	LastWatchedAt string `json:"last_watched_at"`
	Movie         struct {
		IDs struct {
			TMDb int `json:"tmdb"`
		} `json:"ids"`
	} `json:"movie"`
}

type traktWatchedShow struct {
	LastWatchedAt string `json:"last_watched_at"`
	Show          struct {
		IDs struct {
			TMDb int `json:"tmdb"`
		} `json:"ids"`
	} `json:"show"`
	Seasons []struct {
		Number   int `json:"number"`
		Episodes []struct {
			Number        int    `json:"number"`
			LastWatchedAt string `json:"last_watched_at"`
		} `json:"episodes"`
	} `json:"seasons"`
}

type traktPlaybackItem struct {
	Progress float64 `json:"progress"`
	PausedAt string  `json:"paused_at"`
	Type     string  `json:"type"`
	Movie    *struct {
		Runtime int `json:"runtime"`
		IDs     struct {
			TMDb int `json:"tmdb"`
		} `json:"ids"`
	} `json:"movie"`
	Show *struct {
		IDs struct {
			TMDb int `json:"tmdb"`
		} `json:"ids"`
	} `json:"show"`
	Episode *struct {
		Season  int `json:"season"`
		Number  int `json:"number"`
		Runtime int `json:"runtime"`
	} `json:"episode"`
}

type traktPlayState struct {
	Pct     float64
	At      int64
	Runtime int // minutes, optional
}

func parseTraktTime(raw string, fallback int64) int64 {
	if raw == "" {
		return fallback
	}
	if t, err := time.Parse(time.RFC3339Nano, raw); err == nil {
		return t.UnixMilli()
	}
	if t, err := time.Parse(time.RFC3339, raw); err == nil {
		return t.UnixMilli()
	}
	return fallback
}

// traktPull: what Trakt has watched or paused (e.g. from VidHub / SenPlayer / Infuse)
// is merged into local watch history with cached directory listings.
func traktPull(ctx context.Context) (traktSyncOut, error) {
	out := traktSyncOut{}
	movies, err := traktWatchedPages[traktWatchedMovie](ctx, "movies")
	if err != nil {
		return out, err
	}
	shows, err := traktWatchedShows(ctx)
	if err != nil {
		return out, err
	}
	var playback []traktPlaybackItem
	if err := traktGet(ctx, "/sync/playback", &playback); err != nil {
		return out, err
	}
	if playback == nil {
		return out, fmt.Errorf("Trakt 未返回播放进度")
	}

	now := time.Now().UnixMilli()
	wantMovies := map[int]int64{} // tmdb -> watchedAtMs
	for _, m := range movies {
		if m.Movie.IDs.TMDb > 0 {
			wantMovies[m.Movie.IDs.TMDb] = parseTraktTime(m.LastWatchedAt, now)
		}
	}
	wantShows := map[int]map[int]map[int]int64{} // showTmdb -> season -> ep -> watchedAtMs
	for _, s := range shows {
		id := s.Show.IDs.TMDb
		if id == 0 {
			continue
		}
		showAt := parseTraktTime(s.LastWatchedAt, now)
		wantShows[id] = map[int]map[int]int64{}
		for _, season := range s.Seasons {
			wantShows[id][season.Number] = map[int]int64{}
			for _, ep := range season.Episodes {
				wantShows[id][season.Number][ep.Number] = parseTraktTime(ep.LastWatchedAt, showAt)
			}
		}
	}
	playMovies := map[int]traktPlayState{}
	playShows := map[int]map[int]map[int]traktPlayState{}
	for _, pb := range playback {
		if pb.Progress <= 0 || pb.Progress >= 100 {
			continue
		}
		at := parseTraktTime(pb.PausedAt, now)
		switch pb.Type {
		case "movie":
			if pb.Movie != nil && pb.Movie.IDs.TMDb > 0 {
				id := pb.Movie.IDs.TMDb
				if prev, ok := playMovies[id]; !ok || at > prev.At {
					playMovies[id] = traktPlayState{Pct: pb.Progress, At: at, Runtime: pb.Movie.Runtime}
				}
			}
		case "episode":
			if pb.Show != nil && pb.Episode != nil && pb.Show.IDs.TMDb > 0 && pb.Episode.Number > 0 {
				id, sNum, eNum := pb.Show.IDs.TMDb, pb.Episode.Season, pb.Episode.Number
				if playShows[id] == nil {
					playShows[id] = map[int]map[int]traktPlayState{}
				}
				if playShows[id][sNum] == nil {
					playShows[id][sNum] = map[int]traktPlayState{}
				}
				if prev, ok := playShows[id][sNum][eNum]; !ok || at > prev.At {
					playShows[id][sNum][eNum] = traktPlayState{Pct: pb.Progress, At: at, Runtime: pb.Episode.Runtime}
				}
			}
		}
	}

	if len(wantMovies) == 0 && len(wantShows) == 0 && len(playMovies) == 0 && len(playShows) == 0 {
		return out, nil
	}

	admin, err := op.GetAdmin()
	if err != nil {
		return out, err
	}
	existing := watching().All(admin.ID)
	mark := map[string]ppeelist.WatchEntry{}
	dirCache := map[string][]model.Obj{}
	listCached := func(dir string) []model.Obj {
		if objs, ok := dirCache[dir]; ok {
			return objs
		}
		objs, err := fs.List(ctx, dir, &fs.ListArgs{NoLog: true})
		if err != nil {
			dirCache[dir] = nil
			return nil
		}
		dirCache[dir] = objs
		return objs
	}

	buildEntry := func(filePath string, done bool, at int64, st *traktPlayState, isMovie bool) ppeelist.WatchEntry {
		if done || (st != nil && st.Pct >= 80) {
			if cur, ok := existing[filePath]; ok && cur.Duration >= 60 {
				return ppeelist.WatchEntry{Time: cur.Duration, Duration: cur.Duration, At: at, Done: true}
			}
			return ppeelist.WatchEntry{Time: 1, Duration: 1, At: at, Done: true}
		}
		dur := float64(2400)
		if isMovie {
			dur = 3600
		}
		if st != nil && st.Runtime > 0 {
			dur = float64(st.Runtime * 60)
		}
		if cur, ok := existing[filePath]; ok && cur.Duration >= 60 {
			dur = cur.Duration
		}
		t := dur * (st.Pct / 100.0)
		if t < 15 && st.Pct > 0 {
			t = 15
		}
		return ppeelist.WatchEntry{Time: t, Duration: dur, At: at, Done: false}
	}

	putMark := func(shownPath string, entry ppeelist.WatchEntry) {
		if cur, ok := existing[shownPath]; ok {
			if cur.Done && !entry.Done {
				return
			}
			if !cur.Done && entry.Done {
				if entry.At <= cur.At {
					entry.At = cur.At + 1
				}
			} else if cur.At >= entry.At {
				return
			}
		}
		if prev, ok := mark[shownPath]; ok {
			if prev.Done && !entry.Done {
				return
			}
			if prev.Done == entry.Done && prev.At >= entry.At {
				return
			}
		}
		mark[shownPath] = entry
	}

	isSkippedOrSpecialTraktDir := func(name string) bool {
		return ppeelist.IsInternalName(name) || ppeelist.SkipDir(name) || ppeelist.IsSpecialsFolder(name)
	}

	var purgeBogus []string
	for shownPath, cur := range existing {
		real, err := admin.JoinPath(shownPath)
		if err != nil || isPrivateOrLockedRealPath(real) || !isBonusOrSpecialMediaPath(real) {
			continue
		}
		if cur.Via == "" && !cur.Approx && cur.At%1000 == 0 && (cur.Duration == 2400 || (cur.Time == 1 && cur.Duration == 1)) {
			purgeBogus = append(purgeBogus, shownPath)
		}
	}
	if len(purgeBogus) > 0 {
		watching().DeletePathsForProfile(admin.ID, "", purgeBogus)
		notifyProgress(progressScope{admin.ID, ""})
	}

	totalMovieSet := map[int]bool{}
	totalShowSet := map[int]bool{}
	totalEpisodeSet := map[string]bool{}
	totalInProgressSet := map[string]bool{}

	// scanShowDir checks video files in dir (up to 2 levels of season subfolders) against watched + playback maps.
	scanShowDir := func(showID int, dir string, folderSeason int, watched map[int]map[int]int64, playing map[int]map[int]traktPlayState) {
		var walk func(d string, hintSeason int, depth int)
		walk = func(d string, hintSeason int, depth int) {
			for _, o := range listCached(d) {
				name := o.GetName()
				if o.IsDir() {
					if depth < 2 && !isSkippedOrSpecialTraktDir(name) {
						subSeason := hintSeason
						if s := ppeelist.SeasonOf(name); s > 0 {
							subSeason = s
						} else if s, _ := ppeelist.ParseEpisode(name + " E01"); s > 0 {
							subSeason = s
						}
						walk(stdpath.Join(d, name), subSeason, depth+1)
					}
					continue
				}
				if !ppeelist.IsMediaFile(name) || ppeelist.IsSeriesBonus(name) || ppeelist.IsExplicitSpecialEpisode(name) {
					continue
				}
				s, e := ppeelist.ParseEpisode(name)
				if s == 0 {
					s = hintSeason
				}
				if s <= 0 || e <= 0 {
					continue
				}
				realFilePath := stdpath.Join(d, name)
				if isPrivateOrLockedRealPath(realFilePath) {
					continue
				}
				shownPath, ok := admin.ShowPath(realFilePath)
				if !ok || shownPath == "" {
					continue
				}
				if watched != nil && watched[s] != nil {
					if wat, ok := watched[s][e]; ok {
						putMark(shownPath, buildEntry(shownPath, true, wat, nil, false))
						totalShowSet[showID] = true
						totalEpisodeSet[fmt.Sprintf("%d/%d/%d", showID, s, e)] = true
					}
				}
				if playing != nil && playing[s] != nil {
					if st, ok := playing[s][e]; ok {
						putMark(shownPath, buildEntry(shownPath, false, st.At, &st, false))
						totalShowSet[showID] = true
						if st.Pct >= 80 {
							totalEpisodeSet[fmt.Sprintf("%d/%d/%d", showID, s, e)] = true
						} else {
							totalInProgressSet[shownPath] = true
						}
					}
				}
			}
		}
		walk(dir, folderSeason, 0)
	}

	movieSet := map[int]bool{}
	for _, entry := range posters().Library() {
		real := stdpath.Join(entry.Dir, entry.Name)
		if isPrivateOrLockedRealPath(real) {
			continue
		}
		switch entry.Kind {
		case "movie":
			wat, isWatched := wantMovies[entry.ID]
			pb, isPlaying := playMovies[entry.ID]
			if !isWatched && !isPlaying {
				continue
			}
			applyMovie := func(realFilePath string) {
				if isPrivateOrLockedRealPath(realFilePath) {
					return
				}
				shownPath, ok := admin.ShowPath(realFilePath)
				if !ok || shownPath == "" {
					return
				}
				if isWatched {
					putMark(shownPath, buildEntry(shownPath, true, wat, nil, true))
					totalMovieSet[entry.ID] = true
				}
				if isPlaying {
					putMark(shownPath, buildEntry(shownPath, false, pb.At, &pb, true))
					if pb.Pct >= 80 {
						totalMovieSet[entry.ID] = true
					} else {
						totalInProgressSet[shownPath] = true
					}
				}
				movieSet[entry.ID] = true
			}
			if ppeelist.IsMediaFile(entry.Name) {
				applyMovie(real)
			} else {
				for _, o := range listCached(real) {
					if !o.IsDir() && ppeelist.IsMediaFile(o.GetName()) {
						applyMovie(stdpath.Join(real, o.GetName()))
					}
				}
			}
		case "tv":
			w := wantShows[entry.ID]
			p := playShows[entry.ID]
			if w == nil && p == nil {
				continue
			}
			scanShowDir(entry.ID, real, entry.Season, w, p)
		}
	}

	out.Movies = len(movieSet)
	out.TotalMovies = len(totalMovieSet)
	out.TotalShows = len(totalShowSet)
	out.TotalEpisodes = len(totalEpisodeSet)
	out.TotalInProgress = len(totalInProgressSet)
	for _, e := range mark {
		if e.Done {
			out.Marked++
		} else {
			out.InProgress++
		}
	}
	if len(mark) > 0 {
		if _, accepted := watching().MergeForProfileAccepted(admin.ID, "", mark); len(accepted) > 0 {
			notifyProgress(progressScope{admin.ID, ""})
		}
	}
	return out, nil
}

// traktGet: GET with the stored token.
func traktGet(ctx context.Context, path string, out any) error {
	_, err := traktRequest(ctx, http.MethodGet, path, nil, out)
	return err
}
