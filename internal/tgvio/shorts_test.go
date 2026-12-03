package tgvio

import "testing"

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
