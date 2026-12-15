package ppeelist

import (
	"os"
	"path/filepath"
	"sync"
)

var dataDirMu sync.Mutex

// DataDir resolves <base>/ppeelist[/sub...], transparently migrating an
// existing <base>/tgvio directory on first access without losing any files.
// On success, a relative symlink tgvio -> ppeelist is created so rollbacks or
// external tools reading the old path continue to work.
func DataDir(base string, sub ...string) string {
	dataDirMu.Lock()
	defer dataDirMu.Unlock()

	newRoot := filepath.Join(base, "ppeelist")
	oldRoot := filepath.Join(base, "tgvio")

	if _, err := os.Lstat(newRoot); err != nil {
		if st, oldErr := os.Lstat(oldRoot); oldErr == nil && st.IsDir() {
			if renameErr := os.Rename(oldRoot, newRoot); renameErr == nil {
				_ = os.Symlink("ppeelist", oldRoot)
			} else {
				newRoot = oldRoot
			}
		}
	}

	if len(sub) == 0 {
		return newRoot
	}
	parts := make([]string, 0, 1+len(sub))
	parts = append(parts, newRoot)
	parts = append(parts, sub...)
	return filepath.Join(parts...)
}
