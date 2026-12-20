package handles

import (
	"context"
	"fmt"
	"hash/fnv"
	stdpath "path"
	"sort"
	"strings"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/db"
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
