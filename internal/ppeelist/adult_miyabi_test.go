package ppeelist

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/md5"
	"encoding/base64"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"golang.org/x/text/encoding/simplifiedchinese"
)

func TestJavdbSignature(t *testing.T) {
	ts := int64(1700000000)
	got := javdbSignature(ts)
	sum := md5.Sum([]byte(strconv.FormatInt(ts, 10) + javdbSigPrefix))
	want := "1700000000.lpw6vgqzsp." + hex.EncodeToString(sum[:])
	if got != want {
		t.Fatalf("javdbSignature = %q, want %q", got, want)
	}
}

func TestParseJavdbBrowseJSON(t *testing.T) {
	raw := []byte(`{
		"success": 1,
		"data": {
			"movies": [
				{
					"id": "abc123",
					"number": "SONE-001",
					"title": "Sample Title",
					"release_date": "2026-01-01",
					"duration": 120,
					"score": "4.65",
					"cover_url": "https://c0.jdbimgs.com/covers/ab/abc123.jpg",
					"maker_name": "S1",
					"actors": [
						{"name": "河北彩伽", "gender": 0},
						{"name": "男優", "gender": 1}
					]
				},
				{
					"id": "xyz",
					"number": "IPX-811",
					"title": "Null Score",
					"score": null,
					"cover_url": "https://c0.jdbimgs.com/covers/xy/xyz.jpg"
				}
			]
		}
	}`)
	items, err := parseJavdbBrowseJSON(raw)
	if err != nil {
		t.Fatalf("parseJavdbBrowseJSON error: %v", err)
	}
	if len(items) != 2 {
		t.Fatalf("got %d items, want 2", len(items))
	}
	if items[0].Rating != 4.65 || len(items[0].Actors) != 1 || items[0].Actors[0] != "河北彩伽" {
		t.Fatalf("unexpected item[0]: %+v", items[0])
	}
	if items[1].Rating != 0 {
		t.Fatalf("expected 0 rating for null, got %v", items[1].Rating)
	}
}

func TestDecodeAdultImagePayloadXOR(t *testing.T) {
	// Minimal JPEG header bytes
	orig := []byte{0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 'J', 'F', 'I', 'F', 0x00}
	key := byte(0x5A)
	encoded := make([]byte, 1+len(orig))
	encoded[0] = key
	for i, b := range orig {
		encoded[i+1] = b ^ key
	}
	decoded := decodeAdultImagePayload(encoded)
	if string(decoded) != string(orig) {
		t.Fatalf("XOR decode failed: got %x, want %x", decoded, orig)
	}
}

func TestParseAdultCodeUncensored(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"HEYZO-1234.mp4", "HEYZO-1234"},
		{"heyzo 0987 [中字].mkv", "HEYZO-0987"},
		{"1pondo-050826_001.mp4", "1PONDO-050826_001"},
		{"050826-001.mp4", "050826-001"},
		{"050826_01.mp4", "050826_01"},
		{"Tokyo-Hot n1633.mp4", "N1633"},
		{"[240508-01] SONE-001.mp4", "SONE-001"},
		{"SSIS-001-C.mp4", "SSIS-001"},
	}
	for _, tc := range cases {
		got, _ := ParseAdultCode(tc.in)
		if got != tc.want {
			t.Errorf("ParseAdultCode(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestListActorsMergesAliases(t *testing.T) {
	s := newAdultStore(t.TempDir())
	s.mu.Lock()
	s.cfg.Enabled = true
	s.cfg.Paths = []string{"/a"}
	s.items["/a/1.mp4"] = &AdultItem{Key: "/a/1.mp4", Dir: "/a", Name: "1.mp4", Code: "SONE-001", Actors: []string{"河北彩花"}}
	s.items["/a/2.mp4"] = &AdultItem{Key: "/a/2.mp4", Dir: "/a", Name: "2.mp4", Code: "SONE-002", Actors: []string{"河北彩伽"}}
	s.items["/a/3.mp4"] = &AdultItem{Key: "/a/3.mp4", Dir: "/a", Name: "3.mp4", Code: "ABF-001", Actors: []string{"八卦海"}}
	s.mu.Unlock()

	cards := s.ListActors([]string{"河北彩花"})
	if len(cards) != 2 {
		t.Fatalf("expected 2 merged actor cards, got %d: %+v", len(cards), cards)
	}
	if cards[0].Name != "河北彩伽" || cards[0].Count != 2 || !cards[0].Followed {
		t.Fatalf("unexpected merged card[0]: %+v", cards[0])
	}
	if len(cards[0].MatchNames) != 2 {
		t.Fatalf("expected 2 match_names, got %v", cards[0].MatchNames)
	}
}

func TestSubtitleNormalizeAndParseCues(t *testing.T) {
	utf8Text := "1\n00:00:01,500 --> 00:00:04,000\n你好世界\n\n2\n00:01:00,000 --> 00:01:02,000\n第二句\n"
	gbkBytes, err := simplifiedchinese.GB18030.NewEncoder().Bytes([]byte(utf8Text))
	if err != nil {
		t.Fatalf("gbk encode: %v", err)
	}
	norm := NormalizeSubtitleUTF8(gbkBytes)
	if !strings.Contains(norm, "你好世界") {
		t.Fatalf("expected UTF-8 Chinese text, got %q", norm)
	}
	cues := ParseSubtitleCues(norm, "srt")
	if len(cues) != 2 || cues[0].Start != 1.5 || cues[1].Start != 60 {
		t.Fatalf("unexpected srt cues: %+v", cues)
	}

	ass := "[Events]\nDialogue: 0,0:00:02.50,0:00:05.00,Default,,0,0,0,,{\\fs20}第一行\\N第二行\n"
	assCues := ParseSubtitleCues(ass, "ass")
	if len(assCues) != 1 || assCues[0].Text != "第一行 第二行" || assCues[0].Start != 2.5 {
		t.Fatalf("unexpected ass cues: %+v", assCues)
	}
}

func TestScoreAdultMagnet(t *testing.T) {
	cnsub := ResourceHit{
		Kind: "magnet", Title: "SONE-001 中文字幕 4K.mp4",
		URL: "magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", Size: 4 << 30, Seeders: 20, Source: "JavDB",
	}
	sc, ok := ScoreAdultMagnet(cnsub, "SONE-001", WishRuleCNSub)
	if !ok || sc < 600 {
		t.Fatalf("expected high score for cnsub hit, got ok=%v sc=%d", ok, sc)
	}
	// Tiny sample rejected
	tiny := cnsub
	tiny.Size = 50 << 20
	if _, ok := ScoreAdultMagnet(tiny, "SONE-001", WishRuleCNSub); ok {
		t.Fatalf("expected tiny sample to be rejected")
	}
	// Mismatched code rejected
	wrong := cnsub
	wrong.Title = "IPX-999 中文字幕.mp4"
	if _, ok := ScoreAdultMagnet(wrong, "SONE-001", WishRuleCNSub); ok {
		t.Fatalf("expected mismatched code to be rejected")
	}
	// Uncensored rule rejects non-uncensored hit
	if _, ok := ScoreAdultMagnet(cnsub, "SONE-001", WishRuleUncensored); ok {
		t.Fatalf("expected uncensored rule to reject standard cnsub hit")
	}
}

func TestStrmTokenEnsureAndRotate(t *testing.T) {
	s := newAdultStore(t.TempDir())
	t1 := s.EnsureStrmToken()
	if len(t1) < 20 {
		t.Fatalf("expected high-entropy strm token, got %q", t1)
	}
	if got := s.EnsureStrmToken(); got != t1 {
		t.Fatalf("EnsureStrmToken changed token unexpectedly")
	}
	t2 := s.RotateStrmToken()
	if t2 == "" || t2 == t1 {
		t.Fatalf("RotateStrmToken failed to issue new token")
	}
}

func TestAdultPlotAndSamplesExtractionAndMerge(t *testing.T) {
	r18Payload := []byte(`{
		"dvd_id": "SONE-001",
		"title_ja": "测试作品标题",
		"comment_en": "Detailed plot summary for testing.",
		"release_date": "2024-02-10",
		"runtime_mins": 120,
		"maker_name_ja": "S1 NO.1 STYLE",
		"jacket_full_url": "https://pics.dmm.co.jp/mono/movie/adult/sone001/sone001pl.jpg",
		"gallery": [
			{"image_full": "https://pics.dmm.co.jp/digital/video/sone00001/sone00001jp-1.jpg"},
			{"image_thumb": "https://pics.dmm.co.jp/digital/video/sone00001/sone00001-2.jpg"},
			{"image_full": "https://pics.dmm.co.jp/digital/video/sone00001/sone00001jp-1.jpg"}
		]
	}`)
	m, err := parseR18DevJSON(r18Payload)
	if err != nil {
		t.Fatalf("parseR18DevJSON failed: %v", err)
	}
	if m.Plot != "Detailed plot summary for testing." {
		t.Fatalf("unexpected plot: %q", m.Plot)
	}
	if len(m.Samples) != 2 {
		t.Fatalf("expected 2 deduplicated samples, got %d (%v)", len(m.Samples), m.Samples)
	}

	javbusHTML := []byte(`<html><body>
		<h3>SSIS-001 标题</h3>
		<a class="bigImage" href="/pics/cover/ssis001.jpg"></a>
		<div class="info"><p>長度: 150分鐘</p></div>
		<a class="sample-box" href="https://pics.dmm.co.jp/digital/video/ssis00001/ssis00001jp-1.jpg"></a>
		<a class="sample-box" href="/pics/sample/ssis001_2.jpg"></a>
	</body></html>`)
	jb, err := parseJavBusHTML("SSIS-001", javbusHTML)
	if err != nil {
		t.Fatalf("parseJavBusHTML failed: %v", err)
	}
	if len(jb.Samples) != 2 || jb.Samples[1] != "https://www.javbus.com/pics/sample/ssis001_2.jpg" {
		t.Fatalf("unexpected javbus samples: %v", jb.Samples)
	}

	merged := mergeAdultMeta(&AdultMeta{Code: "SONE-001", Title: "中文标题", Source: "javdb"}, m)
	if merged.Plot != "Detailed plot summary for testing." || len(merged.Samples) != 2 {
		t.Fatalf("mergeAdultMeta lost plot or samples: %+v", merged)
	}

	s := newAdultStore(t.TempDir())
	s.mu.Lock()
	s.items["/private/SONE-001.mp4"] = &AdultItem{Key: "/private/SONE-001.mp4", Code: "SONE-001", Name: "SONE-001.mp4", Dir: "/private"}
	s.mu.Unlock()
	updated, err := s.ApplyMeta(context.Background(), "/private/SONE-001.mp4", *merged, false)
	if err != nil {
		t.Fatalf("ApplyMeta failed: %v", err)
	}
	if updated.Plot != "Detailed plot summary for testing." || len(updated.Samples) != 2 {
		t.Fatalf("ApplyMeta did not persist plot/samples: %+v", updated)
	}
}

func TestJavdbDecryptBackupDomainsAndSSRF(t *testing.T) {
	payload := `{"apiDomains":["https://jdforrepam.com/","http://insecure.example.com","https://127.0.0.1","https://apidd.spthgb.com","https://jdforrepam.com"]}`
	pad := aes.BlockSize - (len(payload) % aes.BlockSize)
	padded := append([]byte(payload), make([]byte, pad)...)
	for i := len(payload); i < len(padded); i++ {
		padded[i] = byte(pad)
	}
	blk, err := aes.NewCipher(javdbBackupKey)
	if err != nil {
		t.Fatalf("NewCipher: %v", err)
	}
	enc := make([]byte, len(padded))
	cipher.NewCBCEncrypter(blk, javdbBackupIV).CryptBlocks(enc, padded)

	hosts, err := DecryptJavdbBackupDomains(base64.StdEncoding.EncodeToString(enc))
	if err != nil {
		t.Fatalf("DecryptJavdbBackupDomains: %v", err)
	}
	if len(hosts) != 2 || hosts[0] != "https://jdforrepam.com" || hosts[1] != "https://apidd.spthgb.com" {
		t.Fatalf("unexpected decrypted hosts: %v", hosts)
	}
}

func TestReverseSearchImageAndParseListID(t *testing.T) {
	if got := ParseJavDBListID("https://javdb581.com/lists/76vKe4"); got != "76vKe4" {
		t.Fatalf("unexpected list id: %q", got)
	}
	if got := ParseJavDBListID("BR1n9"); got != "BR1n9" {
		t.Fatalf("unexpected bare list id: %q", got)
	}
	if got := ParseJavDBListID("bad/id!"); got != "" {
		t.Fatalf("expected invalid list id to be empty, got %q", got)
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			t.Fatalf("expected POST, got %s", r.Method)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"results": [{
				"video_code": "sone-001",
				"best_similarity": 0.94,
				"frames": [{"image_name": "sone001_12-34.jpg", "similarity": 0.94}]
			}]
		}`))
	}))
	defer srv.Close()

	s := newAdultStore(t.TempDir())
	s.mu.Lock()
	s.cfg.Enabled = true
	s.cfg.Paths = []string{"/private"}
	s.items["/private/SONE-001.mp4"] = &AdultItem{Key: "/private/SONE-001.mp4", Code: "SONE-001", Name: "SONE-001.mp4", Dir: "/private"}
	s.mu.Unlock()

	fakePNG := append([]byte{0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A}, make([]byte, 16)...)
	cands, err := s.reverseSearchImageWithEndpoint(context.Background(), fakePNG, srv.URL)
	if err != nil {
		t.Fatalf("reverseSearchImageWithEndpoint failed: %v", err)
	}
	if len(cands) != 1 || cands[0].VideoCode != "SONE-001" || !cands[0].InLibrary {
		t.Fatalf("unexpected reverse search candidates: %+v", cands)
	}
	if cands[0].Frames[0].Timestamp != "12:34" || !strings.Contains(cands[0].Frames[0].ThumbnailURL, "SONE-001") {
		t.Fatalf("unexpected frame derivation: %+v", cands[0].Frames[0])
	}
}
