package fs

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/OpenListTeam/OpenList/v4/drivers/local"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/db"
	"github.com/OpenListTeam/OpenList/v4/internal/driver"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/task_group"
	"github.com/OpenListTeam/tache"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func localDirectoryCopyFixture(t *testing.T) (*local.Local, *local.Local) {
	t.Helper()
	previousConfig := conf.Conf
	conf.Conf = conf.DefaultConfig(t.TempDir())
	previousCoordinator := task_group.TransferCoordinator
	task_group.TransferCoordinator = task_group.NewTaskGroupCoordinator("fixture", nil)
	t.Cleanup(func() {
		task_group.TransferCoordinator = previousCoordinator
		conf.Conf = previousConfig
	})
	makeLocal := func(mount string) *local.Local {
		d := &local.Local{
			Storage:  model.Storage{MountPath: "/" + t.Name() + mount},
			Addition: local.Addition{RootPath: driver.RootPath{RootFolderPath: t.TempDir()}},
		}
		if err := d.Init(context.Background()); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = d.Drop(context.Background()) })
		return d
	}
	return makeLocal("-source"), makeLocal("-target")
}

func directoryCopyFixtureTask(ctx context.Context, src, dst driver.Driver) *FileTransferTask {
	t := &FileTransferTask{TaskType: copy, TaskData: TaskData{
		SrcStorage: src, DstStorage: dst,
		SrcStorageMp: src.GetStorage().MountPath, DstStorageMp: dst.GetStorage().MountPath,
		SrcActualPath: "/fixture", DstActualPath: "/",
	}}
	t.SetCtx(ctx)
	return t
}

func fixtureMkdir(t *testing.T, storage *local.Local, parts ...string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Join(append([]string{storage.GetRootPath()}, parts...)...), 0700); err != nil {
		t.Fatal(err)
	}
}

func fixtureWrite(t *testing.T, storage *local.Local, name, content string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(storage.GetRootPath(), filepath.FromSlash(name)), []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
}

func fixtureFile(t *testing.T, storage *local.Local, name, content string) {
	t.Helper()
	got, err := os.ReadFile(filepath.Join(storage.GetRootPath(), filepath.FromSlash(name)))
	if err != nil || string(got) != content {
		t.Fatalf("%s content %q (%v), want %q", name, got, err, content)
	}
}

func fixtureMissing(t *testing.T, storage *local.Local, name string) {
	t.Helper()
	if _, err := os.Lstat(filepath.Join(storage.GetRootPath(), filepath.FromSlash(name))); !os.IsNotExist(err) {
		t.Fatalf("expected no destination %s: %v", name, err)
	}
}

type copyFixtureSource struct {
	*local.Local
	link func(context.Context, model.Obj) error
}

func (s *copyFixtureSource) Link(ctx context.Context, file model.Obj, args model.LinkArgs) (*model.Link, error) {
	if err := s.link(ctx, file); err != nil {
		return nil, err
	}
	return s.Local.Link(ctx, file, args)
}

func TestAsyncFolderCopyWithOneWorkerWaitsForItsFiles(t *testing.T) {
	src, dst := localDirectoryCopyFixture(t)
	fixtureMkdir(t, src, "fixture")
	fixtureWrite(t, src, "fixture/1.txt", "first")
	fixtureWrite(t, src, "fixture/2.txt", "second")
	entered, release := make(chan struct{}), make(chan struct{})
	gated := &copyFixtureSource{Local: src, link: func(_ context.Context, file model.Obj) error {
		if file.GetName() == "2.txt" {
			close(entered)
			<-release
		}
		return nil
	}}
	manager := tache.NewManager[*FileTransferTask](tache.WithWorks(1))
	previousManager := CopyTaskManager
	CopyTaskManager = manager
	t.Cleanup(func() { CopyTaskManager = previousManager })
	job := directoryCopyFixtureTask(context.Background(), gated, dst)
	manager.Add(job)
	defer func() {
		close(release)
		manager.Wait()
		if job.GetState() != tache.StateSucceeded || len(manager.GetAll()) != 1 {
			t.Errorf("final state %v with %d tasks, want a single successful parent", job.GetState(), len(manager.GetAll()))
		}
		fixtureFile(t, dst, "fixture/1.txt", "first")
		fixtureFile(t, dst, "fixture/2.txt", "second")
	}()
	select {
	case <-entered:
	case <-time.After(3 * time.Second):
		t.Fatal("the only worker could not reach the last file")
	}
	if got := job.GetState(); got != tache.StateRunning {
		t.Errorf("parent state %v while the second file is still blocked, want running", got)
	}
	fixtureMissing(t, dst, "fixture/2.txt")
}

func TestAsyncFolderCopyCreatesEmptyNestedFolders(t *testing.T) {
	src, dst := localDirectoryCopyFixture(t)
	fixtureMkdir(t, src, "fixture", "empty", "nested")
	job := directoryCopyFixtureTask(context.Background(), src, dst)
	manager := tache.NewManager[*FileTransferTask](tache.WithWorks(1))
	previousManager := CopyTaskManager
	CopyTaskManager = manager
	t.Cleanup(func() { CopyTaskManager = previousManager })
	manager.Add(job)
	manager.Wait()
	if job.GetState() != tache.StateSucceeded || job.GetErr() != nil {
		t.Fatalf("directory job failed: %v", job.GetErr())
	}
	for _, p := range []string{src.GetRootPath(), dst.GetRootPath()} {
		info, err := os.Stat(filepath.Join(p, "fixture", "empty", "nested"))
		if err != nil || !info.IsDir() {
			t.Fatalf("missing nested empty directory in %s: %v", p, err)
		}
	}
	if count := len(manager.GetAll()); count != 1 {
		t.Fatalf("got %d tasks, want just the original directory copy", count)
	}
}

func TestAsyncFolderCopyStopsOnPartialFailure(t *testing.T) {
	src, dst := localDirectoryCopyFixture(t)
	fixtureMkdir(t, src, "fixture")
	for _, name := range []string{"1.txt", "2.txt", "3.txt"} {
		fixtureWrite(t, src, "fixture/"+name, name)
	}
	calls := 0
	failing := &copyFixtureSource{Local: src, link: func(_ context.Context, file model.Obj) error {
		calls++
		if file.GetName() == "2.txt" {
			return errors.New("fixture interrupted")
		}
		return nil
	}}
	job := directoryCopyFixtureTask(context.Background(), failing, dst)
	manager := tache.NewManager[*FileTransferTask](tache.WithWorks(1), tache.WithMaxRetry(3))
	previousManager := CopyTaskManager
	CopyTaskManager = manager
	t.Cleanup(func() { CopyTaskManager = previousManager })
	manager.Add(job)
	manager.Wait()
	if job.GetState() != tache.StateFailed || job.GetErr() == nil || calls != 2 {
		t.Errorf("parent state %v, error %v, link calls %d; want one attempted pass ending in failure", job.GetState(), job.GetErr(), calls)
	}
	fixtureFile(t, dst, "fixture/1.txt", "1.txt")
	fixtureMissing(t, dst, "fixture/2.txt")
	fixtureMissing(t, dst, "fixture/3.txt")
	fixtureFile(t, src, "fixture/3.txt", "3.txt")
}

type copyFixtureDestination struct {
	*local.Local
	afterPut func()
}

func (d *copyFixtureDestination) Put(ctx context.Context, dst model.Obj, stream model.FileStreamer, up driver.UpdateProgress) error {
	if err := d.Local.Put(ctx, dst, stream, up); err != nil {
		return err
	}
	d.afterPut()
	return nil
}

func TestAsyncFolderCopyCancellationStopsFollowingEntries(t *testing.T) {
	src, dst := localDirectoryCopyFixture(t)
	fixtureMkdir(t, src, "fixture")
	fixtureWrite(t, src, "fixture/1.txt", "first")
	fixtureWrite(t, src, "fixture/2.txt", "second")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	job := directoryCopyFixtureTask(ctx, src, &copyFixtureDestination{Local: dst, afterPut: cancel})
	tache.Worker[*FileTransferTask]{}.Execute(job)
	if job.GetState() != tache.StateCanceled || !errors.Is(job.GetErr(), context.Canceled) || job.Retryable() {
		t.Fatalf("expected canceled directory with no auto-retry, got state %v, error %v, retryable %t", job.GetState(), job.GetErr(), job.Retryable())
	}
	fixtureFile(t, dst, "fixture/1.txt", "first")
	fixtureMissing(t, dst, "fixture/2.txt")
	fixtureFile(t, src, "fixture/2.txt", "second")
	job.SetCtx(context.Background())
	if err := job.Run(); err == nil {
		t.Fatal("an explicit retry should not silently reopen a partial copy")
	}
	fixtureMissing(t, dst, "fixture/2.txt")
}

func TestAsyncFolderCopyCreatesEmptyRoot(t *testing.T) {
	src, dst := localDirectoryCopyFixture(t)
	fixtureMkdir(t, src, "fixture")
	job := directoryCopyFixtureTask(context.Background(), src, dst)
	if err := job.Run(); err != nil {
		t.Fatal(err)
	}
	out, err := os.ReadDir(filepath.Join(dst.GetRootPath(), "fixture"))
	if err != nil || len(out) != 0 {
		t.Fatalf("expected an empty destination folder, found %d entries: %v", len(out), err)
	}
}

func TestAsyncFolderCopyStoredMarkerPreventsInterruptedRequeue(t *testing.T) {
	src, dst := localDirectoryCopyFixture(t)
	fixtureMkdir(t, src, "fixture")
	fixtureWrite(t, src, "fixture/test.txt", "fixture")
	job := directoryCopyFixtureTask(context.Background(), src, dst)
	job.SetState(tache.StateRunning)
	var beforeWrite []byte
	job.SetPersist(func() {
		if job.DirectoryCopyStarted && beforeWrite == nil {
			fixtureMissing(t, dst, "fixture")
			var err error
			beforeWrite, err = json.Marshal(job)
			if err != nil {
				t.Fatal(err)
			}
		}
	})
	if err := job.Run(); err != nil {
		t.Fatal(err)
	}
	var restored FileTransferTask
	if err := json.Unmarshal(beforeWrite, &restored); err != nil {
		t.Fatal(err)
	}
	if restored.Recoverable() || restored.Retryable() {
		t.Fatal("persisted in-flight directory should not be automatically resumed")
	}
	restored.SetState(tache.StateSucceeded)
	if !restored.Recoverable() {
		t.Fatal("a finished directory copy must stay in history")
	}
	persistRead := func() ([]byte, error) { return append(append([]byte{'['}, beforeWrite...), ']'), nil }
	persistWrite := func([]byte) error { return nil }
	restart := tache.NewManager[*FileTransferTask](tache.WithWorks(1), tache.WithPersistFunction(persistRead, persistWrite))
	if all := restart.GetAll(); len(all) != 1 || all[0].GetState() != tache.StateFailed {
		t.Fatalf("expected one interrupted task kept as failed history, got %v", all)
	}
}

func TestAsyncFolderCopyLeavesLateExistingFileIntact(t *testing.T) {
	src, dst := localDirectoryCopyFixture(t)
	fixtureMkdir(t, src, "fixture")
	fixtureWrite(t, src, "fixture/1.txt", "first")
	fixtureWrite(t, src, "fixture/2.txt", "second")
	failing := &copyFixtureSource{Local: src, link: func(_ context.Context, file model.Obj) error {
		if file.GetName() == "2.txt" {
			fixtureWrite(t, dst, "fixture/2.txt", "independent destination")
		}
		return nil
	}}
	job := directoryCopyFixtureTask(context.Background(), failing, dst)
	if err := job.Run(); err == nil || job.Retryable() {
		t.Fatalf("late conflict must stop the copy without retry, got error %v, retry %t", err, job.Retryable())
	}
	fixtureFile(t, dst, "fixture/1.txt", "first")
	fixtureFile(t, dst, "fixture/2.txt", "independent destination")
}

func TestAsyncFolderCopyRefusesExistingDirectoryButMergeStillWorks(t *testing.T) {
	src, dst := localDirectoryCopyFixture(t)
	fixtureMkdir(t, src, "fixture", "empty")
	fixtureWrite(t, src, "fixture/common.txt", "source")
	fixtureWrite(t, src, "fixture/another.txt", "new")
	fixtureMkdir(t, dst, "fixture")
	fixtureWrite(t, dst, "fixture/common.txt", "existing")
	job := directoryCopyFixtureTask(context.Background(), src, dst)
	if err := job.Run(); err == nil || job.DirectoryCopyStarted {
		t.Fatalf("ordinary directory copy must not overwrite an existing target; err=%v", err)
	}
	fixtureMissing(t, dst, "fixture/another.txt")
	merged := directoryCopyFixtureTask(context.Background(), src, dst)
	merged.TaskType = merge
	if err := merged.Run(); err != nil {
		t.Fatal(err)
	}
	fixtureFile(t, dst, "fixture/common.txt", "existing")
	fixtureFile(t, dst, "fixture/another.txt", "new")
	if info, err := os.Stat(filepath.Join(dst.GetRootPath(), "fixture", "empty")); err != nil || !info.IsDir() {
		t.Fatalf("merge didn't make nested empty directory: %v", err)
	}
}

func TestAsyncFolderCopyRejectsLocalLinkAndAliasBeforeTraversal(t *testing.T) {
	src, dst := localDirectoryCopyFixture(t)
	fixtureMkdir(t, src, "fixture", "sub")
	fixtureMkdir(t, src, "other")
	fixtureWrite(t, src, "other/sample.txt", "fixture")
	if err := os.Symlink(filepath.Join(src.GetRootPath(), "other"), filepath.Join(src.GetRootPath(), "fixture", "pointer")); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	job := directoryCopyFixtureTask(context.Background(), src, dst)
	if err := job.Run(); err == nil {
		t.Fatal("copy should not traverse a Local symbolic link")
	}
	fixtureMissing(t, dst, "fixture/pointer")
	alias := &local.Local{
		Storage:  model.Storage{MountPath: "/readonly-fixture-alias"},
		Addition: local.Addition{RootPath: driver.RootPath{RootFolderPath: filepath.Join(src.GetRootPath(), "fixture")}},
	}
	if err := alias.Init(context.Background()); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = alias.Drop(context.Background()) }()
	inside := directoryCopyFixtureTask(context.Background(), src, alias)
	if err := inside.Run(); err == nil || inside.DirectoryCopyStarted {
		t.Fatalf("copy into source's tree via another Local mount should stop before writing: %v", err)
	}
	fixtureMissing(t, src, "fixture/fixture")
}

func TestAsyncFolderCopyDoesNotChangeStandaloneFileRetry(t *testing.T) {
	src, dst := localDirectoryCopyFixture(t)
	fixtureWrite(t, src, "fixture", "regular file")
	ctx := context.Background()
	previousDB := db.GetDb()
	database, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "copy-retry.sqlite")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	db.Init(database)
	t.Cleanup(func() {
		if sqlDB, err := database.DB(); err == nil {
			_ = sqlDB.Close()
		}
		if previousDB != nil {
			db.Init(previousDB)
		}
	})
	addition, err := json.Marshal(map[string]string{"root_folder_path": dst.GetRootPath()})
	if err != nil {
		t.Fatal(err)
	}
	id, err := op.CreateStorage(ctx, model.Storage{MountPath: dst.GetStorage().MountPath, Driver: "Local", Addition: string(addition)})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := op.DeleteStorageById(ctx, id); err != nil {
			t.Error(err)
		}
	})
	mounted, err := op.GetStorageByMountPath(dst.GetStorage().MountPath)
	if err != nil {
		t.Fatal(err)
	}
	job := directoryCopyFixtureTask(ctx, src, mounted)
	if err := job.Run(); err != nil {
		t.Fatal(err)
	}
	if job.DirectoryCopyStarted || !job.Retryable() || !job.Recoverable() || job.GetTotalBytes() != int64(len("regular file")) {
		t.Fatal("ordinary files should keep their native transfer status and retry behavior")
	}
	fixtureFile(t, src, "fixture", "regular file")
	fixtureFile(t, dst, "fixture", "regular file")
}
