package webdav

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	_ "github.com/OpenListTeam/OpenList/v4/drivers/local"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/db"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/pkg/utils"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func localDAVCopyFixture(t *testing.T) (string, *Handler) {
	return localDAVCopyFixtureWithVisibility(t, true)
}

func localDAVCopyFixtureWithVisibility(t *testing.T, showHidden bool) (string, *Handler) {
	t.Helper()
	root := t.TempDir()
	previousConfig, previousDB := conf.Conf, db.GetDb()
	conf.Conf = conf.DefaultConfig(t.TempDir())
	database, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "fixture.sqlite")), &gorm.Config{})
	if err != nil {
		conf.Conf = previousConfig
		t.Fatal(err)
	}
	db.Init(database)
	t.Cleanup(func() {
		if sqlDB, err := database.DB(); err == nil {
			_ = sqlDB.Close()
		}
		conf.Conf = previousConfig
		if previousConfig != nil && previousDB != nil {
			db.Init(previousDB)
		}
	})
	addition, err := utils.Json.MarshalToString(map[string]any{"root_folder_path": root, "show_hidden": showHidden})
	if err != nil {
		t.Fatal(err)
	}
	id, err := op.CreateStorage(context.Background(), model.Storage{
		Driver: "Local", MountPath: "/copy-fixture", Addition: addition,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := op.DeleteStorageById(context.Background(), id); err != nil {
			t.Error(err)
		}
	})
	return root, &Handler{Prefix: "/dav", LockSystem: NewMemLS()}
}

func TestDAVCopyWritesExactRequestedFileName(t *testing.T) {
	root, h := localDAVCopyFixture(t)
	davCopyWrite(t, root, "source/note.txt", "copy this source")
	davCopyWrite(t, root, "target/note.txt", "unrelated original basename")
	w := davCopyRequest(h, "/source/note.txt", "/target/new-note.txt", "F", "0")
	if w.Code != http.StatusCreated {
		t.Fatalf("copy to a new file name: HTTP %d %s", w.Code, w.Body.String())
	}
	davCopyAssertFile(t, root, "target/new-note.txt", "copy this source")
	davCopyAssertFile(t, root, "target/note.txt", "unrelated original basename")
	davCopyAssertFile(t, root, "source/note.txt", "copy this source")

	w = davCopyRequest(h, "/source/note.txt", "/source/sibling.txt", "F", "")
	if w.Code != http.StatusCreated {
		t.Fatalf("same directory, different name: HTTP %d %s", w.Code, w.Body.String())
	}
	davCopyAssertFile(t, root, "source/sibling.txt", "copy this source")
	w = davCopyRequest(h, "/source/note.txt", "/source/note.txt", "T", "")
	if w.Code != http.StatusForbidden {
		t.Fatalf("same exact destination: HTTP %d %s", w.Code, w.Body.String())
	}
	davCopyAssertFile(t, root, "source/note.txt", "copy this source")
}

func TestDAVCopyRejectsUnsupportedCollectionRequestsBeforeWriting(t *testing.T) {
	root, h := localDAVCopyFixture(t)
	davCopyWrite(t, root, "source/folder/leaf.txt", "leave this alone")
	if err := os.Mkdir(filepath.Join(root, "target"), 0700); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		destination string
		depth       string
		overwrite   string
	}{
		{"/target/renamed", "infinity", ""},
		{"/target/folder", "infinity", "F"},
	} {
		w := davCopyRequest(h, "/source/folder", tc.destination, tc.overwrite, tc.depth)
		if w.Code != http.StatusNotImplemented {
			t.Errorf("destination %s, depth %q, overwrite %q: HTTP %d %s", tc.destination, tc.depth, tc.overwrite, w.Code, w.Body.String())
		}
	}
	for _, name := range []string{"target/folder", "target/renamed"} {
		davCopyAssertMissing(t, root, name)
	}
	davCopyAssertFile(t, root, "source/folder/leaf.txt", "leave this alone")
}

func TestDAVCopyCreatesExactEmptyAndShallowCollections(t *testing.T) {
	root, h := localDAVCopyFixture(t)
	davCopyWrite(t, root, "source/with-children/nested/leaf.txt", "do not copy")
	if err := os.Mkdir(filepath.Join(root, "source", "empty"), 0700); err != nil {
		t.Fatal(err)
	}
	davCopyWrite(t, root, "target/empty/keep.txt", "unrelated original basename")
	for _, tc := range []struct {
		src, dst, depth string
	}{
		{"/source/empty", "/target/new-empty", "infinity"},
		{"/source/with-children", "/target/new-shallow", "0"},
		{"/source/with-children", "/target/with-children", "0"},
	} {
		w := davCopyRequest(h, tc.src, tc.dst, "F", tc.depth)
		if w.Code != http.StatusCreated {
			t.Fatalf("exact collection %s -> %s (Depth %s): HTTP %d %s", tc.src, tc.dst, tc.depth, w.Code, w.Body.String())
		}
		children, err := os.ReadDir(filepath.Join(root, filepath.FromSlash(tc.dst)))
		if err != nil || len(children) != 0 {
			t.Fatalf("requested collection %s is not empty: %v %v", tc.dst, children, err)
		}
	}
	davCopyAssertFile(t, root, "target/empty/keep.txt", "unrelated original basename")
	davCopyAssertFile(t, root, "source/with-children/nested/leaf.txt", "do not copy")
}

func TestDAVCopyCannotProveHiddenOrLinkedCollectionEmpty(t *testing.T) {
	root, h := localDAVCopyFixtureWithVisibility(t, false)
	davCopyWrite(t, root, "source/hidden/.fixture", "not empty")
	if err := os.Mkdir(filepath.Join(root, "target"), 0700); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		source, destination string
	}{
		{"/source/hidden", "/target/renamed-hidden"},
	} {
		w := davCopyRequest(h, tc.source, tc.destination, "F", "infinity")
		if w.Code != http.StatusNotImplemented {
			t.Fatalf("hidden collection should not be treated as empty: HTTP %d %s", w.Code, w.Body.String())
		}
		davCopyAssertMissing(t, root, tc.destination)
	}
	if err := os.Mkdir(filepath.Join(root, "source", "empty"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("empty", filepath.Join(root, "source", "linked")); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	w := davCopyRequest(h, "/source/linked", "/target/renamed-link", "F", "infinity")
	if w.Code != http.StatusNotImplemented {
		t.Fatalf("symlink should not be treated as an empty collection: HTTP %d %s", w.Code, w.Body.String())
	}
	davCopyAssertMissing(t, root, "target/renamed-link")
}

func TestDAVCopyRefusesExistingDestinationWithoutTouchingIt(t *testing.T) {
	root, h := localDAVCopyFixture(t)
	davCopyWrite(t, root, "source/note.txt", "new bytes")
	davCopyWrite(t, root, "target/note.txt", "existing same name")
	davCopyWrite(t, root, "target/renamed.txt", "")
	for _, tc := range []struct {
		dest   string
		header string
		want   int
	}{
		{"/target/note.txt", "F", http.StatusPreconditionFailed},
		{"/target/renamed.txt", "F", http.StatusPreconditionFailed},
		{"/target/renamed.txt", "T", http.StatusConflict},
		{"/target/new.txt", "other", http.StatusBadRequest},
	} {
		w := davCopyRequest(h, "/source/note.txt", tc.dest, tc.header, "")
		if w.Code != tc.want {
			t.Errorf("destination %s, overwrite %q: HTTP %d, want %d", tc.dest, tc.header, w.Code, tc.want)
		}
	}
	davCopyAssertFile(t, root, "target/note.txt", "existing same name")
	davCopyAssertFile(t, root, "target/renamed.txt", "")
	davCopyAssertMissing(t, root, "target/new.txt")
}

func TestDAVCopyKeepsOrdinarySameNameCopy(t *testing.T) {
	root, h := localDAVCopyFixture(t)
	davCopyWrite(t, root, "source/note.txt", "ordinary file")
	davCopyWrite(t, root, "source/full/nested/leaf.txt", "ordinary folder content")
	for _, d := range []string{"source/empty", "target"} {
		if err := os.Mkdir(filepath.Join(root, d), 0700); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range []string{"note.txt", "empty", "full"} {
		w := davCopyRequest(h, "/source/"+name, "/target/"+name, "", "")
		if w.Code != http.StatusCreated {
			t.Fatalf("ordinary copy %s: HTTP %d %s", name, w.Code, w.Body.String())
		}
	}
	davCopyAssertFile(t, root, "target/note.txt", "ordinary file")
	davCopyAssertFile(t, root, "target/full/nested/leaf.txt", "ordinary folder content")
	if obj, err := os.Stat(filepath.Join(root, "target", "empty")); err != nil || !obj.IsDir() {
		t.Fatalf("ordinary directory absent: %v", err)
	}
}

func davCopyRequest(h *Handler, src, dst, overwrite, depth string) *httptest.ResponseRecorder {
	prefix := "/dav/copy-fixture"
	req := httptest.NewRequest("COPY", prefix+src, nil)
	req.Header.Set("Destination", prefix+dst)
	if overwrite != "" {
		req.Header.Set("Overwrite", overwrite)
	}
	if depth != "" {
		req.Header.Set("Depth", depth)
	}
	req = req.WithContext(context.WithValue(req.Context(), conf.UserKey, &model.User{
		Username: "fixture", BasePath: "/", Role: model.ADMIN, Permission: 65535,
	}))
	res := httptest.NewRecorder()
	h.ServeHTTP(res, req)
	return res
}

func davCopyWrite(t *testing.T, root, name, content string) {
	t.Helper()
	dst := filepath.Join(root, filepath.FromSlash(name))
	if err := os.MkdirAll(filepath.Dir(dst), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dst, []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
}

func davCopyAssertFile(t *testing.T, root, name, content string) {
	t.Helper()
	got, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(name)))
	if err != nil || string(got) != content {
		t.Fatalf("%s: got %q (%v), want %q", name, got, err, content)
	}
}

func davCopyAssertMissing(t *testing.T, root, name string) {
	t.Helper()
	if _, err := os.Lstat(filepath.Join(root, filepath.FromSlash(name))); !os.IsNotExist(err) {
		t.Error(fmt.Errorf("unexpected directory entry %s: %v", name, err))
	}
}
