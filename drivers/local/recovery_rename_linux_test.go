//go:build linux

package local

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestRecoveryRenameLeavesExistingDestination(t *testing.T) {
	root := t.TempDir()
	oldPath, newPath := filepath.Join(root, "old"), filepath.Join(root, "new")
	if err := os.WriteFile(oldPath, []byte("source"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(newPath, []byte("destination"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := renameNoReplace(oldPath, newPath); !errors.Is(err, os.ErrExist) {
		t.Fatalf("expected existing target, got %v", err)
	}
	if data, err := os.ReadFile(newPath); err != nil || string(data) != "destination" {
		t.Fatalf("target changed: %q %v", data, err)
	}
	if data, err := os.ReadFile(oldPath); err != nil || string(data) != "source" {
		t.Fatalf("source changed: %q %v", data, err)
	}
}
