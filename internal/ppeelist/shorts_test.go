package ppeelist

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestInferShortTagsAndSetDuration(t *testing.T) {
	tags := InferShortTags("演示片段 #海边 #日落 [1080p] [旅行vlog]")
	if len(tags) != 3 || tags[0] != "海边" || tags[1] != "日落" || tags[2] != "旅行vlog" {
		t.Fatalf("InferShortTags = %v", tags)
	}
	store := newShortsStore(t.TempDir())
	store.Upsert(ShortItem{Key: "/115/Private/Shorts/clip.mp4", Dir: "/115/Private/Shorts", Name: "clip.mp4", Title: "城市夜景 #航拍 #夜景"})
	got, ok := store.Get("/115/Private/Shorts/clip.mp4")
	if !ok || len(got.Tags) != 2 {
		t.Fatalf("expected inferred tags on Upsert, got %+v", got)
	}
	store.SetDuration("/115/Private/Shorts/clip.mp4", 42.5)
	got, _ = store.Get("/115/Private/Shorts/clip.mp4")
	if got.Duration != 42.5 {
		t.Fatalf("expected Duration 42.5, got %v", got.Duration)
	}
}

func TestSetMediaMetaUpdatesDimensionsAndDuration(t *testing.T) {
	dir := t.TempDir()
	store := newShortsStore(dir)
	key := "/115/Private/Shorts/demo.mp4"
	store.Upsert(ShortItem{Key: key, Dir: "/115/Private/Shorts", Name: "demo.mp4"})

	if !store.SetMediaMeta(key, 1080, 1920, 18.5) {
		t.Fatalf("expected SetMediaMeta to report changed")
	}
	got, ok := store.Get(key)
	if !ok || got.Width != 1080 || got.Height != 1920 || got.Duration != 18.5 {
		t.Fatalf("unexpected item after SetMediaMeta: %+v", got)
	}

	// dur == 0 must preserve existing Duration; same W/H must report false.
	if store.SetMediaMeta(key, 1080, 1920, 0) {
		t.Fatalf("expected no change when dims match and dur==0")
	}
	got, _ = store.Get(key)
	if got.Duration != 18.5 {
		t.Fatalf("expected Duration preserved as 18.5, got %v", got.Duration)
	}

	// Persist and reload from disk.
	store.SaveNow()
	reloaded := newShortsStore(dir)
	got2, ok := reloaded.Get(key)
	if !ok || got2.Width != 1080 || got2.Height != 1920 || got2.Duration != 18.5 {
		t.Fatalf("unexpected item after reload: %+v", got2)
	}
}

func TestShortsDuplicatesRequiresStrongHash(t *testing.T) {
	store := newShortsStore(t.TempDir())
	const tenMB = 10 << 20

	// Same size without hashes must NEVER be flagged as duplicates.
	store.Upsert(ShortItem{Key: "/shorts/nohash-a.mp4", Dir: "/shorts", Name: "nohash-a.mp4", Size: tenMB})
	store.Upsert(ShortItem{Key: "/shorts/nohash-b.mp4", Dir: "/shorts", Name: "nohash-b.mp4", Size: tenMB})
	if groups := store.Duplicates(); len(groups) != 0 {
		t.Fatalf("expected 0 duplicate groups without hashes, got %+v", groups)
	}

	// Same size with differing SHA-1 must NEVER be flagged.
	store.Upsert(ShortItem{Key: "/shorts/diff-a.mp4", Dir: "/shorts", Name: "diff-a.mp4", Size: tenMB, Sha1: strings.Repeat("1", 40)})
	store.Upsert(ShortItem{Key: "/shorts/diff-b.mp4", Dir: "/shorts", Name: "diff-b.mp4", Size: tenMB, Sha1: strings.Repeat("2", 40)})
	if groups := store.Duplicates(); len(groups) != 0 {
		t.Fatalf("expected 0 duplicate groups for differing SHA-1, got %+v", groups)
	}

	// Matching SHA-1 + SHA-256 must produce exactly 1 merged duplicate group (no double grouping).
	sha1Dup := strings.Repeat("a", 40)
	sha256Dup := strings.Repeat("b", 64)
	store.Upsert(ShortItem{Key: "/shorts/dup-1.mp4", Dir: "/shorts", Name: "dup-1.mp4", Size: tenMB, Sha1: sha1Dup, Sha256: sha256Dup})
	store.Upsert(ShortItem{Key: "/shorts/dup-2.mp4", Dir: "/shorts", Name: "dup-2.mp4", Size: tenMB, Sha1: strings.ToUpper(sha1Dup), Sha256: sha256Dup})
	groups := store.Duplicates()
	if len(groups) != 1 || len(groups[0]) != 2 {
		t.Fatalf("expected 1 duplicate group of 2 items, got %+v", groups)
	}
}

func TestRescanNeverInheritsHashesByPath(t *testing.T) {
	store := newShortsStore(t.TempDir())
	first := ShortItem{Key: "/shorts/a", Size: 123, ModTime: 4, Sha1: strings.Repeat("1", 40), Sha256: strings.Repeat("2", 64), Starred: true}
	store.Upsert(first)
	first.Sha1, first.Sha256, first.Starred = "", "", false
	store.Upsert(first)
	item, _ := store.Get(first.Key)
	if item.Sha1 != "" || item.Sha256 != "" || !item.Starred {
		t.Fatalf("stale digest or lost favorite: %+v", item)
	}
}

func TestConflictingHashOrSizeNeverJoinsPreview(t *testing.T) {
	store := newShortsStore(t.TempDir())
	hash := strings.Repeat("1", 40)
	h256 := strings.Repeat("a", 64)
	for _, it := range []ShortItem{
		{Key: "/a", Size: 23, Sha1: hash, Sha256: h256},
		{Key: "/copy", Size: 23, Sha1: hash, Sha256: h256},
		{Key: "/other-size", Size: 77, Sha1: hash, Sha256: h256},
		{Key: "/bridge", Size: 23, Sha1: hash},
		{Key: "/conflict", Size: 23, Sha1: hash, Sha256: strings.Repeat("b", 64)},
	} {
		store.Upsert(it)
	}
	g := store.Duplicates()
	if len(g) != 1 || len(g[0]) != 2 {
		t.Fatalf("ambiguous group: %+v", g)
	}
	for _, it := range g[0] {
		if it.Key != "/a" && it.Key != "/copy" {
			t.Fatalf("unexpected candidate: %+v", it)
		}
	}
}

func TestLegacyHashesIgnoredUntilRescannedAndSaved(t *testing.T) {
	dir := t.TempDir()
	store := newShortsStore(dir)
	key := "/demo/x"
	legacy := shortsDisk{Items: map[string]*ShortItem{key: {Key: key, Size: 9, Starred: true, Sha1: strings.Repeat("a", 40)}}}
	raw, err := json.Marshal(legacy)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.MkdirAll(filepath.Dir(store.indexPath()), 0700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(store.indexPath(), raw, 0600); err != nil {
		t.Fatal(err)
	}
	store = newShortsStore(dir)
	it, ok := store.Get(key)
	if !ok || it.Sha1 != "" || !it.Starred {
		t.Fatalf("legacy: %+v", it)
	}
	it.Sha1 = strings.Repeat("b", 40)
	store.Upsert(it)
	store.SaveNow()
	it, ok = newShortsStore(dir).Get(key)
	if !ok || it.Sha1 != strings.Repeat("b", 40) || !it.Starred {
		t.Fatalf("rescanned: %+v", it)
	}
}
