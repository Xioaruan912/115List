package handles

import (
	"os"
	"testing"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
)

func TestPathHash64Vectors(t *testing.T) {
	cases := map[string]string{
		"/115/Yello":     "84254c15253c8adb",
		"/115/Yello/":    "84254c15253c8adb",
		"/115/Yello/长视频": "e1f57fce42b1c6a2",
		"/115/Yello/短视频": "17f685179b2c2398",
	}
	for in, want := range cases {
		if got := pathHash64(in); got != want {
			t.Fatalf("pathHash64(%q) = %s, want %s", in, got, want)
		}
	}
}

func TestShortsAndAdultConfiguredCovers(t *testing.T) {
	if flags.DataDir == "" {
		t.Cleanup(func() { _ = os.RemoveAll("tgvio") })
	}
	// ShortsStore.Covers matches files inside shorts paths
	ss := shortsStore()
	origShorts := ss.Config()
	t.Cleanup(func() { _ = ss.SaveConfig(origShorts) })
	_ = ss.SaveConfig(ppeelist.ShortsConfig{Paths: []string{"/115/Yello/短视频"}})

	if !ss.Covers("/115/Yello/短视频/2026-12/a.mp4") {
		t.Fatal("expected ShortsStore.Covers to match nested short clip")
	}
	if ss.Covers("/115/影视库/电影.mp4") {
		t.Fatal("ShortsStore.Covers must not match normal library file")
	}

	// AdultStore.CoversConfigured matches even when Enabled=false
	as := adultStore()
	origAdult := as.Config()
	t.Cleanup(func() { _ = as.SaveConfig(origAdult) })
	_ = as.SaveConfig(ppeelist.AdultConfig{Enabled: false, Paths: []string{"/115/Yello/长视频"}})

	if !as.CoversConfigured("/115/Yello/长视频/ABC-123/abc.mp4") {
		t.Fatal("expected CoversConfigured to match even when vault toggle is off")
	}
	if !isPrivateOrLockedRealPath("/115/Yello/长视频/ABC-123/abc.mp4") {
		t.Fatal("expected isPrivateOrLockedRealPath to return true for adult video")
	}
	if !isPrivateOrLockedRealPath("/115/Yello/短视频/2026/x.mp4") {
		t.Fatal("expected isPrivateOrLockedRealPath to return true for shorts video")
	}
	if isPrivateOrLockedRealPath("/115/影视库/星际穿越 (2014)/Interstellar.mkv") {
		t.Fatal("expected normal movie path not to be marked private")
	}
}

func TestWatchStoreDeletePathsPurgesLeakedEntries(t *testing.T) {
	ws := &ppeelist.WatchStore{}
	// Use process-scoped WatchStore via isolated user ID 99991
	store := watching()
	uid := uint(99991)
	store.Merge(uid, map[string]ppeelist.WatchEntry{
		"/115/Yello/长视频/secret.mp4": {Time: 100, Duration: 2000, At: 1000},
		"/115/影视库/Dune.mkv":         {Time: 200, Duration: 4000, At: 2000},
	})
	_ = ws
	removed := store.DeletePaths(uid, []string{"/115/Yello/长视频/secret.mp4"})
	if removed != 1 {
		t.Fatalf("expected 1 deleted entry, got %d", removed)
	}
	rem := store.All(uid)
	if _, leaked := rem["/115/Yello/长视频/secret.mp4"]; leaked {
		t.Fatal("leaked entry was not deleted")
	}
	if _, ok := rem["/115/影视库/Dune.mkv"]; !ok {
		t.Fatal("normal entry should remain")
	}
	store.DeletePaths(uid, []string{"/115/影视库/Dune.mkv"})
}
