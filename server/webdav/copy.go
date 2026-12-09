package webdav

import (
	"context"
	"net/http"
	"path"
	"strings"

	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/driver"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/stream"
	"github.com/OpenListTeam/OpenList/v4/pkg/utils"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/pkg/errors"
)

var (
	errDAVInvalidOverwrite = errors.New("COPY Overwrite must be T or F")
	errDAVCopyExisting     = errors.New("COPY destination exists; safe replacement is not supported")
	errDAVCopyDepth        = errors.New("Depth: 0 COPY of a collection is not supported")
	errDAVCopyRename       = errors.New("COPY to a different name is not supported by this storage")
	errDAVCopyNoReplace    = errors.New("COPY with Overwrite: F requires exclusive creation")
	errDAVCopyUnconfirmed  = errors.New("could not confirm the requested COPY destination")
	errDAVCopySource       = errors.New("could not confirm the COPY source")
)

// copyFiles implements the Destination and overwrite preconditions for DAV
// COPY. The generic fs.Copy takes a directory, not an exact destination.
func copyFiles(ctx context.Context, src, dst string, overwrite bool, depth int) (int, error) {
	srcDir := path.Dir(src)
	dstDir, srcName, dstName := path.Dir(dst), path.Base(src), path.Base(dst)
	if dstName == "/" || dstName == "." || dstName == ".." || strings.ContainsAny(dstName, "/\\\x00") {
		return http.StatusBadRequest, errInvalidDestination
	}
	if utils.PathEqual(src, dst) {
		return http.StatusForbidden, errDestinationEqualsSource
	}
	user := ctx.Value(conf.UserKey).(*model.User)
	if !user.CanCopy() {
		return http.StatusForbidden, nil
	}
	srcMeta, err := op.GetNearestMeta(srcDir)
	if err != nil && !errors.Is(errors.Cause(err), errs.MetaNotFound) {
		return http.StatusInternalServerError, err
	}
	if !common.CanRead(user, srcMeta, srcDir) {
		return http.StatusForbidden, nil
	}
	dstMeta, err := op.GetNearestMeta(dstDir)
	if err != nil && !errors.Is(errors.Cause(err), errs.MetaNotFound) {
		return http.StatusInternalServerError, err
	}
	if !common.CanWrite(user, dstMeta, dstDir) {
		return http.StatusForbidden, nil
	}

	source, err := fs.Get(ctx, src, &fs.GetArgs{NoLog: true})
	if err != nil {
		if errors.Is(err, errs.ObjectNotFound) {
			return http.StatusNotFound, err
		}
		return http.StatusInternalServerError, err
	}
	if source == nil {
		return http.StatusInternalServerError, errDAVCopySource
	}
	existing, err := op.NewTransferConflictCheck(dstDir).Lookup(ctx, dstName)
	if err != nil {
		return http.StatusServiceUnavailable, errDAVCopyUnconfirmed
	}
	if existing != nil {
		return copyExisting(overwrite)
	}

	if !source.IsDir() {
		dstStorage, actualDst, err := op.GetStorageAndActualPath(dstDir)
		if err != nil {
			return http.StatusServiceUnavailable, errDAVCopyUnconfirmed
		}
		if _, exclusive := dstStorage.(driver.PutNoReplacer); exclusive {
			// Write exactly the requested name, never a temporary copy at
			// the original basename and never an ordinary replacing Put.
			return copyExactFile(ctx, src, dstStorage, actualDst, dstName, overwrite)
		}
	}
	if source.IsDir() && (depth == 0 || srcName != dstName || !overwrite) {
		return copyExactCollection(ctx, src, dst, overwrite, depth)
	}
	if srcName != dstName {
		return http.StatusNotImplemented, errDAVCopyRename
	}
	if !overwrite {
		// A preflight read is not an atomic no-replace guarantee for a
		// provider's native copy or for creation of a directory tree.
		return http.StatusNotImplemented, errDAVCopyNoReplace
	}
	// The existing directory-oriented fallback is safe to request only
	// when the backend's actual copy name is exactly the requested name.
	srcStorage, actualSrc, err := op.GetStorageAndActualPath(src)
	if err != nil {
		return http.StatusInternalServerError, err
	}
	rawSource, err := op.GetUnwrap(ctx, srcStorage, actualSrc)
	if err != nil {
		return http.StatusInternalServerError, err
	}
	if rawSource == nil || rawSource.GetName() != dstName || rawSource.IsDir() != source.IsDir() {
		return http.StatusNotImplemented, errDAVCopyRename
	}
	if _, err := fs.Copy(context.WithValue(ctx, conf.NoTaskKey, struct{}{}), src, dstDir); err != nil {
		if errors.Is(err, errs.CopyIntoSelf) {
			return http.StatusForbidden, err
		}
		if errors.Is(err, errs.ObjectAlreadyExists) {
			return copyExisting(overwrite)
		}
		return http.StatusInternalServerError, err
	}
	// Native drivers may rewrite names. Don't report 201 for an absent
	// requested destination just because a driver reported success.
	result, err := op.NewTransferConflictCheck(dstDir).Lookup(ctx, dstName)
	if err != nil || !davCopyMatches(source, result) {
		return http.StatusInternalServerError, errDAVCopyUnconfirmed
	}
	return http.StatusCreated, nil
}

func copyExactFile(ctx context.Context, src string, storage driver.Driver, directory, name string, overwrite bool) (int, error) {
	link, obj, err := fs.Link(ctx, src, model.LinkArgs{})
	if err != nil {
		return http.StatusInternalServerError, err
	}
	if link == nil || obj == nil || obj.IsDir() {
		if link != nil {
			_ = link.Close()
		}
		return http.StatusConflict, errDAVCopySource
	}
	ss, err := stream.NewSeekableStream(&stream.FileStream{
		Obj: &model.ObjWrapName{Name: name, Obj: obj},
		Ctx: ctx,
	}, link)
	if err != nil {
		_ = link.Close()
		return http.StatusInternalServerError, err
	}
	if err := op.PutNoReplace(ctx, storage, directory, ss, nil); err != nil {
		switch {
		case errors.Is(err, errs.ObjectAlreadyExists):
			return copyExisting(overwrite)
		case errors.Is(err, errs.TransferTargetUnverified):
			return http.StatusServiceUnavailable, errDAVCopyUnconfirmed
		default:
			return http.StatusInternalServerError, err
		}
	}
	target := utils.GetFullPath(storage.GetStorage().MountPath, directory)
	result, err := op.NewTransferConflictCheck(target).Lookup(ctx, name)
	if err != nil || !davCopyMatches(obj, result) {
		return http.StatusInternalServerError, errDAVCopyUnconfirmed
	}
	return http.StatusCreated, nil
}

// Depth 0 never copies child resources. At infinity this exact-path helper
// is safe only for a proven empty collection; it is not a recursive rename.
func copyExactCollection(ctx context.Context, src, dst string, overwrite bool, depth int) (int, error) {
	dstDir, dstName := path.Dir(dst), path.Base(dst)
	if utils.IsSubPath(src, dst) {
		return http.StatusForbidden, errs.CopyIntoSelf
	}
	if path.Dir(src) != dstDir {
		if err := op.CheckCopyDestination(src, dstDir); err != nil {
			if errors.Is(err, errs.CopyIntoSelf) {
				return http.StatusForbidden, err
			}
			return http.StatusServiceUnavailable, errDAVCopyUnconfirmed
		}
	}
	srcStorage, actualSrc, err := op.GetStorageAndActualPath(src)
	if err != nil {
		return http.StatusInternalServerError, err
	}
	source, err := op.GetUnwrap(ctx, srcStorage, actualSrc)
	if err != nil || source == nil || !source.IsDir() {
		return http.StatusConflict, errDAVCopySource
	}
	unsupported := errDAVCopyNoReplace
	if depth == 0 {
		unsupported = errDAVCopyDepth
	} else if path.Base(src) != dstName {
		unsupported = errDAVCopyRename
	}
	if depth != 0 {
		empty, err := op.CheckEmptyCopyDirectory(ctx, srcStorage, actualSrc)
		if err != nil {
			return http.StatusNotImplemented, errors.WithMessage(unsupported, "could not prove that the source collection is empty")
		}
		if !empty {
			return http.StatusNotImplemented, unsupported
		}
	}

	destination, actualDir, err := op.GetStorageAndActualPath(dstDir)
	if err != nil {
		return http.StatusServiceUnavailable, errDAVCopyUnconfirmed
	}
	if err := op.MakeDirNoReplace(ctx, destination, path.Join(actualDir, dstName)); err != nil {
		switch {
		case errors.Is(err, errs.ObjectAlreadyExists):
			return copyExisting(overwrite)
		case errors.Is(err, errs.NotSupport) || errors.Is(err, errs.NotImplement):
			return http.StatusNotImplemented, unsupported
		case errors.Is(err, errs.TransferTargetUnverified):
			return http.StatusServiceUnavailable, errDAVCopyUnconfirmed
		default:
			return http.StatusInternalServerError, err
		}
	}
	result, err := op.NewTransferConflictCheck(dstDir).Lookup(ctx, dstName)
	if err != nil || result == nil || !result.IsDir() {
		return http.StatusInternalServerError, errDAVCopyUnconfirmed
	}
	return http.StatusCreated, nil
}

func copyExisting(overwrite bool) (int, error) {
	if !overwrite {
		return http.StatusPreconditionFailed, errs.ObjectAlreadyExists
	}
	return http.StatusConflict, errDAVCopyExisting
}

func davCopyMatches(source, result model.Obj) bool {
	if result == nil || source.IsDir() != result.IsDir() {
		return false
	}
	return source.IsDir() || source.GetSize() < 0 || result.GetSize() == source.GetSize()
}
