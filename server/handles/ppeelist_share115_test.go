package handles

import "testing"

func TestParseShareLink(t *testing.T) {
	cases := []struct{ in, code, pass string }{
		{"https://115.com/s/swh1abcd2ef?password=x9k2#", "swh1abcd2ef", "x9k2"},
		{"https://115cdn.com/s/sw3xyz?password=ab12&", "sw3xyz", "ab12"},
		{"链接：https://115.com/s/swq7rt 提取码：Q8W2 复制这段内容后打开115App", "swq7rt", "Q8W2"},
		{"https://115.com/s/swabc#Zz99", "swabc", "Zz99"},
		{"https://115vod.com/s/swvod12?receive_code=AbCd", "swvod12", "AbCd"},
		{"https://115.com/s/swcode 口令【xY12】", "swcode", "xY12"},
		{"https://115.com/s/swtake 取码:[mN34]", "swtake", "mN34"},
		{"https://115.com/s/swnopass", "swnopass", ""},
	}
	for _, c := range cases {
		code, pass, ok := parseShareLink(c.in)
		if !ok || code != c.code || pass != c.pass {
			t.Errorf("parseShareLink(%q) = %q %q %v, want %q %q", c.in, code, pass, ok, c.code, c.pass)
		}
	}
	if _, _, ok := parseShareLink("https://pan.baidu.com/s/1abc"); ok {
		t.Error("baidu link accepted")
	}
}

func TestNormalizeOfflineHashes(t *testing.T) {
	if got := normalizeOfflineHashes(nil); got != nil {
		t.Fatalf("expected nil for empty slice, got %v", got)
	}
	if got := normalizeOfflineHashes([]string{"", "   "}); got != nil {
		t.Fatalf("expected nil for blank items, got %v", got)
	}
	got := normalizeOfflineHashes([]string{" ABCD1234 ", "abcd1234", "ef56"})
	if len(got) != 2 {
		t.Fatalf("expected 2 deduplicated hashes, got %d (%v)", len(got), got)
	}
	if _, ok := got["abcd1234"]; !ok {
		t.Errorf("missing normalized lowercase abcd1234 in %v", got)
	}
	if _, ok := got["ef56"]; !ok {
		t.Errorf("missing normalized ef56 in %v", got)
	}
}
