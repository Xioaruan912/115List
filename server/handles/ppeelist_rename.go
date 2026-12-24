package handles

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"os"
	stdpath "path"
	"path/filepath"
	"strings"
	"time"

	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/pkg/utils"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	"github.com/pkg/errors"
)

// TGVIO: rename a folder's videos after TMDB (internal/tgvio/rename.go). The
// plan is shown first; applying renames one object at a time, through the same
// fs.Rename as the rename button, and the poster store follows the new names.

type renamePlanReq struct {
	Path     string   `json:"path"`
	Password string   `json:"password"`
	Only     []string `json:"only"`   // chosen files: each named by its own match, folder name kept
	Season   int      `json:"season"` // name episodes under this season (0: from the folder)
	// Inherit: the folder above was planned as this (a subfolder of a series or film being renamed whole).
	Inherit *ppeelist.RenameInherit `json:"inherit"`
}

// renameFolder checks that the user may rename inside a folder and returns its
// real path.
func renameFolder(c *gin.Context, path, password string) (string, bool) {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	if !user.CanRename() {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return "", false
	}
	reqPath, err := user.JoinPath(path)
	if err != nil || reqPath == "/" {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return "", false
	}
	if !posters().InLibrary(reqPath) {
		common.ErrorStrResp(c, "this folder is outside the media library paths", 400)
		return "", false
	}
	meta, err := op.GetNearestMeta(reqPath)
	if err != nil && !errors.Is(errors.Cause(err), errs.MetaNotFound) {
		common.ErrorResp(c, err, 500, true)
		return "", false
	}
	if !webCanAccess(user, meta, reqPath, password) {
		common.ErrorStrResp(c, "password is incorrect or you have no permission", 403)
		return "", false
	}
	if !common.CanWrite(user, meta, stdpath.Dir(reqPath)) {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return "", false
	}
	return reqPath, true
}

// PpeelistRenamePlan: POST /api/tgvio/rename/plan {path} proposes TMDB names for
// the folder's videos, subtitles and the folder itself. One (cached) listing.
func PpeelistRenamePlan(c *gin.Context) {
	var req renamePlanReq
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	reqPath, ok := renameFolder(c, req.Path, req.Password)
	if !ok {
		return
	}
	objs, err := fs.List(c.Request.Context(), reqPath, &fs.ListArgs{})
	if err != nil {
		common.ErrorResp(c, err, 500)
		return
	}
	entries := make([]ppeelist.RenameEntry, 0, len(objs))
	for _, obj := range objs {
		entries = append(entries, ppeelist.RenameEntry{Name: obj.GetName(), IsDir: obj.IsDir(), Size: obj.GetSize()})
	}
	var plan *ppeelist.RenamePlan
	if len(req.Only) > 0 {
		plan, err = posters().PlanFiles(c.Request.Context(), reqPath, entries, req.Only, req.Season)
	} else {
		plan, err = posters().PlanRenameIn(c.Request.Context(), reqPath, entries, req.Season, req.Inherit)
	}
	if err != nil {
		common.ErrorResp(c, err, 500)
		return
	}
	var recovery *recoveryPreview
	if len(req.Only) > 0 && !isSubProfileRequest(c) {
		user := c.Request.Context().Value(conf.UserKey).(*model.User)
		ctx := context.WithValue(c.Request.Context(), organizePasswordKey{}, req.Password)
		recovery = makeRecoveryPreview(ctx, user, reqPath, objs, plan)
	}
	common.SuccessResp(c, gin.H{"recovery": recovery, "subject": toPosterOut(plan.Subject), "season": plan.Season, "items": plan.Items, "reason": plan.Reason,
		"need": plan.Need, "inherited": plan.Inherited, "film": plan.Film,
		"shelf": plan.Shelf, "series_first": plan.SeriesFirst})
}

type renameTreeReq struct {
	Path     string `json:"path"`
	Password string `json:"password"`
}

type renameTreeFolder struct {
	Path   string `json:"path"`
	Depth  int    `json:"depth"`
	nested bool
}

const (
	renameTreeDepth   = 4
	renameTreeFolders = 80
)

// PpeelistRenameTree: POST /api/tgvio/rename/tree {path} lists the folder and the
// subfolders below it that hold videos or subtitles (a series' seasons, a
// "Subs" folder), parents first, up to four levels and 80 folders. Listings
// are the cached ones the browser uses.
func PpeelistRenameTree(c *gin.Context) {
	var req renameTreeReq
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	reqPath, ok := renameFolder(c, req.Path, req.Password)
	if !ok {
		return
	}
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	folders, err := renameTreeOf(c.Request.Context(), reqPath, false)
	if err != nil {
		common.ErrorResp(c, err, 500)
		return
	}
	for i := range folders {
		folders[i].Path, _ = user.ShowPath(folders[i].Path)
	}
	common.SuccessResp(c, gin.H{"folders": folders})
}

// renameTreeOf lists the folder (real path) and the subfolders below it worth
// planning, parents first. refresh reads the drive again (downloads that just landed).
func renameTreeOf(ctx context.Context, reqPath string, refresh bool) ([]renameTreeFolder, error) {
	folders := []renameTreeFolder{{Path: reqPath, Depth: 0}}
	type level struct {
		path  string
		depth int
	}
	queue := []level{{reqPath, 0}}
	for len(queue) > 0 && len(folders) < renameTreeFolders {
		here := queue[0]
		queue = queue[1:]
		objs, err := fs.List(ctx, here.path, &fs.ListArgs{Refresh: refresh})
		if err != nil {
			if here.depth == 0 {
				return nil, err
			}
			if refresh {
				return nil, fmt.Errorf("incomplete organize listing: %v", err)
			}
			continue
		}
		for _, obj := range objs {
			if refresh && obj.IsDir() && !ppeelist.SkipDir(obj.GetName()) && (here.depth+1 > renameTreeDepth || isPrivateOrLockedRealPath(stdpath.Join(here.path, obj.GetName()))) {
				return nil, fmt.Errorf("incomplete organize listing: protected or too deep")
			}
			if !obj.IsDir() || here.depth+1 > renameTreeDepth || ppeelist.SkipDir(obj.GetName()) {
				continue
			}
			queue = append(queue, level{stdpath.Join(here.path, obj.GetName()), here.depth + 1})
		}
		if here.depth == 0 {
			continue
		}
		// Folders with videos or subtitles, ads to clear, or one folder wrapped
		// in them ("潜伏3 (2015)/[DBD-Raws][潜伏3]…/").
		worth, kept, keptDir := false, 0, false
		var childDirs []string
		for _, obj := range objs {
			entry := ppeelist.RenameEntry{Name: obj.GetName(), IsDir: obj.IsDir(), Size: obj.GetSize()}
			if ppeelist.IsJunk(entry) || !obj.IsDir() && ppeelist.RenameWorthy(obj.GetName()) {
				worth = true
			}
			if !ppeelist.IsJunk(entry) {
				kept++
				keptDir = obj.IsDir()
				if keptDir {
					childDirs = append(childDirs, obj.GetName())
				}
			}
		}
		nested := kept == len(childDirs) && ppeelist.SeasonContainer(stdpath.Base(here.path), childDirs)
		if worth || kept == 1 && keptDir || nested {
			folders = append(folders, renameTreeFolder{Path: here.path, Depth: here.depth, nested: nested})
		}
	}
	if refresh && len(queue) > 0 {
		return nil, fmt.Errorf("incomplete organize listing: folder limit")
	}
	return folders, nil
}

type renameApplyItem struct {
	Old string `json:"old"`
	New string `json:"new"`
	// Into: then move it into this folder here (made when missing).
	Into string `json:"into,omitempty"`
}

type renameApplyReq struct {
	Path     string            `json:"path"`
	Password string            `json:"password"`
	Items    []renameApplyItem `json:"items"`
	Folder   string            `json:"folder"` // the folder's new name, empty to keep it
	// Subject: what the plan named the folder after, so its new name gets that poster.
	Subject *ppeelist.RenameInherit `json:"subject"`
	// Remove: ads and leftovers the plan found (each must still look like one).
	Remove []string `json:"remove"`
	// Unwrap: a folder here wrapped around the film; its contents move up here and it goes.
	Unwrap []string `json:"unwrap"`
	// Up: another season's folder here goes up into the series' folder above.
	Up []string `json:"up"`
	// Batch: the 整理 run these changes belong to, to put it back later (rename/undo).
	Batch string `json:"batch"`
}

type renameResult struct {
	Old      string `json:"old"`
	New      string `json:"new"`
	Error    string `json:"error,omitempty"`
	Undoable bool   `json:"undoable,omitempty"`
}

// PpeelistRenameApply: POST /api/tgvio/rename/apply {path, items, folder} renames
// the chosen objects, one after another with a short pause (renames are drive
// writes), then the folder itself. Each row reports on its own.
func PpeelistRenameApply(c *gin.Context) {
	var req renameApplyReq
	if err := c.ShouldBindJSON(&req); err != nil || len(req.Items) > 2000 {
		common.ErrorStrResp(c, "give up to 2000 renames", 400)
		return
	}
	reqPath, ok := renameFolder(c, req.Path, req.Password)
	if !ok {
		return
	}
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	if len(req.Remove) > 0 && !user.CanRemove() || len(req.Unwrap) > 0 && (!user.CanMove() || !user.CanRemove()) || len(req.Up) > 0 && !user.CanMove() {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return
	}
	paths := []string{reqPath}
	if req.Folder != "" || len(req.Up) > 0 {
		if isLibraryRoot(reqPath) || !posters().InLibrary(stdpath.Dir(reqPath)) || !user.Sees(stdpath.Dir(reqPath)) {
			common.ErrorResp(c, errs.PermissionDenied, 403)
			return
		}
		paths = append(paths, stdpath.Dir(reqPath))
	}
	release, ok := acquireOrganize(paths, manualOwner(user.ID, req.Batch), req.Batch != "")
	if !ok {
		common.ErrorStrResp(c, "这个文件夹正在整理或撤销，等它做完再试", 409)
		return
	}
	defer release()
	// Once started, a run goes to its end: a page closed or a connection
	// dropped halfway must not leave half a release moved up.
	ctx := context.WithValue(context.WithoutCancel(c.Request.Context()), organizePasswordKey{}, req.Password)
	results := make([]renameResult, 0, len(req.Items)+len(req.Remove)+len(req.Unwrap)+1)
	for _, name := range req.Remove {
		result := renameResult{Old: name}
		if err := removeJunk(ctx, reqPath, name); err != nil {
			result.Error = err.Error()
		} else {
			record(req.Batch, user.ID, nil, 1)
		}
		results = append(results, result)
		time.Sleep(250 * time.Millisecond)
	}
	upFailed := false
	for _, name := range req.Up {
		result := renameResult{Old: name}
		if err := moveUp(ctx, reqPath, name); err != nil {
			result.Error = err.Error()
			upFailed = true
		} else {
			result.Undoable = record(req.Batch, user.ID, &journalOp{Op: "up", Dir: reqPath, Old: name}, 0)
		}
		results = append(results, result)
		time.Sleep(time.Second)
	}
	if len(req.Up) > 0 && !upFailed && user.CanRemove() && !isLibraryRoot(reqPath) {
		_ = removeEmptyOrganizeDir(ctx, reqPath)
	}
	for _, name := range req.Unwrap {
		result := renameResult{Old: name}
		moved, err := unwrapFolder(ctx, reqPath, name)
		if err != nil {
			result.Error = err.Error()
		}
		if len(moved) > 0 {
			result.Undoable = record(req.Batch, user.ID, &journalOp{Op: "unwrap", Dir: reqPath, Old: name, Moved: moved}, 0)
		}
		results = append(results, result)
	}
	for i, item := range req.Items {
		if i > 0 {
			time.Sleep(250 * time.Millisecond)
		}
		result := renameResult{Old: item.Old, New: item.New}
		if item.Into != "" && !user.CanMove() {
			result.Error = errs.PermissionDenied.Error()
		} else if err := placeFile(ctx, reqPath, item.Old, item.New, item.Into); err != nil {
			result.Error = err.Error()
		} else {
			result.Undoable = record(req.Batch, user.ID, placedOp(reqPath, item.Old, item.New, item.Into), 0)
		}
		results = append(results, result)
	}
	finalPath := reqPath
	if folder := strings.TrimSpace(req.Folder); folder != "" && folder != stdpath.Base(reqPath) {
		result := renameResult{Old: stdpath.Base(reqPath), New: folder}
		if strings.Contains(folder, "/") && !user.CanMove() { // into the series' folder: a move
			result.Error = errs.PermissionDenied.Error()
		} else if moved, err := renameFolderTo(ctx, reqPath, folder, req.Subject); err != nil {
			result.Error = err.Error()
		} else {
			finalPath = moved
			result.Undoable = record(req.Batch, user.ID, &journalOp{Op: "folder", Dir: stdpath.Dir(reqPath), Old: stdpath.Base(reqPath), New: folder}, 0)
		}
		results = append(results, result)
	}
	shown, _ := user.ShowPath(finalPath)
	common.SuccessResp(c, gin.H{"results": results, "path": shown})
}

// removeJunk deletes an ad or leftover file in dir, checked again here: only
// what the planner calls junk (a small text file or link, a leftover) goes.
func removeJunk(ctx context.Context, dir, name string) error {
	if err := checkRelativePath(name); err != nil || strings.Contains(name, "/") {
		return fmt.Errorf("not a name here")
	}
	user, _ := ctx.Value(conf.UserKey).(*model.User)
	if user == nil || !user.CanRemove() {
		return errs.PermissionDenied
	}
	if err := organizeWritable(ctx, dir, stdpath.Join(dir, name)); err != nil {
		return err
	}
	obj, err := fs.Get(ctx, stdpath.Join(dir, name), &fs.GetArgs{NoLog: true})
	if err != nil {
		return err
	}
	if !ppeelist.IsJunk(ppeelist.RenameEntry{Name: obj.GetName(), IsDir: obj.IsDir(), Size: obj.GetSize()}) {
		return fmt.Errorf("[%s] is no ad or leftover", name)
	}
	return fs.Remove(ctx, stdpath.Join(dir, name))
}

// unwrapFolder moves what is in dir/name up into dir, then removes the folder
// once it is empty. Nothing moves when a name is taken in dir already.
// moved: what came up, also when it stopped half way.
func unwrapFolder(ctx context.Context, dir, name string) ([]string, error) {
	return unwrapChecked(ctx, dir, name, nil)
}

func unwrapChecked(ctx context.Context, dir, name string, check func([]model.Obj) bool) (moved []string, err error) {
	if err := checkRelativePath(name); err != nil || strings.Contains(name, "/") {
		return nil, fmt.Errorf("not a name here")
	}
	inner := stdpath.Join(dir, name)
	user, _ := ctx.Value(conf.UserKey).(*model.User)
	if user == nil || !user.CanMove() || !user.CanRemove() {
		return nil, errs.PermissionDenied
	}
	if err := organizeWritable(ctx, dir, inner); err != nil {
		return nil, err
	}
	objs, err := fs.List(ctx, inner, &fs.ListArgs{Refresh: true})
	if err != nil {
		return nil, err
	}
	// An unwrap moves the listed contents, including sidecars. Removing an
	// advertisement is a separate explicit operation, not part of this move.
	if check != nil && !check(objs) {
		return nil, fmt.Errorf("wrapper changed before move")
	}
	if len(objs) == 0 {
		return nil, fmt.Errorf("nothing to unwrap")
	}
	for _, obj := range objs {
		if err := organizeWritable(ctx, stdpath.Join(inner, obj.GetName()), stdpath.Join(dir, obj.GetName())); err != nil {
			return nil, err
		}
		if obj.GetName() == name {
			return nil, fmt.Errorf("[%s] holds a folder of its own name", name)
		}
		existing, err := optionalOrganizeObj(ctx, stdpath.Join(dir, obj.GetName()))
		if err != nil {
			return nil, err
		}
		if existing != nil {
			return nil, fmt.Errorf("[%s] already exists", obj.GetName())
		}
	}
	for i, obj := range objs {
		if i > 0 {
			time.Sleep(time.Second) // 115 moves folders in the background, one after another
		}
		dstPath := stdpath.Join(dir, obj.GetName())
		existing, err := optionalOrganizeObj(ctx, dstPath)
		if err != nil {
			return moved, err
		}
		if existing != nil {
			return moved, fmt.Errorf("[%s] already exists", obj.GetName())
		}
		if err := moveRetrying(ctx, stdpath.Join(inner, obj.GetName()), dir); err != nil {
			return moved, err
		}
		posters().Moved(inner, dir, obj.GetName())
		moved = append(moved, obj.GetName())
	}
	return moved, removeEmptyOrganizeDir(ctx, inner)
}

// renameIn renames dir/oldName to newName (never over another object) and
// moves its poster record along.
func renameIn(ctx context.Context, dir, oldName, newName string) error {
	if err := checkRelativePath(oldName); err != nil {
		return err
	}
	if err := checkRelativePath(newName); err != nil {
		return err
	}
	if strings.TrimSpace(newName) == "" || oldName == newName {
		return fmt.Errorf("nothing to rename")
	}
	if err := organizeWritable(ctx, dir, stdpath.Join(dir, oldName), stdpath.Join(dir, newName)); err != nil {
		return err
	}
	if err := requireVacant(ctx, stdpath.Join(dir, newName)); err != nil {
		return err
	}
	if err := fs.Rename(ctx, stdpath.Join(dir, oldName), newName); err != nil {
		return err
	}
	posters().Renamed(dir, oldName, newName, dir)
	return nil
}

// optionalOrganizeObj fails closed on drive errors. Only a confirmed missing
// object means a name is available; never infer that from a nil result alone.
func optionalOrganizeObj(ctx context.Context, path string) (model.Obj, error) {
	obj, err := fs.Get(ctx, path, &fs.GetArgs{NoLog: true})
	if errs.IsObjectNotFound(err) {
		return nil, nil
	}
	if err == nil && obj == nil {
		return nil, fmt.Errorf("could not verify [%s]", path)
	}
	return obj, err
}

// Use a driver listing, not the user's filtered view, to establish emptiness.
// A hidden or unreadable child must not make a recursive Remove look safe.
func removeEmptyOrganizeDir(ctx context.Context, path string) error {
	if len(op.GetStorageVirtualFilesByPath(path)) != 0 {
		return fmt.Errorf("folder is not empty")
	}
	storage, actual, err := op.GetStorageAndActualPath(path)
	if err != nil {
		return err
	}
	if storage == nil || actual == "/" {
		return fmt.Errorf("cannot remove a storage root")
	}
	children, err := op.List(ctx, storage, actual, model.ListArgs{Refresh: true, SkipHook: true})
	if err != nil {
		return err
	}
	if len(children) != 0 {
		return fmt.Errorf("folder is not empty")
	}
	return fs.Remove(ctx, path)
}

func requireVacant(ctx context.Context, path string) error {
	obj, err := optionalOrganizeObj(ctx, path)
	if err != nil {
		return err
	}
	if obj != nil {
		return fmt.Errorf("file [%s] exists", path)
	}
	return nil
}

// Renaming, including manual and undo operations, never implicitly merges
// directories. Merging contents requires a separate explicit workflow.
func renameFolderTo(ctx context.Context, path, name string, subject *ppeelist.RenameInherit) (string, error) {
	// "剧名 (年份)/剧名 第二季 (年份)": a season's folder lying in the library
	// goes into its series' folder (made when missing), as a tree.
	if box, leaf, ok := strings.Cut(name, "/"); ok {
		return nestFolder(ctx, path, box, leaf, subject)
	}
	parent, old := stdpath.Dir(path), stdpath.Base(path)
	if err := checkRelativePath(name); err != nil {
		return "", err
	}
	if strings.TrimSpace(name) == "" || name == old {
		return "", fmt.Errorf("nothing to rename")
	}
	moved := stdpath.Join(parent, name)
	if err := organizeWritable(ctx, parent, path, moved); err != nil {
		return "", err
	}
	if err := requireVacant(ctx, moved); err != nil {
		return "", err
	}
	if err := fs.Rename(ctx, path, name); err != nil {
		return "", err
	}
	store := posters()
	if subject != nil && subject.ID > 0 && (subject.Kind == "tv" || subject.Kind == "movie") {
		store.RenamedAs(ctx, parent, old, name, parent, *subject)
	} else {
		store.Renamed(parent, old, name, parent)
	}
	store.RenamedDir(path, moved)
	return moved, nil
}

// moveUp moves dir/name into the folder above dir (another season's folder
// that landed inside a season's), never over another object.
func moveUp(ctx context.Context, dir, name string) error {
	if err := checkRelativePath(name); err != nil || strings.Contains(name, "/") || strings.TrimSpace(name) == "" {
		return fmt.Errorf("not a name here")
	}
	up := stdpath.Dir(dir)
	srcPath := stdpath.Join(dir, name)
	dstPath := stdpath.Join(up, name)
	if err := organizeWritable(ctx, dir, up, srcPath, dstPath); err != nil {
		return err
	}
	existing, err := optionalOrganizeObj(ctx, dstPath)
	if err != nil {
		return err
	}
	if existing != nil {
		return fmt.Errorf("[%s] already exists", name)
	}
	if err := moveRetrying(ctx, srcPath, up); err != nil {
		return err
	}
	posters().Moved(dir, up, name)
	posters().RenamedDir(srcPath, dstPath)
	return nil
}

// nestFolder renames path to leaf and moves it into the folder box beside it
// without implicitly merging into an existing destination folder.
func nestFolder(ctx context.Context, path, box, leaf string, subject *ppeelist.RenameInherit) (string, error) {
	parent, old := stdpath.Dir(path), stdpath.Base(path)
	for _, n := range []string{box, leaf} {
		if err := checkRelativePath(n); err != nil || strings.Contains(n, "/") || strings.TrimSpace(n) == "" {
			return "", fmt.Errorf("not a name here")
		}
	}
	if strings.EqualFold(box, old) {
		return "", fmt.Errorf("a folder cannot go into itself")
	}
	folder := stdpath.Join(parent, box)
	if err := organizeWritable(ctx, path, parent, folder, stdpath.Join(folder, leaf)); err != nil {
		return "", err
	}
	if obj, err := optionalOrganizeObj(ctx, folder); err != nil {
		return "", err
	} else if obj == nil {
		if err := fs.MakeDir(ctx, folder); err != nil {
			return "", err
		}
	} else if !obj.IsDir() {
		return "", fmt.Errorf("file [%s] exists", box)
	}
	if err := requireVacant(ctx, stdpath.Join(folder, leaf)); err != nil {
		return "", err
	}
	at := path
	if leaf != old {
		moved, err := renameFolderTo(ctx, path, leaf, subject)
		if err != nil {
			return "", err
		}
		at = moved
	}
	if err := moveRetrying(ctx, at, folder); err != nil {
		return "", err
	}
	posters().Moved(parent, folder, leaf)
	final := stdpath.Join(folder, leaf)
	posters().RenamedDir(at, final)
	return final, nil
}

// placeFile renames dir/oldName to newName and, with into, moves it into the
// folder dir/into (made when missing), never over another object.
func placeFile(ctx context.Context, dir, oldName, newName, into string) error {
	if into == "" {
		return renameIn(ctx, dir, oldName, newName)
	}
	for _, name := range []string{oldName, newName, into} {
		if err := checkRelativePath(name); err != nil || strings.Contains(name, "/") || strings.TrimSpace(name) == "" {
			return fmt.Errorf("not a name here")
		}
	}
	folder := stdpath.Join(dir, into)
	if err := organizeWritable(ctx, dir, stdpath.Join(dir, oldName), folder, stdpath.Join(folder, newName)); err != nil {
		return err
	}
	if obj, err := optionalOrganizeObj(ctx, folder); err != nil {
		return err
	} else if obj == nil {
		if err := fs.MakeDir(ctx, folder); err != nil {
			return err
		}
	} else if !obj.IsDir() {
		return fmt.Errorf("file [%s] exists", into)
	}
	if err := requireVacant(ctx, stdpath.Join(folder, newName)); err != nil {
		return err
	}
	if oldName != newName {
		if err := renameIn(ctx, dir, oldName, newName); err != nil {
			return err
		}
	}
	if err := moveRetrying(ctx, stdpath.Join(dir, newName), folder); err != nil {
		return err
	}
	posters().Moved(dir, folder, newName)
	posters().NameFolderAs(dir, into, newName)
	return nil
}

// moveRetrying moves src into dst; while 115 is still busy with an earlier move
// ("移动[…]操作尚未执行完成，请稍后再试", errno 990009) it waits and tries again.
func moveRetrying(ctx context.Context, src, dst string) error {
	for wait := 3 * time.Second; ; wait *= 2 {
		if err := requireVacant(ctx, stdpath.Join(dst, stdpath.Base(src))); err != nil {
			return err
		}
		_, err := fs.Move(ctx, src, dst)
		if err == nil || wait > 48*time.Second || !(strings.Contains(err.Error(), "990009") || strings.Contains(err.Error(), "尚未执行完成")) {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(wait):
		}
	}
}

const maxLocalByteCompareSize = 32 << 20 // 32 MiB

type organizePasswordKey struct{}

// Folder-wide operations can cross into a different metadata policy. Recheck
// the actual paths, not just the initially opened folder.
func organizeWritable(ctx context.Context, paths ...string) error {
	user, _ := ctx.Value(conf.UserKey).(*model.User)
	if user == nil {
		return errs.PermissionDenied
	}
	password, _ := ctx.Value(organizePasswordKey{}).(string)
	for _, p := range paths {
		if !user.Sees(p) {
			return errs.PermissionDenied
		}
		meta, err := op.GetNearestMeta(p)
		if err != nil && !errors.Is(errors.Cause(err), errs.MetaNotFound) {
			return err
		}
		if !webCanAccess(user, meta, p, password) || !common.CanWrite(user, meta, p) {
			return errs.PermissionDenied
		}
	}
	return nil
}

func validHexDigest(raw string, width int) (string, bool) {
	s := strings.TrimSpace(raw)
	if len(s) != width {
		return "", false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		isHex := (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')
		if !isHex {
			return "", false
		}
	}
	return strings.ToLower(s), true
}

func localFilesIdentical(pathA, pathB string, expectedSize int64) bool {
	if pathA == "" || pathB == "" || filepath.Clean(pathA) == filepath.Clean(pathB) {
		return false
	}
	fa, err := os.Open(pathA)
	if err != nil {
		return false
	}
	defer fa.Close()
	fb, err := os.Open(pathB)
	if err != nil {
		return false
	}
	defer fb.Close()
	sa, err := fa.Stat()
	if err != nil || !sa.Mode().IsRegular() || sa.Size() != expectedSize {
		return false
	}
	sb, err := fb.Stat()
	if err != nil || !sb.Mode().IsRegular() || sb.Size() != expectedSize {
		return false
	}
	bufA := make([]byte, 32*1024)
	bufB := make([]byte, 32*1024)
	for {
		nA, errA := io.ReadFull(fa, bufA)
		nB, errB := io.ReadFull(fb, bufB)
		if nA != nB || !bytes.Equal(bufA[:nA], bufB[:nB]) {
			return false
		}
		if errA == io.EOF && errB == io.EOF {
			return true
		}
		if (errA == io.ErrUnexpectedEOF || errA == nil) && errB == errA {
			if errA == io.ErrUnexpectedEOF {
				return true
			}
			continue
		}
		if errA != nil || errB != nil {
			return false
		}
	}
}

// objsHaveVerifiedSameContent reports whether two non-directory objects of identical
// non-zero size are proven to have identical file content via strong digests or
// (for small Local storage files without digests) direct byte-for-byte comparison.
func objsHaveVerifiedSameContent(srcDir, dstDir string, a, b model.Obj) bool {
	if a == nil || b == nil || a.IsDir() || b.IsDir() {
		return false
	}
	size := a.GetSize()
	if size <= 0 || size != b.GetSize() {
		return false
	}
	ha, hb := a.GetHash(), b.GetHash()
	matchedHash := false
	for _, ht := range []*utils.HashType{utils.SHA256, utils.SHA1, utils.MD5} {
		da, okA := validHexDigest(ha.GetHash(ht), ht.Width)
		db, okB := validHexDigest(hb.GetHash(ht), ht.Width)
		if okA && okB {
			if da != db {
				return false
			}
			matchedHash = true
		}
	}
	if matchedHash {
		return true
	}
	if size <= maxLocalByteCompareSize {
		sA, _, errA := op.GetStorageAndActualPath(srcDir)
		sB, _, errB := op.GetStorageAndActualPath(dstDir)
		if errA == nil && errB == nil && sA != nil && sB != nil &&
			sA.Config().Name == "Local" && sB.Config().Name == "Local" {
			return localFilesIdentical(a.GetPath(), b.GetPath(), size)
		}
	}
	return false
}

// mergeDirIntoExisting safely merges contents of srcDir into an already-existing dstDir:
// preserves unique files, moves non-conflicting entries, recursively
// merges subdirectories, removes verified identical duplicates (only when content hashes or
// local bytes match and caller has remove permission), and renames unverified/differing collisions
// so zero unique media is lost. Removes srcDir once empty if caller has remove permission.
func mergeDirIntoExisting(ctx context.Context, srcDir, dstDir string) error {
	srcDir = stdpath.Clean(srcDir)
	dstDir = stdpath.Clean(dstDir)
	srcKey, dstKey := strings.ToLower(srcDir), strings.ToLower(dstDir)
	if srcKey == dstKey || strings.HasPrefix(dstKey, srcKey+"/") || strings.HasPrefix(srcKey, dstKey+"/") {
		return fmt.Errorf("cannot merge folder into itself")
	}
	user, _ := ctx.Value(conf.UserKey).(*model.User)
	if user == nil || !user.CanMove() || !user.CanRename() || !user.Sees(srcDir) || !user.Sees(dstDir) {
		return errs.PermissionDenied
	}
	if err := organizeWritable(ctx, srcDir, dstDir, stdpath.Dir(srcDir)); err != nil {
		return err
	}
	canRemove := user.CanRemove()
	srcObjs, err := fs.List(ctx, srcDir, &fs.ListArgs{Refresh: true})
	if err != nil {
		return err
	}
	dstObjs, err := fs.List(ctx, dstDir, &fs.ListArgs{Refresh: true})
	if err != nil {
		return err
	}
	dstByLower := make(map[string]model.Obj, len(dstObjs))
	for _, o := range dstObjs {
		key := strings.ToLower(o.GetName())
		if _, duplicate := dstByLower[key]; duplicate {
			return fmt.Errorf("ambiguous destination name [%s]", o.GetName())
		}
		dstByLower[key] = o
	}
	for _, obj := range srcObjs {
		name := obj.GetName()
		srcChild := stdpath.Join(srcDir, name)
		if err := organizeWritable(ctx, srcChild, stdpath.Join(dstDir, name)); err != nil {
			return err
		}
		// A merge is not a cleanup request. Preserve unique files, including
		// notes or advertisements the caller never chose to delete.
		existing, conflict := dstByLower[strings.ToLower(name)]
		if !conflict {
			if err := moveRetrying(ctx, srcChild, dstDir); err != nil {
				return err
			}
			dstByLower[strings.ToLower(name)] = obj
			posters().Moved(srcDir, dstDir, name)
			if obj.IsDir() {
				posters().RenamedDir(srcChild, stdpath.Join(dstDir, name))
			}
			time.Sleep(250 * time.Millisecond)
			continue
		}
		if obj.IsDir() && existing.IsDir() {
			if err := mergeDirIntoExisting(ctx, srcChild, stdpath.Join(dstDir, existing.GetName())); err != nil {
				return err
			}
			continue
		}
		if !obj.IsDir() && !existing.IsDir() {
			if canRemove && objsHaveVerifiedSameContent(srcDir, dstDir, obj, existing) {
				if err := fs.Remove(ctx, srcChild); err != nil {
					return err
				}
				time.Sleep(200 * time.Millisecond)
				continue
			}
			ext := stdpath.Ext(name)
			stem := strings.TrimSuffix(name, ext)
			alt := ""
			for n := 1; n < 1000; n++ {
				cand := stem + " - 保留版" + ext
				if n > 1 {
					cand = fmt.Sprintf("%s - 保留版%d%s", stem, n, ext)
				}
				if _, taken := dstByLower[strings.ToLower(cand)]; !taken {
					resSrc, err := optionalOrganizeObj(ctx, stdpath.Join(srcDir, cand))
					if err != nil {
						return err
					}
					resDst, err := optionalOrganizeObj(ctx, stdpath.Join(dstDir, cand))
					if err != nil {
						return err
					}
					if resSrc == nil && resDst == nil {
						alt = cand
						break
					}
				}
			}
			if alt == "" {
				return fmt.Errorf("too many colliding copies for [%s]", name)
			}
			if err := renameIn(ctx, srcDir, name, alt); err != nil {
				return err
			}
			if err := moveRetrying(ctx, stdpath.Join(srcDir, alt), dstDir); err != nil {
				return err
			}
			posters().Moved(srcDir, dstDir, alt)
			dstByLower[strings.ToLower(alt)] = obj
			time.Sleep(250 * time.Millisecond)
			continue
		}
		return fmt.Errorf("file/folder type mismatch for [%s]", name)
	}
	if canRemove {
		if err := removeEmptyOrganizeDir(ctx, srcDir); err != nil {
			return err
		}
		posters().RenamedDir(srcDir, dstDir)
	}
	return nil
}

// placedOp is what placeFile did, for the journal.
func placedOp(dir, oldName, newName, into string) *journalOp {
	if into == "" {
		return &journalOp{Op: "rename", Dir: dir, Old: oldName, New: newName}
	}
	return &journalOp{Op: "place", Dir: dir, Old: oldName, New: newName, Into: into}
}
