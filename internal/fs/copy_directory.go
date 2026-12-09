package fs

import (
	"context"
	"fmt"
	"os"
	stdpath "path"
	"path/filepath"
	"strings"

	"github.com/OpenListTeam/OpenList/v4/internal/driver"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/task_group"
	"github.com/OpenListTeam/OpenList/v4/pkg/utils"
	"github.com/pkg/errors"
)

const copyDirectoryDepthLimit = 128

var errDirectoryMergeSkip = errors.New("existing file skipped in directory merge")

func validDirectoryCopyName(name string) bool {
	return name != "" && name != "." && name != ".." && !strings.ContainsAny(name, "/\\\x00")
}

// Resolve the configured Local root, but refuse to follow links below it.
// Other drivers may not expose host paths; for them the virtual containment,
// directory IDs (where available) and depth bound protect the traversal.
func localDirectoryCopyPath(storage driver.Driver, actual string, exists bool) (string, error) {
	if storage.Config().Name != "Local" {
		return "", nil
	}
	rootStorage, ok := storage.(driver.IRootPath)
	if !ok {
		return "", errors.New("could not verify the Local directory root")
	}
	root, err := filepath.EvalSymlinks(rootStorage.GetRootPath())
	if err != nil {
		return "", errors.WithMessage(err, "could not verify the Local directory root")
	}
	relative := strings.TrimPrefix(utils.FixAndCleanPath(actual), "/")
	if relative == "" {
		return root, nil
	}
	current := root
	parts := strings.Split(relative, "/")
	for _, part := range parts {
		if !validDirectoryCopyName(part) || filepath.VolumeName(part) != "" {
			return "", errors.New("could not verify a Local directory copy path")
		}
	}
	for i, part := range parts {
		current = filepath.Join(current, part)
		info, err := os.Lstat(current)
		if err != nil {
			if !exists && os.IsNotExist(err) {
				return filepath.Join(append([]string{current}, parts[i+1:]...)...), nil
			}
			return "", errors.WithMessage(err, "could not verify a Local directory copy path")
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return "", errors.New("directory copies do not follow Local symbolic links")
		}
		if !info.IsDir() && (i != len(parts)-1 || !info.Mode().IsRegular()) {
			return "", errors.New("directory copy encountered a non-regular Local entry")
		}
	}
	return current, nil
}

func localCopyPathInside(parent, child string) bool {
	rel, err := filepath.Rel(parent, child)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

func (t *FileTransferTask) runDirectoryCopy(ctx context.Context, src model.Obj) error {
	t.directoryTask = true
	target := stdpath.Join(t.DstActualPath, src.GetName())
	err := t.checkDirectoryCopyRoot(src, target)
	if err == nil {
		var children map[string]model.Obj
		children, err = listDirectoryCopyTarget(ctx, t.DstStorage, t.DstActualPath)
		if err == nil {
			walk := directoryCopyWalk{task: t, activeIDs: make(map[string]bool)}
			err = walk.folder(ctx, src, t.SrcActualPath, target, children[src.GetName()], 0)
		}
	}
	if err != nil {
		t.Status = "directory copy stopped"
		if t.DirectoryCopyStarted {
			t.Status += "; the destination may be partial"
			return errors.WithMessage(err, t.Status)
		}
		return err
	}
	t.Status = "directory copy completed"
	t.SetProgress(100)
	return nil
}

func (t *FileTransferTask) checkDirectoryCopyRoot(source model.Obj, target string) error {
	if !validDirectoryCopyName(source.GetName()) {
		return errors.New("directory copy got an invalid source name")
	}
	if t.SrcStorage.GetStorage() == t.DstStorage.GetStorage() {
		sourcePath := utils.FixAndCleanPath(t.SrcActualPath)
		targetPath := utils.FixAndCleanPath(target)
		if sourcePath == "/" || sourcePath == targetPath || strings.HasPrefix(targetPath, sourcePath+"/") {
			return errors.New("cannot copy a directory into itself")
		}
	}
	srcLocal, err := localDirectoryCopyPath(t.SrcStorage, t.SrcActualPath, true)
	if err != nil {
		return err
	}
	dstLocal, err := localDirectoryCopyPath(t.DstStorage, target, false)
	if err != nil {
		return err
	}
	if srcLocal != "" && dstLocal != "" && localCopyPathInside(srcLocal, dstLocal) {
		return errors.New("cannot copy a directory into itself through another Local mount")
	}
	return nil
}

// Keep a full fresh directory snapshot for absence checks. op.Get can use
// directory caches and some drivers don't preserve list errors in a lookup.
func listDirectoryCopyTarget(ctx context.Context, storage driver.Driver, folder string) (map[string]model.Obj, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	children, err := op.List(ctx, storage, folder, model.ListArgs{Refresh: true, SkipHook: true})
	if err != nil {
		return nil, errors.WithMessagef(err, "could not check directory copy destination [%s]", folder)
	}
	byName := make(map[string]model.Obj, len(children))
	for _, child := range children {
		if child == nil || !validDirectoryCopyName(child.GetName()) || byName[child.GetName()] != nil {
			return nil, errors.Errorf("could not unambiguously check destination [%s]", folder)
		}
		byName[child.GetName()] = child
	}
	return byName, ctx.Err()
}

func (t *FileTransferTask) directoryCopyTarget(ctx context.Context, path string, known model.Obj) (model.Obj, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if _, err := localDirectoryCopyPath(t.DstStorage, path, false); err != nil {
		return nil, err
	}
	if known != nil {
		return known, nil
	}
	if strict, ok := t.DstStorage.(interface {
		LookupTransferEntry(context.Context, string) (model.Obj, error)
	}); ok {
		return strict.LookupTransferEntry(ctx, path)
	}
	if getter, ok := t.DstStorage.(driver.Getter); ok {
		found, err := getter.Get(ctx, path)
		if err == nil && found != nil {
			return found, ctx.Err()
		}
		if err == nil || (!errs.IsObjectNotFound(err) && !errs.IsNotImplementError(err) && !errs.IsNotSupportError(err)) {
			if err == nil {
				err = errs.TransferTargetUnverified
			}
			return nil, errors.WithMessagef(err, "could not check directory copy target [%s]", path)
		}
	}
	// Non-native lookup is only a second opportunity to detect presence.
	// op.Get can turn failed listings into "not found"; verified absence
	// for these drivers relies on the earlier fresh parent listing, not
	// on this cache-aware lookup. Neither check is an atomic no-replace.
	found, err := op.Get(ctx, t.DstStorage, path, true)
	if err != nil && !errs.IsObjectNotFound(err) {
		return nil, errors.WithMessagef(err, "could not check directory copy target [%s]", path)
	}
	return found, ctx.Err()
}

type directoryCopyWalk struct {
	task      *FileTransferTask
	activeIDs map[string]bool
	copied    int
}

func (w *directoryCopyWalk) folder(ctx context.Context, obj model.Obj, source, target string, known model.Obj, depth int) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if depth >= copyDirectoryDepthLimit {
		return errors.New("directory copy exceeded its maximum nesting depth")
	}
	t := w.task
	if _, err := localDirectoryCopyPath(t.SrcStorage, source, true); err != nil {
		return err
	}
	if _, ok := t.SrcStorage.(driver.IRootId); ok && obj.GetID() != "" {
		if w.activeIDs[obj.GetID()] {
			return errors.New("directory copy encountered a repeated directory identity")
		}
		w.activeIDs[obj.GetID()] = true
		defer delete(w.activeIDs, obj.GetID())
	}
	var children []model.Obj
	var err error
	if complete, ok := t.SrcStorage.(interface {
		ListForCompleteDirectoryCopy(context.Context, model.Obj, string) ([]model.Obj, error)
	}); ok {
		// The normal Local browsing list can omit hidden entries, and op.List
		// can share a browsing result with another request. A dedicated read
		// checks completeness without disclosing excluded entry names.
		children, err = complete.ListForCompleteDirectoryCopy(ctx, obj, utils.GetFullPath(t.SrcStorageMp, source))
	} else {
		children, err = op.List(ctx, t.SrcStorage, source, model.ListArgs{Refresh: true, SkipHook: true})
	}
	if err != nil {
		return errors.WithMessagef(err, "failed list source directory [%s]", source)
	}
	names := make(map[string]bool, len(children))
	for _, child := range children {
		if child == nil || !validDirectoryCopyName(child.GetName()) || names[child.GetName()] {
			return errors.Errorf("directory [%s] returned an invalid or ambiguous child name", source)
		}
		names[child.GetName()] = true
	}
	existing, err := t.directoryCopyTarget(ctx, target, known)
	if err != nil {
		return err
	}
	if existing != nil && (t.TaskType != merge || !existing.IsDir()) {
		return errors.Errorf("directory copy found an existing target [%s]; it will not overwrite it", target)
	}

	if !t.DirectoryCopyStarted {
		t.DirectoryCopyStarted = true
		t.Persist()
	}
	t.Status = directoryCopyStatus(w.copied)
	if err := op.MakeDir(ctx, t.DstStorage, target); err != nil {
		return errors.WithMessagef(err, "failed create directory copy target [%s]", target)
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	task_group.TransferCoordinator.AppendPayload(t.groupID, task_group.DstPathToHook(target))
	if len(children) == 0 {
		return nil
	}
	targetChildren, err := listDirectoryCopyTarget(ctx, t.DstStorage, target)
	if err != nil {
		return err
	}
	for _, child := range children {
		if err := ctx.Err(); err != nil {
			return err
		}
		name := child.GetName()
		childSource, childTarget := stdpath.Join(source, name), stdpath.Join(target, name)
		if child.IsDir() {
			if err := w.folder(ctx, child, childSource, childTarget, targetChildren[name], depth+1); err != nil {
				return err
			}
			continue
		}
		if existing := targetChildren[name]; existing != nil {
			if t.TaskType == merge && !existing.IsDir() {
				continue
			}
			return errors.Errorf("directory copy found an existing target [%s]", childTarget)
		}
		if _, err := localDirectoryCopyPath(t.SrcStorage, childSource, true); err != nil {
			return err
		}
		err := t.copyFile(ctx, childSource, target, name, false)
		if errors.Is(err, errDirectoryMergeSkip) {
			continue
		}
		if err != nil {
			return err
		}
		w.copied++
		t.Status = directoryCopyStatus(w.copied)
	}
	return ctx.Err()
}

func directoryCopyStatus(completed int) string {
	return fmt.Sprintf("copying directory (%d files completed)", completed)
}
