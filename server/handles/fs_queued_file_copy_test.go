package handles

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/OpenListTeam/OpenList/v4/drivers/local"
	"github.com/OpenListTeam/OpenList/v4/internal/driver"
	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/pkg/utils"
	"github.com/OpenListTeam/tache"
)

func TestQueuedCopyChecksLateConflictAndRetryPolicy(t *testing.T) {
	for _, tc := range []struct {
		name      string
		overwrite bool
		lateBytes string
	}{
		{name: "default preserves late zero byte file"},
		{name: "default preserves late nonempty file", lateBytes: "someone else's copy"},
		{name: "authorized overwrite", overwrite: true, lateBytes: "old contents"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			src, dst, user := setUpMoveSafety(t, "/team/a/late-copy-target")
			putMoveFixture(t, src, "late-copy-source/fixture.txt", "copied source")
			manager := tache.NewManager[*fs.FileTransferTask](tache.WithRunning(false), tache.WithWorks(1), tache.WithMaxRetry(5))
			prev := fs.CopyTaskManager
			fs.CopyTaskManager = manager
			t.Cleanup(func() { fs.CopyTaskManager = prev })
			req := MoveCopyReq{
				SrcDir: "/late-copy-source", DstDir: "/late-copy-target",
				Names: []string{"fixture.txt"}, Overwrite: tc.overwrite, ReceiptVersion: 1,
			}
			w := invokeHandler(t, user, req, FsCopy)
			items := decodeMoveCopyReceipt(t, w.Code, w.Body.Bytes()).Items
			if len(items) != 1 || items[0].Status != "queued" || items[0].TaskID == "" {
				t.Fatalf("copy was not queued: %+v", items)
			}
			job, ok := manager.GetByID(items[0].TaskID)
			if !ok {
				t.Fatal("queue did not contain returned task")
			}
			var restored fs.FileTransferTask
			encoded, err := json.Marshal(job)
			if err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal(encoded, &restored); err != nil || restored.AllowFileOverwrite != tc.overwrite {
				t.Fatalf("persisted overwrite permission changed: %s (%v)", encoded, err)
			}
			// All writes are into t.TempDir; insert a collision after API
			// preflight and before letting the background worker proceed.
			putMoveFixture(t, dst, "fixture.txt", tc.lateBytes)
			manager.Start()
			manager.Wait()
			if tc.overwrite {
				if job.GetState() != tache.StateSucceeded {
					t.Fatalf("explicit overwrite failed: %v", job.GetErr())
				}
				wantMoveFixture(t, dst, "fixture.txt", "copied source")
				return
			}
			if job.GetState() != tache.StateFailed || job.GetErr() == nil ||
				!strings.Contains(job.GetErr().Error(), "destination already exists") {
				t.Fatalf("late conflict did not visibly fail: state=%v error=%v", job.GetState(), job.GetErr())
			}
			retries, _ := job.GetRetry()
			if retries != 0 || job.Retryable() {
				t.Fatalf("conflict refusal used %d automatic retries", retries)
			}
			wantMoveFixture(t, dst, "fixture.txt", tc.lateBytes)
			manager.Retry(job.GetID())
			manager.Wait()
			if job.GetState() != tache.StateFailed {
				t.Fatal("manual retry must not grant overwrite")
			}
			wantMoveFixture(t, dst, "fixture.txt", tc.lateBytes)
			if err := os.Remove(filepath.Join(dst, "fixture.txt")); err != nil {
				t.Fatal(err)
			}
			manager.Retry(job.GetID())
			manager.Wait()
			if job.GetState() != tache.StateSucceeded {
				t.Fatalf("manual retry after clearing the target failed: %v", job.GetErr())
			}
			if !job.Retryable() || !job.Recoverable() || job.GetTotalBytes() != int64(len("copied source")) {
				t.Fatal("a regular successful copy lost its ordinary retry/recovery or size")
			}
			wantMoveFixture(t, dst, "fixture.txt", "copied source")
			wantMoveFixture(t, src, "late-copy-source/fixture.txt", "copied source")
		})
	}
}

func TestLegacyQueuedFileCopyNeverDefaultsToOverwrite(t *testing.T) {
	src, dst, _ := setUpMoveSafety(t, "/team/a/legacy-copy-target")
	putMoveFixture(t, src, "legacy-fixture.txt", "source")
	putMoveFixture(t, dst, "legacy-fixture.txt", "do not replace")
	var job fs.FileTransferTask
	if err := json.Unmarshal([]byte(`{
		"TaskType":0, "src_storage_mp":"/", "src_path":"/team/a/legacy-fixture.txt",
		"dst_storage_mp":"/team/a/legacy-copy-target", "dst_path":"/"
	}`), &job); err != nil {
		t.Fatal(err)
	}
	job.SetCtx(context.Background())
	job.SetRetry(0, 3)
	tache.Worker[*fs.FileTransferTask]{}.Execute(&job)
	if job.AllowFileOverwrite || job.GetState() != tache.StateFailed || job.GetErr() == nil ||
		!strings.Contains(job.GetErr().Error(), "destination already exists") {
		t.Fatalf("restored legacy file copy used unsafe policy: state=%v err=%v", job.GetState(), job.GetErr())
	}
	wantMoveFixture(t, dst, "legacy-fixture.txt", "do not replace")
	wantMoveFixture(t, src, "legacy-fixture.txt", "source")
}

type queuedCopyDestinationFixture struct {
	local.Local
	fail   *bool
	writes *int
}

func (d *queuedCopyDestinationFixture) Config() driver.Config {
	cfg := d.Local.Config()
	cfg.Name = "FixtureQueuedCopyDestination"
	return cfg
}

func (d *queuedCopyDestinationFixture) Get(ctx context.Context, name string) (model.Obj, error) {
	if *d.fail && name == "/fixture.txt" {
		return nil, errors.New("fixture provider lookup timeout")
	}
	return d.Local.Get(ctx, name)
}

func (d *queuedCopyDestinationFixture) PutNoReplace(context.Context, model.Obj, model.FileStreamer, driver.UpdateProgress) error {
	*d.writes = *d.writes + 1
	return errors.New("unexpected write attempt")
}

func TestQueuedCopyUnverifiedDestinationStopsBeforeDriverWrite(t *testing.T) {
	src, backing, user := setUpMoveSafety(t, "/unused-queued-copy-destination")
	putMoveFixture(t, src, "late-copy-source/fixture.txt", "source")
	fail, writes := false, 0
	op.RegisterDriver(func() driver.Driver {
		return &queuedCopyDestinationFixture{fail: &fail, writes: &writes}
	})
	addition, err := utils.Json.MarshalToString(map[string]string{"root_folder_path": backing})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = op.CreateStorage(context.Background(), model.Storage{
		Driver: "FixtureQueuedCopyDestination", MountPath: "/team/a/unverified-copy", Addition: addition,
	}); err != nil {
		t.Fatal(err)
	}
	manager := tache.NewManager[*fs.FileTransferTask](tache.WithRunning(false), tache.WithWorks(1), tache.WithMaxRetry(3))
	prev := fs.CopyTaskManager
	fs.CopyTaskManager = manager
	t.Cleanup(func() { fs.CopyTaskManager = prev })
	w := invokeHandler(t, user, MoveCopyReq{SrcDir: "/late-copy-source", DstDir: "/unverified-copy",
		Names: []string{"fixture.txt"}, ReceiptVersion: 1}, FsCopy)
	items := decodeMoveCopyReceipt(t, w.Code, w.Body.Bytes()).Items
	if len(items) != 1 || items[0].Status != "queued" {
		t.Fatalf("did not queue a copy before simulating the error: %+v", items)
	}
	job, ok := manager.GetByID(items[0].TaskID)
	if !ok {
		t.Fatal("missing queued task")
	}
	fail = true
	manager.Start()
	manager.Wait()
	if writes != 0 || job.GetState() != tache.StateFailed || job.GetErr() == nil ||
		!strings.Contains(job.GetErr().Error(), "destination could not be verified") || job.Retryable() {
		t.Fatalf("unknown result: %d writes, state %v, err %v", writes, job.GetState(), job.GetErr())
	}
	wantNoMoveFixture(t, backing, "fixture.txt")
}
