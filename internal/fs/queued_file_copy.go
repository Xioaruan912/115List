package fs

import (
	"context"
	"errors"
	"path"
	"strings"
	"sync"

	"github.com/OpenListTeam/OpenList/v4/internal/driver"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/pkg/utils"
)

type queuedFileCopyOverwriteKey struct{}

// WithQueuedFileCopyOverwrite carries an explicit request choice into a
// newly queued standalone file copy. An unset policy never allows replacing
// a target (including when deserializing older jobs).
func WithQueuedFileCopyOverwrite(ctx context.Context) context.Context {
	return context.WithValue(ctx, queuedFileCopyOverwriteKey{}, true)
}

var (
	errQueuedFileCopyConflict   = errors.New("file copy stopped: destination already exists; overwrite not permitted")
	errQueuedFileCopyUnverified = errors.New("file copy stopped: destination could not be verified")
	errQueuedFileCopySource     = errors.New("file copy stopped: source no longer matches the queued file")
)

func stopRetryingFileCopy(err error) bool {
	return errors.Is(err, errQueuedFileCopyConflict) || errors.Is(err, errQueuedFileCopyUnverified) ||
		errors.Is(err, errQueuedFileCopySource)
}

func (t *FileTransferTask) reportQueuedFileCopyError(err error) error {
	switch {
	case errors.Is(err, errs.TransferTargetUnverified):
		err = errQueuedFileCopyUnverified
	case errors.Is(err, errs.ObjectAlreadyExists) && !t.AllowFileOverwrite:
		err = errQueuedFileCopyConflict
	}
	if stopRetryingFileCopy(err) {
		t.Status = err.Error()
	}
	return err
}

type queuedCopyTarget struct {
	holder chan struct{}
	users  int
}

var queuedCopyTargets = struct {
	sync.Mutex
	byKey map[string]*queuedCopyTarget
}{byKey: map[string]*queuedCopyTarget{}}

// Serialize this process's queued file writers to the same observable target.
// Other clients, processes and eventually consistent providers remain outside
// this gate, and only a provider's exclusive create can close that race.
func lockQueuedCopyTarget(ctx context.Context, storage driver.Driver, target, name string) (func(), error) {
	key := storage.GetStorage().MountPath + "\x00" + utils.FixAndCleanPath(target) + "\x00" + strings.ToLower(name)
	if local, ok := storage.(interface{ CopyLocalPath(string) string }); ok {
		key = "local\x00" + path.Join(local.CopyLocalPath(target), name)
	}
	queuedCopyTargets.Lock()
	gate := queuedCopyTargets.byKey[key]
	if gate == nil {
		gate = &queuedCopyTarget{holder: make(chan struct{}, 1)}
		queuedCopyTargets.byKey[key] = gate
	}
	gate.users++
	queuedCopyTargets.Unlock()
	unregister := func() {
		queuedCopyTargets.Lock()
		defer queuedCopyTargets.Unlock()
		gate.users--
		if gate.users == 0 {
			delete(queuedCopyTargets.byKey, key)
		}
	}
	select {
	case gate.holder <- struct{}{}:
		return func() {
			<-gate.holder
			unregister()
		}, nil
	case <-ctx.Done():
		unregister()
		return nil, ctx.Err()
	}
}
