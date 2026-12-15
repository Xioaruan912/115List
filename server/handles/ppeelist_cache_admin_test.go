package handles

import (
	"os"
	"path/filepath"
	"testing"
	"time"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
)

func TestCacheMeasureAndLRUPrune(t *testing.T) {
	dataDir := t.TempDir()
	root := ppeelist.DataDir(dataDir)
	thumbsDir := filepath.Join(root, "thumbs")
	stagedDir := filepath.Join(root, "staged")
	if err := os.MkdirAll(thumbsDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(stagedDir, 0o755); err != nil {
		t.Fatal(err)
	}

	// Create 3 thumbnails (old, mid, new) of 2000 bytes each + 1 old but protected staged file.
	oldThumb := filepath.Join(thumbsDir, "old.jpg")
	midThumb := filepath.Join(thumbsDir, "mid.jpg")
	newThumb := filepath.Join(thumbsDir, "new.jpg")
	stagedPart := filepath.Join(stagedDir, "pending.part")
	payload := make([]byte, 2000)
	for _, p := range []string{oldThumb, midThumb, newThumb, stagedPart} {
		if err := os.WriteFile(p, payload, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	now := time.Now()
	_ = os.Chtimes(oldThumb, now.Add(-10*time.Hour), now.Add(-10*time.Hour))
	_ = os.Chtimes(midThumb, now.Add(-5*time.Hour), now.Add(-5*time.Hour))
	_ = os.Chtimes(newThumb, now.Add(-1*time.Hour), now.Add(-1*time.Hour))
	_ = os.Chtimes(stagedPart, now.Add(-96*time.Hour), now.Add(-96*time.Hour))

	st := collectCacheStatus(dataDir)
	if st.TotalFiles != 4 || st.TotalBytes != 8000 {
		t.Fatalf("unexpected initial status: %+v", st)
	}

	// The staging file counts toward the total but belongs to the upload manager.
	// A 7000B limit should evict two thumbnails and leave the newest in place.
	res := pruneCacheLRU(dataDir, 7000)
	if res.RemovedFiles < 2 {
		t.Fatalf("expected at least 2 removed files, got %+v", res)
	}
	if _, err := os.Stat(stagedPart); err != nil {
		t.Fatal("generic prune must preserve upload staging, even if the file looks old")
	}
	if _, err := os.Stat(oldThumb); !os.IsNotExist(err) {
		t.Fatal("oldest thumbnail should have been evicted first")
	}
	if _, err := os.Stat(newThumb); err != nil {
		t.Fatal("newest thumbnail should have been preserved")
	}

	// Neither the management UI nor the blanket-clear endpoint may treat staging as disposable.
	for _, b := range st.Buckets {
		if b.ID == "staged" && b.Rebuildable {
			t.Fatal("staging must be reported as protected")
		}
	}
	if _, ok := clearCacheBucket(dataDir, "staged"); ok {
		t.Fatal("staging must refuse manual bucket clear")
	}
	if _, err := os.Stat(stagedPart); err != nil {
		t.Fatal("staging was lost during manual clear")
	}
	// Clear rebuildable bucket.
	clr, ok := clearCacheBucket(dataDir, "thumbs")
	if !ok || clr.RemovedFiles == 0 {
		t.Fatalf("expected clearCacheBucket to succeed, got ok=%v res=%+v", ok, clr)
	}
	// Protected bucket must refuse blanket clear.
	if _, ok := clearCacheBucket(dataDir, "adult_posters"); ok {
		t.Fatal("adult_posters should not allow blanket bucket clear")
	}
}
