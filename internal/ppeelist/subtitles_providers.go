package ppeelist

import (
	"bytes"
	"context"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/mholt/archives"
)

const (
	// ExternalSubIDBase offsets synthetic IDs for non-Assrt subtitle providers
	// (Xunlei, 115 cloud subtitles, SubDL) so handlers route cleanly by ID range.
	ExternalSubIDBase = 1_000_000_000

	externalSubMaxEntries = 1024
	externalSubTTL        = 30 * time.Minute
	externalPackSizeLimit = 32 << 20
	xunleiSliceBytes      = 20 * 1024
	xunleiWholeLimit      = 60 * 1024
)

// ExternalSubtitleCandidate represents one subtitle item returned by a
// non-Assrt provider before registration in ExternalSubtitleRegistry.
type ExternalSubtitleCandidate struct {
	Provider string
	Name     string
	Video    string
	Lang     string
	Format   string
	URL      string
	Ref      string
	Score    float64
	Fetcher  func(ctx context.Context, rawURL string) ([]byte, error)
}

type externalSubEntry struct {
	at        time.Time
	candidate ExternalSubtitleCandidate
	direct    string
	pack      []byte
}

// ExternalSubtitleRegistry holds short-lived references for non-Assrt subtitle
// candidates behind synthetic IDs >= ExternalSubIDBase.
type ExternalSubtitleRegistry struct {
	mu      sync.Mutex
	nextID  int
	entries map[int]*externalSubEntry
	http    *http.Client
}

var (
	extSubOnce sync.Once
	extSubInst *ExternalSubtitleRegistry
)

// ExternalSubtitles returns the process-wide external subtitle registry.
func ExternalSubtitles() *ExternalSubtitleRegistry {
	extSubOnce.Do(func() {
		extSubInst = NewExternalSubtitleRegistry(&http.Client{
			Timeout: 15 * time.Second,
			CheckRedirect: func(req *http.Request, via []*http.Request) error {
				if len(via) >= 5 {
					return errors.New("too many redirects")
				}
				if !IsAllowedExternalSubtitleURL(req.URL) {
					return fmt.Errorf("disallowed subtitle redirect host: %s", req.URL.Hostname())
				}
				return nil
			},
		})
	})
	return extSubInst
}

// NewExternalSubtitleRegistry creates an isolated registry (used by tests).
func NewExternalSubtitleRegistry(client *http.Client) *ExternalSubtitleRegistry {
	if client == nil {
		client = &http.Client{Timeout: 15 * time.Second}
	}
	return &ExternalSubtitleRegistry{
		nextID:  ExternalSubIDBase,
		entries: map[int]*externalSubEntry{},
		http:    client,
	}
}

// IsAllowedExternalSubtitleURL validates scheme and host allowlist for outbound
// subtitle downloads (blocking private/loopback targets and unknown origins).
func IsAllowedExternalSubtitleURL(u *url.URL) bool {
	if u == nil {
		return false
	}
	if u.Scheme != "https" && u.Scheme != "http" {
		return false
	}
	host := strings.ToLower(strings.TrimSpace(u.Hostname()))
	if host == "" {
		return false
	}
	for _, suffix := range []string{
		"xunlei.com",
		"sandai.net",
		"geilijiasu.com",
		"115.com",
		"115cdn.net",
		"115cdn.com",
		"dl.subdl.com",
	} {
		if host == suffix || strings.HasSuffix(host, "."+suffix) {
			return true
		}
	}
	return false
}

// ComputeXunleiCID calculates Xunlei's 20-byte SHA1 CID hex from whole file
// (<= 60KB) or 3 x 20KB slices ([0..20KB), [size/3..+20KB), [size-20KB..size)).
func ComputeXunleiCID(size int64, readAt func(offset, length int64) ([]byte, error)) (string, error) {
	if size <= 0 || readAt == nil {
		return "", errors.New("invalid video size or reader")
	}
	h := sha1.New()
	if size <= xunleiWholeLimit {
		chunk, err := readAt(0, size)
		if err != nil {
			return "", err
		}
		if len(chunk) == 0 {
			return "", errors.New("empty slice")
		}
		_, _ = h.Write(chunk)
		return strings.ToUpper(hex.EncodeToString(h.Sum(nil))), nil
	}
	offsets := [3]int64{0, size / 3, size - xunleiSliceBytes}
	for _, off := range offsets {
		chunk, err := readAt(off, xunleiSliceBytes)
		if err != nil {
			return "", err
		}
		if int64(len(chunk)) < xunleiSliceBytes {
			return "", errors.New("incomplete range slice")
		}
		_, _ = h.Write(chunk[:xunleiSliceBytes])
	}
	return strings.ToUpper(hex.EncodeToString(h.Sum(nil))), nil
}

func isDirectSubtitleExt(nameOrURL string) bool {
	clean := strings.ToLower(strings.Split(strings.Split(nameOrURL, "?")[0], "#")[0])
	switch filepath.Ext(clean) {
	case ".srt", ".ass", ".ssa", ".vtt":
		return true
	}
	return false
}

func directFileNameForCandidate(c ExternalSubtitleCandidate) string {
	ext := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(c.Format), "."))
	if ext != "srt" && ext != "ass" && ext != "ssa" && ext != "vtt" {
		if isDirectSubtitleExt(c.Name) {
			ext = strings.TrimPrefix(strings.ToLower(filepath.Ext(c.Name)), ".")
		} else if isDirectSubtitleExt(c.URL) {
			clean := strings.Split(strings.Split(c.URL, "?")[0], "#")[0]
			ext = strings.TrimPrefix(strings.ToLower(filepath.Ext(clean)), ".")
		} else {
			return ""
		}
	}
	base := strings.TrimSpace(filepath.Base(strings.ReplaceAll(c.Name, "\\", "/")))
	if base == "" || base == "." || base == "/" {
		base = "subtitle"
	}
	if !strings.HasSuffix(strings.ToLower(base), "."+ext) {
		if existingExt := filepath.Ext(base); isDirectSubtitleExt(base) {
			base = strings.TrimSuffix(base, existingExt)
		}
		base += "." + ext
	}
	return base
}

func (r *ExternalSubtitleRegistry) pruneLocked(now time.Time) {
	for id, ent := range r.entries {
		if now.Sub(ent.at) > externalSubTTL {
			delete(r.entries, id)
		}
	}
	if len(r.entries) <= externalSubMaxEntries {
		return
	}
	ids := make([]int, 0, len(r.entries))
	for id := range r.entries {
		ids = append(ids, id)
	}
	sort.Ints(ids)
	drop := len(r.entries) - externalSubMaxEntries
	for i := 0; i < drop; i++ {
		delete(r.entries, ids[i])
	}
}

// Register stores one candidate and returns its UI-facing SubtitleResult.
func (r *ExternalSubtitleRegistry) Register(c ExternalSubtitleCandidate) SubtitleResult {
	now := time.Now()
	direct := ""
	cleanURL := strings.ToLower(strings.Split(strings.Split(c.URL, "?")[0], "#")[0])
	if !archiveName.MatchString(cleanURL) {
		direct = directFileNameForCandidate(c)
	}
	r.mu.Lock()
	r.nextID++
	id := r.nextID
	r.entries[id] = &externalSubEntry{at: now, candidate: c, direct: direct}
	r.pruneLocked(now)
	r.mu.Unlock()
	return SubtitleResult{
		ID:         id,
		Name:       c.Name,
		Video:      c.Video,
		Lang:       c.Lang,
		Type:       c.Format,
		Score:      c.Score,
		Provider:   c.Provider,
		Ref:        c.Ref,
		DirectFile: direct,
	}
}

func (r *ExternalSubtitleRegistry) lookup(id int) (*externalSubEntry, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	ent, ok := r.entries[id]
	if !ok || time.Since(ent.at) > externalSubTTL {
		if ok {
			delete(r.entries, id)
		}
		return nil, errors.New("字幕缓存已过期，请重新搜索")
	}
	return ent, nil
}

func (r *ExternalSubtitleRegistry) fetchURL(ctx context.Context, ent *externalSubEntry, limit int64) ([]byte, error) {
	if ent.candidate.Fetcher != nil {
		data, err := ent.candidate.Fetcher(ctx, ent.candidate.URL)
		if err != nil {
			return nil, err
		}
		if int64(len(data)) > limit {
			return nil, errors.New("subtitle file too large")
		}
		return data, nil
	}
	parsed, err := url.Parse(strings.TrimSpace(ent.candidate.URL))
	if err != nil || !IsAllowedExternalSubtitleURL(parsed) {
		return nil, errors.New("disallowed subtitle source URL")
	}
	if isPrivateOrLoopbackHost(ctx, parsed.Hostname()) {
		return nil, errors.New("disallowed subtitle target address")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, parsed.String(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; ppeelist/1.0)")
	resp, err := r.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("subtitle download HTTP %d", resp.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > limit {
		return nil, errors.New("subtitle file too large")
	}
	return data, nil
}

func (r *ExternalSubtitleRegistry) ensurePack(ctx context.Context, ent *externalSubEntry) ([]byte, error) {
	r.mu.Lock()
	if len(ent.pack) > 0 {
		data := ent.pack
		r.mu.Unlock()
		return data, nil
	}
	r.mu.Unlock()
	pack, err := r.fetchURL(ctx, ent, externalPackSizeLimit)
	if err != nil {
		return nil, err
	}
	r.mu.Lock()
	ent.pack = pack
	r.mu.Unlock()
	return pack, nil
}

func (r *ExternalSubtitleRegistry) isArchive(ent *externalSubEntry) bool {
	if ent.direct != "" {
		return false
	}
	cleanURL := strings.ToLower(strings.Split(strings.Split(ent.candidate.URL, "?")[0], "#")[0])
	return archiveName.MatchString(cleanURL) || archiveName.MatchString(strings.ToLower(ent.candidate.Name))
}

func (r *ExternalSubtitleRegistry) archiveLabel(ent *externalSubEntry) string {
	cleanURL := strings.Split(strings.Split(ent.candidate.URL, "?")[0], "#")[0]
	if archiveName.MatchString(strings.ToLower(cleanURL)) {
		return filepath.Base(cleanURL)
	}
	return ent.candidate.Name
}

// Files lists downloadable subtitle files for a registered external subtitle ID.
func (r *ExternalSubtitleRegistry) Files(ctx context.Context, id int) ([]SubtitleFile, error) {
	ent, err := r.lookup(id)
	if err != nil {
		return nil, err
	}
	if ent.direct != "" {
		return []SubtitleFile{{Name: ent.direct}}, nil
	}
	if !r.isArchive(ent) {
		name := directFileNameForCandidate(ent.candidate)
		if name == "" {
			return nil, errors.New("无法识别字幕格式")
		}
		return []SubtitleFile{{Name: name}}, nil
	}
	pack, err := r.ensurePack(ctx, ent)
	if err != nil {
		return nil, err
	}
	fsys, err := archives.FileSystem(ctx, r.archiveLabel(ent), bytes.NewReader(pack))
	if err != nil {
		return nil, errors.New("字幕压缩包打不开")
	}
	var out []SubtitleFile
	_ = fs.WalkDir(fsys, ".", func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil || d.IsDir() {
			return nil
		}
		base := filepath.Base(p)
		if subtitleFile.MatchString(base) {
			out = append(out, SubtitleFile{Name: base})
		}
		return nil
	})
	return out, nil
}

// Download fetches one subtitle file for a registered external subtitle ID.
func (r *ExternalSubtitleRegistry) Download(ctx context.Context, id int, fileName string) ([]byte, error) {
	ent, err := r.lookup(id)
	if err != nil {
		return nil, err
	}
	if !r.isArchive(ent) {
		return r.fetchURL(ctx, ent, subtitleSizeLimit)
	}
	pack, err := r.ensurePack(ctx, ent)
	if err != nil {
		return nil, err
	}
	fsys, err := archives.FileSystem(ctx, r.archiveLabel(ent), bytes.NewReader(pack))
	if err != nil {
		return nil, errors.New("字幕压缩包打不开")
	}
	want := strings.ToLower(filepath.Base(fileName))
	var found string
	_ = fs.WalkDir(fsys, ".", func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil || d.IsDir() {
			return nil
		}
		if strings.ToLower(filepath.Base(p)) == want {
			found = p
			return fs.SkipAll
		}
		return nil
	})
	if found == "" {
		return nil, errors.New("字幕包里没有找到对应文件")
	}
	f, err := fsys.Open(found)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, subtitleSizeLimit+1))
	if err != nil {
		return nil, err
	}
	if len(data) > subtitleSizeLimit {
		return nil, errors.New("subtitle file too large")
	}
	return data, nil
}

// DownloadBatch reads multiple files from one registered external subtitle entry.
func (r *ExternalSubtitleRegistry) DownloadBatch(ctx context.Context, id int, wantFiles []string) (map[string][]byte, error) {
	if len(wantFiles) == 0 {
		return map[string][]byte{}, nil
	}
	ent, err := r.lookup(id)
	if err != nil {
		return nil, err
	}
	if !r.isArchive(ent) {
		data, err := r.fetchURL(ctx, ent, subtitleSizeLimit)
		if err != nil {
			return nil, err
		}
		out := make(map[string][]byte, len(wantFiles))
		for _, w := range wantFiles {
			out[w] = data
		}
		return out, nil
	}
	pack, err := r.ensurePack(ctx, ent)
	if err != nil {
		return nil, err
	}
	fsys, err := archives.FileSystem(ctx, r.archiveLabel(ent), bytes.NewReader(pack))
	if err != nil {
		return nil, errors.New("字幕压缩包打不开")
	}
	wantByLower := make(map[string]string, len(wantFiles))
	for _, w := range wantFiles {
		base := filepath.Base(strings.TrimSpace(w))
		if base != "" {
			wantByLower[strings.ToLower(base)] = w
		}
	}
	out := make(map[string][]byte, len(wantFiles))
	_ = fs.WalkDir(fsys, ".", func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil || d.IsDir() {
			return nil
		}
		orig, ok := wantByLower[strings.ToLower(filepath.Base(p))]
		if !ok || out[orig] != nil {
			return nil
		}
		f, openErr := fsys.Open(p)
		if openErr != nil {
			return nil
		}
		data, readErr := io.ReadAll(io.LimitReader(f, subtitleSizeLimit+1))
		f.Close()
		if readErr == nil && len(data) <= subtitleSizeLimit {
			out[orig] = data
		}
		return nil
	})
	if len(out) == 0 {
		return nil, errors.New("字幕包里没有匹配文件")
	}
	return out, nil
}

// SearchXunleiSubtitles queries Xunlei's public subtitle oracle by optional
// file CID and filename/title queries, filtering wrong episodes or seasons.
func SearchXunleiSubtitles(ctx context.Context, httpClient *http.Client, cid, fileName string, hints SubtitleHints) ([]ExternalSubtitleCandidate, error) {
	if httpClient == nil {
		httpClient = &http.Client{Timeout: 5 * time.Second}
	}
	var urls []string
	addQuery := func(qCID, qName string) {
		v := url.Values{}
		if qCID != "" {
			v.Set("cid", qCID)
		}
		if strings.TrimSpace(qName) != "" {
			v.Set("name", strings.TrimSpace(qName))
		}
		if len(v) == 0 {
			return
		}
		u := "https://api-shoulei-ssl.xunlei.com/oracle/subtitle?" + v.Encode()
		for _, prev := range urls {
			if prev == u {
				return
			}
		}
		urls = append(urls, u)
	}
	if cid != "" {
		addQuery(cid, fileName)
	}
	season, ep := hints.Season, hints.Episode
	if ps, pe := ParseEpisode(fileName); ps > 0 || pe > 0 {
		if season == 0 {
			season = ps
		}
		if ep == 0 {
			ep = pe
		}
	}
	epTag := ""
	if season > 0 && ep > 0 {
		epTag = fmt.Sprintf("S%02dE%02d", season, ep)
	}
	if epTag != "" {
		for _, t := range hints.Titles {
			if isASCIIAlphaTitle(t) {
				addQuery("", strings.TrimSpace(t)+" "+epTag)
				break
			}
		}
	}
	if len(urls) < 2 && strings.TrimSpace(fileName) != "" {
		addQuery("", fileName)
	}
	if len(urls) == 0 {
		return nil, nil
	}

	seen := map[string]bool{}
	var out []ExternalSubtitleCandidate
	for _, target := range urls {
		qCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		req, err := http.NewRequestWithContext(qCtx, http.MethodGet, target, nil)
		if err != nil {
			cancel()
			continue
		}
		req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; ppeelist/1.0)")
		resp, err := httpClient.Do(req)
		if err != nil {
			cancel()
			continue
		}
		var payload struct {
			Code int `json:"code"`
			Data []struct {
				Name      string   `json:"name"`
				Title     string   `json:"title"`
				URL       string   `json:"url"`
				Ext       string   `json:"ext"`
				Languages []string `json:"languages"`
				GCID      string   `json:"gcid"`
			} `json:"data"`
		}
		decErr := json.NewDecoder(io.LimitReader(resp.Body, 2<<20)).Decode(&payload)
		resp.Body.Close()
		cancel()
		if resp.StatusCode != http.StatusOK || decErr != nil || payload.Code != 0 {
			continue
		}
		for _, d := range payload.Data {
			rawURL := strings.TrimSpace(d.URL)
			if rawURL == "" || seen[rawURL] {
				continue
			}
			parsed, pErr := url.Parse(rawURL)
			if pErr != nil || !IsAllowedExternalSubtitleURL(parsed) {
				continue
			}
			title := strings.TrimSpace(d.Name)
			if title == "" {
				title = strings.TrimSpace(d.Title)
			}
			if title == "" {
				title = fileName
			}
			candS, candE := ParseEpisode(title)
			if ep > 0 && candE > 0 && candE != ep {
				continue
			}
			if season > 0 && candS > 0 && candS != season {
				continue
			}
			seen[rawURL] = true
			langStr := strings.ToLower(strings.Join(d.Languages, " ") + " " + title)
			lang := "中文字幕"
			score := 60.0
			switch {
			case strings.Contains(langStr, "双语") || strings.Contains(langStr, "简英") || strings.Contains(langStr, "中英") || strings.Contains(langStr, "chs&eng"):
				lang = "双语"
				score = 92
			case strings.Contains(langStr, "简") || strings.Contains(langStr, "chs") || strings.Contains(langStr, "zh-cn") || strings.Contains(langStr, "chi"):
				lang = "简体中文"
				score = 84
			case strings.Contains(langStr, "繁") || strings.Contains(langStr, "cht") || strings.Contains(langStr, "zh-tw"):
				lang = "繁体中文"
				score = 78
			case strings.Contains(langStr, "eng") && !strings.Contains(langStr, "中") && !strings.Contains(langStr, "zh") && !strings.Contains(langStr, "简") && !strings.Contains(langStr, "繁"):
				lang = "英文"
				score = 45
			}
			if cid != "" && strings.Contains(target, "cid=") {
				score += 18
			}
			fmtStr := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(d.Ext), "."))
			if fmtStr == "" {
				fmtStr = detectSubFormat(rawURL)
			}
			if fmtStr == "ass" || fmtStr == "ssa" {
				score += 6
			} else if fmtStr == "srt" {
				score += 4
			}
			out = append(out, ExternalSubtitleCandidate{
				Provider: "迅雷",
				Name:     title,
				Video:    strings.TrimSpace(d.Title),
				Lang:     lang,
				Format:   fmtStr,
				URL:      rawURL,
				Ref:      strings.TrimSpace(d.GCID),
				Score:    score,
			})
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		return out[i].Score > out[j].Score
	})
	if len(out) > 15 {
		out = out[:15]
	}
	return out, nil
}

// SubDLAPIKey reads the optional SubDL API key from env or data dir.
func SubDLAPIKey(dataDir string) string {
	if key := strings.TrimSpace(Env("SUBDL_API_KEY")); key != "" {
		return key
	}
	if dataDir == "" {
		return ""
	}
	if raw, err := os.ReadFile(DataDir(dataDir, "subdl_token")); err == nil {
		return strings.TrimSpace(string(raw))
	}
	return ""
}

// SearchSubDLSubtitles queries SubDL by TMDB ID when an API key is configured.
func SearchSubDLSubtitles(ctx context.Context, httpClient *http.Client, apiKey string, hints SubtitleHints) ([]ExternalSubtitleCandidate, error) {
	if strings.TrimSpace(apiKey) == "" || hints.TMDBID <= 0 {
		return nil, nil
	}
	if httpClient == nil {
		httpClient = &http.Client{Timeout: 6 * time.Second}
	}
	subType := "movie"
	if hints.Kind == "tv" || hints.Season > 0 || hints.Episode > 0 {
		subType = "tv"
	}
	v := url.Values{
		"api_key":   {strings.TrimSpace(apiKey)},
		"tmdb_id":   {fmt.Sprintf("%d", hints.TMDBID)},
		"type":      {subType},
		"languages": {"ZH,ZH_BG,EN"},
		"subs_per_page": {"10"},
	}
	if subType == "tv" && hints.Season > 0 {
		v.Set("season_number", fmt.Sprintf("%d", hints.Season))
	}
	qCtx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(qCtx, http.MethodGet, "https://api.subdl.com/api/v1/subtitles?"+v.Encode(), nil)
	if err != nil {
		return nil, err
	}
	resp, err := httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("subdl HTTP %d", resp.StatusCode)
	}
	var payload struct {
		Status    bool `json:"status"`
		Subtitles []struct {
			ReleaseName string `json:"release_name"`
			Name        string `json:"name"`
			Lang        string `json:"lang"`
			URL         string `json:"url"`
			Episode     int    `json:"episode"`
			Season      int    `json:"season"`
		} `json:"subtitles"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 2<<20)).Decode(&payload); err != nil {
		return nil, err
	}
	if !payload.Status {
		return nil, nil
	}
	var out []ExternalSubtitleCandidate
	for _, s := range payload.Subtitles {
		rel := strings.TrimSpace(s.URL)
		if rel == "" {
			continue
		}
		if !strings.HasPrefix(rel, "http") {
			rel = "https://dl.subdl.com" + rel
		}
		parsed, pErr := url.Parse(rel)
		if pErr != nil || !IsAllowedExternalSubtitleURL(parsed) {
			continue
		}
		name := strings.TrimSpace(s.ReleaseName)
		if name == "" {
			name = strings.TrimSpace(s.Name)
		}
		lang := "英文"
		score := 50.0
		lowLang := strings.ToLower(s.Lang)
		if strings.Contains(lowLang, "zh_bg") || strings.Contains(lowLang, "bilingual") {
			lang = "双语"
			score = 90
		} else if strings.Contains(lowLang, "zh") || strings.Contains(lowLang, "chinese") {
			lang = "中文"
			score = 82
		}
		out = append(out, ExternalSubtitleCandidate{
			Provider: "SubDL",
			Name:     name,
			Lang:     lang,
			Format:   detectSubFormat(rel),
			URL:      rel,
			Score:    score,
		})
	}
	return out, nil
}
