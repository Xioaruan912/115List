package tgvio

import (
	"strings"
	"testing"
)

func TestParseTelegramChannelHTML(t *testing.T) {
	html := `
	<div class="tgme_widget_message_wrap">
		<div class="tgme_widget_message_text">
			名称：[科幻] 流浪地球2 (2023) 4K HDR 国语中字<br/>
			链接：<a href="https://115cdn.com/s/sw3ab12cd34">https://115cdn.com/s/sw3ab12cd34</a><br/>
			提取码：ab12<br/>
			大小：24.5 GB
		</div>
		<time datetime="2026-11-20T10:00:00+00:00"></time>
	</div>
	<div class="tgme_widget_message_wrap">
		<div class="tgme_widget_message_text">
			片名：流浪地球 1080P 蓝光<br/>
			magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=test
		</div>
		<time datetime="2026-11-21T10:00:00+00:00"></time>
	</div>`
	hits := parseTelegramChannelHTML("vip115hot", []byte(html))
	if len(hits) != 2 {
		t.Fatalf("expected 2 hits, got %d: %+v", len(hits), hits)
	}
	if hits[0].Kind != "115" || !strings.Contains(hits[0].URL, "password=ab12") {
		t.Fatalf("expected 115 share with password=ab12, got %+v", hits[0])
	}
	if hits[0].Title != "[科幻] 流浪地球2 (2023) 4K HDR 国语中字" || hits[0].SizeStr != "24.5 GB" || hits[0].Date != "2026-11-20" {
		t.Fatalf("unexpected hit[0] metadata: %+v", hits[0])
	}
	if hits[1].Kind != "magnet" || hits[1].ID != "magnet:0123456789abcdef0123456789abcdef01234567" {
		t.Fatalf("expected magnet hit, got %+v", hits[1])
	}
}

func TestParseBTFeeds(t *testing.T) {
	mikanXML := `<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel><item>
		<title>[Sub] 异世界流浪美食家 S01 1080p 简繁中字</title>
		<link>https://mikanani.me/Home/Episode/1186f34ea2cf78182d8d56927ef8f5beb24fbb6d</link>
		<enclosure length="1073741824" type="application/x-bittorrent" url="https://mikanani.me/Download/x.torrent"/>
		<torrent xmlns="https://mikanani.me/0.1/"><pubDate>2026-11-18T12:00:00</pubDate></torrent>
	</item></channel></rss>`
	mikanHits, err := parseMikanRSS([]byte(mikanXML))
	if err != nil || len(mikanHits) != 1 || mikanHits[0].Size != 1073741824 || !strings.Contains(mikanHits[0].URL, "1186f34ea2cf78182d8d56927ef8f5beb24fbb6d") {
		t.Fatalf("unexpected mikan result: err=%v hits=%+v", err, mikanHits)
	}

	nyaaXML := `<rss xmlns:nyaa="https://nyaa.si/xmlns/nyaa" version="2.0"><channel><item>
		<title>[SubsPlease] Sample 1080p</title>
		<nyaa:infoHash>abcdef0123456789abcdef0123456789abcdef01</nyaa:infoHash>
		<nyaa:seeders>42</nyaa:seeders>
		<nyaa:size>1.4 GiB</nyaa:size>
		<pubDate>Mon, 23 Nov 2026 08:00:00 -0000</pubDate>
	</item></channel></rss>`
	nyaaHits, err := parseNyaaRSS([]byte(nyaaXML))
	if err != nil || len(nyaaHits) != 1 || nyaaHits[0].Seeders != 42 || nyaaHits[0].Date != "2026-11-23" {
		t.Fatalf("unexpected nyaa result: err=%v hits=%+v", err, nyaaHits)
	}

	bitJSON := `{"success":true,"results":[{"infohash":"DA673183F58D5F49524FF6460F74456EC4953F63","title":"Inception 2010 1080p","size":2147483648,"seeders":18,"createdAt":"2026-05-01T19:02:25.383Z"}]}`
	bitHits, err := parseBitSearchJSON([]byte(bitJSON))
	if err != nil || len(bitHits) != 1 || bitHits[0].Seeders != 18 {
		t.Fatalf("unexpected bitsearch result: err=%v hits=%+v", err, bitHits)
	}

	apibayJSON := `[{"name":"Inception (2010) 1080p","info_hash":"224BF45881252643DFC2E71ABC7B2660A21C68C4","seeders":"759","size":"1991613584","added":"1700000000"}]`
	abHits, err := parseApiBayJSON([]byte(apibayJSON))
	if err != nil || len(abHits) != 1 || abHits[0].Seeders != 759 {
		t.Fatalf("unexpected apibay result: err=%v hits=%+v", err, abHits)
	}

	merged := dedupeHits([][]ResourceHit{abHits, bitHits, {{ID: "115:abc", Kind: "115", Title: "115秒存", URL: "https://115cdn.com/s/abc"}}})
	if len(merged) != 3 || merged[0].Kind != "115" || merged[1].Seeders != 759 {
		t.Fatalf("expected 115 first then highest seeders, got %+v", merged)
	}
}
