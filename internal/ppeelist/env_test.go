package ppeelist

import (
	"os"
	"testing"
)

func TestEnvPriority(t *testing.T) {
	const suffix = "TEST_PRIORITY"
	for _, prefix := range []string{"PPEELIST_", "OPENLIST_", "TGVIO_"} {
		key := prefix + suffix
		t.Setenv(key, "")
		if err := os.Unsetenv(key); err != nil {
			t.Fatal(err)
		}
	}
	for _, tc := range []struct{ key, want string }{
		{"", ""},
		{"TGVIO_TEST_PRIORITY", "legacy"},
		{"OPENLIST_TEST_PRIORITY", "openlist"},
		{"PPEELIST_TEST_PRIORITY", "preferred"},
		{"PPEELIST_TEST_PRIORITY", ""},
	} {
		if tc.key != "" {
			t.Setenv(tc.key, tc.want)
		}
		if got := Env(suffix); got != tc.want {
			t.Fatalf("after setting %q: got %q, want %q", tc.key, got, tc.want)
		}
	}
}

func TestDanmakuEnvAliases(t *testing.T) {
	t.Setenv("TGVIO_DANMAKU_LOCAL_URL", "https://old.invalid")
	t.Setenv("OPENLIST_TGVIO_DANMAKU_LOCAL_URL", "https://compat.invalid")
	for _, key := range []string{"PPEELIST_DANMAKU_LOCAL_URL", "OPENLIST_DANMAKU_LOCAL_URL"} {
		t.Setenv(key, "")
		if err := os.Unsetenv(key); err != nil {
			t.Fatal(err)
		}
	}
	if Env("DANMAKU_LOCAL_URL") != "https://compat.invalid" {
		t.Fatal("historical OpenList alias not retained")
	}
	t.Setenv("OPENLIST_DANMAKU_LOCAL_URL", "https://standard.invalid")
	if Env("DANMAKU_LOCAL_URL") != "https://standard.invalid" {
		t.Fatal("standard OpenList alias must win over historical spelling")
	}
	t.Setenv("PPEELIST_DANMAKU_LOCAL_URL", "https://local.invalid/")
	t.Setenv("PPEELIST_BILI_BASE", "https://bili.invalid/")
	t.Setenv("PPEELIST_DANDAN_BASE", "https://dandan.invalid/")
	store := NewDanmakuStore(t.TempDir(), nil)
	if store.localAPIURL != "https://local.invalid" || store.biliBase != "https://bili.invalid" || store.dandanBase != "https://dandan.invalid" {
		t.Fatal("danmaku endpoints did not use preferred overrides")
	}
}

func TestRateEnvFallback(t *testing.T) {
	t.Setenv("TGVIO_115_API_RATE", "1")
	t.Setenv("OPENLIST_115_API_RATE", "2")
	t.Setenv("PPEELIST_115_API_RATE", "3.5")
	check := func(want float64) {
		t.Helper()
		if got := PositiveFloatEnv("115_API_RATE", 4); got != want {
			t.Fatalf("got %v, want %v", got, want)
		}
	}
	check(3.5)
	for _, invalid := range []string{"", "invalid", "-1", "0", "Inf", "NaN"} {
		t.Setenv("PPEELIST_115_API_RATE", invalid)
		check(2)
	}
	t.Setenv("OPENLIST_115_API_RATE", "")
	check(1)
	t.Setenv("TGVIO_115_API_RATE", "")
	check(4)
}
