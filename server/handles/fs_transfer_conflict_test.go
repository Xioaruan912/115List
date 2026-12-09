package handles

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/OpenListTeam/OpenList/v4/drivers/local"
	"github.com/OpenListTeam/OpenList/v4/internal/driver"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/pkg/utils"
	"github.com/gin-gonic/gin"
)

type strictConflictFixture struct {
	local.Local
	writes     *int
	getFailure bool
}

func (d *strictConflictFixture) Config() driver.Config {
	cfg := d.Local.Config()
	cfg.Name = "StrictConflictFixture"
	return cfg
}

func (d *strictConflictFixture) Get(ctx context.Context, path string) (model.Obj, error) {
	if d.getFailure && path == "/destination/blocked.txt" {
		return nil, errors.New("synthetic detail timeout with private backend detail")
	}
	return d.Local.Get(ctx, path)
}

func (d *strictConflictFixture) Copy(context.Context, model.Obj, model.Obj) error {
	*d.writes = *d.writes + 1
	return nil
}

func (d *strictConflictFixture) Move(context.Context, model.Obj, model.Obj) error {
	*d.writes = *d.writes + 1
	return nil
}

// This wrapper exposes no direct getter; its fallback is a real directory
// listing which can fail for the destination.
type listConflictFixture struct {
	driver.Driver
	root     string
	writes   *int
	failList bool
}

func (d *listConflictFixture) Config() driver.Config {
	cfg := d.Driver.Config()
	cfg.Name = "ListConflictFixture"
	return cfg
}

func (d *listConflictFixture) GetRoot(context.Context) (model.Obj, error) {
	return &model.Object{Path: d.root, IsFolder: true}, nil
}

func (d *listConflictFixture) List(ctx context.Context, obj model.Obj, args model.ListArgs) ([]model.Obj, error) {
	if d.failList && obj.GetPath() == filepath.Join(d.root, "destination") {
		return nil, errors.New("synthetic list timeout with private backend detail")
	}
	return d.Driver.List(ctx, obj, args)
}

func (d *listConflictFixture) Copy(context.Context, model.Obj, model.Obj) error {
	*d.writes = *d.writes + 1
	return nil
}

func (d *listConflictFixture) Move(context.Context, model.Obj, model.Obj) error {
	*d.writes = *d.writes + 1
	return nil
}

func TestTransferConflictReadErrorsNeverDispatch(t *testing.T) {
	for _, tc := range []struct {
		name    string
		handler gin.HandlerFunc
		list    bool
	}{
		{"copy direct get", FsCopy, false},
		{"move direct get", FsMove, false},
		{"copy fresh list", FsCopy, true},
		{"move fresh list", FsMove, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			writes, req, user := setupTransferConflictFixture(t, tc.list, true)
			for _, version := range []int{0, 1} {
				req.ReceiptVersion = version
				w := invokeHandler(t, user, req, tc.handler)
				body := w.Body.String()
				if *writes != 0 || !strings.Contains(body, `"code":409`) ||
					!strings.Contains(body, errs.TransferTargetUnverified.Error()+"; no files were changed") ||
					strings.Contains(body, "private backend detail") {
					t.Fatalf("preflight error leaked or started a write; writes=%d response=%s", *writes, body)
				}
			}
		})
	}
}

func TestTransferConflictDoesNotTreatDanglingSymlinkAsAbsent(t *testing.T) {
	src, _, user := setUpMoveSafety(t, "/unused-symlink-conflict")
	putMoveFixture(t, src, "sym-source/item.txt", "source bytes")
	if err := os.Mkdir(filepath.Join(src, "sym-destination"), 0700); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(src, "sym-destination", "item.txt")
	if err := os.Symlink("fixture-nonexistent", link); err != nil {
		t.Skipf("symlinks unavailable on this host: %v", err)
	}
	w := invokeHandler(t, user, MoveCopyReq{
		SrcDir: "/sym-source", DstDir: "/sym-destination", Names: []string{"item.txt"},
		SkipExisting: true, ReceiptVersion: 1,
	}, FsCopy)
	items := decodeMoveCopyReceipt(t, w.Code, w.Body.Bytes()).Items
	if len(items) != 1 || items[0].Status != "skipped_conflict" {
		t.Fatalf("dangling symlink is an existing directory entry: %+v", items)
	}
	if actual, err := os.Readlink(link); err != nil || actual != "fixture-nonexistent" {
		t.Fatalf("link changed: %q %v", actual, err)
	}
	wantNoMoveFixture(t, src, "sym-destination/fixture-nonexistent")
}

func setupTransferConflictFixture(t *testing.T, listOnly, shouldFail bool) (*int, MoveCopyReq, *model.User) {
	t.Helper()
	_, backing, user := setUpMoveSafety(t, "/unrelated-transfer-fixture")
	writes := new(int)
	name := "StrictConflictFixture"
	if listOnly {
		name = "ListConflictFixture"
		op.RegisterDriver(func() driver.Driver {
			return &listConflictFixture{Driver: &local.Local{}, root: backing, writes: writes, failList: shouldFail}
		})
	} else {
		op.RegisterDriver(func() driver.Driver {
			return &strictConflictFixture{writes: writes, getFailure: shouldFail}
		})
	}
	addition, err := utils.Json.MarshalToString(map[string]any{"root_folder_path": backing, "show_hidden": true})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = op.CreateStorage(context.Background(), model.Storage{Driver: name, MountPath: "/team/a/conflict-check", Addition: addition}); err != nil {
		t.Fatal(err)
	}
	putMoveFixture(t, backing, "source/fresh.txt", "new")
	putMoveFixture(t, backing, "source/blocked.txt", "new")
	putMoveFixture(t, backing, "destination/blocked.txt", "old")
	return writes, MoveCopyReq{
		SrcDir: "/conflict-check/source", DstDir: "/conflict-check/destination",
		Names: []string{"fresh.txt", "blocked.txt"}, SkipExisting: true, ReceiptVersion: 1,
	}, user
}

func TestTransferConflictConfirmedMissingAndKnownConflict(t *testing.T) {
	for _, listOnly := range []bool{false, true} {
		t.Run(fmt.Sprint(listOnly), func(t *testing.T) {
			writes, req, user := setupTransferConflictFixture(t, listOnly, false)
			w := invokeHandler(t, user, req, FsCopy)
			items := decodeMoveCopyReceipt(t, w.Code, w.Body.Bytes()).Items
			if *writes != 1 || len(items) != 2 || items[0].Status != "completed" || items[1].Status != "skipped_conflict" {
				t.Fatalf("known state was not correctly applied: calls=%d receipt=%+v", *writes, items)
			}
			req.ReceiptVersion, req.SkipExisting = 0, false
			w = invokeHandler(t, user, req, FsCopy)
			if *writes != 1 || !strings.Contains(w.Body.String(), `"code":403`) ||
				!strings.Contains(w.Body.String(), "file [blocked.txt] exists") {
				t.Fatalf("legacy skip-off collision changed: calls=%d body=%s", *writes, w.Body.String())
			}
			req.Overwrite = true
			w = invokeHandler(t, user, req, FsCopy)
			if *writes != 3 || !strings.Contains(w.Body.String(), "Copy operations completed immediately") {
				t.Fatalf("explicit overwrite changed: calls=%d body=%s", *writes, w.Body.String())
			}
		})
	}
}

func TestCopyGuardBlocksAliasesAndDescendants(t *testing.T) {
	src, _, user := setUpMoveSafety(t, "/copy-location-unused")
	putMoveFixture(t, src, "source/folder/nested/entry", "keep")
	putMoveFixture(t, src, "source/folder-sibling/entry", "sibling")
	addition, err := utils.Json.MarshalToString(map[string]string{"paths": "inside:/team/a/source"})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if _, err = op.CreateStorage(ctx, model.Storage{Driver: "Alias", MountPath: "/team/a/copy-location-alias", Addition: addition}); err != nil {
		t.Fatal(err)
	}
	addition, err = utils.Json.MarshalToString(map[string]string{"root_folder_path": filepath.Join(src, "source")})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = op.CreateStorage(ctx, model.Storage{Driver: "Local", MountPath: "/team/a/copy-location-duplicate", Addition: addition}); err != nil {
		t.Fatal(err)
	}
	destinations := []string{"/source", "/source/folder", "/source/folder/nested", "/copy-location-alias/folder/nested", "/copy-location-duplicate/folder/nested"}
	if err := os.Symlink(filepath.Join(src, "source/folder/nested"), filepath.Join(src, "copy-location-symlink")); err == nil {
		destinations = append(destinations, "/copy-location-symlink")
	}
	for _, dest := range destinations {
		w := invokeHandler(t, user, MoveCopyReq{
			SrcDir: "/source", DstDir: dest, Names: []string{"folder"}, Overwrite: true, ReceiptVersion: 1,
		}, FsCopy)
		if !strings.Contains(w.Body.String(), `"code":400`) || !strings.Contains(w.Body.String(), errs.CopyIntoSelf.Error()) {
			t.Fatalf("copy to %s was not rejected: %s", dest, w.Body.String())
		}
	}
	if err := op.CheckCopyDestination("/team/a/source/folder", "/team/a/source/folder-sibling"); err != nil {
		t.Fatalf("prefix sibling is not a descendant: %v", err)
	}
	wantMoveFixture(t, src, "source/folder/nested/entry", "keep")
	wantNoMoveFixture(t, src, "source/folder/nested/folder")
}
