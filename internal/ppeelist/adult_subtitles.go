package ppeelist

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/PuerkitoBio/goquery"
	"golang.org/x/text/encoding/simplifiedchinese"
	"golang.org/x/text/encoding/unicode"
)

type AdultSubtitleHit struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Provider  string `json:"provider"`
	Format    string `json:"format"`
	Lang      string `json:"lang"`
	URL       string `json:"url"`
	Downloads string `json:"downloads,omitempty"`
	Score     int    `json:"score,omitempty"`
}

type SubtitleCue struct {
	Start float64 `json:"start"`
	Text  string  `json:"text"`
}

type AdultSubtitlePreview struct {
	Language     string        `json:"language"`
	Format       string        `json:"format"`
	Cues         int           `json:"cues"`
	End          float64       `json:"end"`
	Runtime      int           `json:"runtime,omitempty"`
	MismatchWarn string        `json:"mismatch_warn,omitempty"`
	Lines        []SubtitleCue `json:"lines"`
}

var (
	reSubCueTiming = regexp.MustCompile(`^\s*((?:\d{1,2}:)?\d{1,2}:\d{2}[,.]\d{1,3})\s*-->\s*((?:\d{1,2}:)?\d{1,2}:\d{2}[,.]\d{1,3})`)
	reASSTags      = regexp.MustCompile(`\{[^}]*\}`)
)

func subHitID(rawURL string) string {
	sum := sha256.Sum256([]byte(rawURL))
	return hex.EncodeToString(sum[:8])
}

func detectSubFormat(nameOrURL string) string {
	lower := strings.ToLower(nameOrURL)
	switch {
	case strings.Contains(lower, ".ass"):
		return "ass"
	case strings.Contains(lower, ".ssa"):
		return "ssa"
	case strings.Contains(lower, ".vtt"):
		return "vtt"
	default:
		return "srt"
	}
}

func isAllowedSubtitleHost(host string) bool {
	h := strings.ToLower(strings.TrimSpace(host))
	for _, suffix := range []string{"subtitlecat.com", "geilijiasu.com", "xunlei.com", "sandai.net"} {
		if h == suffix || strings.HasSuffix(h, "."+suffix) {
			return true
		}
	}
	return false
}

func isForbiddenIP(ip net.IP) bool {
	if ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsUnspecified() {
		return true
	}
	if v4 := ip.To4(); v4 != nil {
		// Block RFC1918 only (do not block 198.18.0.0/15 proxy fake-IP ranges).
		if v4[0] == 10 || (v4[0] == 172 && v4[1] >= 16 && v4[1] <= 31) || (v4[0] == 192 && v4[1] == 168) {
			return true
		}
		return false
	}
	return false
}

func isPrivateOrLoopbackHost(ctx context.Context, host string) bool {
	if ip := net.ParseIP(host); ip != nil {
		return isForbiddenIP(ip)
	}
	ips, err := net.DefaultResolver.LookupIP(ctx, "ip", host)
	if err != nil || len(ips) == 0 {
		return false
	}
	for _, ip := range ips {
		if isForbiddenIP(ip) {
			return true
		}
	}
	return false
}

// SearchAdultSubtitles concurrently queries Xunlei Cloud Subtitles and SubtitleCat.
func (s *AdultStore) SearchAdultSubtitles(ctx context.Context, rawCode string) ([]AdultSubtitleHit, error) {
	code, _ := ParseAdultCode(rawCode)
	if code == "" {
		code = strings.ToUpper(strings.TrimSpace(rawCode))
	}
	if code == "" {
		return []AdultSubtitleHit{}, nil
	}

	var (
		wg     sync.WaitGroup
		mu     sync.Mutex
		merged []AdultSubtitleHit
	)
	wg.Add(2)
	go func() {
		defer wg.Done()
		cctx, cancel := context.WithTimeout(ctx, 7*time.Second)
		defer cancel()
		if hits, err := s.searchXunleiSubtitles(cctx, code); err == nil && len(hits) > 0 {
			mu.Lock()
			merged = append(merged, hits...)
			mu.Unlock()
		}
	}()
	go func() {
		defer wg.Done()
		cctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		if hits, err := s.searchSubtitleCat(cctx, code); err == nil && len(hits) > 0 {
			mu.Lock()
			merged = append(merged, hits...)
			mu.Unlock()
		}
	}()
	wg.Wait()

	// Deduplicate by URL and sort by score descending.
	seen := map[string]bool{}
	out := make([]AdultSubtitleHit, 0, len(merged))
	for _, h := range merged {
		if h.URL == "" || seen[h.URL] {
			continue
		}
		seen[h.URL] = true
		out = append(out, h)
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Score != out[j].Score {
			return out[i].Score > out[j].Score
		}
		return out[i].Provider < out[j].Provider
	})
	if len(out) > 12 {
		out = out[:12]
	}
	return out, nil
}

func (s *AdultStore) searchXunleiSubtitles(ctx context.Context, code string) ([]AdultSubtitleHit, error) {
	u := "https://api-shoulei-ssl.xunlei.com/oracle/subtitle?name=" + url.QueryEscape(code)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", javdbWebUserAgent)
	resp, err := s.httpClient().Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("xunlei HTTP %d", resp.StatusCode)
	}
	var payload struct {
		Code int `json:"code"`
		Data []struct {
			Name      string   `json:"name"`
			Title     string   `json:"title"`
			URL       string   `json:"url"`
			Ext       string   `json:"ext"`
			Languages []string `json:"languages"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&payload); err != nil {
		return nil, err
	}
	if payload.Code != 0 || len(payload.Data) == 0 {
		return nil, nil
	}
	canonTarget := canonicalAdultCodeKey(code)
	out := make([]AdultSubtitleHit, 0, len(payload.Data))
	for _, d := range payload.Data {
		if strings.TrimSpace(d.URL) == "" {
			continue
		}
		title := strings.TrimSpace(d.Name)
		if title == "" {
			title = strings.TrimSpace(d.Title)
		}
		if title == "" {
			title = code
		}
		// Reject hits that explicitly carry a different release code.
		if parsed, _ := ParseAdultCode(title); parsed != "" && canonicalAdultCodeKey(parsed) != canonTarget {
			continue
		}
		langStr := strings.ToLower(strings.Join(d.Languages, " ") + " " + title)
		lang := "中文字幕"
		score := 70
		switch {
		case strings.Contains(langStr, "简") || strings.Contains(langStr, "chs") || strings.Contains(langStr, "zh-cn") || strings.Contains(langStr, "chi"):
			lang = "简体中文"
			score += 25
		case strings.Contains(langStr, "繁") || strings.Contains(langStr, "cht") || strings.Contains(langStr, "zh-tw"):
			lang = "繁体中文"
			score += 20
		case strings.Contains(langStr, "jpn") || strings.Contains(langStr, "日"):
			// Skip pure Japanese subtitles unless Chinese is also present
			if !strings.Contains(langStr, "中") && !strings.Contains(langStr, "zh") {
				continue
			}
		}
		fmtStr := strings.ToLower(strings.TrimSpace(d.Ext))
		if fmtStr == "" {
			fmtStr = detectSubFormat(d.URL)
		}
		if fmtStr == "srt" || fmtStr == "ass" {
			score += 10
		}
		out = append(out, AdultSubtitleHit{
			ID:       subHitID(d.URL),
			Title:    title,
			Provider: "迅雷",
			Format:   fmtStr,
			Lang:     lang,
			URL:      d.URL,
			Score:    score,
		})
	}
	return out, nil
}

func (s *AdultStore) searchSubtitleCat(ctx context.Context, code string) ([]AdultSubtitleHit, error) {
	searchURL := "https://subtitlecat.com/index.php?search=" + url.QueryEscape(code)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, searchURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", javdbWebUserAgent)
	resp, err := s.httpClient().Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, fmt.Errorf("subtitlecat HTTP %d", resp.StatusCode)
	}
	doc, err := goquery.NewDocumentFromReader(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	canonTarget := canonicalAdultCodeKey(code)
	var pages []struct {
		title string
		href  string
		dl    string
	}
	doc.Find("table.sub-table tbody tr").Each(func(_ int, tr *goquery.Selection) {
		a := tr.Find("td a").First()
		href, ok := a.Attr("href")
		title := strings.TrimSpace(a.Text())
		if !ok || title == "" {
			return
		}
		if !strings.Contains(canonicalAdultCodeKey(title), canonTarget) && !strings.Contains(canonicalAdultCodeKey(href), canonTarget) {
			return
		}
		dl := strings.TrimSpace(tr.Find("td").Eq(2).Text())
		pages = append(pages, struct {
			title string
			href  string
			dl    string
		}{title: title, href: href, dl: dl})
	})
	if len(pages) > 5 {
		pages = pages[:5]
	}

	hits := make([]AdultSubtitleHit, 0, len(pages)*2)
	seen := map[string]bool{}
	for _, p := range pages {
		detailURL := p.href
		if !strings.HasPrefix(detailURL, "http") {
			detailURL = "https://subtitlecat.com/" + strings.TrimPrefix(detailURL, "/")
		}
		dreq, err := http.NewRequestWithContext(ctx, http.MethodGet, detailURL, nil)
		if err != nil {
			continue
		}
		dreq.Header.Set("User-Agent", javdbWebUserAgent)
		dresp, err := s.httpClient().Do(dreq)
		if err != nil {
			continue
		}
		ddoc, derr := goquery.NewDocumentFromReader(io.LimitReader(dresp.Body, 1<<20))
		dresp.Body.Close()
		if derr != nil {
			continue
		}
		ddoc.Find("a.green-link").Each(func(_ int, a *goquery.Selection) {
			href, ok := a.Attr("href")
			if !ok || !strings.HasSuffix(strings.ToLower(href), ".srt") {
				return
			}
			lowerHref := strings.ToLower(href)
			lang := ""
			score := 65
			switch {
			case strings.Contains(lowerHref, "-zh-cn.") || strings.Contains(lowerHref, "-zh."):
				lang = "简体中文"
				score += 25
			case strings.Contains(lowerHref, "-zh-tw."):
				lang = "繁体中文"
				score += 18
			default:
				return
			}
			absURL := href
			if !strings.HasPrefix(absURL, "http") {
				absURL = "https://subtitlecat.com/" + strings.TrimPrefix(absURL, "/")
			}
			if seen[absURL] {
				return
			}
			seen[absURL] = true
			hits = append(hits, AdultSubtitleHit{
				ID:        subHitID(absURL),
				Title:     p.title,
				Provider:  "SubtitleCat",
				Format:    "srt",
				Lang:      lang,
				URL:       absURL,
				Downloads: p.dl,
				Score:     score,
			})
		})
	}
	return hits, nil
}

// DownloadAdultSubtitle downloads a subtitle from allowed hosts and normalizes it to UTF-8 bytes.
func (s *AdultStore) DownloadAdultSubtitle(ctx context.Context, rawURL string) ([]byte, error) {
	u, err := url.Parse(rawURL)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || !isAllowedSubtitleHost(u.Hostname()) {
		return nil, fmt.Errorf("unsupported subtitle url")
	}
	if isPrivateOrLoopbackHost(ctx, u.Hostname()) {
		return nil, fmt.Errorf("blocked subtitle host")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", javdbWebUserAgent)
	resp, err := s.httpClient().Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, fmt.Errorf("subtitle download HTTP %d", resp.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	return []byte(NormalizeSubtitleUTF8(raw)), nil
}

// NormalizeSubtitleUTF8 converts UTF-8 BOM, UTF-16LE/BE, or GB18030 subtitles into clean UTF-8 text.
func NormalizeSubtitleUTF8(raw []byte) string {
	if len(raw) >= 3 && raw[0] == 0xEF && raw[1] == 0xBB && raw[2] == 0xBF {
		raw = raw[3:]
	} else if len(raw) >= 2 && ((raw[0] == 0xFF && raw[1] == 0xFE) || (raw[0] == 0xFE && raw[1] == 0xFF)) {
		dec := unicode.UTF16(unicode.LittleEndian, unicode.UseBOM).NewDecoder()
		if out, err := dec.Bytes(raw); err == nil {
			return string(out)
		}
	}
	if utf8.Valid(raw) {
		return string(raw)
	}
	if out, err := simplifiedchinese.GB18030.NewDecoder().Bytes(raw); err == nil {
		return string(out)
	}
	return string(raw)
}

func parseSubTimestamp(val string) float64 {
	parts := strings.Split(strings.ReplaceAll(strings.TrimSpace(val), ",", "."), ":")
	sec := 0.0
	for _, p := range parts {
		v, err := strconv.ParseFloat(p, 64)
		if err != nil {
			return 0
		}
		sec = sec*60 + v
	}
	return sec
}

// ParseSubtitleCues extracts timed cues from SRT/VTT or ASS/SSA subtitle text.
func ParseSubtitleCues(text, format string) []SubtitleCue {
	cues := []SubtitleCue{}
	add := func(start float64, body string) {
		body = strings.Join(strings.Fields(strings.TrimSpace(body)), " ")
		if body != "" {
			cues = append(cues, SubtitleCue{Start: start, Text: body})
		}
	}
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	if format == "ass" || format == "ssa" {
		repl := strings.NewReplacer(`\N`, " ", `\n`, " ", `\h`, " ")
		for _, line := range lines {
			trimmed := strings.TrimSpace(line)
			if len(trimmed) < 9 || !strings.EqualFold(trimmed[:9], "dialogue:") {
				continue
			}
			fields := strings.SplitN(trimmed[9:], ",", 10)
			if len(fields) < 10 {
				continue
			}
			add(parseSubTimestamp(fields[1]), repl.Replace(reASSTags.ReplaceAllString(fields[9], "")))
		}
		return cues
	}
	for i := 0; i < len(lines); i++ {
		m := reSubCueTiming.FindStringSubmatch(lines[i])
		if m == nil {
			continue
		}
		var body []string
		for i+1 < len(lines) && strings.TrimSpace(lines[i+1]) != "" {
			i++
			body = append(body, strings.TrimSpace(lines[i]))
		}
		add(parseSubTimestamp(m[1]), strings.Join(body, " "))
	}
	return cues
}

// PreviewAdultSubtitle downloads a candidate subtitle and returns cue stats + sample lines.
func (s *AdultStore) PreviewAdultSubtitle(ctx context.Context, rawURL string, runtimeMins int) (AdultSubtitlePreview, error) {
	data, err := s.DownloadAdultSubtitle(ctx, rawURL)
	if err != nil {
		return AdultSubtitlePreview{}, err
	}
	fmtStr := detectSubFormat(rawURL)
	cues := ParseSubtitleCues(string(data), fmtStr)
	var endSec float64
	if len(cues) > 0 {
		endSec = cues[len(cues)-1].Start
	}
	// Pick up to 10 opening lines + 4 midpoint lines for quick verification.
	lines := make([]SubtitleCue, 0, 14)
	for i := 0; i < len(cues) && i < 10; i++ {
		lines = append(lines, cues[i])
	}
	if len(cues) > 16 {
		mid := len(cues) / 2
		for i := mid; i < len(cues) && i < mid+4; i++ {
			lines = append(lines, cues[i])
		}
	}
	warn := ""
	if runtimeMins > 0 && endSec > 0 {
		durSec := float64(runtimeMins * 60)
		diff := endSec - durSec
		if diff < 0 {
			diff = -diff
		}
		if diff > durSec*0.30 {
			warn = "字幕总长与片长偏差较大，请核对台词时间轴"
		}
	}
	return AdultSubtitlePreview{
		Format:       fmtStr,
		Cues:         len(cues),
		End:          endSec,
		Runtime:      runtimeMins,
		MismatchWarn: warn,
		Lines:        lines,
	}, nil
}

// MarkItemHasSubtitle ensures "中字" is recorded in FileTags after saving a Chinese subtitle.
func (s *AdultStore) MarkItemHasSubtitle(key string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	it, ok := s.items[key]
	if !ok {
		return
	}
	for _, t := range it.FileTags {
		if t == "中字" {
			return
		}
	}
	it.FileTags = append(it.FileTags, "中字")
	s.scheduleSaveLocked()
}
