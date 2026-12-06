package handles

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/OpenListTeam/OpenList/v4/internal/tgvio"
)

func TestMediaPlaylist(t *testing.T) {
	got := mediaPlaylist(&tgvio.CloudPlaylist{TargetDuration: 11, Segments: []tgvio.CloudSegment{
		{Duration: 10.08, URL: "https://cdn/a.ts?secret"}, {Duration: 4.5, URL: "https://cdn/b.ts"},
	}})
	want := "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-TARGETDURATION:11\n#EXT-X-MEDIA-SEQUENCE:0\n" +
		"#EXTINF:10.080,\n0.ts\n#EXTINF:4.500,\n1.ts\n#EXT-X-ENDLIST\n"
	if got != want {
		t.Fatalf("playlist:\n%s", got)
	}
	if strings.Contains(got, "cdn") {
		t.Fatal("drive URLs leaked")
	}
}

func TestTickets(t *testing.T) {
	id := issueTicket("/115/a.mp4")
	if len(id) < 20 {
		t.Fatalf("ticket too short: %q", id)
	}
	if ticket, ok := lookupTicket(id); !ok || ticket.path != "/115/a.mp4" {
		t.Fatal("ticket not found")
	}
	if _, ok := lookupTicket("nope"); ok {
		t.Fatal("unknown ticket accepted")
	}
	videoTickets.Lock()
	videoTickets.m[id].expires = time.Now().Add(-time.Second)
	videoTickets.Unlock()
	if _, ok := lookupTicket(id); ok {
		t.Fatal("expired ticket accepted")
	}
}

func TestMasterMediaPlaylistAndRelativeURL(t *testing.T) {
	got := masterMediaPlaylist([]tgvio.CloudQuality{
		{ID: "BD", Name: "4K", Width: 3840, Height: 2160, Bandwidth: 12000000},
		{ID: "HD", Name: "720P", Width: 1280, Height: 720, Bandwidth: 0},
		{ID: "UD", Name: "1080P", Width: 1920, Height: 1080, Bandwidth: 4200000},
	})
	if strings.Contains(got, "BD") || strings.Contains(got, "2160") {
		t.Fatalf("expected 4K filtered out of ABR auto playlist:\n%s", got)
	}
	udIdx := strings.Index(got, "../UD/index.m3u8")
	hdIdx := strings.Index(got, "../HD/index.m3u8")
	if udIdx < 0 || hdIdx < 0 || udIdx > hdIdx {
		t.Fatalf("expected UD (1080p) before HD (720p):\n%s", got)
	}
	if !strings.Contains(got, "BANDWIDTH=1800000,RESOLUTION=1280x720") {
		t.Fatalf("expected 720p fallback bandwidth:\n%s", got)
	}
	base, _ := url.Parse("https://example.com/tgvio/hls/tok123/auto/index.m3u8")
	ref, _ := url.Parse("../UD/index.m3u8")
	if resolved := base.ResolveReference(ref).String(); resolved != "https://example.com/tgvio/hls/tok123/UD/index.m3u8" {
		t.Fatalf("unexpected relative resolution: %s", resolved)
	}
}

type testCloudVideo struct {
	fetches atomic.Int32
	payload []byte
}

func (c *testCloudVideo) CloudQualities(context.Context, any) ([]tgvio.CloudQuality, error) {
	return nil, nil
}
func (c *testCloudVideo) CloudPlaylist(context.Context, any, string) (*tgvio.CloudPlaylist, error) {
	return nil, nil
}
func (c *testCloudVideo) CloudForget(any, string) {}
func (c *testCloudVideo) CloudSegmentGet(_ context.Context, _ string, _ string) (*http.Response, error) {
	c.fetches.Add(1)
	time.Sleep(25 * time.Millisecond)
	return &http.Response{
		StatusCode: http.StatusOK,
		Body:       io.NopCloser(bytes.NewReader(c.payload)),
	}, nil
}

func TestSegLRUEvictionAndSingleflight(t *testing.T) {
	lru := newSegLRU(10, time.Minute)
	lru.put("a", []byte("12345"))
	lru.put("b", []byte("67890"))
	if _, ok := lru.get("a"); !ok {
		t.Fatal("expected a in lru")
	}
	lru.put("c", []byte("xy")) // total 12 > 10, should evict "b" (least recently used)
	if _, ok := lru.get("b"); ok {
		t.Fatal("expected b to be evicted")
	}
	if _, ok := lru.get("a"); !ok {
		t.Fatal("expected a to stay in lru")
	}

	// Singleflight coalescing
	cv := &testCloudVideo{payload: []byte("ts-segment-bytes")}
	pl := &tgvio.CloudPlaylist{Segments: []tgvio.CloudSegment{{Duration: 6, URL: "https://cdn/0.ts"}}}
	path := "/115/test-singleflight-" + t.Name() + ".mp4"

	var wg sync.WaitGroup
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			data, ok, err := getOrFetchStartupSegment(context.Background(), cv, nil, path, "UD", pl, 0)
			if err != nil || !ok || string(data) != "ts-segment-bytes" {
				t.Errorf("unexpected segment fetch result: ok=%v err=%v len=%d", ok, err, len(data))
			}
		}()
	}
	wg.Wait()
	if got := cv.fetches.Load(); got != 1 {
		t.Fatalf("expected singleflight to perform 1 fetch, got %d", got)
	}
}
