package handles

import (
	stdpath "path"
	"sort"
	"time"

	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
)

// PpeelistOrganizeRecent: GET /api/tgvio/organize/recent — what the organizer did lately, in the folders this user sees.
func PpeelistOrganizeRecent(c *gin.Context) {
	reconcileAutoNotes()
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	autoMu.Lock()
	notes := append([]autoNote(nil), autoRecent...)
	autoMu.Unlock()
	out := []autoNote{}
	if prof := activeProfileFrom(c); prof != nil && (prof.Kids || prof.OnlyKidsCat || len(prof.Paths) > 0) {
		common.SuccessResp(c, gin.H{"items": out, "active": []gin.H{}, "removed": []gin.H{}})
		return
	}
	for _, n := range notes {
		if isPrivateOrLockedRealPath(n.Path) || (n.Folder != "" && isPrivateOrLockedRealPath(stdpath.Join(n.Path, n.Folder))) {
			continue
		}
		if shown, ok := user.ShowPath(n.Path); ok {
			n.Path = shown
			if !canUndoBatch(user.ID, n.Batch) {
				n.Batch = ""
			}
			out = append(out, n)
		}
	}
	autoMu.Lock()
	states := map[string]string{}
	for dir, state := range autoActive {
		states[dir] = state
	}
	autoMu.Unlock()
	for _, p := range organizeStore().Pending(0) {
		lastNote := autoLastNote(notes, p)
		if states[p] == "" && (time.Since(lastNote) > 30*time.Minute || organizeStore().EntryAt(p).After(lastNote)) {
			states[p] = "queued"
		}
	}
	active := make([]gin.H, 0, len(states))
	for dir, state := range states {
		if isPrivateOrLockedRealPath(dir) {
			continue
		}
		if shown, ok := user.ShowPath(dir); ok {
			active = append(active, gin.H{"path": shown, "state": state})
		}
	}
	sort.Slice(active, func(i, j int) bool { return active[i]["path"].(string) < active[j]["path"].(string) })
	removed := []gin.H{}
	for _, f := range recentSwept(50) {
		if isPrivateOrLockedRealPath(f.Path) {
			continue
		}
		if shown, ok := user.ShowPath(f.Path); ok {
			removed = append(removed, gin.H{"path": shown, "size": f.Size, "at": f.At})
		}
	}
	common.SuccessResp(c, gin.H{"items": out, "active": active, "removed": removed})
}

func autoLastNote(notes []autoNote, p string) time.Time {
	for _, n := range notes {
		if n.Path == p && !n.Done {
			return n.At
		}
	}
	return time.Time{}
}
