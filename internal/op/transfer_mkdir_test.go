package op_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
)

func TestMakeDirNoReplaceUsesExactExistingParent(t *testing.T) {
	storage, root := localStorage(t, "/exclusive-mkdir-fixture")
	ctx := context.Background()
	if err := op.MakeDirNoReplace(ctx, storage, "/missing/child"); err == nil {
		t.Fatal("expected missing parent to fail")
	}
	if _, err := os.Lstat(filepath.Join(root, "missing")); !os.IsNotExist(err) {
		t.Fatalf("missing parent got created: %v", err)
	}
	if err := op.MakeDirNoReplace(ctx, storage, "/media/fresh"); err != nil {
		t.Fatal(err)
	}
	if err := op.MakeDirNoReplace(ctx, storage, "/media/fresh"); !errors.Is(err, errs.ObjectAlreadyExists) {
		t.Fatalf("repeated copy should report occupied: %v", err)
	}
	if err := op.MakeDirNoReplace(ctx, storage, "/media/v.mp4"); !errors.Is(err, errs.ObjectAlreadyExists) {
		t.Fatalf("existing file not protected: %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, "media", "fresh")); err != nil {
		t.Fatal(err)
	}
	if empty, err := op.CheckEmptyCopyDirectory(ctx, storage, "/media/fresh"); err != nil || !empty {
		t.Fatalf("newly created collection not empty: %t, %v", empty, err)
	}
	if err := os.WriteFile(filepath.Join(root, "media", "fresh", ".fixture"), []byte("marker"), 0600); err != nil {
		t.Fatal(err)
	}
	if empty, err := op.CheckEmptyCopyDirectory(ctx, storage, "/media/fresh"); err != nil || empty {
		t.Fatalf("hidden child must count, even if display would hide it: %t, %v", empty, err)
	}
}
