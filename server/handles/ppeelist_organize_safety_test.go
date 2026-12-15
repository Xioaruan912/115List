package handles

import (
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"os"
	"path/filepath"
	"testing"
)

func TestUndoKeepsPreexistingDestinationDirectory(t *testing.T) {
	ctx, dir := undoTestFolder(t)
	writeUndoFile(t, filepath.Join(dir, "into", "new.mkv"), "movie")
	if err := undoOp(ctx, journalOp{Op: "place", Dir: "/team/a", Old: "old.mkv", New: "new.mkv", Into: "into"}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "into")); err != nil {
		t.Fatalf("a destination directory not owned by this journal must remain: %v", err)
	}
}

func TestConsolidationCapabilityRequiresAllGlobalPermissions(t *testing.T) {
	const required = 1<<4 | 1<<5 | 1<<7
	full := &model.User{Role: model.ADMIN, Permission: required, BasePath: "/"}
	if !canConsolidateLibrary(full) {
		t.Fatal("full administrator should be eligible")
	}
	for _, missing := range []int32{1 << 4, 1 << 5, 1 << 7} {
		u := *full
		u.Permission &^= missing
		if canConsolidateLibrary(&u) {
			t.Fatal("a required operation permission was ignored")
		}
	}
	limited := *full
	limited.BasePath = "/library"
	if canConsolidateLibrary(&limited) || canConsolidateLibrary(nil) {
		t.Fatal("invalid global scope")
	}
}
func TestExistingTargetIsNeverVacant(t *testing.T) {
	ctx, dir := undoTestFolder(t)
	writeUndoFile(t, filepath.Join(dir, "Movie.MKV"), "destination")
	if err := requireVacant(ctx, "/team/a/Movie.MKV"); err == nil {
		t.Fatal("an existing name must be treated as occupied")
	}
	if err := requireVacant(ctx, "/team/a/new-name.mkv"); err != nil {
		t.Fatal(err)
	}
}
