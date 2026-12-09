package fs

import (
	"context"

	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/driver"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/pkg/utils"
	"github.com/pkg/errors"
)

// CheckNativeMove rejects known cross-storage or unsupported moves before
// callers can mutate a batch, rename a source, or touch a destination.
func CheckNativeMove(srcPath, dstDir string) error {
	_, _, _, err := nativeMovePaths(srcPath, dstDir)
	return err
}

func nativeMovePaths(srcPath, dstDir string) (driver.Driver, string, string, error) {
	src, actualSrc, err := op.GetStorageAndActualPath(srcPath)
	if err != nil {
		return nil, "", "", errors.WithMessage(err, "failed get src storage")
	}
	dst, actualDst, err := op.GetStorageAndActualPath(dstDir)
	if err != nil {
		return nil, "", "", errors.WithMessage(err, "failed get dst storage")
	}
	if src.GetStorage() != dst.GetStorage() {
		return nil, "", "", errs.MoveRequiresCopy
	}
	switch src.(type) {
	case driver.Move, driver.MoveResult:
		return src, actualSrc, actualDst, nil
	default:
		return nil, "", "", errs.MoveRequiresCopy
	}
}

func moveNative(ctx context.Context, srcPath, dstDir string, skipHook ...bool) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	storage, actualSrc, actualDst, err := nativeMovePaths(srcPath, dstDir)
	if err != nil {
		return err
	}
	if utils.IsBool(skipHook...) {
		ctx = context.WithValue(ctx, conf.SkipHookKey, struct{}{})
	}
	err = op.Move(ctx, storage, actualSrc, actualDst)
	if errors.Is(err, errs.NotImplement) || errors.Is(err, errs.NotSupport) {
		// A native driver can also reject particular moves at runtime
		// (for example, a local rename across filesystem boundaries).
		return errs.MoveRequiresCopy
	}
	return err
}
