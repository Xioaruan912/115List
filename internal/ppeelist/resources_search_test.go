package ppeelist

import (
	"testing"
	"time"
)

func TestMatchesQueryRejectsGenericReleaseWordNoise(t *testing.T) {
	if matchesQuery("[SweetSub] Another Layer S01E13 END", "Another End") {
		t.Fatal("expected 'Another End' not to match unrelated title containing 'Another' and 'END'")
	}
	if !matchesQuery("Another End (2024) 1080p BluRay", "Another End") {
		t.Fatal("expected exact contiguous title match to succeed")
	}
}

func TestParseTelegramChannelHTMLHandles115AnAndCJKAdjacentPassword(t *testing.T) {
	html := `
	<div class="tgme_widget_message_wrap">
	  <div class="tgme_widget_message_text">
	    庆余年 S01-S02 4K<br/>
	    链接：https://115an.com/s/swh7wy33no3 访问码：RA50复制这段内容
	  </div>
	</div>`
	hits := parseTelegramChannelHTML("Channel_Shares_115", []byte(html))
	if len(hits) != 1 {
		t.Fatalf("expected 1 hit, got %d (%+v)", len(hits), hits)
	}
	want := "https://115cdn.com/s/swh7wy33no3?password=RA50"
	if hits[0].URL != want {
		t.Fatalf("got URL %q, want %q", hits[0].URL, want)
	}
}

func TestParseDMHYRSSRecoversFromTruncatedEOF(t *testing.T) {
	truncated := `<?xml version="1.0" encoding="UTF-8"?>
	<rss version="2.0"><channel>
	  <item>
	    <title>[VCB-Studio] 鬼灭之刃 1080p</title>
	    <enclosure url="magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567" type="application/x-bittorrent" />
	  </item>
	  <item>
	    <title>Incomplete truncated item`
	hits, err := parseDMHYRSS([]byte(truncated))
	if err != nil {
		t.Fatalf("expected truncated DMHY RSS to recover, got error: %v", err)
	}
	if len(hits) != 1 || hits[0].Source != "动漫花园" {
		t.Fatalf("unexpected hits: %+v", hits)
	}
}

func TestDedupeHitsPrefersHealthyQualityMagnetsOverZeroSeederJunk(t *testing.T) {
	batches := [][]ResourceHit{
		{
			{ID: "magnet:1111", Kind: "magnet", Title: "庆余年12v2.mp4", URL: "magnet:?xt=urn:btih:1111", Seeders: 0},
			{ID: "magnet:2222", Kind: "magnet", Title: "庆余年.全集.2160p.4K.中字", URL: "magnet:?xt=urn:btih:2222", Seeders: 45},
		},
	}
	out := dedupeHits(batches)
	if len(out) != 2 || out[0].ID != "magnet:2222" {
		t.Fatalf("expected healthy 4K pack first, got %+v", out)
	}
}

func TestParse115ShareSnapJSONRejectsExpiredWithPopulatedList(t *testing.T) {
	now := time.Unix(1796868000, 0)
	cases := []struct {
		name      string
		body      string
		wantAlive bool
	}{
		{
			name:      "expired share with count=1 and forbid_reason",
			body:      `{"state":true,"errno":0,"data":{"count":1,"shareinfo":{"share_title":"海边的曼彻斯特 (2016)","file_size":42289957296,"share_state":7,"forbid_reason":"链接已过期","expire_time":1775975970}}}`,
			wantAlive: false,
		},
		{
			name:      "non-1 share_state without forbid_reason",
			body:      `{"state":true,"errno":0,"data":{"count":1,"shareinfo":{"share_title":"demo","file_size":1024,"share_state":7,"forbid_reason":"","expire_time":-1}}}`,
			wantAlive: false,
		},
		{
			name:      "past expire_time without forbid_reason",
			body:      `{"state":true,"errno":0,"data":{"count":1,"shareinfo":{"share_title":"demo","file_size":1024,"share_state":1,"forbid_reason":"","expire_time":1775975970}}}`,
			wantAlive: false,
		},
		{
			name:      "live permanent share",
			body:      `{"state":true,"errno":0,"data":{"count":1,"shareinfo":{"share_title":"有效资源","file_size":1024,"share_state":1,"forbid_reason":"","expire_time":-1}}}`,
			wantAlive: true,
		},
		{
			name:      "live time-limited share",
			body:      `{"state":true,"errno":0,"data":{"count":1,"shareinfo":{"share_title":"有效限时资源","file_size":2048,"share_state":1,"forbid_reason":"","expire_time":1796906956}}}`,
			wantAlive: true,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			snap, _, ok := parse115ShareSnapJSONAt([]byte(tc.body), now)
			if !ok {
				t.Fatalf("expected valid JSON parse")
			}
			if snap.alive != tc.wantAlive {
				t.Fatalf("alive=%v, want %v (snap=%+v)", snap.alive, tc.wantAlive, snap)
			}
		})
	}
}
