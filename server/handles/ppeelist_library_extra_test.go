package handles

import (
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

func TestLibraryStrmHMACAndTokenRotation(t *testing.T) {
	dir := t.TempDir()
	store := newLibraryStrmStore(filepath.Join(dir, "library_strm.json"))
	p := "/115/影视库/星际穿越 (2014)/Interstellar.2014.2160p.mkv"
	exp := time.Now().Add(time.Hour).Unix()
	sig := store.signPath(p, exp)

	if store.verifySig(p, "9999999999", sig) {
		t.Fatal("expected mismatched expiry to fail")
	}
	if !store.verifySig(p, strconv.FormatInt(exp, 10), sig) {
		t.Fatal("expected valid signature to pass")
	}
	if store.verifySig(p+"x", strconv.FormatInt(exp, 10), sig) {
		t.Fatal("expected tampered path to fail")
	}
	expired := time.Now().Add(-time.Minute).Unix()
	if store.verifySig(p, strconv.FormatInt(expired, 10), store.signPath(p, expired)) {
		t.Fatal("expected expired signature to fail")
	}

	_, tok := store.secrets()
	if !store.verifyToken(tok) {
		t.Fatal("expected initial token to verify")
	}
	store.rotate()
	if store.verifySig(p, strconv.FormatInt(exp, 10), sig) {
		t.Fatal("expected rotated secret to invalidate old HMAC")
	}
	if store.verifyToken(tok) {
		t.Fatal("expected rotated token to invalidate old token")
	}
}

func TestLibraryListStoreIsolationAndDedup(t *testing.T) {
	dir := t.TempDir()
	store := newLibraryListStore(filepath.Join(dir, "library_lists.json"))
	keyMain := store.bucketKey(1, "")
	keyKid := store.bucketKey(1, "kid-1")

	store.mu.Lock()
	store.buckets[keyMain] = []LibraryList{{ID: "l1", Name: "周末科幻夜", Items: dedupStrings([]string{"movie/10", "movie/10", "tv/20"})}}
	store.buckets[keyKid] = []LibraryList{{ID: "l2", Name: "动画片单", Items: []string{"tv/30"}}}
	store.saveLocked()
	store.mu.Unlock()

	reloaded := newLibraryListStore(filepath.Join(dir, "library_lists.json"))
	mainLists := reloaded.list(1, "")
	kidLists := reloaded.list(1, "kid-1")
	if len(mainLists) != 1 || len(mainLists[0].Items) != 2 {
		t.Fatalf("unexpected main lists: %#v", mainLists)
	}
	if len(kidLists) != 1 || kidLists[0].Name != "动画片单" {
		t.Fatalf("unexpected kid lists: %#v", kidLists)
	}
}

func TestLibraryListEmptyItemsSurviveReload(t *testing.T) {
	path := filepath.Join(t.TempDir(), "lists.json")
	s := newLibraryListStore(path)
	s.buckets["1"] = []LibraryList{{ID: "empty", Items: []string{}}, {ID: "legacy"}, {ID: "filled", Items: []string{"movie/1"}}}
	s.saveLocked()
	reloaded := newLibraryListStore(path)
	got := reloaded.list(1, "")
	if len(got) != 3 || got[0].Items == nil || got[1].Items == nil || len(got[0].Items)+len(got[1].Items) != 0 {
		t.Fatalf("empty lists must serialize items as []: %#v", got)
	}
	got[2].Items[0] = "changed"
	if reloaded.list(1, "")[2].Items[0] != "movie/1" || len(reloaded.list(1, "child")) != 0 {
		t.Fatal("list snapshots must remain isolated")
	}
}
