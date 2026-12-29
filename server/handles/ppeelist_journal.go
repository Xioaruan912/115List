package handles

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	stdpath "path"
	"path/filepath"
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
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
)

// TGVIO: what 整理 changed, run by run, so a run can be put back
// (data/tgvio/rename-journal.json, the last 100 runs). Deleted ads cannot
// come back; they are only counted.

type journalOp struct {
	Op    string           `json:"op"` // "rename", "place", "unwrap", "folder", "up"
	Dir   string           `json:"dir"`
	Old   string           `json:"old"`
	New   string           `json:"new,omitempty"`
	Into  string           `json:"into,omitempty"`
	Sizes map[string]int64 `json:"sizes,omitempty"`
	Moved []string         `json:"moved,omitempty"` // unwrap: what came up out of Old
}

type journalBatch struct {
	ID      string      `json:"id"`
	User    uint        `json:"user"`
	At      time.Time   `json:"at"`
	Root    string      `json:"root"` // real path of the first folder touched
	Ops     []journalOp `json:"ops"`
	Deleted int         `json:"deleted,omitempty"`
	Undone  bool        `json:"undone,omitempty"`
}

var (
	journalMu     sync.Mutex
	journalLoaded bool
	journal       []*journalBatch // oldest first
)

const journalKeep = 100

func journalFile() string { return ppeelist.DataDir(flags.DataDir, "rename-journal.json") }

func journalLoadLocked() {
	if journalLoaded {
		return
	}
	journalLoaded = true
	if raw, err := os.ReadFile(journalFile()); err == nil {
		_ = json.Unmarshal(raw, &journal)
	}
}

func journalSaveLocked() error {
	if len(journal) > journalKeep {
		journal = journal[len(journal)-journalKeep:]
	}
	raw, err := json.Marshal(journal)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(journalFile()), 0o700); err != nil {
		return err
	}
	if err := os.WriteFile(journalFile()+".tmp", raw, 0o600); err != nil {
		return err
	}
	return os.Rename(journalFile()+".tmp", journalFile())
}

// record returns true only for a reversible operation saved to the journal.
func record(id string, user uint, op *journalOp, deleted int) bool {
	if id == "" {
		return false
	}
	journalMu.Lock()
	defer journalMu.Unlock()
	journalLoadLocked()
	var b *journalBatch
	for _, cur := range journal {
		if cur.ID == id && cur.User == user {
			b = cur
		}
	}
	if b == nil {
		b = &journalBatch{ID: id, User: user, At: time.Now()}
		journal = append(journal, b)
	}
	if b.Undone {
		return false
	}
	before := *b
	if op != nil {
		if b.Root == "" {
			b.Root = op.Dir
		}
		b.Ops = append(b.Ops, *op)
	}
	b.Deleted += deleted
	if err := journalSaveLocked(); err != nil {
		*b = before
		log.Warnf("tgvio: could not save rename journal: %v", err)
		return false
	}
	return op != nil
}

func canUndoBatch(user uint, id string) bool {
	if id == "" {
		return false
	}
	journalMu.Lock()
	defer journalMu.Unlock()
	journalLoadLocked()
	for _, b := range journal {
		if b.User == user && b.ID == id {
			return !b.Undone && len(b.Ops) > 0
		}
	}
	return false
}

// PpeelistRenameJournal: GET /api/tgvio/rename/journal — this user's recent 整理 runs, newest first.
func PpeelistRenameJournal(c *gin.Context) {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	journalMu.Lock()
	journalLoadLocked()
	type out struct {
		ID      string    `json:"id"`
		At      time.Time `json:"at"`
		Root    string    `json:"root"`
		Changes int       `json:"changes"`
		Deleted int       `json:"deleted"`
		Undone  bool      `json:"undone"`
	}
	list := []out{}
	for i := len(journal) - 1; i >= 0; i-- {
		b := journal[i]
		if b.User != user.ID || len(b.Ops) == 0 || isPrivateOrLockedRealPath(b.Root) || !canReadOrganizeDir(user, b.Root) {
			continue
		}
		root, ok := user.ShowPath(b.Root)
		if !ok {
			continue
		}
		list = append(list, out{b.ID, b.At, root, len(b.Ops), b.Deleted, b.Undone})
	}
	journalMu.Unlock()
	common.SuccessResp(c, gin.H{"items": list})
}

type undoReq struct {
	ID string `json:"id"`
}

// PpeelistRenameUndo: POST /api/tgvio/rename/undo {id} — puts one 整理 run back, last change first.
func PpeelistRenameUndo(c *gin.Context) {
	var req undoReq
	if err := c.ShouldBindJSON(&req); err != nil || req.ID == "" {
		common.ErrorStrResp(c, "give the run's id", 400)
		return
	}
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	if user == nil || user.IsGuest() || user.Disabled || isSubProfileRequest(c) || (!user.IsAdmin() && (!user.CanRename() || !user.CanMove())) {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return
	}
	journalMu.Lock()
	journalLoadLocked()
	var b *journalBatch
	for _, cur := range journal {
		if cur.ID == req.ID && cur.User == user.ID {
			b = cur
		}
	}
	if b == nil {
		journalMu.Unlock()
		common.ErrorStrResp(c, "no such run", 404)
		return
	}
	if b.Undone {
		journalMu.Unlock()
		common.ErrorStrResp(c, "this run was put back already", 400)
		return
	}
	total := len(b.Ops)
	if total == 0 {
		journalMu.Unlock()
		common.ErrorStrResp(c, "没有已记录的可撤销项目；删除的文件无法通过整理撤销恢复", 409)
		return
	}
	paths := make([]string, 0, total)
	for _, op := range b.Ops {
		if !user.Sees(op.Dir) || isPrivateOrLockedRealPath(op.Dir) || !canReadOrganizeDir(user, op.Dir) {
			journalMu.Unlock()
			common.ErrorResp(c, errs.PermissionDenied, 403)
			return
		}
		if (op.Op == "unwrap" || op.Op == "up") && !user.IsAdmin() && !user.CanWriteContent() {
			journalMu.Unlock()
			common.ErrorResp(c, errs.PermissionDenied, 403)
			return
		}
		paths = append(paths, op.Dir)
		if op.Into != "" && isPrivateOrLockedRealPath(op.Into) {
			journalMu.Unlock()
			common.ErrorResp(c, errs.PermissionDenied, 403)
			return
		}
		if op.Op == "bundle" {
			if !user.IsAdmin() || !user.Sees(op.Into) || !canReadOrganizeDir(user, op.Into) {
				journalMu.Unlock()
				common.ErrorResp(c, errs.PermissionDenied, 403)
				return
			}
			paths = append(paths, op.Into)
		}
		if op.Op == "up" {
			paths = append(paths, stdpath.Dir(op.Dir))
		}
	}
	journalMu.Unlock()
	release, ok := acquireOrganize(paths, manualOwner(user.ID, req.ID), false)
	if !ok {
		common.ErrorStrResp(c, "这个文件夹正在整理或撤销，等它做完再试", 409)
		return
	}
	defer release()
	ctx := context.WithoutCancel(c.Request.Context()) // put back to the end, as a run is done to its end
	// Last change first. Each step is read again: putting a change back moves
	// paths, and the journal follows (followPaths), so later steps see where things are now.
	for {
		journalMu.Lock()
		if len(b.Ops) == 0 {
			b.Undone = true
			err := journalSaveLocked()
			if err != nil {
				b.Undone = false
			}
			journalMu.Unlock()
			if err != nil {
				common.ErrorResp(c, err, 500)
				return
			}
			break
		}
		op := b.Ops[len(b.Ops)-1]
		journalMu.Unlock()
		if err := undoOp(ctx, op); err != nil {
			// What was put back so far stays put back; the rest of the run can be tried again.
			common.ErrorStrResp(c, fmt.Sprintf("%s: %v", stdpath.Join(op.Dir, op.Old), err), 500)
			return
		}
		if op.Op == "bundle" && organizeStore().BundleBatch(op.Dir) == req.ID {
			organizeStore().ForgetPending(op.Dir)
		}
		journalMu.Lock()
		before := b.Ops
		b.Ops = b.Ops[:len(b.Ops)-1]
		err := journalSaveLocked()
		if err != nil {
			b.Ops = before
		}
		journalMu.Unlock()
		if err != nil {
			common.ErrorResp(c, err, 500)
			return
		}
		time.Sleep(250 * time.Millisecond)
	}
	journalMu.Lock()
	deleted := b.Deleted
	wrapper := b.Root
	journalMu.Unlock()
	if strings.HasPrefix(req.ID, "wrapper-") && wrapper != "" && user.IsAdmin() && retireWrapperNote(stdpath.Dir(wrapper), req.ID) {
		if err := organizeStore().ProtectRestored(wrapper); err != nil {
			common.ErrorResp(c, err, 500)
			return
		}
		notifyOrganized()
	} else if strings.HasPrefix(req.ID, "auto-") && user.IsAdmin() {
		retired := retireAutoBatchNotes(req.ID)
		if wrapper != "" {
			if err := organizeStore().ProtectRestored(wrapper); err != nil {
				common.ErrorResp(c, err, 500)
				return
			}
		}
		for _, p := range retired {
			_ = organizeStore().ProtectRestored(p)
		}
		if len(retired) > 0 || wrapper != "" {
			notifyOrganized()
		}
	}
	common.SuccessResp(c, gin.H{"changes": total, "deleted": deleted})
}

func undoBundle(ctx context.Context, op journalOp, remember func(string, int64) error) error {
	for _, name := range op.Moved {
		if checkRelativePath(name) != nil || stdpath.Base(name) != name {
			return fmt.Errorf("unsafe restore name")
		}
		src, dst := stdpath.Join(op.Dir, name), stdpath.Join(op.Into, name)
		if isPrivateOrLockedRealPath(src) || isPrivateOrLockedRealPath(dst) {
			return errs.PermissionDenied
		}
		if err := organizeWritable(ctx, op.Dir, src, op.Into, dst); err != nil {
			return err
		}
		from, err := optionalOrganizeObj(ctx, src)
		if err != nil {
			return err
		}
		to, err := optionalOrganizeObj(ctx, dst)
		if err != nil {
			return err
		}
		if from != nil && to != nil {
			return fmt.Errorf("file [%s] exists", dst)
		}
		if from == nil {
			from = to
		}
		size, ok := op.Sizes[name]
		if from == nil || from.IsDir() || !ok || from.GetSize() != size {
			return fmt.Errorf("file [%s] missing or changed", name)
		}
	}
	for _, name := range op.Moved {
		if err := undoMove(ctx, stdpath.Join(op.Dir, name), op.Into); err != nil {
			return err
		}
		if ppeelist.IsVideo(name) {
			if err := remember(stdpath.Join(op.Into, name), op.Sizes[name]); err != nil {
				return err
			}
		}
	}
	return nil
}

func undoOp(ctx context.Context, op journalOp) error {
	switch op.Op {
	case "bundle":
		return undoBundle(ctx, op, organizeStore().RememberRestoredFile)
	case "rename":
		return undoRename(ctx, op.Dir, op.New, op.Old, false)
	case "place":
		return undoPlaced(ctx, op.Dir, op.Into, op.New, op.Old, false)
	case "unwrap":
		wrapper := stdpath.Join(op.Dir, op.Old)
		if err := organizeWritable(ctx, op.Dir, wrapper); err != nil {
			return err
		}
		if obj, err := optionalOrganizeObj(ctx, wrapper); err != nil {
			return err
		} else if obj == nil {
			if err := fs.MakeDir(ctx, wrapper); err != nil {
				return err
			}
		}
		for i, name := range op.Moved {
			if i > 0 {
				time.Sleep(time.Second)
			}
			if err := undoMove(ctx, stdpath.Join(op.Dir, name), wrapper); err != nil {
				return err
			}
		}
		return nil
	case "up":
		// Moved up out of a season's folder: back in.
		up := stdpath.Dir(op.Dir)
		if err := organizeWritable(ctx, up, op.Dir); err != nil {
			return err
		}
		if obj, err := optionalOrganizeObj(ctx, op.Dir); err != nil {
			return err
		} else if obj == nil {
			if err := fs.MakeDir(ctx, op.Dir); err != nil {
				return err
			}
		}
		return undoMove(ctx, stdpath.Join(up, op.Old), op.Dir)
	case "folder":
		if box, leaf, ok := strings.Cut(op.New, "/"); ok {
			// Put into its series' folder: out again, its old name back. The wrapper is kept.
			return undoPlaced(ctx, op.Dir, box, leaf, op.Old, true)
		}
		return undoRename(ctx, op.Dir, op.New, op.Old, true)
	}
	return fmt.Errorf("unknown change %q", op.Op)
}

func undoExists(ctx context.Context, path string) (bool, error) {
	_, err := fs.Get(ctx, path, &fs.GetArgs{NoLog: true})
	if errs.IsObjectNotFound(err) {
		return false, nil
	}
	return err == nil, err
}

// A request can stop after a drive write but before its journal entry is saved.
// An absent source with its destination present is already restored; two
// existing objects are always a conflict, never an invitation to overwrite.
func undoMove(ctx context.Context, source, dir string) error {
	if err := organizeWritable(ctx, stdpath.Dir(source), source, dir, stdpath.Join(dir, stdpath.Base(source))); err != nil {
		return err
	}
	from, err := undoExists(ctx, source)
	if err != nil {
		return err
	}
	to, err := undoExists(ctx, stdpath.Join(dir, stdpath.Base(source)))
	if err != nil {
		return err
	}
	if to {
		if !from {
			return nil
		}
		return fmt.Errorf("file [%s] exists", stdpath.Join(dir, stdpath.Base(source)))
	}
	if !from {
		return errs.ObjectNotFound
	}
	if err := moveRetrying(ctx, source, dir); err != nil {
		return err
	}
	posters().Moved(stdpath.Dir(source), dir, stdpath.Base(source))
	return nil
}

func undoRename(ctx context.Context, dir, current, original string, folder bool) error {
	if err := organizeWritable(ctx, dir, stdpath.Join(dir, current), stdpath.Join(dir, original)); err != nil {
		return err
	}
	if current == original {
		return nil
	}
	from, err := undoExists(ctx, stdpath.Join(dir, current))
	if err != nil {
		return err
	}
	to, err := undoExists(ctx, stdpath.Join(dir, original))
	if err != nil {
		return err
	}
	if !from && to {
		return nil
	}
	if folder {
		_, err = renameFolderTo(ctx, stdpath.Join(dir, current), original, nil)
		return err
	}
	return renameIn(ctx, dir, current, original)
}

func undoPlaced(ctx context.Context, dir, box, current, original string, folder bool) error {
	wrapper := stdpath.Join(dir, box)
	if current != original {
		to, err := undoExists(ctx, stdpath.Join(dir, original))
		if err != nil {
			return err
		}
		if to {
			from, err := undoExists(ctx, stdpath.Join(wrapper, current))
			if err != nil {
				return err
			}
			middle, err := undoExists(ctx, stdpath.Join(dir, current))
			if err != nil {
				return err
			}
			if from || middle {
				return fmt.Errorf("file [%s] exists", original)
			}
		} else {
			if err := undoMove(ctx, stdpath.Join(wrapper, current), dir); err != nil {
				return err
			}
			if err := undoRename(ctx, dir, current, original, folder); err != nil {
				return err
			}
		}
	} else if err := undoMove(ctx, stdpath.Join(wrapper, current), dir); err != nil {
		return err
	}
	// Neither a legacy path nor an empty listing proves our run created the
	// wrapper. Leave it in place, even when it is empty.
	return nil
}

// followPaths keeps 继续观看 and the journal right when a path changes (ppeelist.PathMoved).
func followPaths() {
	ppeelist.OnPathMoved(func(oldPath, newPath string) {
		store := watching()
		for _, id := range store.Users() {
			user, err := op.GetUserById(id)
			if err != nil {
				continue
			}
			from, ok1 := user.ShowPath(oldPath)
			to, ok2 := user.ShowPath(newPath)
			if ok1 && ok2 {
				store.Moved(id, from, to)
			}
		}
		journalMu.Lock()
		journalLoadLocked()
		move := func(p string) string {
			if p == oldPath || strings.HasPrefix(p, oldPath+"/") {
				return newPath + strings.TrimPrefix(p, oldPath)
			}
			return p
		}
		changed := false
		for _, b := range journal {
			if r := move(b.Root); r != b.Root {
				b.Root, changed = r, true
			}
			for i := range b.Ops {
				if d := move(b.Ops[i].Dir); d != b.Ops[i].Dir {
					b.Ops[i].Dir, changed = d, true
				}
			}
		}
		if changed {
			journalSaveLocked()
		}
		journalMu.Unlock()
		moveAutoNotes(oldPath, newPath)
		follows().moved(oldPath, newPath)
		// When a user moves a release/season folder (or video) into an already-organized
		// series/season folder inside the library, queue it and wake auto-organize.
		if stdpath.Dir(oldPath) != stdpath.Dir(newPath) &&
			!isOrganizePathActive(oldPath, newPath) &&
			!ppeelist.HasAuxPath(oldPath) &&
			!ppeelist.HasAuxPath(newPath) &&
			!resourceSites().Config().ManualOrganize &&
			posters().Enabled() &&
			posters().InLibrary(newPath) &&
			!isLibraryRoot(newPath) &&
			!isPrivateOrLockedRealPath(newPath) {
			dstDir := stdpath.Dir(newPath)
			base := stdpath.Base(newPath)
			if !isLibraryRoot(dstDir) {
				if ppeelist.IsVideo(base) {
					if !organizeStore().IsManual(dstDir) {
						if organizeStore().Mark(dstDir, true) == nil {
							forgetAutoTries(dstDir)
							KickAutoOrganize()
						}
					}
				} else if !ppeelist.IsCompanion(base) && stdpath.Ext(base) == "" {
					if organizeStore().Mark(newPath, true) == nil {
						forgetAutoTries(newPath)
						KickAutoOrganize()
					}
				}
			}
		}
	})
	ppeelist.OnPathRemoved(func(p string) {
		forgetNotes(p)
		organizeStore().ForgetPath(p)
	})
}
