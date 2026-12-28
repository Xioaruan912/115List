package handles

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	log "github.com/sirupsen/logrus"
)

func noteAuto(n autoNote) {
	autoMu.Lock()
	defer autoMu.Unlock()
	for i, old := range autoRecent {
		if old.Path == n.Path {
			autoRecent = append(autoRecent[:i], autoRecent[i+1:]...)
			break
		}
	}
	autoRecent = append([]autoNote{n}, autoRecent...)
	if len(autoRecent) > 200 {
		autoRecent = autoRecent[:200]
	}
	saveRecentLocked()
}

func autoRecentFile() string { return ppeelist.DataDir(flags.DataDir, "organize-recent.json") }

// forgetNotes: a folder that was renamed takes the notes about its old paths
// with it — they describe folders that are no longer there, beside the note of
// what it is now.
func forgetNotes(dir string) {
	autoMu.Lock()
	defer autoMu.Unlock()
	kept := autoRecent[:0]
	for _, n := range autoRecent {
		if n.Path == dir || strings.HasPrefix(n.Path, dir+"/") {
			continue
		}
		kept = append(kept, n)
	}
	if len(kept) == len(autoRecent) {
		return
	}
	autoRecent = kept
	saveRecentLocked()
}

var (
	notesPrunedAt time.Time           // guarded by autoMu; the rounds touch it on their own goroutine
	noteGoneAt    = map[string]bool{} // guarded by autoMu: paths the last prune found gone
)

// pruneGoneNotes: a note about a folder that was deleted describes nothing
// either. Every ten minutes the drive is asked, and a note goes only when two
// looks in a row say the folder is gone: one busy or stale listing must not
// empty the panel.
func pruneGoneNotes(ctx context.Context) {
	autoMu.Lock()
	if time.Since(notesPrunedAt) < 10*time.Minute {
		autoMu.Unlock()
		return
	}
	notesPrunedAt = time.Now()
	// Prioritize unresolved notes first so ghost pending/review items self-heal quickly.
	ordered := make([]autoNote, 0, len(autoRecent))
	for _, n := range autoRecent {
		if !n.Done {
			ordered = append(ordered, n)
		}
	}
	for _, n := range autoRecent {
		if n.Done {
			ordered = append(ordered, n)
		}
	}
	before := make(map[string]bool, len(noteGoneAt))
	for path := range noteGoneAt {
		before[path] = true
	}
	autoMu.Unlock()
	gone, missing := map[string]bool{}, map[string]bool{}
	for _, n := range ordered[:min(len(ordered), 40)] {
		if isPrivateOrLockedRealPath(n.Path) {
			continue
		}
		_, err := fs.Get(ctx, n.Path, &fs.GetArgs{NoLog: true})
		switch {
		case err == nil:
			// there: no strike
		case isNotFound(err):
			missing[n.Path] = true
			if before[n.Path] {
				gone[n.Path] = true
			}
		}
	}
	autoMu.Lock()
	noteGoneAt = missing
	if len(gone) == 0 {
		autoMu.Unlock()
		return
	}
	kept := autoRecent[:0]
	for _, n := range autoRecent {
		if !gone[n.Path] {
			kept = append(kept, n)
		}
	}
	autoRecent = kept
	saveRecentLocked()
	autoMu.Unlock()
	for p := range gone {
		organizeStore().ForgetPending(p)
	}
	log.Infof("ppeelist auto organize: %d notes forgotten (their folders are gone)", len(gone))

}

func saveRecentLocked() {
	raw, err := json.Marshal(autoRecent)
	file := autoRecentFile()
	if err == nil {
		err = os.WriteFile(file+".tmp", raw, 0600)
	}
	if err == nil {
		err = os.Rename(file+".tmp", file)
	}
	if err != nil {
		log.Warnf("auto organize history: %v", err)
	}
}

// Keep the history row but discard obsolete diagnostics, never grant a
// verification badge or reuse a previous batch for a later completion.
func reconcileAutoNotes() {
	autoMu.Lock()
	defer autoMu.Unlock()
	changed := false
	for i, n := range autoRecent {
		if n.Done {
			continue
		}
		if at, ok := organizeStore().CompletionAfter(n.Path, n.At); ok {
			autoRecent[i] = autoNote{Path: n.Path, At: at, Done: true}
			changed = true
		}
	}
	if changed {
		saveRecentLocked()
	}
}

// moveAutoNotes keeps autoRecent paths aligned when a folder is renamed or nested.
func moveAutoNotes(oldPath, newPath string) {
	if oldPath == "" || newPath == "" || oldPath == newPath {
		return
	}
	autoMu.Lock()
	defer autoMu.Unlock()
	move := func(p string) string {
		if p == oldPath || strings.HasPrefix(p, oldPath+"/") {
			return newPath + strings.TrimPrefix(p, oldPath)
		}
		return p
	}
	changed := false
	seen := map[string]bool{}
	kept := autoRecent[:0]
	for _, n := range autoRecent {
		if next := move(n.Path); next != n.Path {
			n.Path = next
			changed = true
		}
		if seen[n.Path] {
			changed = true
			continue
		}
		seen[n.Path] = true
		kept = append(kept, n)
	}
	if changed {
		autoRecent = kept
		saveRecentLocked()
	}
}
// Undo only retires its own report. New issues and sibling notes survive.
func retireWrapperNote(root, batch string) bool {
	autoMu.Lock()
	defer autoMu.Unlock()
	for i, n := range autoRecent {
		if n.Path == root && n.Batch == batch {
			autoRecent = append(autoRecent[:i], autoRecent[i+1:]...)
			saveRecentLocked()
			return true
		}
	}
	return false
}

func retireAutoBatchNotes(batch string) []string {
	if batch == "" {
		return nil
	}
	autoMu.Lock()
	defer autoMu.Unlock()
	var paths []string
	kept := autoRecent[:0]
	for _, n := range autoRecent {
		if n.Batch == batch {
			paths = append(paths, n.Path)
			continue
		}
		kept = append(kept, n)
	}
	if len(paths) > 0 {
		autoRecent = kept
		saveRecentLocked()
	}
	return paths
}
