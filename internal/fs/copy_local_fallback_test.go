package fs

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/OpenListTeam/OpenList/v4/drivers/local"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/db"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func registeredLocalFolderCopy(t *testing.T, showHidden bool) (context.Context, *local.Local, *local.Local) {
	t.Helper()
	src, dst := localDirectoryCopyFixture(t)
	ctx := context.WithValue(context.Background(), conf.NoTaskKey, struct{}{})
	database, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "copy.sqlite")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	db.Init(database)
	sqlDB, err := database.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	for _, disk := range []*local.Local{src, dst} {
		addition, err := json.Marshal(map[string]any{"root_folder_path": disk.GetRootPath(), "show_hidden": showHidden})
		if err != nil {
			t.Fatal(err)
		}
		id, err := op.CreateStorage(ctx, model.Storage{Driver: "Local", MountPath: disk.GetStorage().MountPath, Addition: string(addition)})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if err := op.DeleteStorageById(ctx, id); err != nil {
				t.Error(err)
			}
		})
	}
	return ctx, src, dst
}

func TestLocalFolderCopyFallsBackWithoutPrematureDestination(t *testing.T) {
	ctx, src, dst := registeredLocalFolderCopy(t, true)
	fixtureMkdir(t, src, "source", "empty", "nested")
	fixtureMkdir(t, src, "source", ".included")
	fixtureMkdir(t, src, "only-empty", "sub")
	fixtureMkdir(t, src, "dest")
	fixtureWrite(t, src, "source/note.txt", "fixture data")
	fixtureWrite(t, src, "source/.included/note.txt", "hidden is included when configured")
	mount := src.GetStorage().MountPath
	for _, name := range []string{"source", "only-empty"} {
		task, err := Copy(ctx, mount+"/"+name, mount+"/dest", true)
		if err != nil || task != nil {
			t.Fatalf("same Local mount synchronous copy of %s: task=%v, err=%v", name, task, err)
		}
	}
	fixtureFile(t, src, "dest/source/note.txt", "fixture data")
	fixtureFile(t, src, "dest/source/.included/note.txt", "hidden is included when configured")
	for _, empty := range []string{"dest/source/empty/nested", "dest/only-empty/sub"} {
		info, err := os.Stat(filepath.Join(src.GetRootPath(), filepath.FromSlash(empty)))
		if err != nil || !info.IsDir() {
			t.Fatalf("empty directory %s not copied: %v", empty, err)
		}
	}
	task, err := Copy(ctx, mount+"/source", dst.GetStorage().MountPath, true)
	if err != nil || task != nil {
		t.Fatalf("ordinary cross-Local folder copy: task=%v, err=%v", task, err)
	}
	fixtureFile(t, dst, "source/note.txt", "fixture data")
	fixtureFile(t, src, "source/note.txt", "fixture data")

	fixtureWrite(t, src, "standalone.txt", "regular fixture")
	for _, target := range []string{mount + "/dest", dst.GetStorage().MountPath} {
		task, err := Copy(ctx, mount+"/standalone.txt", target, true)
		if err != nil || task != nil {
			t.Fatalf("regular file copy to %s: task=%v, err=%v", target, task, err)
		}
	}
	fixtureFile(t, src, "dest/standalone.txt", "regular fixture")
	fixtureFile(t, dst, "standalone.txt", "regular fixture")
}

func TestLocalFolderCopyLeavesOccupiedDestinationUntouched(t *testing.T) {
	ctx, src, _ := registeredLocalFolderCopy(t, true)
	fixtureMkdir(t, src, "source", "empty")
	fixtureMkdir(t, src, "dest", "source")
	fixtureWrite(t, src, "dest/source/existing.txt", "leave me")
	mount := src.GetStorage().MountPath
	if _, err := Copy(ctx, mount+"/source", mount+"/dest", true); err == nil {
		t.Fatal("copy must not reuse another directory")
	}
	fixtureFile(t, src, "dest/source/existing.txt", "leave me")
	fixtureMissing(t, src, "dest/source/empty")
}

func TestLocalFolderCopyReportsHiddenEntriesWithoutExposingNames(t *testing.T) {
	ctx, src, _ := registeredLocalFolderCopy(t, false)
	fixtureMkdir(t, src, "source", ".fixture-dir-unlisted")
	fixtureMkdir(t, src, "dest")
	fixtureWrite(t, src, "source/.fixture-file-unlisted", "unlisted fixture")
	mount := src.GetStorage().MountPath
	_, err := Copy(ctx, mount+"/source", mount+"/dest", true)
	if err == nil || !strings.Contains(err.Error(), "hidden entries") ||
		strings.Contains(err.Error(), "fixture-dir-unlisted") || strings.Contains(err.Error(), "fixture-file-unlisted") {
		t.Fatalf("expected safe error for incomplete copy; got %v", err)
	}
	fixtureMissing(t, src, "dest/source")
	fixtureFile(t, src, "source/.fixture-file-unlisted", "unlisted fixture")

	fixtureMkdir(t, src, "visible-only", "empty")
	fixtureWrite(t, src, "visible-only/note.txt", "visible fixture")
	if _, err := Copy(ctx, mount+"/visible-only", mount+"/dest", true); err != nil {
		t.Fatalf("hide-hidden config must not block directories with only visible entries: %v", err)
	}
	fixtureFile(t, src, "dest/visible-only/note.txt", "visible fixture")
}
