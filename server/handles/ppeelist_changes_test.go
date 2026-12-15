package handles

import (
	"os"
	"path/filepath"
	"testing"
	"time"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
)

func TestProfileNotifications(t *testing.T) {
	a := progressScope{91003, "A"}
	b := progressScope{91003, "B"}
	ch, stop := listenProgress(a)
	other, closeB := listenProgress(b)
	defer closeB()
	notifyProgress(a)
	notifyProgress(a)
	if len(ch) != 1 || len(other) != 0 {
		t.Fatal("notifications must coalesce and respect profiles")
	}
	stop()
	<-ch
	notifyProgress(a)
	if len(ch) != 0 {
		t.Fatal("stale subscription")
	}
}
func TestPlaybackExpiry(t *testing.T) {
	root := t.TempDir()
	now := time.Now()
	files := map[string]bool{"danmaku/cache/demo.json.gz": true, "danmaku/rooms/demo.json": false, "staged/upload": false, "video_storyboards/id/sprite.jpg": true, "video_storyboards/id/manual.jpg": false}
	for name := range files {
		p := ppeelist.DataDir(root, name)
		if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("demo"), 0600); err != nil {
			t.Fatal(err)
		}
		then := now.Add(-31 * 24 * time.Hour)
		if err := os.Chtimes(p, then, then); err != nil {
			t.Fatal(err)
		}
	}
	prunePlaybackCache(root, now)
	for name, want := range files {
		_, err := os.Stat(ppeelist.DataDir(root, name))
		if os.IsNotExist(err) != want {
			t.Errorf("unexpected prune for %s", name)
		}
	}
}
