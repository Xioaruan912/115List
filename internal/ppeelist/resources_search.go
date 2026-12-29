package ppeelist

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
	"unicode"

	"github.com/PuerkitoBio/goquery"
)

// ResourceHit is a unified direct-search result (115 share transfer or magnet offline download).
type ResourceHit struct {
	ID         string   `json:"id"`
	Kind       string   `json:"kind"` // "115" | "magnet"
	Title      string   `json:"title"`
	URL        string   `json:"url"`
	Size       int64    `json:"size,omitempty"`
	SizeStr    string   `json:"size_str,omitempty"`
	Seeders    int      `json:"seeders,omitempty"`
	Source     string   `json:"source"`
	Date       string   `json:"date,omitempty"`
	Tags         []string `json:"tags,omitempty"`
	Cover        string   `json:"cover,omitempty"`
	Owned        string   `json:"owned,omitempty"`
	QualityScore int      `json:"quality_score,omitempty"`
	shareTitle   string   // internal: verified title from 115 share snap
}

// SourceStatus reports how each direct-search source answered a query.
type SourceStatus struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Count int    `json:"count"`
	Error string `json:"error,omitempty"`
}

// LibraryMatch notes a title already present in the user's media library so
// ResourceFinder can warn before saving a duplicate copy.
type LibraryMatch struct {
	Name   string `json:"name"`
	Path   string `json:"path"`
	Title  string `json:"title,omitempty"`
	Year   int    `json:"year,omitempty"`
	Season int    `json:"season,omitempty"`
}

// SearchResult is returned by POST /api/tgvio/resources/search.
type SearchResult struct {
	Items     []ResourceHit  `json:"items"`
	Sources   []SourceStatus `json:"sources"`
	AltQuery  string         `json:"alt_query,omitempty"`
	InLibrary []LibraryMatch `json:"in_library,omitempty"`
}

// DefaultPanSouChannels are verified public Telegram channels sharing 115 links & magnets.
// Kept to 5 high-ROI channels to stay well below Telegram's per-IP burst limit.
var DefaultPanSouChannels = []string{
	"Channel_Shares_115",
	"QukanMovie",
	"gimy115iso",
	"yeqingjie_GJG666",
	"Lsp115",
	"vip115hot",
}

type cachedSearch struct {
	res      SearchResult
	at       time.Time
	hasError bool
}

type cachedShareSnap struct {
	alive        bool
	title        string
	size         int64
	resolvedPass string
	at           time.Time
}

var (
	resourceSearchCache sync.Map // cacheKey -> cachedSearch
	shareSnapCache      sync.Map // "code:pass" -> cachedShareSnap
	re115Share          = regexp.MustCompile(`(?i)(?:https?://)?(?:[\w-]+\.)?(?:115(?:cdn|an|vod)?\.com|anxia\.com)/s/([A-Za-z0-9]+)(?:\?[^\s"'<>#]*)?`)
	re115ShareURLPass   = regexp.MustCompile(`(?i)(?:password|pwd|receive_code)=([A-Za-z0-9]{4})(?:[^A-Za-z0-9]|$)`)
	re115ShareTailPass  = regexp.MustCompile(`^#([A-Za-z0-9]{4})(?:[^A-Za-z0-9]|$)`)
	reShareCode         = regexp.MustCompile("(?i)(?:提取码|访问码|取码|密码|口令|receive_code|password|pwd|code)[\\s:：=`\"'*「『【\\[(\\x{3000}]*([A-Za-z0-9]{4})(?:[^A-Za-z0-9]|$)")
	reOtherPan          = regexp.MustCompile(`(?i)pan\.(?:baidu|quark)\.com|aliyundrive\.com|alipan\.com|pan\.xunlei\.com|cloud\.189\.cn|drive\.uc\.cn`)
	reMagnetLink        = regexp.MustCompile(`(?i)magnet:\?[^\s"'<>]*xt=urn:btih:([a-z0-9]{32,40})[^\s"'<>]*`)
	reInfoHash          = regexp.MustCompile(`(?i)xt=urn:btih:([a-z0-9]{32,40})`)
	reMikanHash         = regexp.MustCompile(`(?i)/Episode/([a-f0-9]{40})`)
	reSizeInline        = regexp.MustCompile(`(?i)(\d+(?:\.\d+)?)\s*(TB|GB|MB|KB|TiB|GiB|MiB|KiB|T|G|M)\b`)
	reTitlePrefix       = regexp.MustCompile(`^(?:名称|片名|标题|资源名称|电影|剧集)\s*[:：]\s*`)
	reSplitTokens       = regexp.MustCompile(`[^\p{L}\p{N}]+`)
	reQuerySeasonSuffix = regexp.MustCompile(`(?i)[\s._·\-]*(?:第\s*([0-9一二三四五六七八九十]{1,3})\s*季|season\s*(\d{1,2})|\bS(\d{1,2}))\s*$`)
	reQueryTrailingNum  = regexp.MustCompile(`^(\p{Han}{2,})\s*([1-9]|1[0-9]|20)$`)
	reMultiSeasonRange  = regexp.MustCompile(`(?i)\bS(\d{1,2})\s*[-~至到]\s*S?(\d{1,2})\b|第?\s*([0-9一二三四五六七八九十]{1,3})\s*季?\s*[-~至到]\s*第?\s*([0-9一二三四五六七八九十]{1,3})\s*季`)
	reAllSeasonsPack    = regexp.MustCompile(`(?i)全\s*([0-9一二三四五六七八九十两]{1,3})\s*季|([0-9一二三四五六七八九十两]{1,3})\s*季全|全集|合集|complete|多季`)
	reSpamTitle         = regexp.MustCompile(`(?i)ai成人|成人短剧|无能的丈夫|澳门赌场|新葡京|威尼斯人|太阳城|博彩|棋牌|在线发牌|色情|av女优|\bxxx\b|\bporn\b`)
)

// SearchTarget narrows direct resource search to a specific TMDB work when known.
type SearchTarget struct {
	Kind          string   `json:"kind,omitempty"` // "movie" | "tv"
	ID            int      `json:"id,omitempty"`
	Title         string   `json:"title,omitempty"`
	Original      string   `json:"original,omitempty"`
	English       string   `json:"english,omitempty"`
	Aliases       []string `json:"aliases,omitempty"`
	Year          int      `json:"year,omitempty"`
	StrictSubject bool     `json:"strict_subject,omitempty"`
}

// Search runs all enabled direct-search engines concurrently.
func (r *Resources) Search(ctx context.Context, query string) (SearchResult, error) {
	return r.SearchWithTarget(ctx, query, SearchTarget{})
}

// SearchWithAlt runs all enabled direct-search engines concurrently, using altQuery
// (typically the TMDB English/original title) for international BT engines and relevance matching.
func (r *Resources) SearchWithAlt(ctx context.Context, query, altQuery string) (SearchResult, error) {
	return r.SearchWithTarget(ctx, query, SearchTarget{English: strings.TrimSpace(altQuery)})
}

// SearchWithTarget runs all enabled direct-search engines concurrently, expanding aliases
// and enforcing work-title/year/kind relevance when target.StrictSubject is set.
func (r *Resources) SearchWithTarget(ctx context.Context, query string, target SearchTarget) (SearchResult, error) {
	q := strings.TrimSpace(query)
	alt := strings.TrimSpace(target.English)
	if strings.EqualFold(q, alt) {
		alt = ""
	}
	if q == "" {
		return SearchResult{Items: []ResourceHit{}, Sources: []SourceStatus{}}, nil
	}
	cfg := r.Config()
	if !cfg.Enabled {
		return SearchResult{}, fmt.Errorf("resource search is off")
	}

	var cleanAliases []string
	seenAlias := map[string]bool{strings.ToLower(q): true}
	for _, a := range target.Aliases {
		a = strings.TrimSpace(a)
		if a == "" || seenAlias[strings.ToLower(a)] {
			continue
		}
		seenAlias[strings.ToLower(a)] = true
		cleanAliases = append(cleanAliases, a)
		if len(cleanAliases) >= 2 {
			break
		}
	}
	target.Aliases = cleanAliases

	cacheKey := strings.Join([]string{
		strings.ToLower(q),
		strings.ToLower(alt),
		target.Kind,
		strconv.Itoa(target.ID),
		strconv.Itoa(target.Year),
		strconv.FormatBool(target.StrictSubject),
		strings.ToLower(strings.Join(target.Aliases, ",")),
		cfg.searchFingerprint(),
	}, "|")
	if v, ok := resourceSearchCache.Load(cacheKey); ok {
		entry := v.(cachedSearch)
		ttl := 5 * time.Minute
		if entry.hasError {
			ttl = 30 * time.Second
		}
		if time.Since(entry.at) < ttl {
			return entry.res, nil
		}
	}

	searchCtx, cancel := context.WithTimeout(ctx, 11*time.Second)
	defer cancel()

	// English/ASCII query for international engines (ApiBay strips non-ASCII and returns Top 100!).
	asciiQuery := ""
	if hasASCIIWord(q) {
		asciiQuery = q
	} else if hasASCIIWord(alt) {
		asciiQuery = alt
	}
	baseQ, wantSeason := splitSeasonQuery(q)
	shortSingleASCII := target.StrictSubject && asciiQuery != "" && !strings.Contains(asciiQuery, " ") && len(asciiQuery) <= 12
	intlQueries := []string{}
	if asciiQuery != "" {
		if shortSingleASCII {
			if target.Kind == "tv" {
				intlQueries = append(intlQueries, fmt.Sprintf("%s S%02d", asciiQuery, max(1, wantSeason)))
			}
			if target.Year > 0 {
				intlQueries = append(intlQueries, fmt.Sprintf("%s %d", asciiQuery, target.Year))
			}
			if len(intlQueries) == 0 {
				intlQueries = append(intlQueries, asciiQuery)
			}
		} else {
			intlQueries = append(intlQueries, asciiQuery)
		}
	}
	// PanSou queries: primary query, base season query, plus up to 2 CJK aliases (e.g. "毒楼").
	pansouQueries := []string{q}
	if baseQ != "" && !strings.EqualFold(baseQ, q) {
		pansouQueries = append(pansouQueries, baseQ)
	}
	for _, a := range target.Aliases {
		if wantSeason > 0 {
			pansouQueries = append(pansouQueries, a)
		} else {
			pansouQueries = append(pansouQueries, a)
		}
	}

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
				var (
					pmu     sync.Mutex
					allHits []ResourceHit
					lastErr error
					pwg     sync.WaitGroup
				)
				for _, pq := range pansouQueries {
					pq := pq
					pwg.Add(1)
					go func() {
						defer pwg.Done()
						h, e := r.searchPanSou(c, pq, channels, extURL)
						if e == nil {
							h = filterRelevantHitsForTarget(h, q, alt, baseQ, wantSeason, target)
						}
						pmu.Lock()
						if len(h) > 0 {
							allHits = append(allHits, h...)
						}
						if e != nil {
							lastErr = e
						}
						pmu.Unlock()
					}()
				}
				pwg.Wait()
				if lastErr != nil && len(allHits) == 0 {
					return nil, lastErr
				}
				allHits = r.verify115SharesForTarget(c, allHits, q, alt, baseQ, wantSeason, target)
				return allHits, nil
			},
		})
	}
	if cfg.BTEnabled() {
		tasks = append(tasks,
			task{id: "mikan", name: "Mikan", fn: func(c context.Context) ([]ResourceHit, error) {
				hits, err := r.searchMikan(c, q)
				if err != nil {
					return nil, err
				}
				return filterRelevantHitsForTarget(hits, q, alt, baseQ, wantSeason, target), nil
			}},
			task{id: "nyaa", name: "Nyaa", fn: func(c context.Context) ([]ResourceHit, error) {
				hits, err := r.searchNyaa(c, q)
				if err == nil {
					hits = filterRelevantHitsForTarget(hits, q, alt, baseQ, wantSeason, target)
				}
				if len(hits) == 0 && len(intlQueries) > 0 {
					for _, iq := range intlQueries {
						if strings.EqualFold(iq, q) {
							continue
						}
						if altHits, altErr := r.searchNyaa(c, iq); altErr == nil {
							hits = append(hits, filterRelevantHitsForTarget(altHits, q, alt, baseQ, wantSeason, target)...)
							err = nil
						}
					}
				}
				return hits, err
			}},
			task{id: "bitsearch", name: "BitSearch", fn: func(c context.Context) ([]ResourceHit, error) {
				hits, err := r.searchBitSearch(c, q)
				if err == nil {
					hits = filterRelevantHitsForTarget(hits, q, alt, baseQ, wantSeason, target)
				}
				if baseQ != "" && len(hits) < 5 {
					if baseHits, berr := r.searchBitSearch(c, baseQ); berr == nil {
						hits = append(hits, filterRelevantHitsForTarget(baseHits, q, alt, baseQ, wantSeason, target)...)
						err = nil
					}
				}
				if len(target.Aliases) > 0 && len(hits) < 8 {
					if aliasHits, aerr := r.searchBitSearch(c, target.Aliases[0]); aerr == nil {
						hits = append(hits, filterRelevantHitsForTarget(aliasHits, q, alt, baseQ, wantSeason, target)...)
						err = nil
					}
				}
				if len(hits) < 8 && len(intlQueries) > 0 {
					for _, iq := range intlQueries {
						if strings.EqualFold(iq, q) {
							continue
						}
						if altHits, altErr := r.searchBitSearch(c, iq); altErr == nil {
							hits = append(hits, filterRelevantHitsForTarget(altHits, q, alt, baseQ, wantSeason, target)...)
							err = nil
						}
					}
				}
				return hits, err
			}},
			task{id: "apibay", name: "ApiBay", fn: func(c context.Context) ([]ResourceHit, error) {
				if len(intlQueries) == 0 {
					// ApiBay strips non-ASCII characters and returns PirateBay Top 100 garbage.
					return nil, nil
				}
				var hits []ResourceHit
				var lastErr error
				for _, iq := range intlQueries {
					h, err := r.searchApiBay(c, iq)
					if err != nil {
						lastErr = err
						continue
					}
					hits = append(hits, filterRelevantHitsForTarget(h, q, alt, baseQ, wantSeason, target)...)
				}
				if len(hits) < 3 && shortSingleASCII {
					if h, err := r.searchApiBay(c, asciiQuery); err == nil {
						hits = append(hits, filterRelevantHitsForTarget(h, q, alt, baseQ, wantSeason, target)...)
					}
				}
				if len(hits) == 0 && lastErr != nil {
					return nil, lastErr
				}
				return hits, nil
			}},
			task{id: "knaben", name: "Knaben", fn: func(c context.Context) ([]ResourceHit, error) {
				if len(intlQueries) == 0 {
					return nil, nil
				}
				var hits []ResourceHit
				var lastErr error
				for _, iq := range intlQueries {
					h, err := r.searchKnaben(c, iq)
					if err != nil {
						lastErr = err
						continue
					}
					hits = append(hits, filterRelevantHitsForTarget(h, q, alt, baseQ, wantSeason, target)...)
				}
				if len(hits) == 0 && lastErr != nil {
					return nil, lastErr
				}
				return hits, nil
			}},
			task{id: "dmhy", name: "动漫花园", fn: func(c context.Context) ([]ResourceHit, error) {
				hits, err := r.searchDMHY(c, q)
				if err != nil {
					return nil, err
				}
				return filterRelevantHitsForTarget(hits, q, alt, baseQ, wantSeason, target), nil
			}},
			task{id: "torrentscsv", name: "Torrents-CSV", fn: func(c context.Context) ([]ResourceHit, error) {
				if len(intlQueries) == 0 {
					return nil, nil
				}
				var hits []ResourceHit
				var lastErr error
				for _, iq := range intlQueries {
					h, err := r.searchTorrentsCSV(c, iq)
					if err != nil {
						lastErr = err
						continue
					}
					hits = append(hits, filterRelevantHitsForTarget(h, q, alt, baseQ, wantSeason, target)...)
				}
				if len(hits) == 0 && lastErr != nil {
					return nil, lastErr
				}
				return hits, nil
			}},
		)
	}
	for _, site := range cfg.Sites {
		if site.Enabled && site.Reader == "torznab" {
			s := site
			tasks = append(tasks, task{
				id:   s.ID,
				name: s.Name,
				fn: func(c context.Context) ([]ResourceHit, error) {
					hits, err := r.searchTorznab(c, s, q)
					if err != nil {
						return nil, err
					}
					return filterRelevantHitsForTarget(hits, q, alt, baseQ, wantSeason, target), nil
				},
			})
		}
	}

	statuses := make([]SourceStatus, len(tasks))
	batches := make([][]ResourceHit, len(tasks))
	anyErr := false
	var errMu sync.Mutex
	var wg sync.WaitGroup
	for i, t := range tasks {
		wg.Add(1)
		go func(idx int, t task) {
			defer wg.Done()
			taskTimeout := 5 * time.Second
			if t.id == "pansou" {
				taskTimeout = 9500 * time.Millisecond
			} else if t.id == "apibay" || t.id == "knaben" || t.id == "torrentscsv" {
				taskTimeout = 3500 * time.Millisecond
			}
			tctx, tcancel := context.WithTimeout(searchCtx, taskTimeout)
			defer tcancel()
			items, err := t.fn(tctx)
			st := SourceStatus{ID: t.id, Name: t.name, Count: len(items)}
			if err != nil {
				st.Error = shortError(err)
				errMu.Lock()
				anyErr = true
				errMu.Unlock()
			}
			statuses[idx] = st
			batches[idx] = items
		}(i, t)
	}
	wg.Wait()

	merged := dedupeHits(batches)
	res := SearchResult{Items: merged, Sources: statuses, AltQuery: asciiQuery}
	if len(merged) > 0 || !anyErr {
		resourceSearchCache.Store(cacheKey, cachedSearch{res: res, at: time.Now(), hasError: anyErr})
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
	sem := make(chan struct{}, 6)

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
			chCtx, chCancel := context.WithTimeout(ctx, 3500*time.Millisecond)
			body, err := r.fetchBytes(chCtx, target, 1<<20)
			chCancel()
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
		hasOtherPan := reOtherPan.MatchString(text)
		globalPass := ""
		if !hasOtherPan {
			if pm := reShareCode.FindStringSubmatch(text); pm != nil {
				globalPass = pm[1]
			}
		}

		// Collect candidate URLs from both <a href> and plain text.
		type shareCandidate struct {
			code string
			pass string
			url  string
		}
		var shares []shareCandidate
		var magnetURLs []string
		seenShare := map[string]bool{}
		seenMag := map[string]bool{}

		addURL := func(raw string) {
			u := cleanCandidateURL(raw)
			if u == "" {
				return
			}
			if m := re115Share.FindStringSubmatch(u); m != nil {
				code := m[1]
				pass := extractPassFromShareURL(u)
				if pass == "" {
					pass = findNearbySharePassword(text, code, globalPass)
				}
				finalURL := canonicalShareURL(code, pass)
				key := strings.ToLower(code) + ":" + strings.ToLower(pass)
				if seenShare[key] {
					return
				}
				seenShare[key] = true
				shares = append(shares, shareCandidate{code: code, pass: pass, url: finalURL})
			} else if reMagnetLink.MatchString(u) {
				if seenMag[u] {
					return
				}
				seenMag[u] = true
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

		for _, sc := range shares {
			out = append(out, ResourceHit{
				ID:      "115:" + strings.ToLower(sc.code),
				Kind:    "115",
				Title:   title,
				URL:     sc.url,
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

func cleanCandidateURL(u string) string {
	u = html.UnescapeString(strings.TrimSpace(u))
	// Keep #xxxx only if it's a 4-char share code tail; strip trailing bare # or punctuation.
	if idx := strings.Index(u, "#"); idx >= 0 {
		tail := u[idx:]
		if !re115ShareTailPass.MatchString(tail) {
			u = u[:idx]
		}
	}
	u = strings.TrimRight(u, ".,;)]}》】&#?")
	if u != "" && !strings.Contains(u, "://") && !strings.HasPrefix(strings.ToLower(u), "magnet:") && re115Share.MatchString(u) {
		u = "https://" + u
	}
	return u
}

func extractPassFromShareURL(rawURL string) string {
	if m := re115ShareURLPass.FindStringSubmatch(rawURL); m != nil {
		return m[1]
	}
	if idx := strings.Index(rawURL, "#"); idx >= 0 {
		if m := re115ShareTailPass.FindStringSubmatch(rawURL[idx:]); m != nil {
			return m[1]
		}
	}
	return ""
}

// findNearbySharePassword looks for a 4-character password on the same line or immediately
// after the 115 share code in the TG post, avoiding stealing a Baidu/Quark password.
func findNearbySharePassword(text, code, fallback string) string {
	idx := strings.Index(text, code)
	if idx >= 0 {
		end := idx + len(code) + 120
		if end > len(text) {
			end = len(text)
		}
		window := text[idx:end]
		// Stop before another netdisk link if one starts soon after.
		if other := reOtherPan.FindStringIndex(window); other != nil {
			window = window[:other[0]]
		}
		if pm := reShareCode.FindStringSubmatch(window); pm != nil {
			return pm[1]
		}
	}
	return fallback
}

func canonicalShareURL(code, pass string) string {
	base := "https://115cdn.com/s/" + code
	if pass != "" {
		return base + "?password=" + url.QueryEscape(pass)
	}
	return base
}

func parse115CodePass(rawURL string) (code, pass string, ok bool) {
	m := re115Share.FindStringSubmatch(rawURL)
	if m == nil {
		return "", "", false
	}
	return m[1], extractPassFromShareURL(rawURL), true
}

// verify115Shares checks candidate 115 share links via 115's public unauthenticated
// share/snap endpoint (never touching the user's 115 cookie/account), dropping cancelled,
// expired, wrong-password, or unrelated shares while enriching file sizes.
func (r *Resources) verify115Shares(ctx context.Context, hits []ResourceHit, query, altQuery, baseQuery string, wantSeason int) []ResourceHit {
	return r.verify115SharesForTarget(ctx, hits, query, altQuery, baseQuery, wantSeason, SearchTarget{})
}

func (r *Resources) verify115SharesForTarget(ctx context.Context, hits []ResourceHit, query, altQuery, baseQuery string, wantSeason int, target SearchTarget) []ResourceHit {
	if len(hits) == 0 {
		return hits
	}
	type checkItem struct {
		idx  int
		code string
		pass string
	}
	var toCheck []checkItem
	seenPair := map[string]bool{}
	for i, h := range hits {
		if h.Kind != "115" {
			continue
		}
		code, pass, ok := parse115CodePass(h.URL)
		if !ok {
			continue
		}
		pair := strings.ToLower(code) + ":" + pass
		if seenPair[pair] {
			continue
		}
		seenPair[pair] = true
		toCheck = append(toCheck, checkItem{idx: i, code: code, pass: pass})
		if len(toCheck) >= 16 {
			break
		}
	}

	results := make(map[string]cachedShareSnap, len(toCheck))
	var resMu sync.Mutex
	var wg sync.WaitGroup
	sem := make(chan struct{}, 6)

	for _, item := range toCheck {
		pair := strings.ToLower(item.code) + ":" + item.pass
		if v, ok := shareSnapCache.Load(pair); ok {
			snap := v.(cachedShareSnap)
			if time.Since(snap.at) < 30*time.Minute {
				resMu.Lock()
				results[pair] = snap
				resMu.Unlock()
				continue
			}
		}
		wg.Add(1)
		go func(it checkItem, pairKey string) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				return
			}
			snap, known := r.probe115ShareSnap(ctx, it.code, it.pass)
			if !known {
				return
			}
			shareSnapCache.Store(pairKey, snap)
			resMu.Lock()
			results[pairKey] = snap
			resMu.Unlock()
		}(item, pair)
	}
	wg.Wait()

	out := make([]ResourceHit, 0, len(hits))
	for _, h := range hits {
		if h.Kind != "115" {
			out = append(out, h)
			continue
		}
		code, pass, ok := parse115CodePass(h.URL)
		if !ok {
			continue
		}
		pair := strings.ToLower(code) + ":" + pass
		snap, checked := results[pair]
		if checked {
			if !snap.alive {
				continue
			}
			if snap.resolvedPass != "" && snap.resolvedPass != pass {
				h.URL = canonicalShareURL(code, snap.resolvedPass)
			}
			if snap.size > 0 && h.Size == 0 {
				h.Size = snap.size
			}
			if snap.size > 0 && h.SizeStr == "" {
				h.SizeStr = formatShareSize(snap.size)
			}
			if snap.title != "" {
				h.shareTitle = snap.title
				// If the actual 115 share has a concrete non-generic title that contradicts
				// the search query (e.g. a multi-movie TG digest post), drop it — unless it's the
				// parent series title for a season query ("庆余年" for "庆余年 第二季").
				if isConcreteTitle(snap.title) && !matchesTargetForSeason(snap.title, query, altQuery, baseQuery, wantSeason, target) {
					keepParentSeries := baseQuery != "" && matchesQuery(snap.title, baseQuery) && (SeasonOf(snap.title) == 0 || SeasonOf(snap.title) == wantSeason)
					if !keepParentSeries {
						continue
					}
				}
			}
		}
		out = append(out, h)
	}
	return out
}

func formatShareSize(sz int64) string {
	if sz <= 0 {
		return ""
	}
	const giB = 1024 * 1024 * 1024
	if sz >= giB {
		return fmt.Sprintf("%.2f GB", float64(sz)/float64(giB))
	}
	return fmt.Sprintf("%.1f MB", float64(sz)/(1024*1024))
}

func (r *Resources) probe115ShareSnap(ctx context.Context, code, pass string) (cachedShareSnap, bool) {
	reqCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	snapURL := fmt.Sprintf("https://webapi.115.com/share/snap?share_code=%s&receive_code=%s&offset=0&limit=1",
		url.QueryEscape(code), url.QueryEscape(pass))
	body, err := r.fetchBytes(reqCtx, snapURL, 128<<10)
	if err != nil {
		return cachedShareSnap{}, false
	}
	snap, errno, ok := parse115ShareSnapJSON(body)
	if !ok {
		return cachedShareSnap{}, false
	}
	if !snap.alive && errno == 4100008 && pass != "" {
		for _, alt := range []string{strings.ToLower(pass), strings.ToUpper(pass)} {
			if alt == pass {
				continue
			}
			retryURL := fmt.Sprintf("https://webapi.115.com/share/snap?share_code=%s&receive_code=%s&offset=0&limit=1",
				url.QueryEscape(code), url.QueryEscape(alt))
			if b2, err2 := r.fetchBytes(reqCtx, retryURL, 128<<10); err2 == nil {
				if s2, _, ok2 := parse115ShareSnapJSON(b2); ok2 && s2.alive {
					s2.resolvedPass = alt
					s2.at = time.Now()
					return s2, true
				}
			}
		}
	}
	if !snap.alive && errno == 4100012 && pass == "" {
		// Share exists and merely requires a password; keep it so user can input code if needed.
		return cachedShareSnap{alive: true, at: time.Now()}, true
	}
	snap.resolvedPass = pass
	snap.at = time.Now()
	return snap, true
}

func parse115ShareSnapJSON(body []byte) (cachedShareSnap, int, bool) {
	return parse115ShareSnapJSONAt(body, time.Now())
}

func parse115ShareSnapJSONAt(body []byte, now time.Time) (cachedShareSnap, int, bool) {
	var resp struct {
		State bool   `json:"state"`
		Errno int    `json:"errno"`
		Error string `json:"error"`
		Data  struct {
			Count     int `json:"count"`
			Shareinfo struct {
				ShareTitle   string          `json:"share_title"`
				FileSize     json.RawMessage `json:"file_size"`
				ShareState   json.RawMessage `json:"share_state"`
				ExpireTime   json.RawMessage `json:"expire_time"`
				ForbidReason string          `json:"forbid_reason"`
			} `json:"shareinfo"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &resp); err != nil {
		return cachedShareSnap{}, 0, false
	}
	if !resp.State {
		return cachedShareSnap{alive: false}, resp.Errno, true
	}
	// 115 still returns state=true and count>0 with a populated file list even
	// after a share expires (e.g. share_state=7, forbid_reason="链接已过期").
	if strings.TrimSpace(resp.Data.Shareinfo.ForbidReason) != "" {
		return cachedShareSnap{alive: false}, resp.Errno, true
	}
	if st := parseFlexInt64(resp.Data.Shareinfo.ShareState); st != 0 && st != 1 {
		return cachedShareSnap{alive: false}, resp.Errno, true
	}
	if exp := parseFlexInt64(resp.Data.Shareinfo.ExpireTime); exp > 0 && exp <= now.Unix() {
		return cachedShareSnap{alive: false}, resp.Errno, true
	}
	sz := parseFlexInt64(resp.Data.Shareinfo.FileSize)
	return cachedShareSnap{
		alive: true,
		title: strings.TrimSpace(resp.Data.Shareinfo.ShareTitle),
		size:  sz,
	}, 0, true
}

func parseFlexInt64(raw json.RawMessage) int64 {
	s := strings.Trim(strings.TrimSpace(string(raw)), `"`)
	if s == "" || s == "null" {
		return 0
	}
	n, _ := strconv.ParseInt(s, 10, 64)
	return n
}

func isConcreteTitle(title string) bool {
	cleaned := strings.TrimSpace(title)
	if len([]rune(cleaned)) < 2 {
		return false
	}
	low := strings.ToLower(cleaned)
	for _, generic := range []string{"4k", "1080p", "2160p", "remux", "bluray", "web-dl", "movie", "movies", "video", "视频", "电影", "剧集", "合集", "新建文件夹"} {
		if low == generic {
			return false
		}
	}
	// Require at least 2 CJK runes or 4 ASCII letters to treat share_title as a specific work title.
	cjk, ascii := 0, 0
	for _, r := range cleaned {
		if unicode.Is(unicode.Han, r) {
			cjk++
		} else if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') {
			ascii++
		}
	}
	return cjk >= 2 || ascii >= 4
}

func extractTGTitle(text string) string {
	for _, rawLine := range strings.Split(text, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || line == "." || strings.HasPrefix(line, "http") || strings.HasPrefix(line, "magnet:") {
			continue
		}
		line = stripEmojiSymbols(line)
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

// stripEmojiSymbols removes decorative emoji/variation selectors from TG post titles
// to keep the cinema UI clean and free of visual clutter.
func stripEmojiSymbols(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		if r == 0xfe0f || r == 0x200d || (r >= 0x1f300 && r <= 0x1faff) || (r >= 0x2600 && r <= 0x27bf) {
			continue
		}
		b.WriteRune(r)
	}
	return strings.TrimSpace(spaces.ReplaceAllString(b.String(), " "))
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

// --- Query relevance filtering & ASCII/Latin detection ---

// hasASCIIWord reports whether s contains at least one Latin word (>=2 ASCII letters)
// and is suitable for English-only indexers like ApiBay.
func hasASCIIWord(s string) bool {
	run := 0
	for _, r := range s {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') {
			run++
			if run >= 2 {
				return true
			}
		} else {
			run = 0
		}
	}
	return false
}

// IsLatinTitle reports whether a TMDB title is predominantly Latin/ASCII (good for English BT engines).
func IsLatinTitle(s string) bool {
	if !hasASCIIWord(s) {
		return false
	}
	for _, r := range s {
		if unicode.Is(unicode.Han, r) || unicode.Is(unicode.Hiragana, r) || unicode.Is(unicode.Katakana, r) || unicode.Is(unicode.Hangul, r) {
			return false
		}
	}
	return true
}

var (
	reWorkCutMarker   = regexp.MustCompile(`(?i)(?:^|[\s._\-\[(|/])(?:s\d{1,2}[ ._-]?e\d{1,4}|s\d{1,2}(?:[\s._\-|/]|$)|season[ ._-]*\d+|ep?\d{1,4}(?:[\s._\-~|/]|$)|\d{1,2}x\d{2,3}|第\s*[0-9一二三四五六七八九十]+\s*[集话話期季]|更新\s*\d+|全\s*\d+\s*集|\b(?:2160|1080|720|576|480)[pi]\b|\b(?:4k|uhd|web[- ]?dl|webrip|blu[- ]?ray|bdrip|remux|hdtv|dvdrip|brrip|hdrip|tc|ts)\b)`)
	reEpisodeMarker   = regexp.MustCompile(`(?i)(?:^|[^a-z0-9])(?:s\d{1,2}[ ._-]?e\d{1,4}|\d{1,2}x\d{2,3}|ep[ ._-]?\d{1,4})(?:[^a-z0-9]|$)`)
	reTVPackMarker    = regexp.MustCompile(`(?i)(?:^|[^a-z0-9])(?:s\d{1,2}[ ._-]?e\d{1,4}|s\d{1,2}(?:[\s._\-|/]|$)|season[ ._-]*\d+|\d{1,2}x\d{2,3}|ep[ ._-]?\d{1,4}|第\s*[0-9一二三四五六七八九十]+\s*[集话話期季]|更新\s*\d+|全\s*[0-9一二三四五六七八九十]+\s*[集季]|complete)(?:[^a-z0-9]|$)`)
	reIntroPrefix     = regexp.MustCompile(`^\s*(?:(?:19|20)\d{2}\s*(?:年)?\s*)?(?:韩国|日本|美国|欧美|英国|法国|德国|泰国|国产|大陆|内地|香港|台湾|华语|日韩)?[^\s《【\[]{0,10}?([《【\[])`)
	reLeadingTagStrip = regexp.MustCompile(`^\s*(?:[\[【][^\]】]*[\]】]\s*)+`)
	reExplicitYear    = regexp.MustCompile(`(?:^|[^\d])((?:19|20)\d{2})(?:[^\dpPiI]|$)`)
	reTrailSegYear    = regexp.MustCompile(`[\s._\-（(]*((?:19|20)\d{2})[)）]?$`)
	reBookQuoteTitle  = regexp.MustCompile(`《([^》]{1,60})》`)
	reSegSplit        = regexp.MustCompile(`[/|《》\[\]【】｜│]+`)
)

func extractExplicitReleaseYear(title string) int {
	// Mask resolutions/codecs so numbers never confuse year extraction.
	masked := reEpisodeMarker.ReplaceAllString(title, " ")
	for _, m := range reExplicitYear.FindAllStringSubmatch(masked, -1) {
		y, err := strconv.Atoi(m[1])
		if err == nil && y >= 1920 && y <= 2035 {
			return y
		}
	}
	return 0
}

func extractPreEpisodeTitle(releaseTitle string) string {
	s := strings.TrimSpace(releaseTitle)
	if m := reEpisodeMarker.FindStringSubmatchIndex(s); m != nil && m[0] > 0 {
		return strings.TrimSpace(s[:m[0]])
	}
	return s
}

func extractWorkTitleSegments(releaseTitle string) []string {
	s := strings.TrimSpace(releaseTitle)
	// Strip leading fansub / site ad tags while keeping the rest.
	s = reLeadingTagStrip.ReplaceAllString(s, "")
	// Truncate before episode/season/spec markers.
	if m := reWorkCutMarker.FindStringSubmatchIndex(s); m != nil && m[0] > 0 {
		s = s[:m[0]]
	}
	var out []string
	seen := map[string]bool{}
	add := func(raw string) {
		part := strings.TrimSpace(raw)
		part = strings.Trim(part, " ._-:：·()（）[]【】《》")
		// Strip trailing release year ("幸福 (2021)" -> "幸福").
		part = strings.TrimSpace(reTrailSegYear.ReplaceAllString(part, ""))
		part = strings.Trim(part, " ._-:：·()（）")
		if part == "" {
			return
		}
		k := strings.ToLower(part)
		if seen[k] {
			return
		}
		seen[k] = true
		out = append(out, part)
	}
	// Preserve quoted work titles (e.g. "2021韩国悬疑惊悚《幸福毒楼》更新08").
	for _, bm := range reBookQuoteTitle.FindAllStringSubmatch(s, -1) {
		add(bm[1])
	}
	// Strip blurb prefix like "2021韩国悬疑惊悚" before splitting.
	trimmed := reIntroPrefix.ReplaceAllString(s, "$1")
	if trimmed == "" {
		trimmed = s
	}
	for _, piece := range reSegSplit.Split(trimmed, -1) {
		add(piece)
	}
	// Also split bilingual dot/space pairs like "幸福.Happiness.2021" -> "幸福", "Happiness".
	for _, seg := range append([]string(nil), out...) {
		// Split on trailing/leading year boundaries.
		if ym := reExplicitYear.FindStringSubmatchIndex(seg); ym != nil && ym[2] > 0 {
			add(seg[:ym[2]])
		}
		// Split CJK + Latin bilingual title ("幸福.Happiness" or "幸福 Happiness").
		if parts := strings.Split(seg, "."); len(parts) >= 2 {
			var cur []string
			lastLatin := false
			for i, p := range parts {
				p = strings.TrimSpace(p)
				if p == "" {
					continue
				}
				lat := isPureASCII(p)
				if i > 0 && lat != lastLatin && len(cur) > 0 {
					add(strings.Join(cur, " "))
					cur = nil
				}
				cur = append(cur, p)
				lastLatin = lat
			}
			if len(cur) > 0 {
				add(strings.Join(cur, " "))
			}
		}
	}
	return out
}

func isShortTitle(s string) bool {
	s = strings.TrimSpace(s)
	if s == "" {
		return false
	}
	if isPureASCII(s) {
		return !strings.Contains(s, " ") && len(s) <= 12
	}
	return len([]rune(s)) <= 3
}

func filterRelevantHitsForSeason(hits []ResourceHit, query, altQuery, baseQuery string, wantSeason int) []ResourceHit {
	return filterRelevantHitsForTarget(hits, query, altQuery, baseQuery, wantSeason, SearchTarget{})
}

func filterRelevantHitsForTarget(hits []ResourceHit, query, altQuery, baseQuery string, wantSeason int, target SearchTarget) []ResourceHit {
	if len(hits) == 0 {
		return hits
	}
	out := make([]ResourceHit, 0, len(hits))
	for _, h := range hits {
		if isSpamHit(h.Title, query) {
			continue
		}
		if matchesTargetForSeason(h.Title, query, altQuery, baseQuery, wantSeason, target) {
			out = append(out, h)
		}
	}
	return out
}

func matchesForSeason(title, query, altQuery, baseQuery string, wantSeason int) bool {
	return matchesTargetForSeason(title, query, altQuery, baseQuery, wantSeason, SearchTarget{})
}

func matchesTargetForSeason(title, query, altQuery, baseQuery string, wantSeason int, target SearchTarget) bool {
	// Rule 1 (universal): if the release carries an episode marker (S01E03 / EP03 / 1x03),
	// match only against the pre-episode work-title portion so episode names like
	// "Chernobyl.S01E04.The.Happiness.of.All.Mankind" never pollute unrelated searches.
	preTitle := extractPreEpisodeTitle(title)
	if !target.StrictSubject || target.ID <= 0 {
		if matchesAnyQuery(preTitle, query, altQuery) {
			return true
		}
		if baseQuery == "" || wantSeason <= 0 {
			return false
		}
		if !matchesQuery(preTitle, baseQuery) && (altQuery == "" || !matchesQuery(preTitle, altQuery)) {
			return false
		}
		return titleCoversSeason(title, baseQuery, wantSeason)
	}

	// Build allowed normalized titles for the locked TMDB work.
	allowedSet := map[string]bool{}
	allowedList := []string{}
	addAllowed := func(raw string) {
		raw = strings.TrimSpace(raw)
		if raw == "" {
			return
		}
		norm := normalizeTitle(raw)
		if norm == "" || allowedSet[norm] {
			return
		}
		allowedSet[norm] = true
		allowedList = append(allowedList, norm)
	}
	addAllowed(target.Title)
	addAllowed(target.Original)
	addAllowed(target.English)
	for _, a := range target.Aliases {
		addAllowed(a)
	}
	if baseQuery != "" {
		addAllowed(baseQuery)
	} else {
		qClean, _, _, _ := CleanName(query)
		if qClean != "" {
			addAllowed(qClean)
		} else {
			addAllowed(query)
		}
	}
	if altQuery != "" {
		addAllowed(altQuery)
	}

	// Rule 3: Year and media-kind consistency.
	hasTV := reTVPackMarker.MatchString(title)
	ry := extractExplicitReleaseYear(title)
	if target.Kind == "movie" {
		if hasTV {
			return false
		}
		if target.Year > 0 && ry > 0 && absInt(ry-target.Year) > 1 {
			return false
		}
	} else if target.Kind == "tv" {
		if target.Year > 0 && ry > 0 {
			if !hasTV && absInt(ry-target.Year) > 1 {
				return false
			}
			if hasTV && wantSeason <= 1 && ry < target.Year-1 {
				return false
			}
		}
	}

	// Rule 2: Work-title segment matching.
	// Short titles (e.g. "幸福", "Happiness", "毒楼") must match a full work-title segment
	// (or a pure bilingual concatenation of two allowed names of the same work like "幸福毒楼"),
	// rejecting compounds like "永远超级幸福", "幸福甜蜜生活", "我的幸福婚约", "小幸福", "毒楼风云".
	shortTarget := isShortTitle(target.Title) || (baseQuery != "" && isShortTitle(baseQuery)) || (target.English != "" && isShortTitle(target.English))
	segments := extractWorkTitleSegments(preTitle)
	matched := false
	if shortTarget {
		for _, seg := range segments {
			ns := normalizeTitle(seg)
			if ns == "" {
				continue
			}
			if allowedSet[ns] {
				matched = true
				break
			}
			// Allow pure concatenation of two allowed titles of this exact work ("幸福毒楼", "毒楼happiness").
			for _, a := range allowedList {
				if strings.HasPrefix(ns, a) {
					rest := strings.TrimPrefix(ns, a)
					if rest != "" && allowedSet[rest] {
						matched = true
						break
					}
					if target.Kind == "tv" && isSeasonDigits(rest) {
						matched = true
						break
					}
				}
			}
			if matched {
				break
			}
		}
	} else {
		for _, a := range allowedList {
			if strings.Contains(normalizeTitle(preTitle), a) {
				matched = true
				break
			}
		}
		if !matched {
			matched = matchesAnyQuery(preTitle, query, altQuery)
		}
	}
	if !matched {
		return false
	}
	if baseQuery != "" && wantSeason > 0 && target.Kind == "tv" {
		if !matchesAnyQuery(preTitle, query, altQuery) && !titleCoversSeason(title, baseQuery, wantSeason) {
			return false
		}
	}
	return true
}

func isSeasonDigits(s string) bool {
	if s == "" || len(s) > 2 {
		return false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	n, _ := strconv.Atoi(s)
	return n >= 1 && n <= 20
}

// splitSeasonQuery splits season-specific queries ("庆余年 第二季", "花儿与少年5", "怪奇物语 S04")
// into their base series name and season number so TG/BT can also match multi-season packs.
func splitSeasonQuery(q string) (base string, season int) {
	s := strings.TrimSpace(q)
	if m := reQuerySeasonSuffix.FindStringSubmatchIndex(s); m != nil && m[0] > 0 {
		base = strings.TrimSpace(s[:m[0]])
		numStr := ""
		for _, pair := range [][2]int{{m[2], m[3]}, {m[4], m[5]}, {m[6], m[7]}} {
			if pair[0] >= 0 {
				numStr = s[pair[0]:pair[1]]
				break
			}
		}
		season = parseSeasonNum(numStr)
		if base != "" && season > 0 {
			return base, season
		}
	}
	if m := reQueryTrailingNum.FindStringSubmatch(s); m != nil {
		n, _ := strconv.Atoi(m[2])
		if n > 0 && n <= 20 {
			return strings.TrimSpace(m[1]), n
		}
	}
	return "", 0
}

func parseSeasonNum(s string) int {
	s = strings.TrimSpace(s)
	if s == "" {
		return 0
	}
	if s == "两" {
		return 2
	}
	return cnNumber(s)
}

func isSpamHit(title, query string) bool {
	if reSpamTitle.MatchString(query) {
		return false
	}
	return reSpamTitle.MatchString(title)
}

func filterRelevantHits(hits []ResourceHit, query, altQuery string) []ResourceHit {
	return filterRelevantHitsForSeason(hits, query, altQuery, "", 0)
}

// titleCoversSeason reports whether a series/variety release title matches wantSeason
// directly (e.g. "第二季", "S02", "庆余年2") or is a multi-season collection that includes it ("S01-S02", "全三季").
func titleCoversSeason(title, baseQuery string, wantSeason int) bool {
	if m := reMultiSeasonRange.FindStringSubmatch(title); m != nil {
		lo, hi := 0, 0
		if m[1] != "" {
			lo, _ = strconv.Atoi(m[1])
			hi, _ = strconv.Atoi(m[2])
		} else {
			lo = parseSeasonNum(m[3])
			hi = parseSeasonNum(m[4])
		}
		if lo > 0 && hi >= lo {
			return wantSeason >= lo && wantSeason <= hi
		}
	}
	if m := reAllSeasonsPack.FindStringSubmatch(title); m != nil {
		if m[1] != "" || m[2] != "" {
			total := parseSeasonNum(m[1] + m[2])
			if total > 0 {
				return wantSeason <= total
			}
		}
		return true
	}
	if s := SeasonOf(title); s > 0 {
		return s == wantSeason
	}
	// Standalone season numeral token ("庆余年 2") or glued CJK+digit token ("庆余年2", not "庆余年2019").
	wantStr := strconv.Itoa(wantSeason)
	baseNorm := normalizeTitle(baseQuery)
	for _, tok := range reSplitTokens.Split(strings.ToLower(title), -1) {
		if tok == wantStr || (baseNorm != "" && tok == baseNorm+wantStr) {
			return true
		}
	}
	return false
}

func matchesAnyQuery(title, query, altQuery string) bool {
	if matchesQuery(title, query) {
		return true
	}
	if altQuery != "" && matchesQuery(title, altQuery) {
		return true
	}
	return false
}

var englishStopWords = map[string]bool{
	"the": true, "a": true, "an": true, "of": true, "and": true,
	"in": true, "on": true, "to": true, "for": true, "at": true, "by": true,
}

var releaseNoiseWords = map[string]bool{
	"end": true, "part": true, "vol": true, "episode": true, "season": true, "final": true, "raw": true,
}

func matchesQuery(title, query string) bool {
	q := strings.TrimSpace(query)
	if q == "" {
		return true
	}
	compactTitle := normalizeTitle(title)
	compactQuery := normalizeTitle(q)
	if compactQuery == "" {
		return true
	}
	if strings.Contains(compactTitle, compactQuery) {
		return true
	}
	// Token-based match for multi-word titles (e.g. "The Wandering Earth II" or "流浪地球 2").
	rawTokens := reSplitTokens.Split(strings.ToLower(q), -1)
	var tokens []string
	for _, tok := range rawTokens {
		if tok == "" {
			continue
		}
		tokens = append(tokens, tok)
	}
	if len(tokens) <= 1 {
		return false
	}
	// Drop stop words if non-stop tokens remain.
	var sig []string
	for _, tok := range tokens {
		if !englishStopWords[tok] {
			sig = append(sig, tok)
		}
	}
	if len(sig) == 0 {
		sig = tokens
	}
	if len(sig) == 2 && isPureASCII(q) && (releaseNoiseWords[sig[0]] || releaseNoiseWords[sig[1]]) {
		// Short English titles with generic release words like "Another End" must match contiguously.
		return false
	}
	titleTokens := map[string]bool{}
	for _, tok := range reSplitTokens.Split(strings.ToLower(title), -1) {
		if tok != "" {
			titleTokens[tok] = true
		}
	}
	matched := 0
	for _, tok := range sig {
		if titleTokens[tok] {
			matched++
			continue
		}
		// Allow substring match inside compactTitle only for non-trivial tokens (>=2 CJK or >=4 ASCII)
		// so a single digit "2" doesn't falsely match "2019".
		if (len([]rune(tok)) >= 2 && !isPureASCII(tok)) || len(tok) >= 4 {
			if strings.Contains(compactTitle, tok) {
				matched++
			}
		}
	}
	if len(sig) <= 2 {
		return matched == len(sig)
	}
	// For 3+ tokens, require at least 75% (e.g. 3/4 or 2/3) to tolerate subtitles/numerals.
	return matched*4 >= len(sig)*3
}

func isPureASCII(s string) bool {
	for _, r := range s {
		if r > 127 {
			return false
		}
	}
	return true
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
			u := cleanCandidateURL(item.URL)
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
				if code, _, ok := parse115CodePass(u); ok {
					id = "115:" + strings.ToLower(code)
				} else {
					id = "115:" + normalizeShareKey(u)
				}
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
	body, err := r.fetchBytes(ctx, "https://bitsearch.eu/api/v1/search?q="+url.QueryEscape(query), 1<<20)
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

func (r *Resources) searchKnaben(ctx context.Context, query string) ([]ResourceHit, error) {
	payload, err := json.Marshal(map[string]any{
		"search_type":     "100%",
		"query":           query,
		"size":            20,
		"order_by":        "seeders",
		"order_direction": "desc",
	})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://api.knaben.org/v1", strings.NewReader(string(payload)))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
	resp, err := r.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return parseKnabenJSON(body)
}

func parseKnabenJSON(body []byte) ([]ResourceHit, error) {
	var resp struct {
		Hits []struct {
			Title       string `json:"title"`
			Hash        string `json:"hash"`
			MagnetURL   string `json:"magnetUrl"`
			Bytes       int64  `json:"bytes"`
			Seeders     int    `json:"seeders"`
			LiveSeeders int    `json:"liveSeeders"`
			Date        string `json:"date"`
			Origin      string `json:"cachedOrigin"`
		} `json:"hits"`
	}
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, err
	}
	var out []ResourceHit
	for _, it := range resp.Hits {
		mag := strings.TrimSpace(it.MagnetURL)
		hash := strings.ToLower(strings.TrimSpace(it.Hash))
		if mag == "" && hash != "" {
			mag = buildMagnet(hash, it.Title)
		}
		if hash == "" && mag != "" {
			hash = extractMagnetHash(mag)
		}
		if mag == "" || hash == "" {
			continue
		}
		sd := it.LiveSeeders
		if sd == 0 {
			sd = it.Seeders
		}
		date := it.Date
		if len(date) >= 10 {
			date = date[:10]
		}
		src := "Knaben"
		if it.Origin != "" {
			src = "Knaben · " + it.Origin
		}
		out = append(out, ResourceHit{
			ID:      "magnet:" + hash,
			Kind:    "magnet",
			Title:   strings.TrimSpace(it.Title),
			URL:     mag,
			Size:    it.Bytes,
			Seeders: sd,
			Source:  src,
			Date:    date,
		})
		if len(out) >= 20 {
			break
		}
	}
	return out, nil
}

func (r *Resources) searchDMHY(ctx context.Context, query string) ([]ResourceHit, error) {
	body, err := r.fetchBytes(ctx, "https://share.dmhy.org/topics/rss/rss.xml?keyword="+url.QueryEscape(query), 4<<20)
	if err != nil {
		return nil, err
	}
	return parseDMHYRSS(body)
}

func parseDMHYRSS(body []byte) ([]ResourceHit, error) {
	type dmhyRSS struct {
		Items []struct {
			Title     string `xml:"title"`
			PubDate   string `xml:"pubDate"`
			Enclosure struct {
				URL string `xml:"url,attr"`
			} `xml:"enclosure"`
		} `xml:"channel>item"`
	}
	var rss dmhyRSS
	if err := xml.Unmarshal(body, &rss); err != nil {
		// Recover cleanly if feed was truncated near buffer limit by trimming after the last </item>.
		if idx := strings.LastIndex(string(body), "</item>"); idx > 0 {
			rss = dmhyRSS{}
			repaired := string(body[:idx+len("</item>")]) + "\n</channel></rss>"
			if err2 := xml.Unmarshal([]byte(repaired), &rss); err2 != nil {
				return nil, err
			}
		} else {
			return nil, err
		}
	}
	var out []ResourceHit
	for _, it := range rss.Items {
		mag := strings.TrimSpace(it.Enclosure.URL)
		if !strings.HasPrefix(strings.ToLower(mag), "magnet:") {
			continue
		}
		hash := extractMagnetHash(mag)
		if hash == "" {
			continue
		}
		out = append(out, ResourceHit{
			ID:     "magnet:" + hash,
			Kind:   "magnet",
			Title:  strings.TrimSpace(it.Title),
			URL:    mag,
			Source: "动漫花园",
			Date:   parseRSSDate(it.PubDate),
		})
		if len(out) >= 20 {
			break
		}
	}
	return out, nil
}

func (r *Resources) searchTorrentsCSV(ctx context.Context, query string) ([]ResourceHit, error) {
	body, err := r.fetchBytes(ctx, "https://torrents-csv.com/service/search?q="+url.QueryEscape(query)+"&size=25", 1<<20)
	if err != nil {
		return nil, err
	}
	var payload struct {
		Torrents []struct {
			InfoHash string `json:"infohash"`
			Name     string `json:"name"`
			Size     int64  `json:"size_bytes"`
			Seeders  int    `json:"seeders"`
		} `json:"torrents"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, err
	}
	out := make([]ResourceHit, 0, len(payload.Torrents))
	for _, it := range payload.Torrents {
		mag := buildMagnet(it.InfoHash, it.Name)
		if mag == "" {
			continue
		}
		out = append(out, ResourceHit{
			ID:      "magnet:" + strings.ToLower(it.InfoHash),
			Kind:    "magnet",
			Title:   strings.TrimSpace(it.Name),
			URL:     mag,
			Size:    it.Size,
			Seeders: it.Seeders,
			Source:  "Torrents-CSV",
		})
	}
	return out, nil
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

func enrichHitTags(h *ResourceHit) int {
	low := strings.ToLower(h.Title)
	score := 0
	var tags []string
	if strings.Contains(low, "中字") || strings.Contains(low, "简繁") || strings.Contains(low, "简中") || strings.Contains(low, "繁中") || strings.Contains(low, "chs") || strings.Contains(low, "cht") {
		tags = append(tags, "中字")
		score += 40
	}
	if strings.Contains(low, "国语") || strings.Contains(low, "国粤") || strings.Contains(low, "双语") {
		tags = append(tags, "国语")
		score += 20
	}
	if strings.Contains(low, "2160p") || strings.Contains(low, "4k") || strings.Contains(low, "uhd") {
		tags = append(tags, "4K")
		score += 25
	} else if strings.Contains(low, "1080p") || strings.Contains(low, "1080i") {
		tags = append(tags, "1080P")
		score += 18
	}
	if strings.Contains(low, "remux") {
		tags = append(tags, "REMUX")
		score += 10
	}
	if reAllSeasonsPack.MatchString(h.Title) || reMultiSeasonRange.MatchString(h.Title) {
		tags = append(tags, "合集")
		score += 35
	}
	if len(h.Tags) == 0 && len(tags) > 0 {
		h.Tags = tags
	}
	if h.Seeders > 0 {
		sd := h.Seeders
		if sd > 200 {
			sd = 200
		}
		score += 50 + sd
	}
	return score
}

func dedupeHits(batches [][]ResourceHit) []ResourceHit {
	seen := map[string]bool{}
	out := make([]ResourceHit, 0, 64)
	scores := map[string]int{}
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
			scores[key] = enrichHitTags(&item)
			out = append(out, item)
		}
	}
	// Put 115 shares first (preferring verified size/title), then ranked magnets by health + quality.
	sort.SliceStable(out, func(i, j int) bool {
		if (out[i].Kind == "115") != (out[j].Kind == "115") {
			return out[i].Kind == "115"
		}
		if out[i].Kind == "115" {
			iHasMeta := out[i].Size > 0 || out[i].SizeStr != ""
			jHasMeta := out[j].Size > 0 || out[j].SizeStr != ""
			if iHasMeta != jHasMeta {
				return iHasMeta
			}
			return scores[out[i].ID] > scores[out[j].ID]
		}
		si := scores[out[i].ID]
		sj := scores[out[j].ID]
		if si != sj {
			return si > sj
		}
		return out[i].Seeders > out[j].Seeders
	})
	return out
}
