package handles

import (
	"encoding/json"
	"os"
	"sync"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
)

// Historical sweeps are shown in the transfers panel. Opening a folder is
// read-only: it never queues cleanup or grants an administrator's permissions.
type sweptFile struct {
	Path string    `json:"path"` // real path
	Size int64     `json:"size"`
	At   time.Time `json:"at"`
}

var (
	sweepMu     sync.Mutex
	swept       []sweptFile
	sweptLoaded bool
)

func sweptFileName() string { return ppeelist.DataDir(flags.DataDir, "junk-removed.json") }

func isLibraryRoot(dir string) bool {
	for _, root := range posters().Config().Paths {
		if dir == root {
			return true
		}
	}
	return false
}

func loadSweptLocked() {
	if sweptLoaded {
		return
	}
	sweptLoaded = true
	if raw, err := os.ReadFile(sweptFileName()); err == nil {
		_ = json.Unmarshal(raw, &swept)
	}
}

// recentSwept: what was removed lately, newest first (for the transfers panel).
func recentSwept(limit int) []sweptFile {
	sweepMu.Lock()
	defer sweepMu.Unlock()
	loadSweptLocked()
	if len(swept) < limit {
		limit = len(swept)
	}
	return append([]sweptFile(nil), swept[:limit]...)
}
