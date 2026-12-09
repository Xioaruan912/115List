package local

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/OpenListTeam/OpenList/v4/internal/driver"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
)

func TestExclusiveLocalDirectoryOnlyOneConcurrentCreation(t *testing.T) {
	root := t.TempDir()
	d := &Local{Addition: Addition{RootPath: driver.RootPath{RootFolderPath: root}, MkdirPerm: "710"}}
	ctx := context.Background()
	if err := d.Init(ctx); err != nil {
		t.Fatal(err)
	}
	parent := &model.Object{Path: root, IsFolder: true}
	if err := os.Mkdir(filepath.Join(root, "control"), 0710); err != nil {
		t.Fatal(err)
	}

	const workers = 12
	results := make(chan error, workers)
	for range workers {
		go func() { results <- d.MakeDirNoReplace(ctx, parent, "fresh") }()
	}
	var made, conflicts int
	for range workers {
		switch err := <-results; {
		case err == nil:
			made++
		case errors.Is(err, errs.ObjectAlreadyExists):
			conflicts++
		default:
			t.Errorf("unexpected creation result: %v", err)
		}
	}
	if made != 1 || conflicts != workers-1 {
		t.Fatalf("got %d successful writes and %d occupied errors", made, conflicts)
	}
	expected, err := os.Stat(filepath.Join(root, "control"))
	if err != nil {
		t.Fatal(err)
	}
	actual, err := os.Stat(filepath.Join(root, "fresh"))
	if err != nil || !actual.IsDir() || actual.Mode().Perm() != expected.Mode().Perm() {
		t.Fatalf("new directory should respect configured mode: %v, %v", actual, err)
	}
}

func TestExclusiveLocalDirectoryPreservesExistingEntriesAndRejectsLinks(t *testing.T) {
	root, outside := t.TempDir(), t.TempDir()
	d := &Local{Addition: Addition{RootPath: driver.RootPath{RootFolderPath: root}, MkdirPerm: "700"}}
	ctx := context.Background()
	if err := d.Init(ctx); err != nil {
		t.Fatal(err)
	}
	parent := &model.Object{Path: root, IsFolder: true}
	for _, value := range []string{"..", "", "new/file", "new\\file"} {
		if err := d.MakeDirNoReplace(ctx, parent, value); !errors.Is(err, errs.RelativePath) {
			t.Errorf("invalid name %q: %v", value, err)
		}
	}
	cancelCtx, cancel := context.WithCancel(ctx)
	cancel()
	if err := d.MakeDirNoReplace(cancelCtx, parent, "canceled"); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	existing := filepath.Join(root, "existing")
	if err := os.WriteFile(existing, []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := d.MakeDirNoReplace(ctx, parent, "existing"); !errors.Is(err, errs.ObjectAlreadyExists) {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(existing); err != nil || string(data) != "fixture" {
		t.Fatalf("existing file changed: %q, %v", data, err)
	}
	link := filepath.Join(root, "fixture-link")
	if err := os.Symlink(outside, link); err != nil {
		t.Skipf("symlinks not available: %v", err)
	}
	if err := d.MakeDirNoReplace(ctx, parent, "fixture-link"); !errors.Is(err, errs.ObjectAlreadyExists) {
		t.Fatalf("existing link should be unchanged: %v", err)
	}
	linked := &model.Object{Path: link, IsFolder: true}
	if err := d.MakeDirNoReplace(ctx, linked, "not-copied"); !errors.Is(err, errs.TransferTargetUnverified) {
		t.Fatalf("symbolic link parent not rejected: %v", err)
	}
	if _, err := os.Stat(filepath.Join(outside, "not-copied")); !os.IsNotExist(err) {
		t.Fatalf("copy was redirected: %v", err)
	}
	if empty, err := d.CheckEmptyCopyDirectory(ctx, linked); empty || !errors.Is(err, errs.TransferTargetUnverified) {
		t.Fatalf("symbolic link source was not rejected: %t, %v", empty, err)
	}
}
