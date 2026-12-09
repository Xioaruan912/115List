package local

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
)

// openCopyDirectory binds operations to an existing directory within the
// configured root. Check ordinary symlink paths and pin the final directory
// identity. The standard library's Root also prevents a concurrent link
// change from escaping the configured root.
func (d *Local) openCopyDirectory(ctx context.Context, dir model.Obj) (*os.Root, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if dir == nil || !dir.IsDir() {
		return nil, errs.NotFolder
	}
	rootPath, dirPath := d.GetRootPath(), dir.GetPath()
	if !filepath.IsAbs(rootPath) || !filepath.IsAbs(dirPath) {
		return nil, errs.TransferTargetUnverified
	}
	relative, err := filepath.Rel(rootPath, dirPath)
	if err != nil || !filepath.IsLocal(relative) {
		return nil, errs.TransferTargetUnverified
	}
	root, err := os.OpenRoot(rootPath)
	if err != nil {
		return nil, errs.TransferTargetUnverified
	}
	if relative == "." {
		return root, nil
	}
	defer root.Close()
	var observed os.FileInfo
	current := ""
	for _, segment := range strings.Split(relative, string(filepath.Separator)) {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		current = filepath.Join(current, segment)
		observed, err = root.Lstat(current)
		if errors.Is(err, os.ErrNotExist) {
			return nil, errs.ObjectNotFound
		}
		if err != nil || observed.Mode()&os.ModeSymlink != 0 {
			return nil, errs.TransferTargetUnverified
		}
		if !observed.IsDir() {
			return nil, errs.NotFolder
		}
	}
	directory, err := root.OpenRoot(relative)
	if err != nil {
		return nil, errs.TransferTargetUnverified
	}
	pinned, err := directory.Stat(".")
	if err != nil || !os.SameFile(observed, pinned) {
		_ = directory.Close()
		return nil, errs.TransferTargetUnverified
	}
	return directory, nil
}

// MakeDirNoReplace creates exactly one previously absent entry. Never create
// its parents or reuse a pre-existing directory, file or symbolic link.
func (d *Local) MakeDirNoReplace(ctx context.Context, parent model.Obj, name string) error {
	if name == "." || name == ".." || strings.ContainsAny(name, "/\\\x00") || !filepath.IsLocal(name) {
		return errs.RelativePath
	}
	root, err := d.openCopyDirectory(ctx, parent)
	if err != nil {
		return err
	}
	defer root.Close()
	if err := ctx.Err(); err != nil {
		return err
	}
	// Root.Mkdir (mkdirat where available) is exclusive in the pinned
	// parent. It gives the same never-replace semantics as os.Mkdir.
	err = root.Mkdir(name, os.FileMode(d.mkdirPerm))
	switch {
	case err == nil:
		return nil
	case errors.Is(err, os.ErrExist):
		return errs.ObjectAlreadyExists
	case errors.Is(err, os.ErrPermission):
		return errs.PermissionDenied
	default:
		return errs.TransferTargetUnverified
	}
}

// CheckEmptyCopyDirectory is an unfiltered observation. Hidden entries
// count as children but their names are neither returned nor logged.
func (d *Local) CheckEmptyCopyDirectory(ctx context.Context, source model.Obj) (bool, error) {
	root, err := d.openCopyDirectory(ctx, source)
	if err != nil {
		return false, err
	}
	defer root.Close()
	dir, err := root.Open(".")
	if err != nil {
		return false, errs.TransferTargetUnverified
	}
	defer dir.Close()
	if err := ctx.Err(); err != nil {
		return false, err
	}
	names, err := dir.Readdirnames(1)
	if ctxErr := ctx.Err(); ctxErr != nil {
		return false, ctxErr
	}
	if errors.Is(err, io.EOF) {
		return len(names) == 0, nil
	}
	if err != nil || len(names) == 0 {
		return false, errs.TransferTargetUnverified
	}
	return false, nil
}
