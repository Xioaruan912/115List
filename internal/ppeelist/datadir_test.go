package ppeelist

import (
	"os"
	"path/filepath"
	"testing"
)

func TestDataDirMigratesLegacyTgvio(t *testing.T) {
	base := t.TempDir()
	oldDir := filepath.Join(base, "tgvio")
	if err := os.MkdirAll(filepath.Join(oldDir, "danmaku"), 0o700); err != nil {
		t.Fatal(err)
	}
	legacyFile := filepath.Join(oldDir, "progress.json")
	if err := os.WriteFile(legacyFile, []byte(`{"ok":true}`), 0o600); err != nil {
		t.Fatal(err)
	}

	got := DataDir(base, "progress.json")
	want := filepath.Join(base, "ppeelist", "progress.json")
	if got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
	raw, err := os.ReadFile(got)
	if err != nil || string(raw) != `{"ok":true}` {
		t.Fatalf("migrated file read failed: err=%v raw=%q", err, string(raw))
	}

	// Legacy tgvio symlink should resolve transparently to ppeelist.
	info, err := os.Lstat(oldDir)
	if err != nil {
		t.Fatalf("legacy symlink missing: %v", err)
	}
	if info.Mode()&os.ModeSymlink == 0 {
		t.Fatalf("expected %q to be a symlink, got mode %v", oldDir, info.Mode())
	}
	viaOld, err := os.ReadFile(filepath.Join(oldDir, "progress.json"))
	if err != nil || string(viaOld) != `{"ok":true}` {
		t.Fatalf("legacy symlink read failed: err=%v raw=%q", err, string(viaOld))
	}
}
