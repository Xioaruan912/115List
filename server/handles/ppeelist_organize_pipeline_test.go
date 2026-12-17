package handles

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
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
