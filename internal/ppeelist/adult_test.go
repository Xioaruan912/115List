package ppeelist

import (
	"testing"
)

func TestParseAdultCode(t *testing.T) {
	cases := []struct {
		name     string
		wantCode string
		wantTags []string
	}{
		{"hhd800.com@DEMO-001-C.mp4", "DEMO-001", []string{"中字"}},
		{"[4K] TEST102 破解 无码.mkv", "TEST-102", []string{"4K", "破解", "无码"}},
		{"FC2-PPV-1234567 中文字幕.mp4", "FC2-PPV-1234567", []string{"中字"}},
		{"259LUXU-1234.mp4", "259LUXU-1234", nil},
		{"sample.2024.1080p.h265.mp4", "", nil},
		{"DEMO-009-UC-4K-VR.mp4", "DEMO-009", []string{"4K", "破解", "VR"}},
	}
	for _, tc := range cases {
		code, tags := ParseAdultCode(tc.name)
		if code != tc.wantCode {
			t.Errorf("ParseAdultCode(%q) code = %q, want %q", tc.name, code, tc.wantCode)
		}
		if len(tags) != len(tc.wantTags) {
			t.Errorf("ParseAdultCode(%q) tags = %v, want %v", tc.name, tags, tc.wantTags)
		}
	}
}

func TestAdultVaultPasswordAndIsolation(t *testing.T) {
	store := newAdultStore(t.TempDir())
	if err := store.SaveConfig(AdultConfig{Enabled: true, Paths: []string{"/115/Private"}}); err != nil {
		t.Fatal(err)
	}
	if !store.Covers("/115/Private") || !store.Covers("/115/Private/sub") || store.Covers("/115/影视库") {
		t.Fatal("unexpected Covers isolation behavior")
	}
	// Before setting password, vault is unlocked.
	if !store.IsUnlocked(1, "") {
		t.Fatal("expected unlocked when no password set")
	}
	if err := store.SetPassword("secret-1234"); err != nil {
		t.Fatal(err)
	}
	if !store.HasPassword() {
		t.Fatal("expected HasPassword true")
	}
	if store.IsUnlocked(1, "") {
		t.Fatal("expected locked without token")
	}
	if _, ok := store.Unlock(1, "wrong"); ok {
		t.Fatal("wrong password should not unlock")
	}
	tok, ok := store.Unlock(1, "secret-1234")
	if !ok || tok == "" {
		t.Fatal("correct password should unlock")
	}
	if !store.IsUnlocked(1, tok) || store.IsUnlocked(2, tok) {
		t.Fatal("token should unlock only its owner user")
	}
	store.Lock(tok)
	if store.IsUnlocked(1, tok) {
		t.Fatal("token should be revoked after Lock")
	}
}

func TestAdultParsersAndRename(t *testing.T) {
	r18JSON := `{"dvd_id":"DEMO-001","title_ja":"合成测试影片","release_date":"2026-01-15","runtime_mins":120,"maker_name_ja":"Demo Studio","series_name_ja":"Demo Series","jacket_full_url":"https://example.com/full.jpg","jacket_thumb_url":"https://example.com/thumb.jpg","actresses":[{"name_kanji":"测试演员A"}],"categories":[{"name_ja":"剧情"}]}`
	meta, err := parseR18DevJSON([]byte(r18JSON))
	if err != nil || meta.Code != "DEMO-001" || meta.Year != 2026 || meta.Studio != "Demo Studio" || len(meta.Actors) != 1 {
		t.Fatalf("unexpected r18.dev parse: err=%v meta=%+v", err, meta)
	}

	nfoXML := `<?xml version="1.0" encoding="utf-8"?><movie><num>TEST-102</num><title>本地NFO测试</title><premiered>2025-11-01</premiered><runtime>95</runtime><studio>Test Studio</studio><actor><name>演员B</name></actor><genre>中字</genre></movie>`
	nfo, err := ParseAdultNFO([]byte(nfoXML))
	if err != nil || nfo.Code != "TEST-102" || nfo.Year != 2025 || nfo.Source != "nfo" {
		t.Fatalf("unexpected NFO parse: err=%v nfo=%+v", err, nfo)
	}

	item := AdultItem{Code: "DEMO-001", Name: "hhd800.com@demo001-c.mp4", Actors: []string{"演员A"}, FileTags: []string{"中字", "4K"}}
	if got := BuildAdultRenameName(item, true); got != "[演员A] DEMO-001 [中字 4K].mp4" {
		t.Fatalf("unexpected rename with actor: %q", got)
	}
	if got := BuildAdultRenameName(item, false); got != "DEMO-001 [中字 4K].mp4" {
		t.Fatalf("unexpected rename without actor: %q", got)
	}
}

func TestParseAdultCodeOrderPrefixAndChineseExpand(t *testing.T) {
	cases := [][2]string{
		{"01ABW-074.mp4", "ABW-074"},
		{"03SIRO-4329.mkv", "SIRO-4329"},
		{"31ABW-041.mp4", "ABW-041"},
		{"05BGN-061.mp4", "BGN-061"},
		{"420HOI-390.mp4", "420HOI-390"},
		{"374IMGN-040.mp4", "374IMGN-040"},
		{"2022-02-03ABW-194SPLASH.mp4", "ABW-194"},
		{"2022-08-04ABW-262120VOL.05.mp4", "ABW-262"},
		{"www.98t.la@ABF-030u-AI.mp4", "ABF-030"},
	}
	for _, tc := range cases {
		got, _ := ParseAdultCode(tc[0])
		if got != tc[1] {
			t.Errorf("ParseAdultCode(%q) = %q, want %q", tc[0], got, tc[1])
		}
	}
	if !IsAdultJunkFile("最新地址.txt", false) || !IsAdultJunkFile("promo.url", false) || !IsAdultJunkFile("qr.jpg", true) {
		t.Error("expected ad junk files to be detected")
	}
	if IsAdultSubtitle("SSIS-001.srt") == false {
		t.Error("expected .srt to be preserved as subtitle")
	}
	if !IsAdultAdVideo("宣传片.mp4", 15<<20, 2<<30) || IsAdultAdVideo("SSIS-001.mp4", 2<<30, 2<<30) {
		t.Error("unexpected ad video classification")
	}

	jp, romaji := ExpandAdultChineseQuery(nil, nil, "深田优美")
	if jp != "深田えいみ" || romaji != "Eimi Fukada" {
		t.Errorf("ExpandAdultChineseQuery(深田优美) = (%q, %q)", jp, romaji)
	}
	jp2, romaji2 := ExpandAdultChineseQuery(nil, nil, "三上悠亚")
	if jp2 != "三上悠亜" || romaji2 != "Yua Mikami" {
		t.Errorf("ExpandAdultChineseQuery(三上悠亚) = (%q, %q)", jp2, romaji2)
	}
}

func TestAdultStarProgressBookmarksDuplicatesAndFollows(t *testing.T) {
	dir := t.TempDir()
	st := newAdultStore(dir)
	autoOff := false
	if err := st.SaveConfig(AdultConfig{Enabled: true, Paths: []string{"/priv"}, AutoScrape: &autoOff}); err != nil {
		t.Fatal(err)
	}
	it1 := st.IndexFile("/priv", "DEMO-001.mp4", false, 2<<30)
	it2 := st.IndexFile("/priv/sub", "DEMO-001-C-4K.mp4", false, 4<<30)
	if it1 == nil || it2 == nil {
		t.Fatal("failed to index test items")
	}

	// Star, isolated progress, and bookmarks
	if updated, ok := st.SetStar(it1.Key, true); !ok || !updated.Starred {
		t.Fatal("expected SetStar to persist true")
	}
	if updated, ok := st.SetProgress(it1.Key, 1234, 5400); !ok || updated.Pos != 1234 || updated.Dur != 5400 {
		t.Fatalf("unexpected progress: %+v", updated)
	}
	if updated, ok := st.SetBookmarks(it1.Key, []AdultBookmark{{At: 1800, Label: "scene2"}, {At: 600, Label: "scene1"}}); !ok || len(updated.Bookmarks) != 2 || updated.Bookmarks[0].At != 600 {
		t.Fatalf("expected sorted bookmarks, got %+v", updated)
	}

	// Duplicate groups: recommended keep (index 0) should be the 中字+4K larger file
	groups := st.DuplicateGroups()
	if len(groups) != 1 || len(groups[0]) != 2 || groups[0][0].Key != it2.Key {
		t.Fatalf("expected DEMO-001 duplicate group with 4K+sub first, got %+v", groups)
	}

	// Actor folder alias matching (八掛うみ <-> 八卦海)
	if got := MatchActorFolder("八掛うみ", []string{"双飞", "八卦海"}); got != "八卦海" {
		t.Errorf("MatchActorFolder(八掛うみ) = %q, want 八卦海", got)
	}

	// Follow add/remove
	f1 := st.AddFollow("八掛うみ")
	if len(f1) != 1 || f1[0].Actor != "八掛うみ" {
		t.Fatalf("unexpected follows after add: %+v", f1)
	}
	f2 := st.RemoveFollow("八掛うみ")
	if len(f2) != 0 {
		t.Fatalf("expected empty follows after remove, got %+v", f2)
	}
}
