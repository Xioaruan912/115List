package tgvio

import (
	"crypto/md5"
	"encoding/hex"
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
