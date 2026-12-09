package op

import (
	"context"
	"errors"
	"io/fs"
	"path"
	"strings"

	"github.com/OpenListTeam/OpenList/v4/internal/driver"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/pkg/utils"
)

// TransferConflictCheck probes one destination directory. Use a new checker
// per batch or directory: the observed state is not an atomic write guarantee.
type TransferConflictCheck struct {
	dir     string
	virtual map[string]model.Obj
	listed  map[string]model.Obj
	planned map[string]struct{}
}

func NewTransferConflictCheck(dir string) *TransferConflictCheck {
	return &TransferConflictCheck{dir: utils.FixAndCleanPath(dir), planned: map[string]struct{}{}}
}

// Lookup returns (nil, nil) only when this lookup can verify absence.
// It intentionally does not use op.Get for the child: that path can turn a
// failed list into ObjectNotFound and can also answer from stale cache.
func (check *TransferConflictCheck) Lookup(ctx context.Context, name string) (model.Obj, error) {
	return check.lookup(ctx, name, nil)
}

func (check *TransferConflictCheck) lookup(ctx context.Context, name string, expectedStorage driver.Driver) (model.Obj, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if name == "" || name == "." || name == ".." || strings.ContainsAny(name, "/\\") {
		return nil, errs.TransferTargetUnverified
	}
	if check.virtual == nil {
		check.virtual = map[string]model.Obj{}
		for _, obj := range GetStorageVirtualFilesByPath(check.dir) {
			check.virtual[obj.GetName()] = obj
		}
	}
	if obj := check.virtual[name]; obj != nil {
		return obj, nil
	}
	if _, alreadyPlanned := check.planned[name]; alreadyPlanned {
		// A second entry in the same no-overwrite batch must not reuse the
		// first entry's preflight absence.
		return nil, errs.TransferTargetUnverified
	}
	storages := getStoragesByPath(check.dir)
	if len(storages) != 1 {
		// A read from one member of a balanced mount cannot establish
		// what a later write to a different member would see.
		return nil, errs.TransferTargetUnverified
	}
	storage := storages[0]
	if expectedStorage != nil && storage.GetStorage() != expectedStorage.GetStorage() {
		return nil, errs.TransferTargetUnverified
	}
	cfg := storage.Config()
	if cfg.CheckStatus && storage.GetStorage().Status != WORK {
		return nil, errs.StorageNotInit
	}
	switch cfg.Name {
	case "Alias", "Crypt", "Chunk", "Strm":
		// These are projected namespaces. In particular Alias.List can
		// silently omit a backing directory whose read failed.
		return nil, errs.TransferTargetUnverified
	}
	mount := utils.GetActualMountPath(storage.GetStorage().MountPath)
	actualDir := utils.FixAndCleanPath(strings.TrimPrefix(check.dir, mount))
	child := path.Join(actualDir, name)
	if g, ok := storage.(driver.Getter); ok {
		obj, err := g.Get(ctx, child)
		if err == nil {
			if obj == nil {
				return nil, errs.TransferTargetUnverified
			}
			return obj, nil
		}
		if !errors.Is(err, errs.ObjectNotFound) && !errors.Is(err, fs.ErrNotExist) &&
			!errors.Is(err, errs.NotImplement) && !errors.Is(err, errs.NotSupport) {
			return nil, err
		}
	}
	if strict, ok := storage.(interface {
		LookupTransferEntry(context.Context, string) (model.Obj, error)
	}); ok {
		obj, err := strict.LookupTransferEntry(ctx, child)
		if err == nil && obj == nil {
			check.planned[name] = struct{}{}
		}
		return obj, err
	}
	if check.listed == nil {
		objs, err := List(ctx, storage, actualDir, model.ListArgs{
			ReqPath: check.dir, Refresh: true, SkipHook: true,
		})
		if err != nil {
			return nil, err
		}
		check.listed = make(map[string]model.Obj, len(objs))
		for _, obj := range objs {
			if obj == nil {
				return nil, errs.TransferTargetUnverified
			}
			check.listed[obj.GetName()] = obj
		}
	}
	if obj := check.listed[name]; obj != nil {
		return obj, nil
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	check.planned[name] = struct{}{}
	return nil, nil
}

// Resolve the directory object used by the writer without consulting a stale
// cached object ID when the concrete driver can look it up directly.
func transferPutParent(ctx context.Context, storage driver.Driver, actualDir string) (model.Obj, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if getter, ok := storage.(driver.Getter); ok && actualDir != "/" {
		parent, err := getter.Get(ctx, actualDir)
		switch {
		case err == nil && parent != nil:
			return model.UnwrapObjName(parent), nil
		case !errors.Is(err, errs.NotSupport) && !errors.Is(err, errs.NotImplement):
			return nil, errs.TransferTargetUnverified
		}
	}
	return GetUnwrap(ctx, storage, actualDir)
}
