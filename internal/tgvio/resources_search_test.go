package tgvio

import "testing"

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
