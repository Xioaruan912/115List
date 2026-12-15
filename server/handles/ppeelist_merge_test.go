package handles

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/pkg/utils"
)

func setupMergeTestRoot(t *testing.T, permission int32) (context.Context, string) {
	t.Helper()
	root := t.TempDir()
	oldDir := flags.DataDir
	flags.DataDir = t.TempDir()
	t.Cleanup(func() { flags.DataDir = oldDir })
	op.Cache = op.NewCacheManager()
	user := setupBackslashTraversalTest(t, root, permission)
	user.BasePath = "/"
	ctx := context.WithValue(context.Background(), conf.UserKey, user)
	ctx = context.WithValue(ctx, conf.SkipHookKey, struct{}{})
	return ctx, root
}

func TestMergeDirPreservesSameSizeDifferentContent(t *testing.T) {
	ctx, root := setupMergeTestRoot(t, 1<<3|1<<4|1<<5|1<<7)
	srcDir := filepath.Join(root, "src")
	dstDir := filepath.Join(root, "dst")
	if err := os.MkdirAll(srcDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(dstDir, 0o700); err != nil {
		t.Fatal(err)
	}

	// Exact same length (16 bytes), different content: neither may be deleted.
	writeUndoFile(t, filepath.Join(srcDir, "sub.srt"), "AAAA-SOURCE-1111")
	writeUndoFile(t, filepath.Join(dstDir, "sub.srt"), "BBBB-TARGET-2222")

	if err := mergeDirIntoExisting(ctx, "/src", "/dst"); err != nil {
		t.Fatalf("mergeDirIntoExisting failed: %v", err)
	}

	gotDst, err := os.ReadFile(filepath.Join(dstDir, "sub.srt"))
	if err != nil || string(gotDst) != "BBBB-TARGET-2222" {
		t.Fatalf("destination file altered or missing: %q err=%v", string(gotDst), err)
	}
	gotAlt, err := os.ReadFile(filepath.Join(dstDir, "sub - 保留版.srt"))
	if err != nil || string(gotAlt) != "AAAA-SOURCE-1111" {
		t.Fatalf("source differing content was not preserved as 保留版: %q err=%v", string(gotAlt), err)
	}
	if _, err := os.Stat(srcDir); !os.IsNotExist(err) {
		t.Fatalf("expected empty srcDir to be removed after moving 保留版, err=%v", err)
	}
}

func TestMergeDirIdenticalContentWithoutCanRemove(t *testing.T) {
	// Without CanRemove permission: identical files must still be preserved, not deleted.
	ctxNoRm, rootNoRm := setupMergeTestRoot(t, 1<<3|1<<4|1<<5) // write/rename/move, no remove
	_ = os.MkdirAll(filepath.Join(rootNoRm, "src"), 0o700)
	_ = os.MkdirAll(filepath.Join(rootNoRm, "dst"), 0o700)
	writeUndoFile(t, filepath.Join(rootNoRm, "src", "ep01.srt"), "SAME-SUBTITLE-BYTES")
	writeUndoFile(t, filepath.Join(rootNoRm, "dst", "ep01.srt"), "SAME-SUBTITLE-BYTES")

	if err := mergeDirIntoExisting(ctxNoRm, "/src", "/dst"); err != nil {
		t.Fatalf("merge without CanRemove failed: %v", err)
	}
	if _, err := os.Stat(filepath.Join(rootNoRm, "dst", "ep01 - 保留版.srt")); err != nil {
		t.Fatalf("expected copy preserved without CanRemove: %v", err)
	}
	if _, err := os.Stat(filepath.Join(rootNoRm, "src")); err != nil {
		t.Fatalf("expected src dir kept when CanRemove is false: %v", err)
	}
}

func TestMergeDirIdenticalContentWithCanRemove(t *testing.T) {
	// With CanRemove permission: byte-identical duplicate is safely removed.
	ctxRm, rootRm := setupMergeTestRoot(t, 1<<3|1<<4|1<<5|1<<7)
	_ = os.MkdirAll(filepath.Join(rootRm, "src"), 0o700)
	_ = os.MkdirAll(filepath.Join(rootRm, "dst"), 0o700)
	writeUndoFile(t, filepath.Join(rootRm, "src", "ep01.srt"), "SAME-SUBTITLE-BYTES")
	writeUndoFile(t, filepath.Join(rootRm, "dst", "ep01.srt"), "SAME-SUBTITLE-BYTES")

	if err := mergeDirIntoExisting(ctxRm, "/src", "/dst"); err != nil {
		t.Fatalf("merge with CanRemove failed: %v", err)
	}
	if _, err := os.Stat(filepath.Join(rootRm, "dst", "ep01 - 保留版.srt")); !os.IsNotExist(err) {
		t.Fatalf("expected identical duplicate removed, not duplicated")
	}
	if got, err := os.ReadFile(filepath.Join(rootRm, "dst", "ep01.srt")); err != nil || string(got) != "SAME-SUBTITLE-BYTES" {
		t.Fatalf("target copy missing: %q err=%v", string(got), err)
	}
	if _, err := os.Stat(filepath.Join(rootRm, "src")); !os.IsNotExist(err) {
		t.Fatalf("expected empty src dir removed, err=%v", err)
	}
}

func TestObjsHaveVerifiedSameContentHashes(t *testing.T) {
	sha1A := strings.Repeat("a", 40)
	sha1B := strings.Repeat("b", 40)
	md5Same := strings.Repeat("c", 32)

	makeObj := func(size int64, hashes map[*utils.HashType]string) model.Obj {
		return &model.Object{
			Name:     "movie.mkv",
			Size:     size,
			Modified: time.Now(),
			HashInfo: utils.NewHashInfoByMap(hashes),
		}
	}

	// Non-local objects without hashes must return false even with identical size.
	if objsHaveVerifiedSameContent("/remote/a", "/remote/b", makeObj(1024, nil), makeObj(1024, nil)) {
		t.Fatal("expected false when hashes are absent on non-local paths")
	}
	// Identical SHA-1 + identical size -> true.
	if !objsHaveVerifiedSameContent("/remote/a", "/remote/b",
		makeObj(1024, map[*utils.HashType]string{utils.SHA1: sha1A}),
		makeObj(1024, map[*utils.HashType]string{utils.SHA1: strings.ToUpper(sha1A)}),
	) {
		t.Fatal("expected true for matching case-insensitive SHA-1")
	}
	// Differing SHA-1 -> false.
	if objsHaveVerifiedSameContent("/remote/a", "/remote/b",
		makeObj(1024, map[*utils.HashType]string{utils.SHA1: sha1A}),
		makeObj(1024, map[*utils.HashType]string{utils.SHA1: sha1B}),
	) {
		t.Fatal("expected false for differing SHA-1")
	}
	// Matching MD5 but conflicting SHA-1 -> false.
	if objsHaveVerifiedSameContent("/remote/a", "/remote/b",
		makeObj(1024, map[*utils.HashType]string{utils.SHA1: sha1A, utils.MD5: md5Same}),
		makeObj(1024, map[*utils.HashType]string{utils.SHA1: sha1B, utils.MD5: md5Same}),
	) {
		t.Fatal("expected false when SHA-1 conflicts despite matching MD5")
	}
	// Malformed hash length -> false.
	if objsHaveVerifiedSameContent("/remote/a", "/remote/b",
		makeObj(1024, map[*utils.HashType]string{utils.SHA1: "deadbeef"}),
		makeObj(1024, map[*utils.HashType]string{utils.SHA1: "deadbeef"}),
	) {
		t.Fatal("expected false for malformed short digest")
	}
}

func TestRenameFolderToAndUndoRefuseImplicitMerge(t *testing.T) {
	ctx, root := setupMergeTestRoot(t, 1<<3|1<<4|1<<5|1<<7)
	if err := os.MkdirAll(filepath.Join(root, "ShowOld"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(root, "ShowNew"), 0o700); err != nil {
		t.Fatal(err)
	}
	writeUndoFile(t, filepath.Join(root, "ShowOld", "ep1.mkv"), "old-ep")
	writeUndoFile(t, filepath.Join(root, "ShowNew", "ep1.mkv"), "new-ep")

	if _, err := renameFolderTo(ctx, "/ShowOld", "ShowNew", nil); err == nil || !strings.Contains(err.Error(), "exists") {
		t.Fatalf("expected renameFolderTo to refuse implicit merge with 'exists', got %v", err)
	}
	if err := undoOp(ctx, journalOp{Op: "folder", Dir: "/", Old: "ShowOld", New: "ShowNew"}); err == nil {
		t.Fatal("expected undoOp folder to refuse when both Old and New exist")
	}
	if got, _ := os.ReadFile(filepath.Join(root, "ShowOld", "ep1.mkv")); string(got) != "old-ep" {
		t.Fatalf("ShowOld content altered: %q", string(got))
	}
	if got, _ := os.ReadFile(filepath.Join(root, "ShowNew", "ep1.mkv")); string(got) != "new-ep" {
		t.Fatalf("ShowNew content altered: %q", string(got))
	}
}
