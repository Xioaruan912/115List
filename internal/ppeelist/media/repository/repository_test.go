package repository

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/core"
)

func TestIndexIsolationManualAndMigration(t *testing.T) {
	dir := t.TempDir()
	postersPath := filepath.Join(dir, "posters.json")
	if err := os.WriteFile(postersPath, []byte(`{"season 1":{"kind":"tv","id":1405,"dir":"/115/剧A","name":"Season 1","manual":true}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := EnsureV1Backup(dir); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "posters.json.v1.bak")); err != nil {
		t.Fatalf("expected backup file: %v", err)
	}

	idx, existed := OpenIndex(dir)
	if existed {
		t.Fatal("expected fresh index before first save")
	}
	n := MigrateV1Entries(idx, map[string]V1Entry{
		"season 1": {Kind: "tv", ID: 1405, Name: "Season 1", Dir: "/115/剧A", Manual: true, At: 100},
	})
	if n != 1 {
		t.Fatalf("migrated = %d, want 1", n)
	}

	// Same name in different dir must coexist cleanly.
	idx.Put(&InstanceRecord{
		Space:  core.SpaceOrdinary,
		Dir:    "/115/剧B",
		Name:   "Season 1",
		Role:   core.RoleSeason,
		Kind:   "tv",
		ID:     999,
		Season: 1,
		Source: core.SourceAuto,
	})

	a := idx.Get(core.SpaceOrdinary, "/115/剧A", "Season 1")
	b := idx.Get(core.SpaceOrdinary, "/115/剧B", "Season 1")
	if a == nil || !a.Manual || a.ID != 1405 {
		t.Fatalf("剧A Season 1 corrupted: %+v", a)
	}
	if b == nil || b.Manual || b.ID != 999 {
		t.Fatalf("剧B Season 1 corrupted: %+v", b)
	}

	// Auto lookup must never overwrite manual record.
	if ok := idx.Put(&InstanceRecord{
		Space:  core.SpaceOrdinary,
		Dir:    "/115/剧A",
		Name:   "Season 1",
		Role:   core.RoleSeason,
		Kind:   "tv",
		ID:     777,
		Source: core.SourceAuto,
	}); ok {
		t.Fatal("auto Put should not overwrite manual record")
	}
	if err := idx.SaveNow(); err != nil {
		t.Fatal(err)
	}
	reloaded, existed2 := OpenIndex(dir)
	if !existed2 || reloaded.Get(core.SpaceOrdinary, "/115/剧A", "Season 1").ID != 1405 {
		t.Fatal("reloaded index lost manual record")
	}
}

func TestIncompleteIndexKeepsRecoveryCopy(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "media_index.json")
	raw := []byte("{")
	if err := os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
	idx, loaded := OpenIndex(dir)
	if loaded || len(idx.All()) != 0 {
		t.Fatal("invalid file accepted")
	}
	files, _ := filepath.Glob(path + ".invalid-*")
	if len(files) != 1 {
		t.Fatal("no backup")
	}
	if data, err := os.ReadFile(files[0]); err != nil || string(data) != string(raw) {
		t.Fatal("backup invalid")
	}
}
