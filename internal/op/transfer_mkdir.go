package op

import (
	"context"
	"errors"
	stdpath "path"
	"strings"

	"github.com/OpenListTeam/OpenList/v4/internal/driver"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/pkg/utils"
)

// MakeDirNoReplace creates a single exact collection. Permissions for the
// requested storage namespace must already have been checked by the caller.
func MakeDirNoReplace(ctx context.Context, storage driver.Driver, actualPath string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if !validCopyCollectionPath(actualPath) || actualPath == "/" {
		return errs.RelativePath
	}
	exclusive, ok := storage.(interface {
		MakeDirNoReplace(context.Context, model.Obj, string) error
	})
	if !ok || storage.Config().OnlyIndices {
		return errs.NotSupport
	}
	dir, name := stdpath.Dir(actualPath), stdpath.Base(actualPath)
	check := NewTransferConflictCheck(utils.GetFullPath(storage.GetStorage().MountPath, dir))
	existing, err := check.lookup(ctx, name, storage)
	if err != nil {
		return copyCollectionError(err)
	}
	if existing != nil {
		return errs.ObjectAlreadyExists
	}
	parent, err := transferPutParent(ctx, storage, dir)
	if err != nil {
		return copyCollectionError(err)
	}
	if parent == nil || !parent.IsDir() {
		return errs.NotFolder
	}
	if model.ObjHasMask(parent, model.NoWrite|model.Virtual) {
		return errs.PermissionDenied
	}
	if err := exclusive.MakeDirNoReplace(ctx, parent, name); err != nil {
		return copyCollectionError(err)
	}
	Cache.DeleteDirectory(storage, dir)
	Cache.DeleteDirectoryTree(storage, actualPath)
	return nil
}

// CheckEmptyCopyDirectory is a bounded, supported-driver-only source probe.
// It cannot certify a live directory will remain empty after the check.
func CheckEmptyCopyDirectory(ctx context.Context, storage driver.Driver, actualPath string) (bool, error) {
	if err := ctx.Err(); err != nil {
		return false, err
	}
	if !validCopyCollectionPath(actualPath) {
		return false, errs.RelativePath
	}
	checker, ok := storage.(interface {
		CheckEmptyCopyDirectory(context.Context, model.Obj) (bool, error)
	})
	if !ok {
		return false, errs.NotSupport
	}
	raw := utils.GetFullPath(storage.GetStorage().MountPath, actualPath)
	members := getStoragesByPath(raw)
	if len(members) != 1 || members[0].GetStorage() != storage.GetStorage() {
		return false, errs.TransferTargetUnverified
	}
	if len(GetStorageVirtualFilesByPath(raw)) != 0 {
		return false, nil
	}
	source, err := transferPutParent(ctx, storage, actualPath)
	if err != nil {
		return false, copyCollectionError(err)
	}
	if source == nil || !source.IsDir() || model.ObjHasMask(source, model.Virtual) {
		return false, errs.NotFolder
	}
	empty, err := checker.CheckEmptyCopyDirectory(ctx, source)
	if err != nil {
		return false, copyCollectionError(err)
	}
	return empty, nil
}

// Don't put a driver error that includes a physical OS path in a DAV response.
func copyCollectionError(err error) error {
	for _, reason := range []error{context.Canceled, context.DeadlineExceeded, errs.ObjectAlreadyExists, errs.ObjectNotFound, errs.NotFolder,
		errs.NotSupport, errs.PermissionDenied, errs.RelativePath, errs.StorageNotInit} {
		if errors.Is(err, reason) {
			return reason
		}
	}
	return errs.TransferTargetUnverified
}

func validCopyCollectionPath(path string) bool {
	return strings.HasPrefix(path, "/") && path == stdpath.Clean(path) && !strings.ContainsAny(path, "\\\x00")
}
