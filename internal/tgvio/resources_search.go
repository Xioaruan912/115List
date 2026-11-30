package tgvio

import (
	"context"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/PuerkitoBio/goquery"
)

// ResourceHit is a unified direct-search result (115 share transfer or magnet offline download).
type ResourceHit struct {
	ID      string   `json:"id"`
	Kind    string   `json:"kind"` // "115" | "magnet"
	Title   string   `json:"title"`
	URL     string   `json:"url"`
	Size    int64    `json:"size,omitempty"`
	SizeStr string   `json:"size_str,omitempty"`
	Seeders int      `json:"seeders,omitempty"`
	Source  string   `json:"source"`
	Date    string   `json:"date,omitempty"`
	Tags    []string `json:"tags,omitempty"`
}

// SourceStatus reports how each direct-search source answered a query.
type SourceStatus struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Count int    `json:"count"`
	Error string `json:"error,omitempty"`
}

// SearchResult is returned by POST /api/tgvio/resources/search.
type SearchResult struct {
	Items   []ResourceHit  `json:"items"`
	Sources []SourceStatus `json:"sources"`
}

// DefaultPanSouChannels are verified public Telegram channels sharing 115 links & magnets.
var DefaultPanSouChannels = []string{
	"vip115hot",
	"Channel_Shares_115",
	"Lsp115",
}

type cachedSearch struct {
	res SearchResult
	at  time.Time
}

var (
	resourceSearchCache sync.Map // cacheKey -> cachedSearch
	re115Share          = regexp.MustCompile(`https?://(?:[\w-]+\.)?(?:115\.com|115cdn\.com|anxia\.com)/s/[A-Za-z0-9]+(?:\?[^\s"'<>]*)?`)
	reShareCode         = regexp.MustCompile(`(?i)(?:提取码|访问码|密码|口令|password|code)\s*[:：=]?\s*([A-Za-z0-9]{4})`)
	reMagnetLink        = regexp.MustCompile(`(?i)magnet:\?[^\s"'<>]*xt=urn:btih:([a-z0-9]{32,40})[^\s"'<>]*`)
	reInfoHash          = regexp.MustCompile(`(?i)xt=urn:btih:([a-z0-9]{32,40})`)
	reMikanHash         = regexp.MustCompile(`(?i)/Episode/([a-f0-9]{40})`)
	reSizeInline        = regexp.MustCompile(`(?i)(\d+(?:\.\d+)?)\s*(TB|GB|MB|KB|TiB|GiB|MiB|KiB|T|G|M)\b`)
	reTitlePrefix       = regexp.MustCompile(`^(?:名称|片名|标题|资源名称|电影|剧集)\s*[:：]\s*`)
)

// Search runs all enabled direct-search engines concurrently (built-in minimal PanSou,
// built-in Cloudflare-free BT indexers, and any configured Torznab sites).
func (r *Resources) Search(ctx context.Context, query string) (SearchResult, error) {
	q := strings.TrimSpace(query)
	if q == "" {
		return SearchResult{Items: []ResourceHit{}, Sources: []SourceStatus{}}, nil
	}
	cfg := r.Config()
	if !cfg.Enabled {
		return SearchResult{}, fmt.Errorf("resource search is off")
	}

	cacheKey := strings.ToLower(q) + "|" + cfg.searchFingerprint()
	if v, ok := resourceSearchCache.Load(cacheKey); ok {
		entry := v.(cachedSearch)
		if time.Since(entry.at) < 5*time.Minute {
			return entry.res, nil
		}
	}

	searchCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()

	type task struct {
		id   string
		name string
		fn   func(context.Context) ([]ResourceHit, error)
	}
	var tasks []task

	if cfg.PanSouEnabled() {
		channels := cfg.EffectivePanSouChannels()
		extURL := strings.TrimSpace(cfg.PanSouURL)
		tasks = append(tasks, task{
			id:   "pansou",
			name: "内置盘搜",
			fn: func(c context.Context) ([]ResourceHit, error) {
				return r.searchPanSou(c, q, channels, extURL)
			},
		})
	}
	if cfg.BTEnabled() {
		tasks = append(tasks,
			task{id: "mikan", name: "Mikan", fn: func(c context.Context) ([]ResourceHit, error) { return r.searchMikan(c, q) }},
			task{id: "nyaa", name: "Nyaa", fn: func(c context.Context) ([]ResourceHit, error) { return r.searchNyaa(c, q) }},
			task{id: "bitsearch", name: "BitSearch", fn: func(c context.Context) ([]ResourceHit, error) { return r.searchBitSearch(c, q) }},
			task{id: "apibay", name: "ApiBay", fn: func(c context.Context) ([]ResourceHit, error) { return r.searchApiBay(c, q) }},
		)
	}
	for _, site := range cfg.Sites {
		if site.Enabled && site.Reader == "torznab" {
			s := site
			tasks = append(tasks, task{
				id:   s.ID,
				name: s.Name,
				fn:   func(c context.Context) ([]ResourceHit, error) { return r.searchTorznab(c, s, q) },
			})
		}
	}

	statuses := make([]SourceStatus, len(tasks))
	batches := make([][]ResourceHit, len(tasks))
	var wg sync.WaitGroup
	for i, t := range tasks {
		wg.Add(1)
		go func(idx int, t task) {
			defer wg.Done()
			items, err := t.fn(searchCtx)
			st := SourceStatus{ID: t.id, Name: t.name, Count: len(items)}
			if err != nil {
				st.Error = shortError(err)
			}
			statuses[idx] = st
			batches[idx] = items
		}(i, t)
	}
	wg.Wait()

	merged := dedupeHits(batches)
	res := SearchResult{Items: merged, Sources: statuses}
	if len(merged) > 0 {
		resourceSearchCache.Store(cacheKey, cachedSearch{res: res, at: time.Now()})
	}
	return res, nil
}

func (r *Resources) fetchBytes(ctx context.Context, target string, maxBytes int64) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
	req.Header.Set("Accept", "application/json, application/xml, text/xml, text/html;q=0.9, */*;q=0.8")
	req.Header.Set("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8")
	resp, err := r.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes))
	if err != nil {
		return nil, err
	}
	if isChallenge(resp, body) {
		return nil, fmt.Errorf("site asks for a human check")
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return body, nil
}

// searchPanSou is a minimized, zero-dependency PanSou engine built directly into 115List:
// it concurrently searches configured public Telegram channels (t.me/s/<ch>?q=<kw>)
// and an optional external PanSou HTTP API, extracting 115 share links and magnets.
func (r *Resources) searchPanSou(ctx context.Context, query string, channels []string, externalURL string) ([]ResourceHit, error) {
	var (
		mu      sync.Mutex
		all     []ResourceHit
		lastErr error
		wg      sync.WaitGroup
	)
	sem := make(chan struct{}, 5)

	for _, ch := range channels {
		ch = strings.TrimPrefix(strings.TrimSpace(ch), "@")
		if ch == "" {
			continue
		}
		wg.Add(1)
		go func(channel string) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				return
			}
			target := fmt.Sprintf("https://t.me/s/%s?q=%s", url.PathEscape(channel), url.QueryEscape(query))
			body, err := r.fetchBytes(ctx, target, 1<<20)
			if err != nil {
				mu.Lock()
				lastErr = err
				mu.Unlock()
				return
			}
			hits := parseTelegramChannelHTML(channel, body)
			if len(hits) > 0 {
				mu.Lock()
				all = append(all, hits...)
				mu.Unlock()
			}
		}(ch)
	}

	if externalURL != "" {
		wg.Add(1)
		go func() {
			defer wg.Done()
			hits, err := r.searchExternalPanSou(ctx, externalURL, query)
			mu.Lock()
			if err != nil {
				lastErr = err
			} else {
				all = append(all, hits...)
			}
			mu.Unlock()
		}()
	}

	wg.Wait()
	if len(all) == 0 && lastErr != nil {
		return nil, lastErr
	}
	return all, nil
}

// parseTelegramChannelHTML extracts 115 share links (with password if present) and
// magnet links from Telegram's public web preview page (t.me/s/<channel>?q=<kw>).
func parseTelegramChannelHTML(channel string, body []byte) []ResourceHit {
	doc, err := goquery.NewDocumentFromReader(strings.NewReader(string(body)))
	if err != nil {
		return nil
	}
	var out []ResourceHit
	source := "盘搜 · " + channel

	doc.Find(".tgme_widget_message_wrap").Each(func(_ int, wrap *goquery.Selection) {
		msg := wrap.Find(".tgme_widget_message_text").First()
		if msg.Length() == 0 {
			return
		}
		rawHTML, _ := msg.Html()
		// Preserve line breaks from <br> so the first line is the clean title.
		normalized := strings.NewReplacer("<br/>", "\n", "<br>", "\n", "<br />", "\n").Replace(rawHTML)
		plainDoc, err := goquery.NewDocumentFromReader(strings.NewReader("<div>" + normalized + "</div>"))
		if err != nil {
			return
		}
		text := strings.TrimSpace(plainDoc.Text())
		if text == "" {
			return
		}

		title := extractTGTitle(text)
		date, _ := wrap.Find("time[datetime]").First().Attr("datetime")
		if len(date) >= 10 {
			date = date[:10]
		}
		sizeStr := extractSizeStr(text)
		pass := ""
		if pm := reShareCode.FindStringSubmatch(text); pm != nil {
			pass = pm[1]
		}

		// Collect candidate URLs from both <a href> and plain text.
		var shareURLs []string
		var magnetURLs []string
		seenURL := map[string]bool{}
		addURL := func(u string) {
			u = strings.TrimRight(strings.TrimSpace(html.UnescapeString(u)), ".,;)]}》】")
			if u == "" || seenURL[u] {
				return
			}
			if re115Share.MatchString(u) {
				seenURL[u] = true
				shareURLs = append(shareURLs, u)
			} else if reMagnetLink.MatchString(u) {
				seenURL[u] = true
				magnetURLs = append(magnetURLs, u)
			}
		}

		msg.Find("a[href]").Each(func(_ int, a *goquery.Selection) {
			if href, ok := a.Attr("href"); ok {
				addURL(href)
			}
		})
		for _, m := range re115Share.FindAllString(text, -1) {
			addURL(m)
		}
		for _, m := range reMagnetLink.FindAllString(text, -1) {
			addURL(m)
		}

		for _, u := range shareURLs {
			finalURL := attachSharePassword(u, pass)
			out = append(out, ResourceHit{
				ID:      "115:" + normalizeShareKey(finalURL),
				Kind:    "115",
				Title:   title,
				URL:     finalURL,
				SizeStr: sizeStr,
				Source:  source,
				Date:    date,
			})
		}
		for _, m := range magnetURLs {
			hash := extractMagnetHash(m)
			if hash == "" {
				continue
			}
			out = append(out, ResourceHit{
				ID:      "magnet:" + hash,
				Kind:    "magnet",
				Title:   title,
				URL:     m,
				SizeStr: sizeStr,
				Source:  source,
				Date:    date,
			})
		}
	})
	return out
}

func extractTGTitle(text string) string {
	for _, rawLine := range strings.Split(text, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || line == "." || strings.HasPrefix(line, "http") || strings.HasPrefix(line, "magnet:") {
			continue
		}
		line = reTitlePrefix.ReplaceAllString(line, "")
		line = strings.TrimSpace(line)
		if len([]rune(line)) >= 2 {
			if len([]rune(line)) > 120 {
				return string([]rune(line)[:120])
			}
			return line
		}
	}
	return "115 分享资源"
}

func extractSizeStr(text string) string {
	if m := reSizeInline.FindStringSubmatch(text); m != nil {
		return m[1] + " " + strings.ToUpper(m[2])
	}
	return ""
}

func attachSharePassword(rawURL, pass string) string {
	if pass == "" || strings.Contains(strings.ToLower(rawURL), "password=") {
		return rawURL
	}
	sep := "?"
	if strings.Contains(rawURL, "?") {
		sep = "&"
	}
	return rawURL + sep + "password=" + url.QueryEscape(pass)
}

func normalizeShareKey(rawURL string) string {
	u, err := url.Parse(rawURL)
	if err != nil {
		return rawURL
	}
	return strings.Trim(u.Path, "/")
}

func extractMagnetHash(m string) string {
	if mm := reInfoHash.FindStringSubmatch(m); mm != nil {
		return strings.ToLower(mm[1])
	}
	return ""
}

// searchExternalPanSou optionally queries a self-hosted fish2018/pansou API endpoint.
func (r *Resources) searchExternalPanSou(ctx context.Context, baseURL, query string) ([]ResourceHit, error) {
	base := strings.TrimRight(baseURL, "/")
	target := base + "/api/search?kw=" + url.QueryEscape(query)
	if strings.Contains(base, "{q}") {
		target = strings.ReplaceAll(base, "{q}", url.QueryEscape(query))
	}
	body, err := r.fetchBytes(ctx, target, 2<<20)
	if err != nil {
		return nil, err
	}
	var payload struct {
		Data struct {
			MergedByType map[string][]struct {
				URL      string `json:"url"`
				Password string `json:"password"`
				Note     string `json:"note"`
				Datetime string `json:"datetime"`
				Source   string `json:"source"`
			} `json:"merged_by_type"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, err
	}
	var out []ResourceHit
	for typ, list := range payload.Data.MergedByType {
		kind := ""
		switch strings.ToLower(typ) {
		case "115":
			kind = "115"
		case "magnet":
			kind = "magnet"
		default:
			continue
		}
		for _, item := range list {
			u := strings.TrimSpace(item.URL)
			if u == "" {
				continue
			}
			if kind == "115" {
				u = attachSharePassword(u, strings.TrimSpace(item.Password))
			}
			title := strings.TrimSpace(item.Note)
			if title == "" {
				title = query
			}
			id := kind + ":" + u
			if kind == "115" {
				id = "115:" + normalizeShareKey(u)
			} else if h := extractMagnetHash(u); h != "" {
				id = "magnet:" + h
			}
			date := item.Datetime
			if len(date) >= 10 {
				date = date[:10]
			}
			src := "PanSou"
			if item.Source != "" {
				src = "PanSou · " + item.Source
			}
			out = append(out, ResourceHit{
				ID:     id,
				Kind:   kind,
				Title:  title,
				URL:    u,
				Source: src,
				Date:   date,
			})
		}
	}
	return out, nil
}

// --- Built-in Cloudflare-free BT direct searchers ---

func buildMagnet(hash, title string) string {
	h := strings.ToLower(strings.TrimSpace(hash))
	if len(h) < 32 || strings.Trim(h, "0") == "" {
		return ""
	}
	return "magnet:?xt=urn:btih:" + h + "&dn=" + url.QueryEscape(title)
}

func (r *Resources) searchBitSearch(ctx context.Context, query string) ([]ResourceHit, error) {
	body, err := r.fetchBytes(ctx, "https://bitsearch.to/api/v1/search?q="+url.QueryEscape(query), 1<<20)
	if err != nil {
		return nil, err
	}
	return parseBitSearchJSON(body)
}

func parseBitSearchJSON(body []byte) ([]ResourceHit, error) {
	var resp struct {
		Results []struct {
			InfoHash  string `json:"infohash"`
			Title     string `json:"title"`
			Size      int64  `json:"size"`
			Seeders   int    `json:"seeders"`
			CreatedAt string `json:"createdAt"`
		} `json:"results"`
	}
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, err
	}
	var out []ResourceHit
	for _, it := range resp.Results {
		mag := buildMagnet(it.InfoHash, it.Title)
		if mag == "" {
			continue
		}
		date := it.CreatedAt
		if len(date) >= 10 {
			date = date[:10]
		}
		out = append(out, ResourceHit{
			ID:      "magnet:" + strings.ToLower(it.InfoHash),
			Kind:    "magnet",
			Title:   strings.TrimSpace(it.Title),
			URL:     mag,
			Size:    it.Size,
			Seeders: it.Seeders,
			Source:  "BitSearch",
			Date:    date,
		})
		if len(out) >= 25 {
			break
		}
	}
	return out, nil
}

func (r *Resources) searchApiBay(ctx context.Context, query string) ([]ResourceHit, error) {
	body, err := r.fetchBytes(ctx, "https://apibay.org/q.php?q="+url.QueryEscape(query), 1<<20)
	if err != nil {
		return nil, err
	}
	return parseApiBayJSON(body)
}

func parseApiBayJSON(body []byte) ([]ResourceHit, error) {
	var rows []struct {
		Name     string `json:"name"`
		InfoHash string `json:"info_hash"`
		Seeders  string `json:"seeders"`
		Size     string `json:"size"`
		Added    string `json:"added"`
	}
	if err := json.Unmarshal(body, &rows); err != nil {
		return nil, err
	}
	var out []ResourceHit
	for _, row := range rows {
		mag := buildMagnet(row.InfoHash, row.Name)
		if mag == "" || strings.EqualFold(row.Name, "No results returned") {
			continue
		}
		sz, _ := strconv.ParseInt(row.Size, 10, 64)
		sd, _ := strconv.Atoi(row.Seeders)
		date := ""
		if ts, err := strconv.ParseInt(row.Added, 10, 64); err == nil && ts > 0 {
			date = time.Unix(ts, 0).Format("2006-01-02")
		}
		out = append(out, ResourceHit{
			ID:      "magnet:" + strings.ToLower(row.InfoHash),
			Kind:    "magnet",
			Title:   strings.TrimSpace(row.Name),
			URL:     mag,
			Size:    sz,
			Seeders: sd,
			Source:  "ApiBay",
			Date:    date,
		})
		if len(out) >= 25 {
			break
		}
	}
	return out, nil
}

func (r *Resources) searchNyaa(ctx context.Context, query string) ([]ResourceHit, error) {
	body, err := r.fetchBytes(ctx, "https://nyaa.si/?page=rss&q="+url.QueryEscape(query), 1<<20)
	if err != nil {
		return nil, err
	}
	return parseNyaaRSS(body)
}

func parseNyaaRSS(body []byte) ([]ResourceHit, error) {
	var rss struct {
		Items []struct {
			Title    string `xml:"title"`
			InfoHash string `xml:"infoHash"`
			Seeders  int    `xml:"seeders"`
			Size     string `xml:"size"`
			PubDate  string `xml:"pubDate"`
		} `xml:"channel>item"`
	}
	if err := xml.Unmarshal(body, &rss); err != nil {
		return nil, err
	}
	var out []ResourceHit
	for _, it := range rss.Items {
		mag := buildMagnet(it.InfoHash, it.Title)
		if mag == "" {
			continue
		}
		out = append(out, ResourceHit{
			ID:      "magnet:" + strings.ToLower(it.InfoHash),
			Kind:    "magnet",
			Title:   strings.TrimSpace(it.Title),
			URL:     mag,
			SizeStr: strings.TrimSpace(it.Size),
			Seeders: it.Seeders,
			Source:  "Nyaa",
			Date:    parseRSSDate(it.PubDate),
		})
		if len(out) >= 25 {
			break
		}
	}
	return out, nil
}

func (r *Resources) searchMikan(ctx context.Context, query string) ([]ResourceHit, error) {
	body, err := r.fetchBytes(ctx, "https://mikanani.me/RSS/Search?searchstr="+url.QueryEscape(query), 1<<20)
	if err != nil {
		return nil, err
	}
	return parseMikanRSS(body)
}

func parseMikanRSS(body []byte) ([]ResourceHit, error) {
	var rss struct {
		Items []struct {
			Title     string `xml:"title"`
			Link      string `xml:"link"`
			Enclosure struct {
				Length int64 `xml:"length,attr"`
			} `xml:"enclosure"`
			Torrent struct {
				PubDate string `xml:"pubDate"`
			} `xml:"torrent"`
		} `xml:"channel>item"`
	}
	if err := xml.Unmarshal(body, &rss); err != nil {
		return nil, err
	}
	var out []ResourceHit
	for _, it := range rss.Items {
		m := reMikanHash.FindStringSubmatch(it.Link)
		if m == nil {
			continue
		}
		hash := strings.ToLower(m[1])
		mag := buildMagnet(hash, it.Title)
		if mag == "" {
			continue
		}
		date := it.Torrent.PubDate
		if len(date) >= 10 {
			date = date[:10]
		}
		out = append(out, ResourceHit{
			ID:     "magnet:" + hash,
			Kind:   "magnet",
			Title:  strings.TrimSpace(it.Title),
			URL:    mag,
			Size:   it.Enclosure.Length,
			Source: "Mikan",
			Date:   date,
		})
		if len(out) >= 25 {
			break
		}
	}
	return out, nil
}

// searchTorznab supports Prowlarr / Jackett standard Torznab RSS endpoints.
func (r *Resources) searchTorznab(ctx context.Context, site ResourceSite, query string) ([]ResourceHit, error) {
	target := strings.ReplaceAll(site.Search, "{q}", url.QueryEscape(query))
	body, err := r.fetchBytes(ctx, target, 2<<20)
	if err != nil {
		return nil, err
	}
	var rss struct {
		Items []struct {
			Title     string `xml:"title"`
			Link      string `xml:"link"`
			Size      int64  `xml:"size"`
			PubDate   string `xml:"pubDate"`
			Enclosure struct {
				URL    string `xml:"url,attr"`
				Length int64  `xml:"length,attr"`
			} `xml:"enclosure"`
			Attrs []struct {
				Name  string `xml:"name,attr"`
				Value string `xml:"value,attr"`
			} `xml:"attr"`
		} `xml:"channel>item"`
	}
	if err := xml.Unmarshal(body, &rss); err != nil {
		return nil, err
	}
	var out []ResourceHit
	for _, it := range rss.Items {
		var mag, hash string
		var seeders int
		for _, a := range it.Attrs {
			switch strings.ToLower(a.Name) {
			case "magneturl":
				mag = a.Value
			case "infohash":
				hash = a.Value
			case "seeders":
				seeders, _ = strconv.Atoi(a.Value)
			}
		}
		if mag == "" && strings.HasPrefix(strings.ToLower(it.Link), "magnet:") {
			mag = it.Link
		}
		if mag == "" && strings.HasPrefix(strings.ToLower(it.Enclosure.URL), "magnet:") {
			mag = it.Enclosure.URL
		}
		if mag == "" && hash != "" {
			mag = buildMagnet(hash, it.Title)
		}
		if mag == "" {
			continue
		}
		h := extractMagnetHash(mag)
		if h == "" {
			continue
		}
		sz := it.Size
		if sz == 0 {
			sz = it.Enclosure.Length
		}
		out = append(out, ResourceHit{
			ID:      "magnet:" + h,
			Kind:    "magnet",
			Title:   strings.TrimSpace(it.Title),
			URL:     mag,
			Size:    sz,
			Seeders: seeders,
			Source:  site.Name,
			Date:    parseRSSDate(it.PubDate),
		})
		if len(out) >= 30 {
			break
		}
	}
	return out, nil
}

func parseRSSDate(raw string) string {
	for _, layout := range []string{time.RFC1123Z, time.RFC1123, time.RFC3339} {
		if t, err := time.Parse(layout, strings.TrimSpace(raw)); err == nil {
			return t.Format("2006-01-02")
		}
	}
	return ""
}

func dedupeHits(batches [][]ResourceHit) []ResourceHit {
	seen := map[string]bool{}
	out := make([]ResourceHit, 0, 64)
	for _, batch := range batches {
		for _, item := range batch {
			key := item.ID
			if key == "" {
				key = item.URL
			}
			if seen[key] {
				continue
			}
			seen[key] = true
			out = append(out, item)
		}
	}
	// Put 115 shares first, then higher seeders, preserving source order within ties.
	sort.SliceStable(out, func(i, j int) bool {
		if (out[i].Kind == "115") != (out[j].Kind == "115") {
			return out[i].Kind == "115"
		}
		return out[i].Seeders > out[j].Seeders
	})
	return out
}
