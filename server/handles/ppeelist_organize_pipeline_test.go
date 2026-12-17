package handles

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/organize"
)

func TestAutomaticEditionSafety(t *testing.T) {
	a := ppeelist.RenameItem{Old: "A.2160p.mkv", New: "A.mkv", Reason: "version", Kind: "video"}
	b := ppeelist.RenameItem{Old: "A.1080p.mkv", New: "A - 1080P.mkv", Reason: "version", Kind: "video"}
	p := &ppeelist.RenamePlan{Subject: &ppeelist.Poster{ID: 1, Kind: "movie"}, Items: []ppeelist.RenameItem{a, b}}
	if !safeVersion(p, a) || !validateDestinations(p) {
		t.Fatal(p)
	}
	p.Items[1].Old = "B.2160p.mkv"
	if safeVersion(p, a) {
		t.Fatal("indistinguishable versions")
	}
	p.Items[1].Old = "unknown.mkv"
	if safeVersion(p, a) {
		t.Fatal("ambiguous edition")
	}
	p.Items[1].New = "a.MKV"
	if validateDestinations(p) {
		t.Fatal("collision")
	}
	p.Items[1].New = "../out"
	if validateDestinations(p) {
		t.Fatal("traversal")
	}
}

func TestAutoNoCollisionMerge(t *testing.T) {
	ctx, dir := undoTestFolder(t)
	for _, d := range []string{"season", "into/season"} {
		if err := os.MkdirAll(filepath.Join(dir, d), 0700); err != nil {
			t.Fatal(err)
		}
		writeUndoFile(t, filepath.Join(dir, d, "show.mkv"), d)
	}
	if err := moveUp(ctx, "/team/a/into", "season"); err == nil {
		t.Fatal("moveUp merged folders")
	}
	if _, err := unwrapFolder(ctx, "/team/a", "into"); err == nil {
		t.Fatal("unwrap merged folders")
	}
	for _, d := range []string{"season", "into/season"} {
		if got, err := os.ReadFile(filepath.Join(dir, d, "show.mkv")); err != nil || string(got) != d {
			t.Fatal(d, err)
		}
	}
}
func TestAutoUndoEmptyWrapper(t *testing.T) {
	ctx, dir := undoTestFolder(t)
	writeUndoFile(t, filepath.Join(dir, "show.mkv"), "episode")
	op := journalOp{Op: "up", Dir: "/team/a/wrapper", Old: "show.mkv"}
	for range 2 {
		if err := undoOp(ctx, op); err != nil {
			t.Fatal(err)
		}
	}
	if got, err := os.ReadFile(filepath.Join(dir, "wrapper", "show.mkv")); err != nil || string(got) != "episode" {
		t.Fatal(err)
	}
}

func TestCheckedWrapperTransaction(t *testing.T) {
	ctx, dir := undoTestFolder(t)
	file := filepath.Join(dir, "into", "episode.mkv")
	writeUndoFile(t, file, "demo")
	if moved, err := unwrapChecked(ctx, "/team/a", "into", func([]model.Obj) bool { return false }); err == nil || len(moved) > 0 {
		t.Fatal("ignored changed input")
	}
	moved, err := unwrapChecked(ctx, "/team/a", "into", func(objs []model.Obj) bool { return len(objs) == 1 && objs[0].GetSize() == 4 })
	if err != nil || len(moved) != 1 {
		t.Fatal(moved, err)
	}
	if err = undoOp(ctx, journalOp{Op: "unwrap", Dir: "/team/a", Old: "into", Moved: moved}); err != nil {
		t.Fatal(err)
	}
	if got, err := os.ReadFile(file); err != nil || string(got) != "demo" {
		t.Fatal(err)
	}
}

func TestWrapperIndexRequiresSameFiles(t *testing.T) {
	r := &organize.Report{Videos: 2, Bytes: 10}
	files := []ppeelist.NameEntry{{Name: "A", Size: 2}, {Name: "B", Size: 8}}
	if !matchesWrapperReport(files, []string{"B", "A"}, r) || matchesWrapperReport(files, []string{"A", "C"}, r) {
		t.Fatal("membership")
	}
	files[0].Size = 1
	if matchesWrapperReport(files, []string{"B", "A"}, r) {
		t.Fatal("changed size")
	}
}
