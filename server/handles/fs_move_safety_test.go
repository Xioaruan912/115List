package handles

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	_ "github.com/OpenListTeam/OpenList/v4/drivers/alias"
	"github.com/OpenListTeam/OpenList/v4/drivers/local"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/driver"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/task_group"
	"github.com/OpenListTeam/OpenList/v4/pkg/utils"
	"github.com/OpenListTeam/tache"
	"github.com/gin-gonic/gin"
)

func setUpMoveSafety(t *testing.T, mount string) (string, string, *model.User) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	src, dst := t.TempDir(), t.TempDir()
	if err := os.MkdirAll(filepath.Join(src, "team", "a"), 0700); err != nil {
		t.Fatal(err)
	}
	user := setupBackslashTraversalTest(t, src, 65535)
	addition, err := utils.Json.MarshalToString(map[string]string{"root_folder_path": dst})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = op.CreateStorage(context.Background(), model.Storage{Driver: "Local", MountPath: mount, Addition: addition}); err != nil {
		t.Fatal(err)
	}
	return filepath.Join(src, "team", "a"), dst, user
}

func putMoveFixture(t *testing.T, root, name, content string) {
	t.Helper()
	p := filepath.Join(root, name)
	if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
}

func wantMoveFixture(t *testing.T, root, name, content string) {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(root, name))
	if err != nil || string(b) != content {
		t.Fatalf("%s: got %q, err=%v, want %q", name, b, err, content)
	}
}

func wantNoMoveFixture(t *testing.T, root, name string) {
	t.Helper()
	if _, err := os.Stat(filepath.Join(root, name)); !os.IsNotExist(err) {
		t.Fatalf("%s exists or could not be checked: %v", name, err)
	}
}

func TestCrossStorageMoveRejectsWithoutChangingEitherSide(t *testing.T) {
	src, dst, user := setUpMoveSafety(t, "/team/a/blocked-dst")
	putMoveFixture(t, src, "source/same.txt", "original")
	putMoveFixture(t, src, "source/fresh.txt", "fresh")
	putMoveFixture(t, dst, "same.txt", "XXXXXXXX") // equal size is not proof of identity
	for _, noTask := range []bool{false, true} {
		ctx := context.Background()
		if noTask {
			ctx = context.WithValue(ctx, conf.NoTaskKey, struct{}{})
		}
		for _, name := range []string{"same.txt", "fresh.txt"} {
			job, err := fs.Move(ctx, "/team/a/source/"+name, "/team/a/blocked-dst")
			if job != nil || !errors.Is(err, errs.MoveRequiresCopy) {
				t.Fatalf("MOVE noTask=%v returned %v, %v; expected a blocking error", noTask, job, err)
			}
		}
	}
	req := MoveCopyReq{SrcDir: "/source", DstDir: "/blocked-dst", Names: []string{"same.txt", "fresh.txt"}, Overwrite: true, ReceiptVersion: 1}
	w := invokeHandler(t, user, req, FsMove)
	receipt := decodeMoveCopyReceipt(t, w.Code, w.Body.Bytes())
	for i, item := range receipt.Items {
		if item.Name != req.Names[i] || item.Status != "copy_required" || item.TaskID != "" {
			t.Fatalf("receipt %+v", receipt)
		}
	}
	req.ReceiptVersion = 0
	w = invokeHandler(t, user, req, FsMove)
	if !strings.Contains(w.Body.String(), `"code":409`) || !strings.Contains(w.Body.String(), errs.MoveRequiresCopy.Error()) {
		t.Fatalf("old caller wasn't told of rejected move: %s", w.Body.String())
	}
	wantMoveFixture(t, src, "source/same.txt", "original")
	wantMoveFixture(t, src, "source/fresh.txt", "fresh")
	wantMoveFixture(t, dst, "same.txt", "XXXXXXXX")
	wantNoMoveFixture(t, dst, "fresh.txt")
}

func TestMixedMovePreflightDoesNotStartNativeRows(t *testing.T) {
	src, _, user := setUpMoveSafety(t, "/team/a/batch-src/fixture-mount")
	putMoveFixture(t, src, "batch-src/native.txt", "not moved")
	if err := os.Mkdir(filepath.Join(src, "batch-dst"), 0700); err != nil {
		t.Fatal(err)
	}
	w := invokeHandler(t, user, MoveCopyReq{
		SrcDir: "/batch-src", DstDir: "/batch-dst", Names: []string{"native.txt", "fixture-mount"}, Overwrite: true, ReceiptVersion: 1,
	}, FsMove)
	items := decodeMoveCopyReceipt(t, w.Code, w.Body.Bytes()).Items
	if len(items) != 2 || items[0].Status != "unattempted" || items[1].Status != "copy_required" || items[1].TaskID != "" {
		t.Fatalf("mixed batch started or misreported a row: %+v", items)
	}
	wantMoveFixture(t, src, "batch-src/native.txt", "not moved")
	wantNoMoveFixture(t, src, "batch-dst/native.txt")
}

func TestOldMoveTaskAndIncompleteGroupNeverCleanUpSources(t *testing.T) {
	src, dst, _ := setUpMoveSafety(t, "/fixture-move-dst")
	for name, text := range map[string]string{
		"successful.txt": "complete", "failed.txt": "original",
		"partial/copied.txt": "copied", "partial/missing.txt": "missing",
		"partial/same-size.txt": "original",
	} {
		putMoveFixture(t, src, name, text)
	}
	for name, text := range map[string]string{
		"successful.txt": "complete", "failed.txt": "XXXXXXXX",
		"partial/copied.txt": "copied", "partial/same-size.txt": "YYYYYYYY",
	} {
		putMoveFixture(t, dst, name, text)
	}

	var legacy fs.FileTransferTask
	if err := json.Unmarshal([]byte(`{"TaskType":1,"src_storage_mp":"/","src_path":"/team/a/partial","dst_storage_mp":"/fixture-move-dst","dst_path":"/"}`), &legacy); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	legacy.SetCtx(ctx)
	legacy.SetRetry(0, 5)
	tache.Worker[*fs.FileTransferTask]{}.Execute(&legacy)
	if legacy.GetState() != tache.StateFailed || !errors.Is(legacy.GetErr(), errs.MoveRequiresCopy) {
		t.Fatalf("restored MOVE did not fail terminally: state %v, err %v", legacy.GetState(), legacy.GetErr())
	}
	cancel()
	legacy.SetRetry(0, 5)
	if err := legacy.Run(); !errors.Is(err, errs.MoveRequiresCopy) {
		t.Fatalf("canceled restored MOVE did not keep source: %v", err)
	}
	legacy.OnFailed()

	group := task_group.NewTaskGroupCoordinator("legacy-payloads", task_group.HookAndRemove)
	for _, name := range []string{"successful.txt", "failed.txt", "partial"} {
		group.AddTask("/fixture-move-dst", task_group.SrcPathToRemove("/team/a/"+name))
	}
	group.Done(context.Background(), "/fixture-move-dst", true)
	group.Done(context.Background(), "/fixture-move-dst", false)
	group.Done(ctx, "/fixture-move-dst", false)
	wantMoveFixture(t, src, "successful.txt", "complete")
	wantMoveFixture(t, src, "failed.txt", "original")
	wantMoveFixture(t, src, "partial/copied.txt", "copied")
	wantMoveFixture(t, src, "partial/missing.txt", "missing")
	wantMoveFixture(t, src, "partial/same-size.txt", "original")
	wantMoveFixture(t, dst, "failed.txt", "XXXXXXXX")
	wantMoveFixture(t, dst, "partial/same-size.txt", "YYYYYYYY")
	wantNoMoveFixture(t, dst, "partial/missing.txt")
}

func TestSafeMovesLeaveExplicitCopyAndNativeMoveWorking(t *testing.T) {
	src, dst, _ := setUpMoveSafety(t, "/fixture-copy-dst")
	putMoveFixture(t, src, "copied.txt", "copy me")
	putMoveFixture(t, src, "native.txt", "native move")
	if err := os.Mkdir(filepath.Join(src, "new-folder"), 0700); err != nil {
		t.Fatal(err)
	}
	ctx := context.WithValue(context.Background(), conf.NoTaskKey, struct{}{})
	if job, err := fs.Copy(ctx, "/team/a/copied.txt", "/fixture-copy-dst"); err != nil || job != nil {
		t.Fatalf("COPY returned %v, %v", job, err)
	}
	if job, err := fs.Move(ctx, "/team/a/native.txt", "/team/a/new-folder"); err != nil || job != nil {
		t.Fatalf("native MOVE returned %v, %v", job, err)
	}
	wantMoveFixture(t, dst, "copied.txt", "copy me")
	wantMoveFixture(t, src, "copied.txt", "copy me")
	wantMoveFixture(t, src, "new-folder/native.txt", "native move")
	wantNoMoveFixture(t, src, "native.txt")
}

type fixtureNoMoveStorage struct {
	driver.Driver
}

func (d fixtureNoMoveStorage) Config() driver.Config {
	cfg := d.Driver.Config()
	cfg.Name = "FixtureNoMove"
	return cfg
}

func TestSameStorageWithoutNativeMoveIsRejectedBeforeWriting(t *testing.T) {
	_, backing, user := setUpMoveSafety(t, "/fixture-unused-move")
	op.RegisterDriver(func() driver.Driver {
		return fixtureNoMoveStorage{Driver: &local.Local{}}
	})
	addition, err := utils.Json.MarshalToString(map[string]string{"root_folder_path": backing})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = op.CreateStorage(context.Background(), model.Storage{Driver: "FixtureNoMove", MountPath: "/team/a/no-move", Addition: addition}); err != nil {
		t.Fatal(err)
	}
	putMoveFixture(t, backing, "sources/x.txt", "source")
	if err := os.Mkdir(filepath.Join(backing, "targets"), 0700); err != nil {
		t.Fatal(err)
	}
	w := invokeHandler(t, user, MoveCopyReq{
		SrcDir: "/no-move/sources", DstDir: "/no-move/targets", Names: []string{"x.txt"}, Overwrite: true, ReceiptVersion: 1,
	}, FsMove)
	items := decodeMoveCopyReceipt(t, w.Code, w.Body.Bytes()).Items
	if len(items) != 1 || items[0].Status != "copy_required" || items[0].TaskID != "" {
		t.Fatalf("non-native receipt %+v", items)
	}
	wantMoveFixture(t, backing, "sources/x.txt", "source")
	wantNoMoveFixture(t, backing, "targets/x.txt")
}

func TestAliasMoveDoesNotRemoveUnpairedReplica(t *testing.T) {
	src, replica, _ := setUpMoveSafety(t, "/fixture-alias-replica")
	putMoveFixture(t, src, "alias-local/source/item.txt", "primary1")
	putMoveFixture(t, replica, "source/item.txt", "replica2")
	if err := os.Mkdir(filepath.Join(src, "alias-local", "target"), 0700); err != nil {
		t.Fatal(err)
	}
	addition, err := utils.Json.MarshalToString(map[string]string{
		"paths":               "source:/team/a/alias-local\nsource:/fixture-alias-replica\ndestination:/team/a/alias-local",
		"put_conflict_policy": "first",
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if _, err = op.CreateStorage(ctx, model.Storage{Driver: "Alias", MountPath: "/fixture-alias-move", Addition: addition}); err != nil {
		t.Fatal(err)
	}
	if job, err := fs.Move(ctx, "/fixture-alias-move/source/source/item.txt", "/fixture-alias-move/destination/target"); job != nil || !errors.Is(err, errs.MoveRequiresCopy) {
		t.Fatalf("unmatched alias MOVE returned %v, %v", job, err)
	}
	wantMoveFixture(t, src, "alias-local/source/item.txt", "primary1")
	wantMoveFixture(t, replica, "source/item.txt", "replica2")
	wantNoMoveFixture(t, src, "alias-local/target/item.txt")
}
