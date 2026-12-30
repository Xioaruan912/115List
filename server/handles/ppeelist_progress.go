package handles

import (
	"context"
	"fmt"
	"hash/fnv"
	"net/http"
	stdpath "path"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/db"
	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
)

// TGVIO: watch progress kept per user on the server (internal/tgvio/progress.go),
// so "继续观看" and the progress bars follow a person between devices.
// Entries inside private long-video, shorts, or password-locked folders are
// strictly filtered out and purged so they never appear in normal 影视库 or Trakt.

func watching() *ppeelist.WatchStore { return ppeelist.Watching(flags.DataDir) }

func pathHash64(shownPath string) string {
	clean := stdpath.Clean("/" + strings.TrimSpace(shownPath))
	h := fnv.New64a()
	_, _ = h.Write([]byte(clean))
	return fmt.Sprintf("%016x", h.Sum64())
}

// isPrivateOrLockedRealPath reports whether realPath resides in a configured
// private long/short directory or inside a non-root password-locked folder.
func isPrivateOrLockedRealPath(realPath string) bool {
	clean := stdpath.Clean(realPath)
	if clean == "/" || clean == "." {
		return false
	}
	if adultStore().CoversConfigured(clean) || shortsStore().Covers(clean) {
		return true
	}
	if db.GetDb() != nil {
		if meta, err := op.GetNearestMeta(clean); err == nil && meta != nil && meta.Password != "" {
			mp := stdpath.Clean(meta.Path)
			if mp != "/" && mp != "." && (clean == mp || strings.HasPrefix(clean, mp+"/")) {
				return true
			}
		}
	}
	return false
}

// privateShownHashesForUser returns deterministic FNV-1a 64-bit hashes of every
// private/locked root folder as seen by user, leaking zero plaintext paths.
func privateShownHashesForUser(user *model.User) []string {
	if user == nil {
		return []string{}
	}
	realRoots := make([]string, 0, 8)
	realRoots = append(realRoots, adultStore().Config().Paths...)
	realRoots = append(realRoots, shortsStore().Config().Paths...)
	if db.GetDb() != nil {
		if metas, err := db.GetAllMetas(); err == nil {
			for _, m := range metas {
				if m.Password != "" {
					mp := stdpath.Clean(m.Path)
					if mp != "/" && mp != "." {
						realRoots = append(realRoots, mp)
					}
				}
			}
		}
	}
	seen := map[string]bool{}
	out := make([]string, 0, len(realRoots))
	for _, root := range realRoots {
		shown, ok := user.ShowPath(root)
		if !ok || shown == "" || shown == "/" {
			continue
		}
		h := pathHash64(shown)
		if !seen[h] {
			seen[h] = true
			out = append(out, h)
		}
	}
	sort.Strings(out)
	return out
}

func scrubUserProgress(user *model.User, profileID string, items map[string]ppeelist.WatchEntry) (clean map[string]ppeelist.WatchEntry, purged []string) {
	clean = make(map[string]ppeelist.WatchEntry, len(items))
	for shownPath, entry := range items {
		real, err := user.JoinPath(shownPath)
		if err != nil || isPrivateOrLockedRealPath(real) {
			purged = append(purged, shownPath)
			continue
		}
		clean[shownPath] = entry
	}
	if len(purged) > 0 {
		watching().DeletePathsForProfile(user.ID, profileID, purged)
	}
	return clean, purged
}

// PpeelistProgress: GET /api/tgvio/progress returns the user's non-private entries
// plus hashed prefixes so clients can purge any cached private progress locally.
func PpeelistProgress(c *gin.Context) {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	profID := activeProfileID(c)
	clean, _ := scrubUserProgress(user, profID, watching().AllForProfile(user.ID, profID))
	common.SuccessResp(c, gin.H{
		"items":          clean,
		"exclude_hashes": privateShownHashesForUser(realUserFrom(c)),
	})
}

type progressReq struct {
	Items map[string]ppeelist.WatchEntry `json:"items"`
}

// PpeelistProgressMerge: POST /api/tgvio/progress {items} merges non-private entries
// (newer wins), drops and purges private/locked paths, and returns clean entries.
func PpeelistProgressMerge(c *gin.Context) {
	var req progressReq
	if err := c.ShouldBindJSON(&req); err != nil || len(req.Items) > 500 {
		common.ErrorStrResp(c, "give up to 500 entries", 400)
		return
	}
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	profID := activeProfileID(c)
	publicReq := make(map[string]ppeelist.WatchEntry, len(req.Items))
	var purgeIncoming []string
	for shownPath, entry := range req.Items {
		real, err := user.JoinPath(shownPath)
		if err != nil || isPrivateOrLockedRealPath(real) {
			purgeIncoming = append(purgeIncoming, shownPath)
			// Best-effort sync to isolated adult progress store if inside active adult root (primary profile only).
			if profID == "" && err == nil && adultStore().Covers(real) && entry.Time > 0 && entry.Duration > 0 {
				_, _ = adultStore().SetProgress(real, entry.Time, entry.Duration)
			}
			continue
		}
		publicReq[shownPath] = entry
	}
	if len(purgeIncoming) > 0 {
		watching().DeletePathsForProfile(user.ID, profID, purgeIncoming)
	}
	merged, accepted := watching().MergeForProfileAccepted(user.ID, profID, publicReq)
	cleanMerged, _ := scrubUserProgress(user, profID, merged)
	if len(accepted) > 0 {
		notifyProgress(progressScope{user.ID, profID})
	}
	if profID == "" && len(accepted) > 0 && user.IsAdmin() {
		// Keep automatic and manual Trakt sync scoped to the same local owner.
		// Family profiles, other accounts and retry batches remain local.
		if owner, err := op.GetAdmin(); err == nil && owner != nil && owner.ID == user.ID {
			realAccepted := make(map[string]ppeelist.WatchEntry, len(accepted))
			for shownPath, entry := range accepted {
				real, err := user.JoinPath(shownPath)
				if err != nil || isPrivateOrLockedRealPath(real) {
					continue
				}
				realAccepted[real] = entry
			}
			if len(realAccepted) > 0 {
				go traktOnProgress(context.WithoutCancel(c.Request.Context()), realAccepted)
			}
		}
	}
	common.SuccessResp(c, gin.H{
		"items":          cleanMerged,
		"exclude_hashes": privateShownHashesForUser(realUserFrom(c)),
	})
}

// ------------------------------------------------------------------ external playback bridge

var (
	extWatchOnce sync.Once
	extWatchInst *ppeelist.ExtWatchTracker
)

func extWatch() *ppeelist.ExtWatchTracker {
	extWatchOnce.Do(func() {
		extWatchInst = ppeelist.NewExtWatchTracker(commitExternalWatch)
	})
	return extWatchInst
}

func estimateMediaDurationSec(userID uint, shownPath, realPath string) float64 {
	if shownPath != "" {
		if cur, ok := watching().All(userID)[shownPath]; ok && cur.Duration >= 60 {
			return cur.Duration
		}
	}
	p := posters().CachedPosterForPath(realPath)
	if p != nil {
		if p.Cat == "anime" {
			return 1440
		}
		if p.Kind == "tv" {
			return 2700
		}
		return 5400
	}
	if _, ep := ppeelist.ParseEpisode(stdpath.Base(realPath)); ep > 0 {
		return 2700
	}
	return 5400
}

func externalSeriesIdentity(realPath string) (seriesKey string, season, episode int) {
	if isBonusOrSpecialMediaPath(realPath) {
		return "", 0, 0
	}
	season, episode = ppeelist.ParseEpisode(stdpath.Base(realPath))
	if season == 0 {
		season = ppeelist.SeasonOf(stdpath.Base(stdpath.Dir(realPath)))
	}
	if p := posters().CachedPosterForPath(realPath); p != nil && p.Kind == "tv" && p.ID > 0 {
		seriesKey = fmt.Sprintf("tv:%d", p.ID)
		if season == 0 && p.Season > 0 {
			season = p.Season
		}
		if season == 0 && episode > 0 {
			season = 1
		}
		return seriesKey, season, episode
	}
	if episode > 0 {
		dir := stdpath.Dir(realPath)
		if ppeelist.SeasonOf(stdpath.Base(dir)) > 0 {
			dir = stdpath.Dir(dir)
		}
		if season == 0 {
			season = 1
		}
		return "dir:" + stdpath.Clean(dir), season, episode
	}
	return "", 0, 0
}

func commitExternalWatch(userID uint, realPath string, entry ppeelist.WatchEntry) {
	user, err := op.GetUserById(userID)
	if err != nil || user == nil || user.Disabled || user.IsGuest() {
		return
	}
	if isPrivateOrLockedRealPath(realPath) {
		// Strictly isolate private adult/shorts/locked paths from ordinary progress and Trakt.
		if user.IsAdmin() && adultStore().Covers(realPath) && entry.Time > 0 && entry.Duration > 0 {
			_, _ = adultStore().SetProgress(realPath, entry.Time, entry.Duration)
		}
		return
	}
	shown, ok := user.ShowPath(realPath)
	if !ok || shown == "" {
		return
	}
	_, accepted := watching().MergeForProfileAccepted(user.ID, "", map[string]ppeelist.WatchEntry{shown: entry})
	if len(accepted) == 0 {
		return
	}
	notifyProgress(progressScope{user.ID, ""})
	lastStream.Store(time.Now().Unix())
	noteExternalPlayForTrakt()
	if entry.Done && user.IsAdmin() {
		if owner, err := op.GetAdmin(); err == nil && owner != nil && owner.ID == user.ID {
			go traktOnProgress(context.Background(), map[string]ppeelist.WatchEntry{realPath: accepted[shown]})
		}
	}
}

func observeExternalVideo(c *gin.Context, userID uint, realPath string, fileSize int64, viaHint string, fromDavOrRelay bool) {
	if userID == 0 || c == nil || c.Request == nil || c.Request.Method != http.MethodGet {
		return
	}
	if isPrivateOrLockedRealPath(realPath) {
		return
	}
	user, err := op.GetUserById(userID)
	if err != nil || user == nil || user.Disabled || user.IsGuest() {
		return
	}
	shown, ok := user.ShowPath(realPath)
	if !ok {
		return
	}
	wasDone := false
	if cur, found := watching().All(userID)[shown]; found && cur.Done {
		wasDone = true
	}
	seriesKey, season, episode := externalSeriesIdentity(realPath)
	extWatch().ObserveVideo(ppeelist.ExtWatchEvent{
		UserID:         userID,
		IP:             c.ClientIP(),
		RealPath:       realPath,
		FileSize:       fileSize,
		RangeHeader:    c.GetHeader("Range"),
		UA:             c.Request.UserAgent(),
		Origin:         c.GetHeader("Origin"),
		ViaHint:        viaHint,
		DurationSec:    estimateMediaDurationSec(userID, shown, realPath),
		SeriesKey:      seriesKey,
		Season:         season,
		Episode:        episode,
		WasDone:        wasDone,
		FromDavOrRelay: fromDavOrRelay,
	})
}

func observeExternalSubtitle(c *gin.Context, userID uint, realSubPath string) {
	if userID == 0 || c == nil || c.Request == nil || c.Request.Method != http.MethodGet {
		return
	}
	if isPrivateOrLockedRealPath(realSubPath) {
		return
	}
	extWatch().ObserveSubtitle(userID, c.ClientIP(), realSubPath)
}

// ObserveWebDAVRequest records authenticated /dav PROPFIND/GET activity so
// SenPlayer/Infuse/VidHub playback and sidecar subtitle fetches sync safely.
func ObserveWebDAVRequest(c *gin.Context, relAfterDav string, status int) {
	if c == nil || c.Request == nil || status >= 400 {
		return
	}
	if isSubProfileRequest(c) {
		return
	}
	val := c.Request.Context().Value(conf.UserKey)
	user, ok := val.(*model.User)
	if !ok || user == nil || user.Disabled || user.IsGuest() {
		return
	}
	realPath, err := user.JoinPath(relAfterDav)
	if err != nil || isPrivateOrLockedRealPath(realPath) {
		return
	}
	clientHint := ppeelist.ClassifyExternalPlayer(c.Request.UserAgent(), c.GetHeader("Origin"), true)
	switch c.Request.Method {
	case "PROPFIND":
		extWatch().RecordAuthLease(c.ClientIP(), realPath, user.ID, clientHint)
	case http.MethodGet:
		extWatch().RecordAuthLease(c.ClientIP(), realPath, user.ID, clientHint)
		if ppeelist.IsVideo(realPath) {
			var size int64
			if fi, gErr := fs.Get(c.Request.Context(), realPath, &fs.GetArgs{}); gErr == nil && fi != nil {
				size = fi.GetSize()
			}
			observeExternalVideo(c, user.ID, realPath, size, clientHint, true)
		} else {
			observeExternalSubtitle(c, user.ID, realPath)
		}
	}
}

func observeFsGetForExternal(c *gin.Context, user *model.User, realPath string) {
	if c == nil || user == nil || user.Disabled || user.IsGuest() || isSubProfileRequest(c) {
		return
	}
	if c.GetHeader("Origin") != "" || isPrivateOrLockedRealPath(realPath) {
		return
	}
	clientHint := ppeelist.ClassifyExternalPlayer(c.Request.UserAgent(), "", false)
	if clientHint == "" {
		clientHint = "WebDAV"
	}
	extWatch().RecordAuthLease(c.ClientIP(), realPath, user.ID, clientHint)
}

func observeDownForExternal(c *gin.Context, realPath string) {
	if c == nil || c.Request == nil || c.Request.Method != http.MethodGet {
		return
	}
	if c.GetHeader("Origin") != "" || isPrivateOrLockedRealPath(realPath) {
		return
	}
	userID, hint, ok := extWatch().ResolveLease(c.ClientIP(), realPath)
	if !ok {
		return
	}
	if ppeelist.IsVideo(realPath) {
		var size int64
		if fi, gErr := fs.Get(c.Request.Context(), realPath, &fs.GetArgs{}); gErr == nil && fi != nil {
			size = fi.GetSize()
		}
		observeExternalVideo(c, userID, realPath, size, hint, false)
	} else {
		observeExternalSubtitle(c, userID, realPath)
	}
}

func observeAdminRelayForExternal(c *gin.Context, realPath string, fileSize int64, viaHint string) {
	if c == nil || c.Request == nil || c.Request.Method != http.MethodGet {
		return
	}
	if c.GetHeader("Origin") != "" || isPrivateOrLockedRealPath(realPath) {
		return
	}
	userID, hint, ok := extWatch().ResolveLease(c.ClientIP(), realPath)
	if !ok {
		admin, err := op.GetAdmin()
		if err != nil || admin == nil {
			return
		}
		userID = admin.ID
		hint = viaHint
	} else if hint == "" || hint == "WebDAV" {
		hint = viaHint
	}
	if ppeelist.IsVideo(realPath) {
		observeExternalVideo(c, userID, realPath, fileSize, hint, true)
	} else {
		observeExternalSubtitle(c, userID, realPath)
	}
}

func observeAdminRelayBytesForExternal(c *gin.Context, realPath string, bytesTransferred int64) {
	if c == nil || c.Request == nil || c.Request.Method != http.MethodGet {
		return
	}
	if c.GetHeader("Origin") != "" || isPrivateOrLockedRealPath(realPath) || !ppeelist.IsVideo(realPath) {
		return
	}
	userID, _, ok := extWatch().ResolveLease(c.ClientIP(), realPath)
	if !ok {
		admin, err := op.GetAdmin()
		if err != nil || admin == nil {
			return
		}
		userID = admin.ID
	}
	extWatch().ObserveTransferredBytes(userID, c.ClientIP(), realPath, bytesTransferred)
}
