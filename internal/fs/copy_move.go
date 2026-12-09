package fs

import (
	"context"
	"fmt"
	stdpath "path"
	"time"

	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/stream"
	"github.com/OpenListTeam/OpenList/v4/internal/task"
	"github.com/OpenListTeam/OpenList/v4/internal/task_group"
	"github.com/OpenListTeam/OpenList/v4/pkg/utils"
	"github.com/OpenListTeam/tache"
	"github.com/pkg/errors"
)

type taskType uint8

func (t taskType) String() string {
	switch t {
	case copy:
		return "copy"
	case move:
		return "move"
	case merge:
		return "merge"
	default:
		return "unknown"
	}
}

const (
	copy taskType = iota
	move
	merge
)

type FileTransferTask struct {
	TaskData
	TaskType taskType
	// Set before the first possible directory write and sent to task
	// persistence (which may be debounced). A stored marker prevents an
	// interrupted directory from being mistaken for a fresh queued job.
	DirectoryCopyStarted bool `json:"directory_copy_started,omitempty"`
	AllowFileOverwrite   bool `json:"allow_file_overwrite,omitempty"`
	directoryTask        bool
	groupID              string
}

func (t *FileTransferTask) GetName() string {
	return fmt.Sprintf("%s [%s](%s) to [%s](%s)", t.TaskType, t.SrcStorageMp, t.SrcActualPath, t.DstStorageMp, t.DstActualPath)
}

func (t *FileTransferTask) Run() error {
	if t.TaskType == move {
		// These jobs can only originate from older persisted task data. A
		// partially executed copy is not a safe basis for resuming a move.
		t.Status = errs.MoveRequiresCopy.Error()
		return errs.MoveRequiresCopy
	}
	if t.SrcStorage == nil {
		if srcStorage, _, err := op.GetStorageAndActualPath(t.SrcStorageMp); err == nil {
			t.SrcStorage = srcStorage
		} else {
			return err
		}
		if dstStorage, _, err := op.GetStorageAndActualPath(t.DstStorageMp); err == nil {
			t.DstStorage = dstStorage
		} else {
			return err
		}
	}

	t.ClearEndTime()
	t.SetStartTime(time.Now())
	defer func() { t.SetEndTime(time.Now()) }()
	return t.runCopy()
}

func (t *FileTransferTask) OnSucceeded() {
	if t.TaskType != move {
		task_group.TransferCoordinator.Done(context.WithoutCancel(t.Ctx()), t.groupID, true)
	}
}

func (t *FileTransferTask) OnFailed() {
	if t.TaskType != move {
		task_group.TransferCoordinator.Done(context.WithoutCancel(t.Ctx()), t.groupID, false)
	}
}

func (t *FileTransferTask) Retryable() bool {
	return t.TaskType != move && !t.directoryTask && !t.DirectoryCopyStarted && !stopRetryingFileCopy(t.GetErr())
}

// tache restores terminal tasks as history. An in-flight directory may have
// written some descendants, so keep it visible as interrupted, not queued.
func (t *FileTransferTask) Recoverable() bool {
	if !t.DirectoryCopyStarted {
		return true
	}
	switch t.GetState() {
	case tache.StateSucceeded, tache.StateFailed, tache.StateCanceled:
		return true
	default:
		return false
	}
}

func (t *FileTransferTask) SetRetry(retry int, maxRetry int) {
	t.TaskData.SetRetry(retry, maxRetry)
	if t.TaskType != move && retry == 0 &&
		(len(t.groupID) == 0 || // 重启恢复
			(t.GetErr() == nil && t.GetState() != tache.StatePending)) { // 手动重试
		t.groupID = stdpath.Join(t.DstStorageMp, t.DstActualPath)
		task_group.TransferCoordinator.AddTask(t.groupID, nil)
	}
}

func transfer(ctx context.Context, taskType taskType, srcObjPath, dstDirPath string, skipHook ...bool) (task.TaskExtensionInfo, error) {
	if taskType != copy && taskType != merge {
		return nil, errs.MoveRequiresCopy
	}
	srcStorage, srcObjActualPath, err := op.GetStorageAndActualPath(srcObjPath)
	if err != nil {
		return nil, errors.WithMessage(err, "failed get src storage")
	}
	dstStorage, dstDirActualPath, err := op.GetStorageAndActualPath(dstDirPath)
	if err != nil {
		return nil, errors.WithMessage(err, "failed get dst storage")
	}

	if srcStorage.GetStorage() == dstStorage.GetStorage() {
		if utils.IsBool(skipHook...) {
			ctx = context.WithValue(ctx, conf.SkipHookKey, struct{}{})
		}
		err = op.Copy(ctx, srcStorage, srcObjActualPath, dstDirActualPath)
		if !errors.Is(err, errs.NotImplement) && !errors.Is(err, errs.NotSupport) {
			return nil, err
		}
	}

	// not in the same storage (or the native copy is unsupported)
	allowFileOverwrite, _ := ctx.Value(queuedFileCopyOverwriteKey{}).(bool)
	t := &FileTransferTask{
		TaskData: TaskData{
			SrcStorage:    srcStorage,
			DstStorage:    dstStorage,
			SrcActualPath: srcObjActualPath,
			DstActualPath: dstDirActualPath,
			SrcStorageMp:  srcStorage.GetStorage().MountPath,
			DstStorageMp:  dstStorage.GetStorage().MountPath,
		},
		TaskType: taskType, AllowFileOverwrite: allowFileOverwrite,
	}

	t.groupID = stdpath.Join(t.DstStorageMp, t.DstActualPath)
	task_group.TransferCoordinator.AddTask(t.groupID, nil)
	if ctx.Value(conf.NoTaskKey) != nil {
		t.Base.SetCtx(ctx)
		err = t.runCopy()
		task_group.TransferCoordinator.Done(context.WithoutCancel(ctx), t.groupID, err == nil)
		return nil, err
	}

	t.Creator, _ = ctx.Value(conf.UserKey).(*model.User)
	t.ApiUrl = conf.GetApiUrl(ctx)
	CopyTaskManager.Add(t)
	return t, nil
}

func (t *FileTransferTask) runCopy() error {
	if t.TaskType == move {
		return errs.MoveRequiresCopy
	}
	if t.DirectoryCopyStarted {
		t.Status = "directory copy stopped; the destination may be partial"
		return errors.New("interrupted directory copy cannot resume automatically; check the destination before starting a new copy")
	}
	ctx := t.Ctx()
	if err := ctx.Err(); err != nil {
		return err
	}
	t.Status = "getting src object"
	srcObj, err := op.Get(ctx, t.SrcStorage, t.SrcActualPath)
	if err != nil {
		return errors.WithMessagef(err, "failed get src [%s] file", t.SrcActualPath)
	}
	if srcObj.IsDir() {
		return t.runDirectoryCopy(ctx, srcObj)
	}
	return t.copyFile(ctx, t.SrcActualPath, t.DstActualPath, srcObj.GetName(), true)
}

func (t *FileTransferTask) copyFile(ctx context.Context, source, target, expectedName string, standalone bool) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if standalone {
		t.Status = "getting src object link"
	}
	link, srcObj, err := op.Link(ctx, t.SrcStorage, source, model.LinkArgs{})
	if err != nil {
		return errors.WithMessagef(err, "failed get [%s] link", source)
	}
	if !standalone && (srcObj.IsDir() || srcObj.GetName() != expectedName) {
		_ = link.Close()
		return errors.Errorf("source file [%s] changed while copying its directory", source)
	}
	queuedFile := standalone && ctx.Value(conf.NoTaskKey) == nil
	if queuedFile && (srcObj.IsDir() || srcObj.GetName() != expectedName || !validDirectoryCopyName(expectedName)) {
		_ = link.Close()
		return t.reportQueuedFileCopyError(errQueuedFileCopySource)
	}
	ss, err := stream.NewSeekableStream(&stream.FileStream{Obj: srcObj, Ctx: ctx}, link)
	if err != nil {
		_ = link.Close()
		return errors.WithMessagef(err, "failed get [%s] stream", source)
	}
	var progress func(float64)
	if standalone {
		t.SetTotalBytes(ss.GetSize())
		t.Status = "uploading"
		progress = t.SetProgress
	} else {
		// A source link may take time to open. Check again before writing, not
		// just when the directory was listed or the job was queued.
		exists, checkErr := t.directoryCopyTarget(ctx, stdpath.Join(target, expectedName), nil)
		if checkErr != nil || exists != nil {
			_ = ss.Close()
			if checkErr != nil {
				return checkErr
			}
			if t.TaskType == merge && !exists.IsDir() {
				return errDirectoryMergeSkip
			}
			return errors.Errorf("directory copy found an existing target [%s]", stdpath.Join(target, expectedName))
		}
	}
	if err := ctx.Err(); err != nil {
		_ = ss.Close()
		return err
	}
	put := op.Put
	if queuedFile {
		if t.DstStorage == nil || t.DstStorage.GetStorage().MountPath != t.DstStorageMp {
			_ = ss.Close()
			return t.reportQueuedFileCopyError(errQueuedFileCopyUnverified)
		}
		if !t.AllowFileOverwrite {
			put = op.PutNoReplace
		}
		unlock, err := lockQueuedCopyTarget(ctx, t.DstStorage, target, ss.GetName())
		if err != nil {
			_ = ss.Close()
			return err
		}
		defer unlock()
		if err := ctx.Err(); err != nil {
			_ = ss.Close()
			return err
		}
	}
	if err := put(context.WithValue(ctx, conf.SkipHookKey, struct{}{}), t.DstStorage, target, ss, progress); err != nil {
		if queuedFile {
			return t.reportQueuedFileCopyError(err)
		}
		return err
	}
	return ctx.Err()
}

var (
	CopyTaskManager *tache.Manager[*FileTransferTask]
	MoveTaskManager *tache.Manager[*FileTransferTask]
)
