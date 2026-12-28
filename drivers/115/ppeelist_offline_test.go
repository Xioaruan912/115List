package _115

import (
	"bytes"
	"context"
	"encoding/base32"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"

	cipher "github.com/SheltonZhu/115driver/pkg/crypto/ec115"
	driver115 "github.com/SheltonZhu/115driver/pkg/driver"
)

func TestOfflineHash(t *testing.T) {
	parse := func(s string) offlineAdded {
		var a offlineAdded
		if err := json.Unmarshal([]byte(s), &a); err != nil {
			t.Fatal(err)
		}
		return a
	}
	if h, err := offlineHash(parse(`{"state":true,"errno":0,"errtype":"","errcode":0,"info_hash":"abc","url":"magnet:?xt=urn:btih:abc"}`)); err != nil || h != "abc" {
		t.Fatalf("ok: %v %v", h, err)
	}
	if h, err := offlineHash(parse(`{"state":false,"errcode":10008,"error_msg":"任务已存在","info_hash":"abc"}`)); err != nil || h != "abc" {
		t.Fatalf("exists: %v %v", h, err)
	}
	hexHash := "0123456789abcdef0123456789abcdef01234567"
	if h, err := offlineHash(
		parse(`{"state":false,"errcode":10008,"error_msg":"任务已存在","info_hash":""}`),
		"magnet:?xt=urn:btih:"+strings.ToUpper(hexHash)+"&dn=Demo",
	); err != nil || h != hexHash {
		t.Fatalf("exists hex magnet fallback: %v %v", h, err)
	}
	raw20, _ := hex.DecodeString(hexHash)
	b32 := base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString(raw20)
	if h, err := offlineHash(
		parse(`{"state":false,"errno":10008,"error_msg":"任务已存在"}`),
		"magnet:?dn=Demo&xt=urn:btih:"+b32,
	); err != nil || h != hexHash {
		t.Fatalf("exists base32 magnet fallback: %v %v", h, err)
	}
	_, err := offlineHash(parse(`{"state":false,"errcode":10004,"error_msg":"链接无效","info_hash":""}`))
	if err == nil || !strings.Contains(err.Error(), "链接无效") {
		t.Fatalf("refused: %v", err)
	}
}

func TestSafeECDHDecryptRejectsPlaintextAndMalformedPayloadsWithoutPanic(t *testing.T) {
	c, err := cipher.NewEcdhCipher()
	if err != nil {
		t.Fatal(err)
	}
	// 1. Plaintext JSON / HTML error payloads (including 144-byte length) must not reach ec115.Decrypt.
	jsonBody := append([]byte(`{"state":false,"errno":99,"error":"rate limited"}`), bytes.Repeat([]byte(" "), 95)...)
	if len(jsonBody) != 144 {
		t.Fatalf("expected 144-byte fixture, got %d", len(jsonBody))
	}
	if _, err := safeECDHDecrypt(c, 200, jsonBody); err == nil || !strings.Contains(err.Error(), "non-encrypted") {
		t.Fatalf("expected non-encrypted error, got %v", err)
	}
	if _, err := safeECDHDecrypt(c, 403, bytes.Repeat([]byte{0xab}, 144)); err == nil || !strings.Contains(err.Error(), "HTTP 403") {
		t.Fatalf("expected HTTP 403 error, got %v", err)
	}
	// 2. Arbitrary 144-byte binary garbage whose decrypted header exceeds buffer capacity must recover cleanly.
	for seed := byte(1); seed < 32; seed++ {
		garbage := bytes.Repeat([]byte{seed, seed ^ 0x5a, seed + 17, 0xff - seed}, 36)
		if _, err := safeECDHDecrypt(c, 200, garbage); err == nil {
			t.Fatalf("expected error on garbage seed %d", seed)
		}
	}
	// 3. Genuine encrypted payload still round-trips cleanly.
	enc, err := c.Encrypt([]byte(`{"status":2}`))
	if err != nil {
		t.Fatal(err)
	}
	// Note: Encrypt uses client request key while Decrypt uses server response key, so we only verify no panic.
	_, _ = safeECDHDecrypt(c, 200, enc)
}

type offlineTransport func(*http.Request) (*http.Response, error)

func (f offlineTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestOfflineDuplicateLifecycle(t *testing.T) {
	const duplicate = `{"errno":10008,"info_hash":"abc"}`
	const ok = `{"state":true}`
	const denied = `{"state":false,"errno":123,"error_msg":"denied"}`
	for _, tc := range []struct {
		name, dir string
		status    int
		extra     []string
		want      string
	}{
		{"reuse same directory", "target", 2, nil, "abc"},
		{"keep active", "old", 1, nil, "abc"},
		{"unknown status", "target", 5, nil, ""},
		{"missing destination", "", 2, nil, ""},
		{"reject failed list", "target", 9, nil, ""},
		{"never delete unknown", "target", 8, nil, ""},
		{"cleanup denied", "old", 2, []string{denied}, ""},
		{"retry denied", "old", 2, []string{ok, denied}, ""},
		{"retry malformed", "old", 2, []string{ok, "invalid"}, ""},
		{"retry still duplicate", "old", 2, []string{ok, duplicate}, ""},
		{"retry missing hash", "old", 2, []string{ok, ok}, ""},
		{"resubmit stale", "old", 2, []string{ok, `{"state":true,"info_hash":"new"}`}, "new"},
		{"retry failed", "target", -1, []string{ok, `{"state":true,"info_hash":"new"}`}, "new"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := driver115.New()
			c.UserID = 123
			list := fmt.Sprintf(`{"state":true,"tasks":[{"info_hash":"abc","status":%d,"wp_path_id":%q}]}`, tc.status, tc.dir)
			if tc.status == 9 {
				list = denied
			}
			if tc.status == 8 {
				list = `{"state":true,"tasks":[]}`
			}
			responses := append([]string{`{"state":true,"sign":"fixture","time":1}`, duplicate, list}, tc.extra...)
			calls := 0
			c.Client.SetTransport(offlineTransport(func(r *http.Request) (*http.Response, error) {
				if calls >= len(responses) {
					t.Fatalf("unexpected request %s", r.URL.Query().Get("ac"))
				}
				if calls == 3 {
					if err := r.ParseForm(); err != nil || r.Form.Get("flag") != "0" || r.Form.Get("hash") != "abc" {
						t.Fatalf("must preserve files: %v", err)
					}
				}
				if calls == 4 && r.FormValue("wp_path_id") != "target" {
					t.Fatal("retry changed destination")
				}
				s := responses[calls]
				calls++
				return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(strings.NewReader(s)), Request: r}, nil
			}))
			d := &Pan115{client: c}
			hashes, err := d.addOfflineTasks(context.Background(), []string{"fixture"}, "target")
			if calls != len(responses) || (tc.want == "" && (err == nil || len(hashes) != 0)) || (tc.want != "" && (err != nil || len(hashes) != 1 || hashes[0] != tc.want)) {
				t.Fatalf("calls=%d hashes=%v err=%v", calls, hashes, err)
			}
		})
	}
}
