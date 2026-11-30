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
			名称：奥本海默 (2023) 4K REMUX<br/>
			百度：<a href="https://pan.baidu.com/s/15CRIv8?pwd=ydt2">https://pan.baidu.com/s/15CRIv8?pwd=ydt2</a><br/>
			115：<a href="https://115.com/s/swz6url3wrb?password=6969#">https://115.com/s/swz6url3wrb?password=6969#</a>
		</div>
		<time datetime="2026-11-21T10:00:00+00:00"></time>
	</div>
	<div class="tgme_widget_message_wrap">
		<div class="tgme_widget_message_text">
			片名：流浪地球 1080P 蓝光<br/>
			magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=test
		</div>
		<time datetime="2026-11-22T10:00:00+00:00"></time>
	</div>`
	hits := parseTelegramChannelHTML("vip115hot", []byte(html))
	if len(hits) != 3 {
		t.Fatalf("expected 3 hits, got %d: %+v", len(hits), hits)
	}
	if hits[0].Kind != "115" || hits[0].URL != "https://115cdn.com/s/sw3ab12cd34?password=ab12" {
		t.Fatalf("expected 115 share with password=ab12, got %+v", hits[0])
	}
	if hits[0].Title != "[科幻] 流浪地球2 (2023) 4K HDR 国语中字" || hits[0].SizeStr != "24.5 GB" || hits[0].Date != "2026-11-20" {
		t.Fatalf("unexpected hit[0] metadata: %+v", hits[0])
	}
	// Trailing # stripped, Baidu password NOT leaked to 115 link.
	if hits[1].Kind != "115" || hits[1].URL != "https://115cdn.com/s/swz6url3wrb?password=6969" {
		t.Fatalf("expected clean 115 share URL without trailing #, got %+v", hits[1])
	}
	if hits[2].Kind != "magnet" || hits[2].ID != "magnet:0123456789abcdef0123456789abcdef01234567" {
		t.Fatalf("expected magnet hit, got %+v", hits[2])
	}
}

func TestParse115ShareSnapJSON(t *testing.T) {
	deadJSON := `{"state":false,"error":"分享已取消","errno":4100010,"data":{"userinfo":{"user_id":"1"}}}`
	snap, ok := parse115ShareSnapJSON([]byte(deadJSON))
	if !ok || snap.alive {
		t.Fatalf("expected dead share, got ok=%v snap=%+v", ok, snap)
	}

	aliveJSON := `{"state":true,"data":{"count":1,"shareinfo":{"share_title":"奥本海默 (2023)","file_size":"91392085608","forbid_reason":""}}}`
	snap, ok = parse115ShareSnapJSON([]byte(aliveJSON))
	if !ok || !snap.alive || snap.title != "奥本海默 (2023)" || snap.size != 91392085608 {
		t.Fatalf("expected alive share with size, got ok=%v snap=%+v", ok, snap)
	}
}

func TestRelevanceFilteringAndLatinDetection(t *testing.T) {
	if hasASCIIWord("遗传厄运") {
		t.Fatal("expected Chinese query not to have ASCII word")
	}
	if !IsLatinTitle("Hereditary") || IsLatinTitle("鬼滅の刃") || IsLatinTitle("流浪地球") {
		t.Fatal("unexpected IsLatinTitle results")
	}

	hits := []ResourceHit{
		{ID: "1", Title: "[遗传厄运.Hereditary][2018][1080P][IMP4BA]"},
		{ID: "2", Title: "Hereditary.2018.2160p.UHD.BluRay.REMUX"},
		{ID: "3", Title: "The Odyssey (2026) [1080p] [BluRay] [5.1]"},
		{ID: "4", Title: "You.Can.See.Everything.2026.2160p.AMZN.WEB-DL"},
	}
	filtered := filterRelevantHits(hits, "遗传厄运", "Hereditary")
	if len(filtered) != 2 || filtered[0].ID != "1" || filtered[1].ID != "2" {
		t.Fatalf("expected only Hereditary hits, got %+v", filtered)
	}

	wandering := []ResourceHit{
		{ID: "a", Title: "流浪地球.The.Wandering.Earth.2019.4K"},
		{ID: "b", Title: "流浪地球2：再次冒险 (2024)"},
		{ID: "c", Title: "风味人间5"},
		{ID: "d", Title: "加菲猫家族 (2024)"},
		{ID: "e", Title: "[Mikan] 拥有超常技能的异世界流浪美食家 S01"},
	}
	wf := filterRelevantHits(wandering, "流浪地球", "")
	if len(wf) != 2 || wf[0].ID != "a" || wf[1].ID != "b" {
		t.Fatalf("expected only 流浪地球 hits, got %+v", wf)
	}

	// Multi-season query splitting and pack matching
	if b, s := splitSeasonQuery("庆余年 第二季"); b != "庆余年" || s != 2 {
		t.Fatalf("unexpected splitSeasonQuery(庆余年 第二季): %q %d", b, s)
	}
	if b, s := splitSeasonQuery("花儿与少年5"); b != "花儿与少年" || s != 5 {
		t.Fatalf("unexpected splitSeasonQuery(花儿与少年5): %q %d", b, s)
	}
	if b, s := splitSeasonQuery("2012"); b != "" || s != 0 {
		t.Fatalf("should not split year title 2012: %q %d", b, s)
	}
	seasonHits := []ResourceHit{
		{ID: "s12", Title: "电视剧｜庆余年 (2019) S01-S02 4K"},
		{ID: "s1", Title: "庆余年 第一季 1080P"},
		{ID: "s2", Title: "庆余年2 4K高码"},
		{ID: "other", Title: "风味人间5"},
	}
	sf := filterRelevantHitsForSeason(seasonHits, "庆余年 第二季", "", "庆余年", 2)
	if len(sf) != 2 || sf[0].ID != "s12" || sf[1].ID != "s2" {
		t.Fatalf("expected S01-S02 pack and 庆余年2, got %+v", sf)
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

	knabenJSON := `{"hits":[{"title":"Oppenheimer.2023.1080p.BluRay","hash":"491AA0E19CBDB03B100961DB82315C08643A6139","magnetUrl":"magnet:?xt=urn:btih:491AA0E19CBDB03B100961DB82315C08643A6139&dn=Oppenheimer","bytes":2166271375,"liveSeeders":1029,"date":"2023-11-08T23:21:22+00:00","cachedOrigin":"The Pirate Bay"}]}`
	knHits, err := parseKnabenJSON([]byte(knabenJSON))
	if err != nil || len(knHits) != 1 || knHits[0].Seeders != 1029 || knHits[0].Source != "Knaben · The Pirate Bay" {
		t.Fatalf("unexpected knaben result: err=%v hits=%+v", err, knHits)
	}

	dmhyXML := `<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel><item>
		<title><![CDATA[[字幕组] 鬼灭之刃 无限城篇 2160p 简繁中字]]></title>
		<pubDate>Thu, 06 Aug 2026 03:29:02 +0800</pubDate>
		<enclosure url="magnet:?xt=urn:btih:abcdef0123456789abcdef0123456789abcdef02&amp;dn=test" type="application/x-bittorrent" />
	</item></channel></rss>`
	dmHits, err := parseDMHYRSS([]byte(dmhyXML))
	if err != nil || len(dmHits) != 1 || dmHits[0].Source != "动漫花园" || dmHits[0].Date != "2026-08-06" {
		t.Fatalf("unexpected dmhy result: err=%v hits=%+v", err, dmHits)
	}

	if !isSpamHit("【AI成人短剧】再见爱人之无能的丈夫-第一集", "再见爱人") {
		t.Fatal("expected AI成人短剧 to be flagged as spam")
	}
	if isSpamHit("再见爱人 第四季 4K 纯享版", "再见爱人") {
		t.Fatal("expected clean variety title not to be flagged as spam")
	}

	merged := dedupeHits([][]ResourceHit{abHits, bitHits, {{ID: "115:abc", Kind: "115", Title: "115秒存", URL: "https://115cdn.com/s/abc"}}})
	if len(merged) != 3 || merged[0].Kind != "115" || merged[1].Seeders != 759 {
		t.Fatalf("expected 115 first then highest seeders, got %+v", merged)
	}
}
