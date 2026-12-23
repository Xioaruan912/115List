package ppeelist

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

type fakeStoryboardCloud struct {
	segData []byte
}

func (f *fakeStoryboardCloud) CloudQualities(context.Context, any) ([]CloudQuality, error) {
	return []CloudQuality{
		{ID: "UD", Name: "1080P", Width: 1920, Height: 1080, Bandwidth: 3800000},
		{ID: "SD", Name: "480P", Width: 854, Height: 480, Bandwidth: 900000},
	}, nil
}

func (f *fakeStoryboardCloud) CloudPlaylist(context.Context, any, string) (*CloudPlaylist, error) {
	segs := make([]CloudSegment, 20)
	for i := range segs {
		segs[i] = CloudSegment{Duration: 10, URL: "https://cdn.example/seg.ts"}
	}
	return &CloudPlaylist{TargetDuration: 10, Segments: segs}, nil
}

func (f *fakeStoryboardCloud) CloudSegmentGet(context.Context, string, string) (*http.Response, error) {
	return &http.Response{
		StatusCode: http.StatusPartialContent,
		Body:       io.NopCloser(bytes.NewReader(f.segData)),
	}, nil
}

func (f *fakeStoryboardCloud) CloudForget(any, string) {}

func TestVideoStoryboardBuildAndSpritePath(t *testing.T) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("ffmpeg not installed")
	}
	dir := t.TempDir()
	tsPath := filepath.Join(dir, "sample.ts")
	cmd := exec.Command("ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
		"-f", "lavfi", "-i", "color=c=blue:s=320x180:d=1",
		"-c:v", "mpeg2video", "-f", "mpegts", tsPath)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("ffmpeg sample ts failed: %v: %s", err, out)
	}
	segBytes, err := os.ReadFile(tsPath)
	if err != nil {
		t.Fatal(err)
	}

	store := newVideoStoryboardStore(filepath.Join(dir, "sb"))
	cloud := &fakeStoryboardCloud{segData: segBytes}
	key := "0123456789abcdef0123456789abcdef"

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := store.build(ctx, vsbJob{key: key, cloud: cloud, file: struct{}{}}); err != nil {
		t.Fatalf("build failed: %v", err)
	}

	meta, ok := store.Get(key)
	if !ok {
		t.Fatal("expected cached storyboard metadata")
	}
	if meta.Partial {
		t.Fatal("expected completed full sprite sheet")
	}
	if meta.SpriteFile != "sprite.jpg" {
		t.Fatalf("unexpected sprite file: %s", meta.SpriteFile)
	}
	if meta.Cols != sbFullCols || meta.TileW != sbTileW || meta.TileH != sbTileH {
		t.Fatalf("unexpected grid dimensions: %+v", meta)
	}
	if len(meta.Frames) != 20 {
		t.Fatalf("expected 20 frames, got %d", len(meta.Frames))
	}

	if p, ok := store.SpritePath(key, "sprite.jpg"); !ok || filepath.Base(p) != "sprite.jpg" {
		t.Fatalf("expected valid sprite path, got %q (%v)", p, ok)
	}
	if _, ok := store.SpritePath(key, "sprite_coarse.jpg"); ok {
		t.Fatal("expected obsolete sprite_coarse.jpg to be removed after full sprite.jpg is written")
	}
	if _, ok := store.SpritePath(key, "../meta.json"); ok {
		t.Fatal("expected path traversal filename to be rejected")
	}
}
