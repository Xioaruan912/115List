package ppeelist

import (
	"bytes"
	"context"
	"crypto/md5"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/PuerkitoBio/goquery"
	"github.com/google/uuid"
	"golang.org/x/sync/singleflight"
	"golang.org/x/time/rate"
)

const (
	javdbBaseURL          = "https://javdb.com"
	javdbAppVersion       = "1.9.28"
	javdbAppVersionNumber = "10928"
	javdbAppUserAgent     = "Dart/3.4 (dart:io)"
	javdbWebUserAgent     = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
	javdbSigPrefix        = "71cf27bb3c0bcdf207b64abecddc970098c7421ee7203b9cdae54478478a199e7d5a6e1a57691123c1a931c057842fb73ba3b3c83bcd69c17ccf174081e3d8aa"
	javdbSigSuffix        = "lpw6vgqzsp"
)

var (
	javdbLimiter   = rate.NewLimiter(rate.Limit(1.5), 2)
	javdbFlight    singleflight.Group
	javdbCacheMu   sync.Mutex
	javdbDetailMap = map[string]javdbCacheEntry{}
	javdbBrowseMap = map[string]javdbBrowseCacheEntry{}

	reJavdbScore  = regexp.MustCompile(`([0-9]+(?:\.[0-9]+)?)\s*分`)
	reJavdbDur    = regexp.MustCompile(`(\d+)`)
	reJavdbDate   = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	reJavdbSize   = regexp.MustCompile(`(?i)(\d+(?:\.\d+)?)\s*(GB|GiB|MB|MiB|KB|KiB)`)
	reMagnetHash  = regexp.MustCompile(`(?i)btih:([a-f0-9]{32,40})`)
	reCodeLeading = regexp.MustCompile(`(?i)^[a-z0-9_-]{2,20}\s+`)
)

type javdbCacheEntry struct {
	detail *javdbDetail
	at     time.Time
}

type javdbBrowseCacheEntry struct {
	items []AdultDiscoverItem
	at    time.Time
}

type javdbDetail struct {
	ID       string
	Code     string
	Title    string
	Date     string
	Runtime  int
	Rating   float64
	Studio   string
	Series   string
	Actors   []string
	Genres   []string
	CoverURL   string
	Samples    []string
	TrailerURL string
	Magnets    []ResourceHit
}

func javdbSignature(ts int64) string {
	sec := strconv.FormatInt(ts, 10)
	sum := md5.Sum([]byte(sec + javdbSigPrefix))
	return sec + "." + javdbSigSuffix + "." + hex.EncodeToString(sum[:])
}

func (s *AdultStore) ensureJavDBDeviceUUID() string {
	s.mu.Lock()
	id := strings.TrimSpace(s.cfg.JavDBDeviceUUID)
	if id == "" {
		id = uuid.NewString()
		s.cfg.JavDBDeviceUUID = id
		cfg := s.cfg
		s.mu.Unlock()
		_ = s.SaveConfig(cfg)
		return id
	}
	s.mu.Unlock()
	return id
}

// decodeAdultImagePayload decodes standard images or JavDB's 1-byte XOR-obfuscated images.
func decodeAdultImagePayload(raw []byte) []byte {
	if len(raw) == 0 {
		return raw
	}
	if strings.HasPrefix(http.DetectContentType(raw), "image/") {
		return raw
	}
	if len(raw) < 4 {
		return raw
	}
	key := raw[0]
	decoded := make([]byte, len(raw)-1)
	for i := range decoded {
		decoded[i] = raw[i+1] ^ key
	}
	if strings.HasPrefix(http.DetectContentType(decoded), "image/") {
		return decoded
	}
	return raw
}

func isCloudflarePage(body []byte) bool {
	return bytes.Contains(body, []byte("Just a moment")) ||
		bytes.Contains(body, []byte("cf-browser-verification")) ||
		bytes.Contains(body, []byte("Attention Required! | Cloudflare"))
}

// canonicalAdultCodeKey normalizes codes for equivalence checks (e.g. SONE-001 == SONE-00001).
func canonicalAdultCodeKey(raw string) string {
	up := strings.ToUpper(strings.TrimSpace(raw))
	if up == "" {
		return ""
	}
	var prefix strings.Builder
	var digits strings.Builder
	inDigits := false
	for i := 0; i < len(up); i++ {
		ch := up[i]
		if ch >= '0' && ch <= '9' {
			inDigits = true
			digits.WriteByte(ch)
		} else if ch >= 'A' && ch <= 'Z' {
			if inDigits {
				prefix.WriteString(digits.String())
				digits.Reset()
				inDigits = false
			}
			prefix.WriteByte(ch)
		}
	}
	d := strings.TrimLeft(digits.String(), "0")
	if d == "" && digits.Len() > 0 {
		d = "0"
	}
	return prefix.String() + d
}

// javdbBrowse fetches ranked movies via JavDB's anonymous App API.
// Anonymous App API requires an empty leading zone slot in filter_by (":t:::::").
func (s *AdultStore) javdbBrowse(ctx context.Context, filterBy, sortBy string, page, limit int) ([]AdultDiscoverItem, error) {
	if page < 1 {
		page = 1
	}
	if limit <= 0 || limit > 40 {
		limit = 20
	}
	cacheKey := fmt.Sprintf("%s|%s|%d|%d", filterBy, sortBy, page, limit)
	javdbCacheMu.Lock()
	if hit, ok := javdbBrowseMap[cacheKey]; ok && time.Since(hit.at) < 10*time.Minute {
		javdbCacheMu.Unlock()
		return append([]AdultDiscoverItem(nil), hit.items...), nil
	}
	javdbCacheMu.Unlock()

	if err := javdbLimiter.Wait(ctx); err != nil {
		return nil, err
	}
	q := url.Values{
		"app_channel":        {"official"},
		"app_version":        {javdbAppVersion},
		"app_version_number": {javdbAppVersionNumber},
		"platform":           {"android"},
		"system_version":     {"13"},
		"device_model":       {"Pixel 6"},
		"device_name":        {"Pixel"},
		"device_uuid":        {s.ensureJavDBDeviceUUID()},
		"filter_by":          {filterBy},
		"sort_by":            {sortBy},
		"order_by":           {"desc"},
		"page":               {strconv.Itoa(page)},
		"limit":              {strconv.Itoa(limit)},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.javdbAPIHost(ctx)+"/api/v1/movies/tags?"+q.Encode(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("accept-language", "zh-TW")
	req.Header.Set("jdsignature", javdbSignature(time.Now().Unix()))
	req.Header.Set("user-agent", javdbAppUserAgent)

	resp, err := s.httpClient().Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("javdb app HTTP %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	items, err := parseJavdbBrowseJSON(body)
	if err != nil {
		return nil, err
	}
	javdbCacheMu.Lock()
	javdbBrowseMap[cacheKey] = javdbBrowseCacheEntry{items: items, at: time.Now()}
	javdbCacheMu.Unlock()
	return append([]AdultDiscoverItem(nil), items...), nil
}

type javdbWireSuccess bool

func (w *javdbWireSuccess) UnmarshalJSON(data []byte) error {
	switch strings.TrimSpace(string(data)) {
	case "true", "1":
		*w = true
	case "false", "0":
		*w = false
	default:
		return fmt.Errorf("invalid success flag %s", string(data))
	}
	return nil
}

type javdbWireRating float64

func (r *javdbWireRating) UnmarshalJSON(data []byte) error {
	s := strings.TrimSpace(string(data))
	if s == "" || s == "null" {
		*r = 0
		return nil
	}
	s = strings.Trim(s, `"`)
	if s == "" {
		*r = 0
		return nil
	}
	v, err := strconv.ParseFloat(s, 64)
	if err != nil {
		return err
	}
	*r = javdbWireRating(v)
	return nil
}

func parseJavdbBrowseJSON(body []byte) ([]AdultDiscoverItem, error) {
	var env struct {
		Success javdbWireSuccess `json:"success"`
		Message string           `json:"message"`
		Data    struct {
			Movies []struct {
				ID          string          `json:"id"`
				Number      string          `json:"number"`
				Title       string          `json:"title"`
				ReleaseDate string          `json:"release_date"`
				Duration    int             `json:"duration"`
				Score       javdbWireRating `json:"score"`
				ThumbURL    string          `json:"thumb_url"`
				CoverURL    string          `json:"cover_url"`
				MakerName   string          `json:"maker_name"`
				Actors      []struct {
					Name   string `json:"name"`
					Gender *int   `json:"gender"`
				} `json:"actors"`
				PreviewImages []struct {
					ThumbURL string `json:"thumb_url"`
					LargeURL string `json:"large_url"`
				} `json:"preview_images"`
			} `json:"movies"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &env); err != nil {
		return nil, err
	}
	if !bool(env.Success) {
		return nil, fmt.Errorf("javdb api error: %s", env.Message)
	}
	out := make([]AdultDiscoverItem, 0, len(env.Data.Movies))
	for _, m := range env.Data.Movies {
		code := strings.ToUpper(strings.TrimSpace(m.Number))
		cover := strings.TrimSpace(m.CoverURL)
		if cover == "" {
			cover = strings.TrimSpace(m.ThumbURL)
		}
		if code == "" || cover == "" {
			continue
		}
		var actors []string
		for _, a := range m.Actors {
			if a.Gender != nil && *a.Gender == 1 {
				continue
			}
			if n := strings.TrimSpace(a.Name); n != "" {
				actors = append(actors, n)
			}
		}
		var samples []string
		for _, p := range m.PreviewImages {
			img := strings.TrimSpace(p.LargeURL)
			if img == "" {
				img = strings.TrimSpace(p.ThumbURL)
			}
			if img != "" {
				samples = append(samples, img)
				if len(samples) >= 6 {
					break
				}
			}
		}
		out = append(out, AdultDiscoverItem{
			Code:     code,
			Title:    strings.TrimSpace(m.Title),
			Date:     strings.TrimSpace(m.ReleaseDate),
			Runtime:  m.Duration,
			Studio:   strings.TrimSpace(m.MakerName),
			Actors:   actors,
			CoverURL: cover,
			Samples:  samples,
			Rating:   float64(m.Score),
			JavdbID:  m.ID,
		})
	}
	return out, nil
}

func (s *AdultStore) fetchJavdbHTML(ctx context.Context, path string) ([]byte, error) {
	if err := javdbLimiter.Wait(ctx); err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, javdbBaseURL+path, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", javdbWebUserAgent)
	req.Header.Set("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")
	req.Header.Set("Accept-Language", "zh-CN,zh;q=0.9,zh-TW;q=0.8")
	req.Header.Set("Cookie", "over18=1; locale=zh")
	resp, err := s.httpClient().Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("javdb HTTP %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return nil, err
	}
	if isCloudflarePage(body) {
		return nil, fmt.Errorf("javdb cloudflare challenge")
	}
	return body, nil
}

func (s *AdultStore) javdbLookupByCode(ctx context.Context, code string) (*javdbDetail, error) {
	code = strings.ToUpper(strings.TrimSpace(code))
	if code == "" {
		return nil, fmt.Errorf("empty code")
	}
	canon := canonicalAdultCodeKey(code)
	javdbCacheMu.Lock()
	if hit, ok := javdbDetailMap[canon]; ok && time.Since(hit.at) < 30*time.Minute {
		javdbCacheMu.Unlock()
		return hit.detail, nil
	}
	javdbCacheMu.Unlock()

	v, err, _ := javdbFlight.Do("code:"+canon, func() (any, error) {
		if s.HasJavDBAuth() {
			if detail, appErr := s.javdbAppLookupByCode(ctx, code); appErr == nil && detail != nil {
				javdbCacheMu.Lock()
				javdbDetailMap[canon] = javdbCacheEntry{detail: detail, at: time.Now()}
				javdbCacheMu.Unlock()
				return detail, nil
			}
		}
		searchBody, err := s.fetchJavdbHTML(ctx, "/search?q="+url.QueryEscape(code)+"&f=all")
		if err != nil {
			return nil, err
		}
		doc, err := goquery.NewDocumentFromReader(bytes.NewReader(searchBody))
		if err != nil {
			return nil, err
		}
		var moviePath string
		doc.Find("div.movie-list a.box").EachWithBreak(func(_ int, a *goquery.Selection) bool {
			href, ok := a.Attr("href")
			if !ok || !strings.HasPrefix(href, "/v/") {
				return true
			}
			uid := strings.TrimSpace(a.Find(".video-title strong").First().Text())
			if canonicalAdultCodeKey(uid) == canon {
				moviePath = href
				return false
			}
			return true
		})
		if moviePath == "" {
			return nil, fmt.Errorf("not found on javdb")
		}
		detailBody, err := s.fetchJavdbHTML(ctx, moviePath+"?locale=zh")
		if err != nil {
			return nil, err
		}
		id := strings.TrimPrefix(moviePath, "/v/")
		if idx := strings.IndexAny(id, "?#"); idx > 0 {
			id = id[:idx]
		}
		detail, err := parseJavdbDetailHTML(id, code, detailBody)
		if err != nil {
			return nil, err
		}
		javdbCacheMu.Lock()
		javdbDetailMap[canon] = javdbCacheEntry{detail: detail, at: time.Now()}
		javdbCacheMu.Unlock()
		return detail, nil
	})
	if err != nil {
		return nil, err
	}
	return v.(*javdbDetail), nil
}

func parseJavdbDetailHTML(javdbID, fallbackCode string, body []byte) (*javdbDetail, error) {
	doc, err := goquery.NewDocumentFromReader(bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	rawTitle := strings.TrimSpace(doc.Find("h2.title strong.current-title").First().Text())
	if rawTitle == "" {
		rawTitle = strings.TrimSpace(doc.Find("h2.title").First().Text())
	}
	if rawTitle == "" {
		return nil, fmt.Errorf("javdb title not found")
	}
	code := strings.ToUpper(strings.TrimSpace(fallbackCode))
	title := rawTitle

	detail := &javdbDetail{
		ID:    javdbID,
		Code:  code,
		Title: title,
	}

	cover := strings.TrimSpace(doc.Find("img.video-cover").First().AttrOr("src", ""))
	if cover == "" {
		cover = strings.TrimSpace(doc.Find("img.video-cover").First().AttrOr("data-src", ""))
	}
	detail.CoverURL = cover

	doc.Find(".movie-panel-info .panel-block").Each(func(_ int, blk *goquery.Selection) {
		label := strings.TrimSpace(blk.Find("strong").First().Text())
		val := blk.Find("span.value").First()
		valText := strings.TrimSpace(val.Text())
		switch {
		case strings.Contains(label, "番號") || strings.Contains(label, "番号"):
			if c := strings.ToUpper(strings.TrimSpace(valText)); c != "" {
				detail.Code = c
			}
		case strings.Contains(label, "日期"):
			if reJavdbDate.MatchString(valText) {
				detail.Date = valText
			}
		case strings.Contains(label, "時長") || strings.Contains(label, "时长"):
			if m := reJavdbDur.FindStringSubmatch(valText); len(m) > 1 {
				detail.Runtime, _ = strconv.Atoi(m[1])
			}
		case strings.Contains(label, "評分") || strings.Contains(label, "评分"):
			if m := reJavdbScore.FindStringSubmatch(valText); len(m) > 1 {
				detail.Rating, _ = strconv.ParseFloat(m[1], 64)
			}
		case strings.Contains(label, "片商"):
			if st := strings.TrimSpace(val.Find("a").First().Text()); st != "" {
				detail.Studio = st
			}
		case strings.Contains(label, "系列"):
			if sr := strings.TrimSpace(val.Find("a").First().Text()); sr != "" {
				detail.Series = sr
			}
		case strings.Contains(label, "類別") || strings.Contains(label, "类别"):
			val.Find("a").Each(func(_ int, a *goquery.Selection) {
				if g := strings.TrimSpace(a.Text()); g != "" {
					detail.Genres = append(detail.Genres, g)
				}
			})
		case strings.Contains(label, "演員") || strings.Contains(label, "演员"):
			val.Find("a").Each(func(_ int, a *goquery.Selection) {
				// Skip male actors when JavDB marks the following <strong class="symbol male">
				if a.Next().HasClass("male") {
					return
				}
				if n := strings.TrimSpace(a.Text()); n != "" {
					detail.Actors = append(detail.Actors, n)
				}
			})
		}
	})

	if detail.Code != "" && strings.HasPrefix(strings.ToUpper(detail.Title), detail.Code) {
		detail.Title = strings.TrimSpace(detail.Title[len(detail.Code):])
	} else {
		detail.Title = strings.TrimSpace(reCodeLeading.ReplaceAllString(detail.Title, ""))
	}
	if detail.Title == "" {
		detail.Title = rawTitle
	}

	doc.Find(".preview-images a.tile-item").Each(func(_ int, a *goquery.Selection) {
		if len(detail.Samples) >= 8 {
			return
		}
		img := strings.TrimSpace(a.AttrOr("href", ""))
		if img == "" {
			img = strings.TrimSpace(a.Find("img").AttrOr("src", ""))
		}
		if img != "" {
			detail.Samples = append(detail.Samples, img)
		}
	})

	doc.Find("#magnets-content .item").Each(func(_ int, row *goquery.Selection) {
		a := row.Find("a[href^='magnet:']").First()
		mag := strings.TrimSpace(a.AttrOr("href", ""))
		if mag == "" {
			return
		}
		name := strings.TrimSpace(row.Find(".name").First().Text())
		if name == "" {
			name = detail.Code
		}
		metaText := strings.TrimSpace(row.Find(".meta").First().Text())
		sizeBytes := parseHumanByteSize(metaText)
		var tags []string
		rowText := row.Text()
		if strings.Contains(rowText, "字幕") || strings.Contains(rowText, "中字") {
			tags = append(tags, "中字")
		}
		if strings.Contains(rowText, "高清") || strings.Contains(strings.ToUpper(name), "4K") {
			if strings.Contains(strings.ToUpper(name), "4K") || strings.Contains(strings.ToUpper(name), "2160P") {
				tags = append(tags, "4K")
			}
		}
		if strings.Contains(rowText, "無碼") || strings.Contains(rowText, "无码") {
			tags = append(tags, "无码")
		}
		if strings.Contains(rowText, "破解") || strings.Contains(strings.ToUpper(name), "-UC") {
			tags = append(tags, "破解")
		}
		idHash := name
		if m := reMagnetHash.FindStringSubmatch(mag); len(m) > 1 {
			idHash = strings.ToLower(m[1])
		}
		detail.Magnets = append(detail.Magnets, ResourceHit{
			ID:      "jdb_" + idHash[:min(12, len(idHash))],
			Kind:    "magnet",
			Title:   name,
			URL:     mag,
			Size:    sizeBytes,
			SizeStr: metaText,
			Source:  "JavDB",
			Tags:    tags,
		})
	})

	return detail, nil
}

func parseHumanByteSize(s string) int64 {
	m := reJavdbSize.FindStringSubmatch(s)
	if len(m) < 3 {
		return 0
	}
	v, err := strconv.ParseFloat(m[1], 64)
	if err != nil {
		return 0
	}
	switch strings.ToUpper(m[2]) {
	case "GB", "GIB":
		return int64(v * 1024 * 1024 * 1024)
	case "MB", "MIB":
		return int64(v * 1024 * 1024)
	case "KB", "KIB":
		return int64(v * 1024)
	}
	return 0
}

func (s *AdultStore) scrapeJavDB(ctx context.Context, code string) (*AdultMeta, error) {
	d, err := s.javdbLookupByCode(ctx, code)
	if err != nil {
		return nil, err
	}
	yr := 0
	if len(d.Date) >= 4 {
		yr, _ = strconv.Atoi(d.Date[:4])
	}
	return &AdultMeta{
		Code:       d.Code,
		Title:      d.Title,
		Date:       d.Date,
		Year:       yr,
		Runtime:    d.Runtime,
		Rating:     d.Rating,
		Studio:     d.Studio,
		Series:     d.Series,
		Actors:     d.Actors,
		Genres:     d.Genres,
		CoverURL:   d.CoverURL,
		Samples:    d.Samples,
		TrailerURL: d.TrailerURL,
		JavdbID:    d.ID,
		Source:     "javdb",
	}, nil
}

func (s *AdultStore) searchJavDBMagnets(ctx context.Context, query string) ([]ResourceHit, error) {
	code, _ := ParseAdultCode(query)
	if code == "" {
		return nil, nil
	}
	d, err := s.javdbLookupByCode(ctx, code)
	if err != nil {
		return nil, err
	}
	return append([]ResourceHit(nil), d.Magnets...), nil
}

// javdbActorWorks searches JavDB web for an actress and fetches her works.
func (s *AdultStore) javdbActorWorks(ctx context.Context, actor string, page int) ([]AdultDiscoverItem, bool, error) {
	q := actor
	if jp, _ := ExpandAdultChineseQuery(ctx, s.httpClient(), actor); jp != "" {
		q = jp
	}
	body, err := s.fetchJavdbHTML(ctx, "/search?q="+url.QueryEscape(q)+"&f=actor")
	if err != nil {
		return nil, false, err
	}
	doc, err := goquery.NewDocumentFromReader(bytes.NewReader(body))
	if err != nil {
		return nil, false, err
	}
	actorPath := ""
	doc.Find(".actors .actor-box a").EachWithBreak(func(_ int, a *goquery.Selection) bool {
		href := strings.TrimSpace(a.AttrOr("href", ""))
		if strings.HasPrefix(href, "/actors/") {
			actorPath = href
			return false
		}
		return true
	})
	if actorPath == "" {
		return nil, false, fmt.Errorf("actor not found on javdb")
	}
	listURL := fmt.Sprintf("%s?page=%d&t=s", actorPath, page)
	listBody, err := s.fetchJavdbHTML(ctx, listURL)
	if err != nil {
		return nil, false, err
	}
	ldoc, err := goquery.NewDocumentFromReader(bytes.NewReader(listBody))
	if err != nil {
		return nil, false, err
	}
	var items []AdultDiscoverItem
	ldoc.Find("div.movie-list a.box").Each(func(_ int, a *goquery.Selection) {
		code := strings.ToUpper(strings.TrimSpace(a.Find(".video-title strong").First().Text()))
		if code == "" {
			return
		}
		fullTitle := strings.TrimSpace(a.Find(".video-title").First().Text())
		title := strings.TrimSpace(strings.TrimPrefix(fullTitle, code))
		cover := strings.TrimSpace(a.Find("img").First().AttrOr("src", ""))
		if cover == "" {
			cover = strings.TrimSpace(a.Find("img").First().AttrOr("data-src", ""))
		}
		date := strings.TrimSpace(a.Find(".meta").First().Text())
		var rating float64
		if m := reJavdbScore.FindStringSubmatch(a.Find(".score .value").Text()); len(m) > 1 {
			rating, _ = strconv.ParseFloat(m[1], 64)
		}
		items = append(items, AdultDiscoverItem{
			Code:     code,
			Title:    title,
			Date:     date,
			Actors:   []string{actor},
			CoverURL: cover,
			Rating:   rating,
		})
	})
	hasMore := ldoc.Find("nav.pagination a.pagination-next").Length() > 0
	return items, hasMore, nil
}
