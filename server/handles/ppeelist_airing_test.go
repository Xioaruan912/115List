package handles

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
)

func TestLibraryAiredCoverage(t *testing.T) {
	a := newLibraryAudit()
	p := ppeelist.Poster{Kind: "tv", ID: 567, Title: "Show"}
	a.include(p, "/library/show", 1, map[int]bool{1: true})
	a.include(p, "/library/second", 1, map[int]bool{1: true, 3: true})
	d := map[int]string{}
	for i := 1; i <= 17; i++ {
		d[i] = "2019-01-01"
	}
	d[18] = "2999-02-01"
	d[19] = ""
	gaps, c, _ := a.results(func(int, int) map[int]string { return d }, time.Now())
	if !slices.Equal(c["tv/567/1"], []int{1, 3}) || len(gaps) != 1 || !gaps[0].Aired || gaps[0].Have != 2 || gaps[0].MaxEp != 17 || len(gaps[0].Missing) != 15 || gaps[0].Missing[14] != 17 {
		t.Fatal(gaps, c)
	}
	gaps, _, _ = a.results(func(int, int) map[int]string { return nil }, time.Now())
	if len(gaps) != 1 || gaps[0].Aired || !slices.Equal(gaps[0].Missing, []int{2}) {
		t.Fatal(gaps)
	}
}

func TestUndoBundlePreflight(t *testing.T) {
	ctx, dir := undoTestFolder(t)
	op := journalOp{Op: "bundle", Dir: "/team/a/into", Into: "/team/a", Moved: []string{"A.srt", "A.mkv"}, Sizes: map[string]int64{"A.srt": 3, "A.mkv": 4}}
	writeUndoFile(t, filepath.Join(dir, "into", "A.srt"), "sub")
	writeUndoFile(t, filepath.Join(dir, "into", "A.mkv"), "demo")
	writeUndoFile(t, filepath.Join(dir, "A.mkv"), "keep")
	remembered := false
	remember := func(p string, n int64) error { remembered = p == "/team/a/A.mkv" && n == 4; return nil }
	if undoBundle(ctx, op, remember) == nil || remembered {
		t.Fatal("conflict accepted")
	}
	if _, err := os.Stat(filepath.Join(dir, "into", "A.srt")); err != nil {
		t.Fatal(err)
	}
}
func TestUndoBundleRetry(t *testing.T) {
	ctx, dir := undoTestFolder(t)
	op := journalOp{Op: "bundle", Dir: "/team/a/into", Into: "/team/a", Moved: []string{"A.srt", "A.mkv"}, Sizes: map[string]int64{"A.srt": 3, "A.mkv": 4}}
	writeUndoFile(t, filepath.Join(dir, "A.srt"), "sub")
	writeUndoFile(t, filepath.Join(dir, "into", "A.mkv"), "demo")
	remembered := false
	if err := undoBundle(ctx, op, func(p string, n int64) error { remembered = p == "/team/a/A.mkv" && n == 4; return nil }); err != nil || !remembered {
		t.Fatal(err)
	}
}
