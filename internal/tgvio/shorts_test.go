package tgvio

import (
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
