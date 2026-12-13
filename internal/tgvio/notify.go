package tgvio

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// NotifyConfig stores notification channels (write-only secrets) and automation toggles.
type NotifyConfig struct {
	Enabled          bool   `json:"enabled"`
	AutoSubtitle     bool   `json:"auto_subtitle"`
	BarkURL          string `json:"bark_url,omitempty"`
	TelegramBotToken string `json:"telegram_bot_token,omitempty"`
	TelegramChatID   string `json:"telegram_chat_id,omitempty"`
	WebhookURL       string `json:"webhook_url,omitempty"`
	OnOrganize       bool   `json:"on_organize"`
	OnWishlist       bool   `json:"on_wishlist"`
	OnCookieAlert    bool   `json:"on_cookie_alert"`
}

// NotifyStatus is the safe read-only view returned to admin UI (never exposes raw secrets).
type NotifyStatus struct {
	Enabled           bool   `json:"enabled"`
	AutoSubtitle      bool   `json:"auto_subtitle"`
	BarkSet           bool   `json:"bark_set"`
	BarkHint          string `json:"bark_hint,omitempty"`
	TelegramSet       bool   `json:"telegram_set"`
	TelegramTokenHint string `json:"telegram_token_hint,omitempty"`
	TelegramChatID    string `json:"telegram_chat_id,omitempty"`
	WebhookSet        bool   `json:"webhook_set"`
	WebhookHint       string `json:"webhook_hint,omitempty"`
	OnOrganize        bool   `json:"on_organize"`
	OnWishlist        bool   `json:"on_wishlist"`
	OnCookieAlert     bool   `json:"on_cookie_alert"`
}

// NotifyPatch updates configuration fields; nil string pointers preserve existing secrets.
type NotifyPatch struct {
	Enabled          *bool   `json:"enabled"`
	AutoSubtitle     *bool   `json:"auto_subtitle"`
	BarkURL          *string `json:"bark_url"`
	TelegramBotToken *string `json:"telegram_bot_token"`
	TelegramChatID   *string `json:"telegram_chat_id"`
	WebhookURL       *string `json:"webhook_url"`
	OnOrganize       *bool   `json:"on_organize"`
	OnWishlist       *bool   `json:"on_wishlist"`
	OnCookieAlert    *bool   `json:"on_cookie_alert"`
}

type NotifyStore struct {
	path string
	mu   sync.Mutex
	cfg  NotifyConfig
	http *http.Client
}

var (
	notifyOnce sync.Once
	notifyInst *NotifyStore
)

// Notifier returns the process-wide notification & auto-subtitle config store.
func Notifier(dataDir string) *NotifyStore {
	notifyOnce.Do(func() {
		notifyInst = NewNotifyStore(filepath.Join(dataDir, "tgvio", "notify.json"))
	})
	return notifyInst
}

// NewNotifyStore creates an isolated store instance (used in tests and singleton init).
func NewNotifyStore(path string) *NotifyStore {
	s := &NotifyStore{
		path: path,
		cfg: NotifyConfig{
			OnOrganize:    true,
			OnWishlist:    true,
			OnCookieAlert: true,
		},
		http: newSafeNotifyClient(),
	}
	if raw, err := os.ReadFile(path); err == nil {
		_ = json.Unmarshal(raw, &s.cfg)
	}
	return s
}

func newSafeNotifyClient() *http.Client {
	dialer := &net.Dialer{Timeout: 6 * time.Second}
	tr := &http.Transport{
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, err
			}
			ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
			if err != nil || len(ips) == 0 {
				return nil, fmt.Errorf("无法解析通知地址主机: %s", host)
			}
			for _, ip := range ips {
				if isBlockedNotifyIP(ip.IP) {
					return nil, fmt.Errorf("出于安全限制，不允许推送至内网或本机地址: %s", ip.IP.String())
				}
			}
			return dialer.DialContext(ctx, network, net.JoinHostPort(ips[0].IP.String(), port))
		},
	}
	return &http.Client{Timeout: 10 * time.Second, Transport: tr}
}

func isBlockedNotifyIP(ip net.IP) bool {
	if ip == nil {
		return true
	}
	return ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsUnspecified()
}

func validatePublicNotifyURL(raw string) (string, error) {
	u := strings.TrimSpace(raw)
	if u == "" {
		return "", nil
	}
	parsed, err := url.Parse(u)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return "", errors.New("推送地址必须为有效的 http 或 https 链接")
	}
	host := strings.ToLower(parsed.Hostname())
	if host == "localhost" || strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".internal") {
		return "", errors.New("出于安全限制，不允许使用本机或内网域名")
	}
	if ip := net.ParseIP(host); ip != nil && isBlockedNotifyIP(ip) {
		return "", errors.New("出于安全限制，不允许使用内网或本机 IP")
	}
	return u, nil
}

func maskNotifyHint(v string) string {
	v = strings.TrimSpace(v)
	if v == "" {
		return ""
	}
	if parsed, err := url.Parse(v); err == nil && parsed.Host != "" {
		return parsed.Scheme + "://" + parsed.Host + "/..."
	}
	r := []rune(v)
	if len(r) <= 4 {
		return "****"
	}
	return "****" + string(r[len(r)-4:])
}

func (s *NotifyStore) Config() NotifyConfig {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.cfg
}

func (s *NotifyStore) Status() NotifyStatus {
	s.mu.Lock()
	defer s.mu.Unlock()
	return NotifyStatus{
		Enabled:           s.cfg.Enabled,
		AutoSubtitle:      s.cfg.AutoSubtitle,
		BarkSet:           s.cfg.BarkURL != "",
		BarkHint:          maskNotifyHint(s.cfg.BarkURL),
		TelegramSet:       s.cfg.TelegramBotToken != "" && s.cfg.TelegramChatID != "",
		TelegramTokenHint: maskNotifyHint(s.cfg.TelegramBotToken),
		TelegramChatID:    s.cfg.TelegramChatID,
		WebhookSet:        s.cfg.WebhookURL != "",
		WebhookHint:       maskNotifyHint(s.cfg.WebhookURL),
		OnOrganize:        s.cfg.OnOrganize,
		OnWishlist:        s.cfg.OnWishlist,
		OnCookieAlert:     s.cfg.OnCookieAlert,
	}
}

func (s *NotifyStore) Update(patch NotifyPatch) (NotifyStatus, error) {
	s.mu.Lock()
	next := s.cfg
	if patch.Enabled != nil {
		next.Enabled = *patch.Enabled
	}
	if patch.AutoSubtitle != nil {
		next.AutoSubtitle = *patch.AutoSubtitle
	}
	if patch.BarkURL != nil {
		clean, err := validatePublicNotifyURL(*patch.BarkURL)
		if err != nil {
			s.mu.Unlock()
			return NotifyStatus{}, err
		}
		next.BarkURL = clean
	}
	if patch.TelegramBotToken != nil {
		next.TelegramBotToken = strings.TrimSpace(*patch.TelegramBotToken)
	}
	if patch.TelegramChatID != nil {
		next.TelegramChatID = strings.TrimSpace(*patch.TelegramChatID)
	}
	if patch.WebhookURL != nil {
		clean, err := validatePublicNotifyURL(*patch.WebhookURL)
		if err != nil {
			s.mu.Unlock()
			return NotifyStatus{}, err
		}
		next.WebhookURL = clean
	}
	if patch.OnOrganize != nil {
		next.OnOrganize = *patch.OnOrganize
	}
	if patch.OnWishlist != nil {
		next.OnWishlist = *patch.OnWishlist
	}
	if patch.OnCookieAlert != nil {
		next.OnCookieAlert = *patch.OnCookieAlert
	}
	s.cfg = next
	err := s.saveLocked()
	s.mu.Unlock()
	if err != nil {
		return NotifyStatus{}, err
	}
	return s.Status(), nil
}

func (s *NotifyStore) saveLocked() error {
	if err := os.MkdirAll(filepath.Dir(s.path), 0o700); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(s.cfg, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.path)
}

// Send dispatches a notification to all configured channels.
func (s *NotifyStore) Send(ctx context.Context, kind, title, body string) error {
	cfg := s.Config()
	if kind != "test" && !cfg.Enabled {
		return nil
	}
	var errsList []string
	sent := 0

	if cfg.BarkURL != "" {
		sent++
		payload, _ := json.Marshal(map[string]string{
			"title": title,
			"body":  body,
			"group": "115List",
		})
		if err := s.postJSON(ctx, strings.TrimRight(cfg.BarkURL, "/"), payload); err != nil {
			errsList = append(errsList, "Bark: "+err.Error())
		}
	}

	if cfg.TelegramBotToken != "" && cfg.TelegramChatID != "" {
		sent++
		apiURL := fmt.Sprintf("https://api.telegram.org/bot%s/sendMessage", url.PathEscape(cfg.TelegramBotToken))
		payload, _ := json.Marshal(map[string]any{
			"chat_id":                  cfg.TelegramChatID,
			"text":                     "【115List】" + title + "\n" + body,
			"disable_web_page_preview": true,
		})
		if err := s.postJSON(ctx, apiURL, payload); err != nil {
			errsList = append(errsList, "Telegram: "+err.Error())
		}
	}

	if cfg.WebhookURL != "" {
		sent++
		payload := buildWebhookPayload(cfg.WebhookURL, kind, title, body)
		if err := s.postJSON(ctx, cfg.WebhookURL, payload); err != nil {
			errsList = append(errsList, "Webhook: "+err.Error())
		}
	}

	if sent == 0 {
		if kind == "test" {
			return errors.New("请先填写至少一个推送通道（Bark / Telegram / Webhook）")
		}
		return nil
	}
	if len(errsList) > 0 {
		return errors.New(strings.Join(errsList, "；"))
	}
	return nil
}

func buildWebhookPayload(rawURL, kind, title, body string) []byte {
	low := strings.ToLower(rawURL)
	text := "【115List】" + title + "\n" + body
	switch {
	case strings.Contains(low, "open.feishu.cn") || strings.Contains(low, "larksuite.com"):
		b, _ := json.Marshal(map[string]any{
			"msg_type": "text",
			"content":  map[string]string{"text": text},
		})
		return b
	case strings.Contains(low, "oapi.dingtalk.com"):
		b, _ := json.Marshal(map[string]any{
			"msgtype": "text",
			"text":    map[string]string{"content": text},
		})
		return b
	default:
		b, _ := json.Marshal(map[string]any{
			"source":    "115List",
			"event":     kind,
			"title":     title,
			"body":      body,
			"timestamp": time.Now().Unix(),
		})
		return b
	}
}

func (s *NotifyStore) postJSON(ctx context.Context, target string, body []byte) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, target, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json; charset=utf-8")
	resp, err := s.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		snippet, _ := io.ReadAll(io.LimitReader(resp.Body, 256))
		return fmt.Errorf("HTTP %d %s", resp.StatusCode, strings.TrimSpace(string(snippet)))
	}
	return nil
}
