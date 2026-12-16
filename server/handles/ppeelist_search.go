package handles

import (
	"context"
	stdpath "path"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/db"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/pkg/utils"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	"github.com/pkg/errors"
)

// TGVIO: search without OpenList's drive-crawling index. Names come from the
// folders anyone has opened (internal/tgvio/names.go, fed by the listing hook)
// and titles from the poster store, so "星际穿越" finds Interstellar.2014.mkv.

func names() *ppeelist.NameIndex { return ppeelist.Names(flags.DataDir) }

var (
	namesPruneMu   sync.Mutex
	lastNamesPrune time.Time
)

func dirMatchesActiveMounts(dir string, mounts []string) bool {
	if len(mounts) == 0 {
		return true
	}
	dir = stdpath.Clean(dir)
	if dir == "/" {
		return true
	}
	for _, m := range mounts {
		m = stdpath.Clean(m)
		if dir == m || utils.IsSubPath(m, dir) || utils.IsSubPath(dir, m) {
			return true
		}
	}
	return false
}

func maybePruneNames() {
	namesPruneMu.Lock()
	if time.Since(lastNamesPrune) < 10*time.Minute {
		namesPruneMu.Unlock()
		return
	}
	lastNamesPrune = time.Now()
	namesPruneMu.Unlock()

	var mounts []string
	if db.GetDb() != nil {
		if storages, _, err := db.GetStorages(1, 200); err == nil {
			for _, st := range storages {
				if !st.Disabled && st.MountPath != "" {
					mounts = append(mounts, st.MountPath)
				}
			}
		}
	}
	names().Prune(func(dir string) bool {
		if isPrivateOrLockedRealPath(dir) {
			return true
		}
		if len(mounts) > 0 && !dirMatchesActiveMounts(dir, mounts) {
			return true
		}
		return false
	})
}

func init() {
	op.RegisterObjsUpdateHook(func(_ context.Context, parent string, objs []model.Obj) {
		if ppeelist.HasInternalSegment(parent) || isPrivateOrLockedRealPath(parent) {
			return
		}
		entries := make([]ppeelist.NameEntry, 0, len(objs))
		for _, obj := range objs {
			entries = append(entries, ppeelist.NameEntry{Name: obj.GetName(), Dir: obj.IsDir(), Size: obj.GetSize()})
		}
		names().Record(parent, entries)
	})
	go func() {
		time.Sleep(5 * time.Second)
		if db.GetDb() != nil {
			maybePruneNames()
		}
	}()
}

type searchHit struct {
	Parent string     `json:"parent"`
	Name   string     `json:"name"`
	IsDir  bool       `json:"is_dir"`
	Size   int64      `json:"size,omitempty"`
	Poster *posterOut `json:"poster,omitempty"` // matched by its TMDB title
}

// PpeelistSearch: GET /api/tgvio/search?q=&limit= searches names and TMDB titles
// in what the user may open without a password, under the paths they see.
func PpeelistSearch(c *gin.Context) {
	maybePruneNames()
	q := strings.TrimSpace(c.Query("q"))
	limit, _ := strconv.Atoi(c.Query("limit"))
	if limit <= 0 || limit > 200 {
		limit = 60
	}
	if len([]rune(q)) < 1 {
		common.ErrorStrResp(c, "q is required", 400)
		return
	}
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	allowed := map[string]bool{}
	mayOpen := func(dir string) bool {
		if ok, seen := allowed[dir]; seen {
			return ok
		}
		if isPrivateOrLockedRealPath(dir) {
			allowed[dir] = false
			return false
		}
		ok := false
		if _, inside := user.ShowPath(dir); inside {
			meta, err := op.GetNearestMeta(dir)
			ok = (err == nil || errors.Is(errors.Cause(err), errs.MetaNotFound)) && webCanAccess(user, meta, dir, "")
		}
		allowed[dir] = ok
		return ok
	}
	shown := func(real string) string { out, _ := user.ShowPath(real); return out }

	out := []searchHit{}
	seen := map[string]bool{}
	// Titles first: a film found by its Chinese name though its file is in English.
	words := strings.Fields(ppeelist.Fold(q))
	for _, entry := range posters().Library() {
		title := ppeelist.Fold(entry.Title + " " + entry.Original)
		match := len(words) > 0
		for _, w := range words {
			if !strings.Contains(title, w) {
				match = false
				break
			}
		}
		real := stdpath.Join(entry.Dir, entry.Name)
		if !match || !posters().InLibrary(entry.Dir) || !mayOpen(entry.Dir) || !ppeelist.ShouldShowInLibrary(entry.Dir, entry.Name, real, entry.Manual) {
			continue
		}
		if seen[real] || len(out) >= limit/3 {
			continue
		}
		seen[real] = true
		p := entry
		out = append(out, searchHit{Parent: shown(entry.Dir), Name: entry.Name, IsDir: !ppeelist.IsMediaFile(entry.Name), Poster: toPosterOut(&p)})
	}
	for _, hit := range names().Search(q, limit, mayOpen) {
		real := stdpath.Join(hit.Parent, hit.Name)
		if isPrivateOrLockedRealPath(real) || seen[real] || len(out) >= limit {
			continue
		}
		seen[real] = true
		out = append(out, searchHit{Parent: shown(hit.Parent), Name: hit.Name, IsDir: hit.Dir, Size: hit.Size})
	}
	common.SuccessResp(c, gin.H{"items": out, "folders": names().Folders()})
}
