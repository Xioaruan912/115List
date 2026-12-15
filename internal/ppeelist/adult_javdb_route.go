package ppeelist

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/md5"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	javdbBackupKeyInput = "30820"
	javdbBackupIVInput  = "astarte"
	javdbBackupKeyConst = "WzE5OSwxNjksMTYwLDE3NCwxOTksMTA2LDEyNCwxNzQsMTM4LDE3MywxNjIsMTQ5LDE5MCwxNzksMTU3LDIwNiwxMjgsMjA5LDEyNSwxNzIsMTI4LDE4MiwxNjIsMTYxXQ=="
	javdbBackupIVConst  = "WzE1MSwxNDMsMTI3LDEwMywxOTksMTQwLDIwMCwxNjksMTU3LDE2MiwxNjUsMTAxLDE5OCwxNjMsMTc0LDE1NywyMDMsMTI1LDE1NiwxNjksMTQxLDIyMCwxMTEsMTYyXQ=="
)

var (
	javdbBackupKey, javdbBackupIV = deriveJavdbBackupKeyMaterial()
	javdbBootstrapHosts           = []string{
		"https://jdforrepam.com",
		"https://apidd.spthgb.com",
		"https://apidd.czssdgz.com",
		"https://javdb.com",
	}
	javdbRouteMu sync.Mutex
)

func deriveJavdbBackupKeyMaterial() ([]byte, []byte) {
	k, err := getJavdbDecryptString(javdbBackupKeyInput, javdbBackupKeyConst)
	if err != nil {
		panic(fmt.Sprintf("javdb route key: %v", err))
	}
	iv, err := getJavdbDecryptString(javdbBackupIVInput, javdbBackupIVConst)
	if err != nil {
		panic(fmt.Sprintf("javdb route iv: %v", err))
	}
	return []byte(k), []byte(iv)
}

func getJavdbDecryptString(input, encoded string) (string, error) {
	sum := md5.Sum([]byte(input))
	keyHex := hex.EncodeToString(sum[:])

	raw, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return "", err
	}
	var plain []int
	if err := json.Unmarshal(raw, &plain); err != nil {
		return "", err
	}
	chars := make([]byte, len(plain))
	for i, p := range plain {
		chars[i] = byte(p - int(keyHex[min(i, 31)]))
	}
	out, err := base64.StdEncoding.DecodeString(string(chars))
	if err != nil {
		return "", err
	}
	return string(out), nil
}

func pkcs7UnpadAES(data []byte) ([]byte, error) {
	if len(data) == 0 || len(data)%aes.BlockSize != 0 {
		return nil, fmt.Errorf("invalid padded length")
	}
	pad := int(data[len(data)-1])
	if pad == 0 || pad > aes.BlockSize || pad > len(data) {
		return nil, fmt.Errorf("invalid pkcs7 padding")
	}
	for _, b := range data[len(data)-pad:] {
		if int(b) != pad {
			return nil, fmt.Errorf("invalid pkcs7 padding bytes")
		}
	}
	return data[:len(data)-pad], nil
}

// DecryptJavdbBackupDomains decrypts the APK 1.9.28 `backup_domains_data` payload
// from `/api/v1/startup` and returns validated, deduplicated HTTPS API hosts.
func DecryptJavdbBackupDomains(encoded string) ([]string, error) {
	enc, err := base64.StdEncoding.DecodeString(strings.TrimSpace(encoded))
	if err != nil {
		return nil, err
	}
	if len(enc) == 0 || len(enc)%aes.BlockSize != 0 {
		return nil, fmt.Errorf("invalid cipher block length")
	}
	block, err := aes.NewCipher(javdbBackupKey)
	if err != nil {
		return nil, err
	}
	plain := make([]byte, len(enc))
	cipher.NewCBCDecrypter(block, javdbBackupIV).CryptBlocks(plain, enc)
	plain, err = pkcs7UnpadAES(plain)
	if err != nil {
		return nil, err
	}
	var payload struct {
		APIDomains []string `json:"apiDomains"`
	}
	if err := json.Unmarshal(plain, &payload); err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	var hosts []string
	for _, raw := range payload.APIDomains {
		if clean, ok := normalizeJavdbAPIHost(raw); ok && !seen[clean] {
			seen[clean] = true
			hosts = append(hosts, clean)
		}
	}
	return hosts, nil
}

func normalizeJavdbAPIHost(raw string) (string, bool) {
	c := strings.TrimRight(strings.TrimSpace(raw), "/")
	u, err := url.Parse(c)
	if err != nil || !u.IsAbs() || u.Host == "" || u.RawQuery != "" || u.Fragment != "" {
		return "", false
	}
	if !strings.EqualFold(u.Scheme, "https") {
		return "", false
	}
	h := strings.ToLower(u.Hostname())
	if h == "localhost" || strings.HasSuffix(h, ".local") || strings.HasSuffix(h, ".internal") {
		return "", false
	}
	if ip := net.ParseIP(h); ip != nil && isForbiddenIP(ip) {
		return "", false
	}
	return c, true
}

func (s *AdultStore) javdbPublicParams() url.Values {
	return url.Values{
		"app_channel":        {"official"},
		"app_version":        {javdbAppVersion},
		"app_version_number": {javdbAppVersionNumber},
		"platform":           {"android"},
		"system_version":     {"13"},
		"device_model":       {"Pixel 6"},
		"device_name":        {"Pixel"},
		"device_uuid":        {s.ensureJavDBDeviceUUID()},
	}
}

func (s *AdultStore) probeJavdbStartup(ctx context.Context, host string) (time.Duration, []string, error) {
	pctx, cancel := context.WithTimeout(ctx, 4500*time.Millisecond)
	defer cancel()
	q := s.javdbPublicParams()
	req, err := http.NewRequestWithContext(pctx, http.MethodGet, host+"/api/v1/startup?"+q.Encode(), nil)
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("accept-language", "zh-TW")
	req.Header.Set("jdsignature", javdbSignature(time.Now().Unix()))
	req.Header.Set("user-agent", javdbAppUserAgent)

	start := time.Now()
	resp, err := s.httpClient().Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return 0, nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return 0, nil, err
	}
	lat := time.Since(start)

	var env struct {
		Success javdbWireSuccess `json:"success"`
		Data    struct {
			BackupDomainsData string `json:"backup_domains_data"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &env); err != nil {
		return 0, nil, err
	}
	if !bool(env.Success) {
		return 0, nil, fmt.Errorf("startup failed")
	}
	var dyn []string
	if env.Data.BackupDomainsData != "" {
		dyn, _ = DecryptJavdbBackupDomains(env.Data.BackupDomainsData)
	}
	return lat, dyn, nil
}

// javdbAPIHost returns the cached fastest JavDB App API host, triggering a non-blocking
// refresh in the background when stale (> 2h).
func (s *AdultStore) javdbAPIHost(ctx context.Context) string {
	s.mu.Lock()
	mem := s.javdbHostMem
	at := s.javdbHostAt
	persisted := strings.TrimSpace(s.cfg.JavDBHost)
	s.mu.Unlock()

	if mem != "" && time.Since(at) < 2*time.Hour {
		return mem
	}
	if mem == "" && persisted != "" {
		if clean, ok := normalizeJavdbAPIHost(persisted); ok {
			s.mu.Lock()
			s.javdbHostMem = clean
			s.javdbHostAt = time.Now().Add(-110 * time.Minute)
			s.mu.Unlock()
			go func() {
				bgCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
				defer cancel()
				_, _, _ = s.SelectJavDBHost(bgCtx, false)
			}()
			return clean
		}
	}
	if time.Since(at) >= 2*time.Hour {
		go func() {
			bgCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			_, _, _ = s.SelectJavDBHost(bgCtx, false)
		}()
	}
	if mem != "" {
		return mem
	}
	return "https://jdforrepam.com"
}

// SelectJavDBHost probes bootstrap and decrypted dynamic API hosts concurrently and selects the fastest host.
func (s *AdultStore) SelectJavDBHost(ctx context.Context, force bool) (string, int64, error) {
	javdbRouteMu.Lock()
	defer javdbRouteMu.Unlock()

	if !force {
		s.mu.Lock()
		mem := s.javdbHostMem
		at := s.javdbHostAt
		s.mu.Unlock()
		if mem != "" && time.Since(at) < 2*time.Hour {
			return mem, 0, nil
		}
	}

	type probeRes struct {
		host string
		lat  time.Duration
		dyn  []string
		err  error
	}
	ch := make(chan probeRes, len(javdbBootstrapHosts))
	for _, h := range javdbBootstrapHosts {
		go func(host string) {
			lat, dyn, err := s.probeJavdbStartup(ctx, host)
			ch <- probeRes{host: host, lat: lat, dyn: dyn, err: err}
		}(h)
	}

	tested := map[string]time.Duration{}
	var dynPool []string
	for range javdbBootstrapHosts {
		r := <-ch
		if r.err == nil {
			tested[r.host] = r.lat
			if len(dynPool) == 0 && len(r.dyn) > 0 {
				dynPool = r.dyn
			}
		}
	}

	var extra []string
	for _, d := range dynPool {
		if _, seen := tested[d]; !seen {
			extra = append(extra, d)
			if len(extra) >= 6 {
				break
			}
		}
	}
	if len(extra) > 0 {
		ch2 := make(chan probeRes, len(extra))
		for _, h := range extra {
			go func(host string) {
				lat, _, err := s.probeJavdbStartup(ctx, host)
				ch2 <- probeRes{host: host, lat: lat, err: err}
			}(h)
		}
		for range extra {
			r := <-ch2
			if r.err == nil {
				tested[r.host] = r.lat
			}
		}
	}

	if len(tested) == 0 {
		return "", 0, fmt.Errorf("all javdb API hosts unreachable")
	}
	type cand struct {
		host string
		lat  time.Duration
	}
	list := make([]cand, 0, len(tested))
	for h, l := range tested {
		list = append(list, cand{host: h, lat: l})
	}
	sort.Slice(list, func(i, j int) bool { return list[i].lat < list[j].lat })
	winner := list[0]

	s.mu.Lock()
	s.javdbHostMem = winner.host
	s.javdbHostAt = time.Now()
	s.cfg.JavDBHost = winner.host
	cfg := s.cfg
	s.mu.Unlock()
	_ = s.SaveConfig(cfg)

	return winner.host, winner.lat.Milliseconds(), nil
}
