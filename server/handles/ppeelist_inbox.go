package handles

import (
	"encoding/json"
	"errors"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/offline_download/tool"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/OpenListTeam/tache"
	"github.com/gin-gonic/gin"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
)

// The inbox aggregates already-existing local observations. It never scans a
// mount, calls 115, starts a job, or returns names, URLs, IDs or raw errors.
type inboxSource struct {
	Kind   string         `json:"kind"`
	Status string         `json:"status"` // ok, unavailable (no snapshot), error (could not fully read)
	Counts map[string]int `json:"counts,omitempty"`
}

type inboxSnapshot struct {
	CheckedAt time.Time     `json:"checked_at"`
	Sources   []inboxSource `json:"sources"`
}

func newInboxSource(kind, status string) inboxSource {
	return inboxSource{Kind: kind, Status: status, Counts: make(map[string]int)}
}

// GET /api/admin/tgvio/inbox
func PpeelistInbox(c *gin.Context) {
	user, _ := c.Request.Context().Value(conf.UserKey).(*model.User)
	if user == nil || !user.IsAdmin() || user.Disabled || isSubProfileRequest(c) {
		common.ErrorStrResp(c, "仅主档案管理员可查看收件箱", 403)
		return
	}
	c.Header("Cache-Control", "no-store")
	now := time.Now()
	common.SuccessResp(c, inboxSnapshot{CheckedAt: now, Sources: []inboxSource{
		inboxOrganizer(user),
		inboxSubscriptions(user),
		inboxOffline(user),
		inboxUploads(user, now),
	}})
}

func inboxVisible(user *model.User, real string) bool {
	// Older records can lack their original path. A root placeholder is
	// insufficient to verify that a recorded job still belongs in this view.
	return real != "" && real != "/" && strings.HasPrefix(real, "/") &&
		user.Sees(real) && !isPrivateOrLockedRealPath(real)
}

func readInboxRecords[T any](path string, mu *sync.Mutex) ([]T, string) {
	mu.Lock()
	b, err := os.ReadFile(path)
	mu.Unlock()
	if errors.Is(err, os.ErrNotExist) {
		return nil, "unavailable"
	}
	var out []T
	if err != nil || json.Unmarshal(b, &out) != nil {
		return nil, "error"
	}
	return out, "ok"
}

func inboxOrganizer(user *model.User) inboxSource {
	notes, status := readInboxRecords[autoNote](autoRecentFile(), &autoMu)
	out := newInboxSource("organizer", status)
	for _, note := range notes {
		if note.Done || !inboxVisible(user, note.Path) {
			continue
		}
		switch note.Why {
		case "person":
			out.Counts["review"]++
		case "error":
			out.Counts["failed"]++
		case "giveup":
			out.Counts["stalled"]++
		}
	}
	return out
}

func inboxSubscriptions(user *model.User) inboxSource {
	items, status := readInboxRecords[followEntry](ppeelist.DataDir(flags.DataDir, "follows.json"), &followDiskMu)
	out := newInboxSource("subscriptions", status)
	for _, item := range items {
		if item.LastError != "" && inboxVisible(user, item.Path) {
			out.Counts["failed"]++
		}
	}
	return out
}

func inboxOffline(user *model.User) inboxSource {
	manager := tool.DownloadTaskManager
	if manager == nil {
		return newInboxSource("offline", "unavailable")
	}
	out := newInboxSource("offline", "ok")
	for _, job := range manager.GetByState(tache.StateFailed) {
		if owner := job.GetCreator(); owner != nil && owner.ID == user.ID && inboxVisible(user, job.DstDirPath) {
			out.Counts["failed"]++
		}
	}
	return out
}

// A new upload with no server-side task is not an exception. Only show one as
// resumable once no chunks have arrived for 15 minutes; do not call recovery.
const inboxUploadQuiet = 15 * time.Minute

func inboxUploads(user *model.User, now time.Time) inboxSource {
	staged.Lock()
	loaded, readFailed := staged.loaded, staged.readFailed
	staged.Unlock()
	if !loaded {
		return newInboxSource("uploads", "unavailable")
	}
	out := newInboxSource("uploads", "ok")
	if readFailed {
		out.Status = "error"
	}
	for _, session := range stagedSessions() {
		session.mu.Lock()
		real := session.Path
		kind := ""
		if session.UserID == user.ID && !session.Done && !session.abandoned {
			switch {
			case session.task != nil:
				if session.task.GetState() == tache.StateFailed {
					kind = "failed"
				}
			case now.Sub(session.Updated) >= inboxUploadQuiet:
				if session.HandedOff {
					kind = "unclaimed"
				} else {
					kind = "resumable"
				}
			}
		}
		session.mu.Unlock()
		if kind != "" && inboxVisible(user, real) {
			out.Counts[kind]++
		}
	}
	return out
}
