package _115

import (
	"bytes"
	"errors"
	"strings"
	"testing"
	"time"
)

func TestLinkExpiration(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	cases := []struct {
		name string
		url  string
		want time.Duration
	}{
		{"stamped ten minutes ahead keeps a margin", "https://cdn.example/f?s=1&t=1800000600", 8 * time.Minute},
		{"long-lived link is capped", "https://cdn.example/f?t=1800003600", 15 * time.Minute},
		{"link about to expire is not cached", "https://cdn.example/f?t=1800000060", 0},
		{"link without a stamp is not cached", "https://cdn.example/f?s=1", 0},
		{"malformed stamp is not cached", "https://cdn.example/f?t=soon", 0},
	}
	for _, c := range cases {
		got := linkExpiration(c.url, now)
		if c.want == 0 {
			if got != nil {
				t.Errorf("%s: got %v, want no caching", c.name, *got)
			}
			continue
		}
		if got == nil || *got != c.want {
			t.Errorf("%s: got %v, want %v", c.name, got, c.want)
		}
	}
}

type initDecoder func([]byte) ([]byte, error)

func (decode initDecoder) Decrypt(body []byte) ([]byte, error) { return decode(body) }

func TestUploadInitForwardsCompleteResponse(t *testing.T) {
	for _, size := range []int{144, 156, 540} {
		// The SDK owns the wire format. Verify the adapter doesn't reject,
		// trim or pad an opaque response, including a non-text first byte.
		for _, lead := range []byte{0x81, '{', '<', ' '} {
			body := bytes.Repeat([]byte{0x81}, size)
			body[0], body[len(body)-1] = lead, '\n'
			want := []byte(`{"status":2}`)
			calls := 0
			got, err := safeECDHDecrypt(initDecoder(func(input []byte) ([]byte, error) {
				calls++
				if !bytes.Equal(input, body) {
					t.Fatal("response altered before SDK")
				}
				return want, nil
			}), 200, body)
			if err != nil || calls != 1 || !bytes.Equal(got, want) {
				t.Errorf("size=%d lead=%x calls=%d error=%v", size, lead, calls, err)
			}
		}
	}
}

func TestUploadInitRejectsErrorPagesAndDecoderFailures(t *testing.T) {
	for _, tc := range []struct {
		status int
		body   string
	}{
		{200, ""}, {200, "short"}, {200, "  <html>private-marker</html>"}, {200, `{"msg":"private-marker"}`},
		{200, "\ufeff  [\"private-marker\"]"}, {302, strings.Repeat("x", 156)}, {403, strings.Repeat("x", 144)},
	} {
		called := false
		_, err := safeECDHDecrypt(initDecoder(func([]byte) ([]byte, error) {
			called = true
			return nil, nil
		}), tc.status, []byte(tc.body))
		if called || err == nil || strings.Contains(err.Error(), "private-marker") {
			t.Errorf("HTTP %d called=%t error=%v", tc.status, called, err)
		}
	}
	for _, decode := range []initDecoder{
		func([]byte) ([]byte, error) { panic("private-marker") },
		func([]byte) ([]byte, error) { return nil, errors.New("private-marker") },
		func([]byte) ([]byte, error) { return nil, nil },
		func([]byte) ([]byte, error) { return []byte("not JSON"), nil },
	} {
		got, err := safeECDHDecrypt(decode, 200, bytes.Repeat([]byte{0x81}, 156))
		if got != nil || err == nil || strings.Contains(err.Error(), "private-marker") {
			t.Errorf("unexpected result %q %v", got, err)
		}
	}
}
