package ppeelist

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
)

func TestNotifyStoreSecretsAndSSRF(t *testing.T) {
	store := NewNotifyStore(filepath.Join(t.TempDir(), "notify.json"))

	// Reject loopback / private URLs.
	bad := "http://127.0.0.1:8080/hook"
	if _, err := store.Update(NotifyPatch{WebhookURL: &bad}); err == nil {
		t.Fatal("expected loopback webhook URL to be rejected")
	}
	badLocal := "http://localhost:9000/bark"
	if _, err := store.Update(NotifyPatch{BarkURL: &badLocal}); err == nil {
		t.Fatal("expected localhost bark URL to be rejected")
	}

	// Accept public URL and never expose raw secret in Status().
	bark := "https://api.day.app/secretKey12345"
	tok := "123456:ABCDEF_secret"
	chat := "998877"
	en := true
	autoSub := true
	st, err := store.Update(NotifyPatch{
		Enabled:          &en,
		AutoSubtitle:     &autoSub,
		BarkURL:          &bark,
		TelegramBotToken: &tok,
		TelegramChatID:   &chat,
	})
	if err != nil {
		t.Fatalf("update failed: %v", err)
	}
	if !st.Enabled || !st.AutoSubtitle || !st.BarkSet || !st.TelegramSet {
		t.Fatalf("unexpected status flags: %+v", st)
	}
	if st.BarkHint == bark || st.TelegramTokenHint == tok {
		t.Fatalf("raw secret leaked in status: %+v", st)
	}
}

func TestNotifyStoreSendChannels(t *testing.T) {
	var payloads []map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var m map[string]any
		_ = json.Unmarshal(raw, &m)
		payloads = append(payloads, m)
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	store := NewNotifyStore(filepath.Join(t.TempDir(), "notify.json"))
	store.http = srv.Client()
	store.mu.Lock()
	store.cfg.Enabled = true
	store.cfg.BarkURL = srv.URL + "/barkKey"
	store.cfg.WebhookURL = srv.URL + "/hook"
	store.mu.Unlock()

	if err := store.Send(context.Background(), "organize", "新片入库整理完成", "沙丘 (2021)"); err != nil {
		t.Fatalf("send failed: %v", err)
	}
	if len(payloads) != 2 {
		t.Fatalf("expected 2 payloads (bark + webhook), got %d", len(payloads))
	}
	if payloads[0]["group"] != "115List" || payloads[1]["event"] != "organize" {
		t.Fatalf("unexpected payloads: %+v", payloads)
	}

	feishu := buildWebhookPayload("https://open.feishu.cn/open-apis/bot/v2/hook/abc", "test", "标题", "正文")
	var fm map[string]any
	if err := json.Unmarshal(feishu, &fm); err != nil || fm["msg_type"] != "text" {
		t.Fatalf("expected feishu payload, got %s", string(feishu))
	}
}
