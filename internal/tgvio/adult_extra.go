package tgvio

import (
	"context"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"math/rand"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/PuerkitoBio/goquery"
)

// --- 1. Multi-Point Scene Storyboard (9-frame quick jump) ---

type StoryboardFrame struct {
	Idx int     `json:"idx"`
	At  float64 `json:"at"`
}

type StoryboardMeta struct {
	Key    string            `json:"key"`
	Dur    float64           `json:"dur"`
	Frames []StoryboardFrame `json:"frames"`
}

type sbJob struct {
	key   string
	cloud CloudVideo
	file  any
}

type AdultStoryboards struct {
	dir    string
	mu     sync.Mutex
	queue  chan sbJob
	queued map[string]bool
}

var (
	sbOnce     sync.Once
	sbInstance *AdultStoryboards
)

func Storyboards(dataDir string) *AdultStoryboards {
	sbOnce.Do(func() {
		sbInstance = &AdultStoryboards{
			dir:    filepath.Join(dataDir, "tgvio", "adult_storyboards"),
			queue:  make(chan sbJob, 512),
			queued: map[string]bool{},
		}
		go sbInstance.work()
	})
	return sbInstance
}

func (sb *AdultStoryboards) folder(key string) string {
	return filepath.Join(sb.dir, filepath.Base(key))
}

func (sb *AdultStoryboards) Get(key string) (*StoryboardMeta, bool) {
	raw, err := os.ReadFile(filepath.Join(sb.folder(key), "meta.json"))
	if err != nil {
		return nil, false
	}
	var m StoryboardMeta
	if err := json.Unmarshal(raw, &m); err != nil || len(m.Frames) == 0 {
		return nil, false
	}
	return &m, true
}

func (sb *AdultStoryboards) FrameFile(key string, idx int) (string, bool) {
	if idx < 0 || idx > 20 {
		return "", false
	}
	p := filepath.Join(sb.folder(key), fmt.Sprintf("%d.jpg", idx))
	if info, err := os.Stat(p); err == nil && info.Size() > 0 {
		return p, true
	}
	return "", false
}

// Want returns cached storyboard metadata if ready, otherwise queues generation
// and returns (nil, true) while pending.
func (sb *AdultStoryboards) Want(key string, cloud CloudVideo, file any) (*StoryboardMeta, bool) {
	if m, ok := sb.Get(key); ok {
		return m, false
	}
	noneFile := filepath.Join(sb.folder(key), ".none")
	if info, err := os.Stat(noneFile); err == nil && time.Since(info.ModTime()) < 24*time.Hour {
		return nil, false
	}
	sb.mu.Lock()
	if !sb.queued[key] {
		sb.queued[key] = true
		select {
		case sb.queue <- sbJob{key: key, cloud: cloud, file: file}:
		default:
			delete(sb.queued, key)
		}
	}
	sb.mu.Unlock()
	return nil, true
}

func (sb *AdultStoryboards) work() {
	for job := range sb.queue {
		if DriveBusy() {
			time.Sleep(20 * time.Second)
		}
		if _, ok := sb.Get(job.key); ok {
			sb.mu.Lock()
			delete(sb.queued, job.key)
			sb.mu.Unlock()
			continue
		}
		ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
		err := sb.make(ctx, job)
		cancel()
		sb.mu.Lock()
		delete(sb.queued, job.key)
		sb.mu.Unlock()
		if err != nil {
			_ = os.MkdirAll(sb.folder(job.key), 0o700)
			_ = os.WriteFile(filepath.Join(sb.folder(job.key), ".none"), nil, 0o600)
		}
		// Gentle pacing to stay 115-friendly during background pre-warming.
		time.Sleep(3 * time.Second)
	}
}

func (sb *AdultStoryboards) make(ctx context.Context, job sbJob) error {
	qualities, err := job.cloud.CloudQualities(ctx, job.file)
	if err != nil || len(qualities) == 0 {
		return errNoTranscode
	}
	smallest := qualities[0]
	for _, q := range qualities {
		if q.Height > 0 && (smallest.Height == 0 || q.Height < smallest.Height) {
			smallest = q
		}
	}
	playlist, err := job.cloud.CloudPlaylist(ctx, job.file, smallest.ID)
	if err != nil || len(playlist.Segments) == 0 {
		return errNoTranscode
	}
	total := 0.0
	starts := make([]float64, len(playlist.Segments))
	for i, seg := range playlist.Segments {
		starts[i] = total
		total += seg.Duration
	}
	if total <= 0 {
		return errNoTranscode
	}
	outDir := sb.folder(job.key)
	if err := os.MkdirAll(outDir, 0o700); err != nil {
		return err
	}

	const count = 9
	frames := make([]StoryboardFrame, 0, count)
	for i := 0; i < count; i++ {
		frac := 0.08 + float64(i)*0.10 // 8%, 18%, ..., 88%
		targetAt := total * frac
		segIdx := 0
		for j := range starts {
			if starts[j] <= targetAt {
				segIdx = j
			} else {
				break
			}
		}
		resp, err := job.cloud.CloudSegmentGet(ctx, playlist.Segments[segIdx].URL, "")
		if err != nil {
			continue
		}
		if resp.StatusCode != 200 && resp.StatusCode != 206 {
			resp.Body.Close()
			continue
		}
		tmp, err := os.CreateTemp(outDir, "sb-*.ts")
		if err != nil {
			resp.Body.Close()
			continue
		}
		_, copyErr := io.Copy(tmp, io.LimitReader(resp.Body, 32<<20))
		resp.Body.Close()
		tmp.Close()
		if copyErr != nil {
			_ = os.Remove(tmp.Name())
			continue
		}
		outJPG := filepath.Join(outDir, fmt.Sprintf("%d.jpg", len(frames)))
		cmd := exec.CommandContext(ctx, "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
			"-i", tmp.Name(), "-frames:v", "1", "-vf", "scale=360:-2", "-q:v", "5", outJPG)
		runErr := cmd.Run()
		_ = os.Remove(tmp.Name())
		if runErr == nil {
			if info, stErr := os.Stat(outJPG); stErr == nil && info.Size() > 0 {
				frames = append(frames, StoryboardFrame{Idx: len(frames), At: starts[segIdx]})
			}
		}
	}
	if len(frames) == 0 {
		return errNoTranscode
	}
	meta := StoryboardMeta{Key: job.key, Dur: total, Frames: frames}
	raw, _ := json.Marshal(meta)
	return os.WriteFile(filepath.Join(outDir, "meta.json"), raw, 0o600)
}

// --- 2. External Chinese Subtitle Search & Download (SubtitleCat) ---

type AdultSubtitleHit struct {
	Title     string `json:"title"`
	Lang      string `json:"lang"`
	URL       string `json:"url"`
	Downloads string `json:"downloads,omitempty"`
}

func (s *AdultStore) SearchAdultSubtitles(ctx context.Context, code string) ([]AdultSubtitleHit, error) {
	code = strings.ToUpper(strings.TrimSpace(code))
	if code == "" {
		return []AdultSubtitleHit{}, nil
	}
	searchURL := "https://subtitlecat.com/index.php?search=" + url.QueryEscape(code)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, searchURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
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
		if !strings.Contains(strings.ToUpper(title), code) && !strings.Contains(strings.ToUpper(href), strings.ReplaceAll(code, "-", "")) {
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
		dreq.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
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
			switch {
			case strings.Contains(lowerHref, "-zh-cn.") || strings.Contains(lowerHref, "-zh."):
				lang = "简体中文"
			case strings.Contains(lowerHref, "-zh-tw."):
				lang = "繁体中文"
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
				Title:     p.title,
				Lang:      lang,
				URL:       absURL,
				Downloads: p.dl,
			})
		})
	}
	return hits, nil
}

func (s *AdultStore) DownloadAdultSubtitle(ctx context.Context, rawURL string) ([]byte, error) {
	u, err := url.Parse(rawURL)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || !strings.HasSuffix(strings.ToLower(u.Hostname()), "subtitlecat.com") {
		return nil, fmt.Errorf("unsupported subtitle url")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
	resp, err := s.httpClient().Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, fmt.Errorf("subtitle download HTTP %d", resp.StatusCode)
	}
	return io.ReadAll(io.LimitReader(resp.Body, 4<<20))
}

// --- 3. Actress Follow / New Release Tracker ---

type AdultFollowRelease struct {
	Code      string `json:"code"`
	Title     string `json:"title"`
	Date      string `json:"date,omitempty"`
	CoverURL  string `json:"cover_url,omitempty"`
	InLibrary bool   `json:"in_library,omitempty"`
}

type AdultFollow struct {
	Actor     string               `json:"actor"`
	CheckedAt int64                `json:"checked_at,omitempty"`
	Releases  []AdultFollowRelease `json:"releases,omitempty"`
}

func (s *AdultStore) followsPath() string {
	return filepath.Join(s.dir, "adult_follows.json")
}

func (s *AdultStore) loadFollowsLocked() []AdultFollow {
	raw, err := os.ReadFile(s.followsPath())
	if err != nil {
		return []AdultFollow{}
	}
	var out []AdultFollow
	if err := json.Unmarshal(raw, &out); err != nil {
		return []AdultFollow{}
	}
	return out
}

func (s *AdultStore) saveFollowsLocked(list []AdultFollow) {
	_ = os.MkdirAll(s.dir, 0o700)
	if raw, err := json.MarshalIndent(list, "", "  "); err == nil {
		_ = os.WriteFile(s.followsPath(), raw, 0o600)
	}
}

func (s *AdultStore) annotateFollows(list []AdultFollow) []AdultFollow {
	owned := map[string]bool{}
	for _, it := range s.Library() {
		if it.Code != "" {
			owned[strings.ToUpper(it.Code)] = true
		}
	}
	out := make([]AdultFollow, len(list))
	for i, f := range list {
		cp := f
		cp.Releases = make([]AdultFollowRelease, len(f.Releases))
		for j, r := range f.Releases {
			r.InLibrary = owned[strings.ToUpper(r.Code)]
			cp.Releases[j] = r
		}
		out[i] = cp
	}
	return out
}

func (s *AdultStore) ListFollows() []AdultFollow {
	s.mu.Lock()
	list := s.loadFollowsLocked()
	s.mu.Unlock()
	return s.annotateFollows(list)
}

func (s *AdultStore) AddFollow(actor string) []AdultFollow {
	actor = strings.TrimSpace(actor)
	if actor == "" {
		return s.ListFollows()
	}
	s.mu.Lock()
	list := s.loadFollowsLocked()
	exists := false
	for _, f := range list {
		if strings.EqualFold(f.Actor, actor) {
			exists = true
			break
		}
	}
	if !exists {
		list = append(list, AdultFollow{Actor: actor})
		s.saveFollowsLocked(list)
	}
	s.mu.Unlock()
	return s.annotateFollows(list)
}

func (s *AdultStore) RemoveFollow(actor string) []AdultFollow {
	actor = strings.TrimSpace(actor)
	s.mu.Lock()
	list := s.loadFollowsLocked()
	kept := make([]AdultFollow, 0, len(list))
	for _, f := range list {
		if !strings.EqualFold(f.Actor, actor) {
			kept = append(kept, f)
		}
	}
	s.saveFollowsLocked(kept)
	s.mu.Unlock()
	return s.annotateFollows(kept)
}

func (s *AdultStore) CheckFollows(ctx context.Context, force bool) []AdultFollow {
	s.mu.Lock()
	list := s.loadFollowsLocked()
	s.mu.Unlock()
	if len(list) == 0 {
		return []AdultFollow{}
	}
	now := time.Now().UnixMilli()
	changed := false
	for i := range list {
		if !force && list[i].CheckedAt > 0 && now-list[i].CheckedAt < int64(6*time.Hour/time.Millisecond) {
			continue
		}
		releases := s.fetchActressReleases(ctx, list[i].Actor)
		if len(releases) > 0 {
			list[i].Releases = releases
		}
		list[i].CheckedAt = now
		changed = true
	}
	if changed {
		s.mu.Lock()
		s.saveFollowsLocked(list)
		s.mu.Unlock()
	}
	return s.annotateFollows(list)
}

func (s *AdultStore) fetchActressReleases(ctx context.Context, actor string) []AdultFollowRelease {
	searchTerm := actor
	if jp, _ := ExpandAdultChineseQuery(ctx, s.httpClient(), actor); jp != "" {
		searchTerm = jp
	}
	u := "https://www.javbus.com/search/" + url.PathEscape(searchTerm) + "&type=&parent=ce"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
	req.Header.Set("Cookie", "existmag=all")
	resp, err := s.httpClient().Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil
	}
	doc, err := goquery.NewDocumentFromReader(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil
	}
	var out []AdultFollowRelease
	doc.Find("a.movie-box").Each(func(_ int, a *goquery.Selection) {
		if len(out) >= 8 {
			return
		}
		dates := a.Find("date")
		code := strings.ToUpper(strings.TrimSpace(dates.First().Text()))
		date := strings.TrimSpace(dates.Eq(1).Text())
		title := strings.TrimSpace(a.Find(".photo-frame img").AttrOr("title", ""))
		cover := strings.TrimSpace(a.Find(".photo-frame img").AttrOr("src", ""))
		if cover != "" && strings.HasPrefix(cover, "/") {
			cover = "https://www.javbus.com" + cover
		}
		if code != "" {
			out = append(out, AdultFollowRelease{
				Code:     code,
				Title:    title,
				Date:     date,
				CoverURL: cover,
			})
		}
	})
	return out
}

// --- 4. MGS Scraper with Optional Proxy ---

var (
	reMGSRuntime = regexp.MustCompile(`(\d{2,3})\s*min`)
	reMGSDate    = regexp.MustCompile(`(\d{4})[/-](\d{2})[/-](\d{2})`)
)

func (s *AdultStore) httpClient() *http.Client {
	s.mu.Lock()
	proxyStr := strings.TrimSpace(s.cfg.ScrapeProxy)
	s.mu.Unlock()
	if proxyStr == "" {
		return s.http
	}
	pu, err := url.Parse(proxyStr)
	if err != nil {
		return s.http
	}
	return &http.Client{
		Timeout: 14 * time.Second,
		Transport: &http.Transport{
			Proxy: http.ProxyURL(pu),
		},
	}
}

func (s *AdultStore) scrapeMGStage(ctx context.Context, code string) (*AdultMeta, error) {
	code = strings.ToUpper(strings.TrimSpace(code))
	if code == "" {
		return nil, fmt.Errorf("empty code")
	}
	u := "https://www.mgstage.com/product/product_detail/" + url.PathEscape(code) + "/"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
	req.Header.Set("Cookie", "adc=1")
	resp, err := s.httpClient().Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, fmt.Errorf("mgstage HTTP %d", resp.StatusCode)
	}
	doc, err := goquery.NewDocumentFromReader(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	title := strings.TrimSpace(doc.Find("h1.tag").First().Text())
	if title == "" {
		return nil, fmt.Errorf("mgstage: no title")
	}
	cover := strings.TrimSpace(doc.Find("a.link_magnify").First().AttrOr("href", ""))
	if cover == "" {
		cover = strings.TrimSpace(doc.Find("img.enlarge_image").First().AttrOr("src", ""))
	}
	meta := &AdultMeta{
		Code:     code,
		Title:    title,
		CoverURL: cover,
		Source:   "mgstage",
	}
	doc.Find(".detail_data table tr").Each(func(_ int, tr *goquery.Selection) {
		th := strings.TrimSpace(tr.Find("th").Text())
		td := tr.Find("td")
		text := strings.TrimSpace(td.Text())
		switch {
		case strings.Contains(th, "出演"):
			td.Find("a").Each(func(_ int, a *goquery.Selection) {
				if name := strings.TrimSpace(a.Text()); name != "" {
					meta.Actors = append(meta.Actors, name)
				}
			})
		case strings.Contains(th, "メーカー"):
			meta.Studio = strings.TrimSpace(td.Find("a").First().Text())
			if meta.Studio == "" {
				meta.Studio = text
			}
		case strings.Contains(th, "シリーズ"):
			meta.Series = strings.TrimSpace(td.Find("a").First().Text())
		case strings.Contains(th, "収録時間"):
			if m := reMGSRuntime.FindStringSubmatch(text); len(m) > 1 {
				meta.Runtime, _ = strconv.Atoi(m[1])
			}
		case strings.Contains(th, "配信開始日") || strings.Contains(th, "商品発売日"):
			if meta.Date == "" {
				if m := reMGSDate.FindStringSubmatch(text); len(m) == 4 {
					meta.Date = m[1] + "-" + m[2] + "-" + m[3]
					meta.Year, _ = strconv.Atoi(m[1])
				}
			}
		case strings.Contains(th, "ジャンル"):
			td.Find("a").Each(func(_ int, a *goquery.Selection) {
				if g := strings.TrimSpace(a.Text()); g != "" {
					meta.Genres = append(meta.Genres, g)
				}
			})
		}
	})
	return meta, nil
}

// --- 5. Private Discover (Random Trending Pool + Official Highlight Stills) ---

type AdultDiscoverItem struct {
	Code        string   `json:"code"`
	Title       string   `json:"title"`
	Date        string   `json:"date,omitempty"`
	Runtime     int      `json:"runtime,omitempty"`
	Studio      string   `json:"studio,omitempty"`
	Actors      []string `json:"actors,omitempty"`
	CoverURL    string   `json:"cover_url"`
	Samples     []string `json:"samples,omitempty"`
	SampleVideo string   `json:"sample_video,omitempty"`
	InLibrary   bool     `json:"in_library,omitempty"`
}

var (
	adultDiscMu         sync.Mutex
	adultDiscPool       []AdultDiscoverItem
	adultDiscCandidates []string
	adultDiscTried      = map[string]bool{}
	adultDiscAt         time.Time

	adultFC2Mu         sync.Mutex
	adultFC2Pool       []AdultDiscoverItem
	adultFC2Candidates []string
	adultFC2Tried      = map[string]bool{}
	adultFC2At         time.Time

	actorWorksMu    sync.Mutex
	actorWorksCache = map[string]struct {
		at      time.Time
		items   []AdultDiscoverItem
		hasMore bool
	}{}

	reFC2EmbedTitle  = regexp.MustCompile(`data-title="([^"]+)"`)
	reFC2EmbedWriter = regexp.MustCompile(`data-writer-name="([^"]+)"`)
	reFC2EmbedVid    = regexp.MustCompile(`data-vid="(\d{4})(\d{2})(\d{2})[^"]*"`)
)

// fetchFC2DiscoverDetail fetches title, seller, date, HD poster and official sample video
// for an FC2-PPV numeric ID via FC2's embed + sample JSON endpoints (works without JP geo-block).
func (s *AdultStore) fetchFC2DiscoverDetail(ctx context.Context, fc2ID string) (*AdultDiscoverItem, bool) {
	fc2ID = strings.TrimSpace(fc2ID)
	if fc2ID == "" {
		return nil, false
	}
	ua := "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

	// 1. Fetch official sample JSON for HD cover (poster_image_path) + sample MP4 (path)
	req1, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://adult.contents.fc2.com/api/v2/videos/"+url.PathEscape(fc2ID)+"/sample", nil)
	if err != nil {
		return nil, false
	}
	req1.Header.Set("User-Agent", ua)
	resp1, err := s.httpClient().Do(req1)
	if err != nil {
		return nil, false
	}
	defer resp1.Body.Close()
	if resp1.StatusCode != 200 {
		return nil, false
	}
	var sample struct {
		Path            string `json:"path"`
		PosterImagePath string `json:"poster_image_path"`
		Code            int    `json:"code"`
	}
	if err := json.NewDecoder(io.LimitReader(resp1.Body, 64<<10)).Decode(&sample); err != nil {
		return nil, false
	}
	cover := strings.TrimSpace(sample.PosterImagePath)
	if cover == "" {
		return nil, false
	}

	// 2. Fetch embed HTML for title, writer/seller name, and date
	title, writer, date := "", "", ""
	if req2, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://adult.contents.fc2.com/embed/"+url.PathEscape(fc2ID), nil); err == nil {
		req2.Header.Set("User-Agent", ua)
		if resp2, err := s.httpClient().Do(req2); err == nil {
			raw, _ := io.ReadAll(io.LimitReader(resp2.Body, 128<<10))
			resp2.Body.Close()
			body := string(raw)
			if m := reFC2EmbedTitle.FindStringSubmatch(body); len(m) >= 2 {
				title = strings.TrimSpace(html.UnescapeString(m[1]))
			}
			if m := reFC2EmbedWriter.FindStringSubmatch(body); len(m) >= 2 {
				writer = strings.TrimSpace(html.UnescapeString(m[1]))
			}
			if m := reFC2EmbedVid.FindStringSubmatch(body); len(m) >= 4 {
				date = m[1] + "-" + m[2] + "-" + m[3]
			}
		}
	}
	code := "FC2-PPV-" + fc2ID
	if title == "" {
		title = code
	}
	var actors []string
	if writer != "" {
		actors = []string{writer}
	}
	studio := "FC2 素人"
	if writer != "" {
		studio = "FC2 · " + writer
	}
	return &AdultDiscoverItem{
		Code:        code,
		Title:       title,
		Date:        date,
		Studio:      studio,
		Actors:      actors,
		CoverURL:    cover,
		SampleVideo: strings.TrimSpace(sample.Path),
	}, true
}

func (s *AdultStore) fetchR18DiscoverDetail(ctx context.Context, code string) (*AdultDiscoverItem, bool) {
	ua := "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
	u1 := "https://r18.dev/videos/vod/movies/detail/-/dvd_id=" + url.PathEscape(code) + "/json"
	req1, err := http.NewRequestWithContext(ctx, http.MethodGet, u1, nil)
	if err != nil {
		return nil, false
	}
	req1.Header.Set("User-Agent", ua)
	req1.Header.Set("Accept", "application/json")
	resp1, err := s.httpClient().Do(req1)
	if err != nil {
		return nil, false
	}
	var brief struct {
		ContentID string `json:"content_id"`
	}
	_ = json.NewDecoder(io.LimitReader(resp1.Body, 256<<10)).Decode(&brief)
	resp1.Body.Close()
	if resp1.StatusCode != 200 || brief.ContentID == "" {
		return nil, false
	}

	u2 := "https://r18.dev/videos/vod/movies/detail/-/combined=" + url.PathEscape(brief.ContentID) + "/json"
	req2, err := http.NewRequestWithContext(ctx, http.MethodGet, u2, nil)
	if err != nil {
		return nil, false
	}
	req2.Header.Set("User-Agent", ua)
	req2.Header.Set("Accept", "application/json")
	resp2, err := s.httpClient().Do(req2)
	if err != nil {
		return nil, false
	}
	defer resp2.Body.Close()
	if resp2.StatusCode != 200 {
		return nil, false
	}
	var detail struct {
		DVDID         string `json:"dvd_id"`
		TitleJA       string `json:"title_ja"`
		TitleEN       string `json:"title_en"`
		ReleaseDate   string `json:"release_date"`
		RuntimeMins   int    `json:"runtime_mins"`
		MakerNameJA   string `json:"maker_name_ja"`
		JacketFullURL string `json:"jacket_full_url"`
		SampleURL     string `json:"sample_url"`
		Actresses     []struct {
			NameKanji string `json:"name_kanji"`
			NameRomaji string `json:"name_romaji"`
		} `json:"actresses"`
		Gallery []struct {
			ImageFull  string `json:"image_full"`
			ImageThumb string `json:"image_thumb"`
		} `json:"gallery"`
	}
	if err := json.NewDecoder(io.LimitReader(resp2.Body, 1<<20)).Decode(&detail); err != nil {
		return nil, false
	}
	if detail.JacketFullURL == "" {
		return nil, false
	}
	title := strings.TrimSpace(detail.TitleJA)
	if title == "" {
		title = strings.TrimSpace(detail.TitleEN)
	}
	var actors []string
	for _, a := range detail.Actresses {
		n := strings.TrimSpace(a.NameKanji)
		if n == "" {
			n = strings.TrimSpace(a.NameRomaji)
		}
		if n != "" {
			actors = append(actors, n)
		}
	}
	var samples []string
	for _, g := range detail.Gallery {
		img := strings.TrimSpace(g.ImageFull)
		if img == "" {
			img = strings.TrimSpace(g.ImageThumb)
		}
		// Upgrade any DMM small sample thumb (.../abc123-1.jpg) on pics.dmm.co.jp or awsimgsrc.dmm.co.jp to full-res (.../abc123jp-1.jpg).
		if strings.Contains(img, "dmm.co.jp/") && strings.Contains(img, "/digital/video/") && !strings.Contains(img, "jp-") {
			if idx := strings.LastIndex(img, "-"); idx > 0 {
				img = img[:idx] + "jp" + img[idx:]
			}
		}
		if img != "" {
			samples = append(samples, img)
			if len(samples) >= 6 {
				break
			}
		}
	}
	return &AdultDiscoverItem{
		Code:        strings.ToUpper(code),
		Title:       title,
		Date:        detail.ReleaseDate,
		Runtime:     detail.RuntimeMins,
		Studio:      detail.MakerNameJA,
		Actors:      actors,
		CoverURL:    detail.JacketFullURL,
		Samples:     samples,
		SampleVideo: strings.TrimSpace(detail.SampleURL),
	}, true
}

// DiscoverAdult returns a randomized batch of trending unowned releases with
// cover art and official highlight stills (gallery), excluding any codes in excludeCodes
// so clicking "换一批" always brings completely fresh items.
// category: "" / "all" (mixed studio + FC2), "studio" (mainstream studios), "fc2" (FC2 amateur).
func (s *AdultStore) DiscoverAdult(ctx context.Context, excludeCodes []string, category string) ([]AdultDiscoverItem, error) {
	category = strings.ToLower(strings.TrimSpace(category))
	if category == "fc2" {
		return s.discoverFC2Adult(ctx, excludeCodes, 6)
	}
	owned := map[string]bool{}
	for _, it := range s.Library() {
		if it.Code != "" {
			owned[strings.ToUpper(it.Code)] = true
		}
	}
	excluded := map[string]bool{}
	for _, c := range excludeCodes {
		if cc := strings.ToUpper(strings.TrimSpace(c)); cc != "" {
			excluded[cc] = true
		}
	}

	adultDiscMu.Lock()
	stale := len(adultDiscCandidates) == 0 || time.Since(adultDiscAt) >= 2*time.Hour
	adultDiscMu.Unlock()

	fetchStudioCandidates := func(count int) []string {
		studios := []string{"SONE", "IPZZ", "MIDV", "JUQ", "PRED", "CAWD", "MIDA", "SSIS", "ABW", "STARS", "PPPE", "FSDSS", "MIAB", "DLDSS", "EBWH", "ADN"}
		rand.Shuffle(len(studios), func(i, j int) { studios[i], studios[j] = studios[j], studios[i] })
		if count > len(studios) {
			count = len(studios)
		}
		picked := studios[:count]
		seen := map[string]bool{}
		all := make([]string, 0, 200)
		for idx, st := range picked {
			if ctx.Err() != nil {
				break
			}
			if idx > 0 {
				select {
				case <-ctx.Done():
				case <-time.After(350 * time.Millisecond):
				}
			}
			u := "https://sukebei.nyaa.si/?page=rss&c=2_2&q=" + url.QueryEscape(st)
			fctx, fc := context.WithTimeout(ctx, 6*time.Second)
			req, err := http.NewRequestWithContext(fctx, http.MethodGet, u, nil)
			if err != nil {
				fc()
				continue
			}
			req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
			resp, err := s.httpClient().Do(req)
			if err != nil {
				fc()
				continue
			}
			raw, _ := io.ReadAll(io.LimitReader(resp.Body, 512<<10))
			resp.Body.Close()
			fc()
			for _, m := range reStdAdultCode.FindAllStringSubmatch(string(raw), -1) {
				if len(m) < 3 {
					continue
				}
				prefix := strings.ToUpper(m[1])
				if reResSkip.MatchString(prefix) {
					continue
				}
				code := prefix + "-" + m[2]
				if !seen[code] && !owned[code] {
					seen[code] = true
					all = append(all, code)
				}
			}
		}
		rand.Shuffle(len(all), func(i, j int) { all[i], all[j] = all[j], all[i] })
		return all
	}

	if stale {
		all := fetchStudioCandidates(4)
		adultDiscMu.Lock()
		adultDiscCandidates = all
		adultDiscPool = nil
		adultDiscTried = map[string]bool{}
		adultDiscAt = time.Now()
		adultDiscMu.Unlock()
	}

	// Check how many un-excluded items are already enriched in pool.
	adultDiscMu.Lock()
	available := 0
	for _, it := range adultDiscPool {
		c := strings.ToUpper(it.Code)
		if !owned[c] && !excluded[c] {
			available++
		}
	}
	var toFetch []string
	if available < 6 {
		for _, code := range adultDiscCandidates {
			if !adultDiscTried[code] && !owned[code] && !excluded[code] {
				adultDiscTried[code] = true
				toFetch = append(toFetch, code)
				if len(toFetch) >= 12 {
					break
				}
			}
		}
	}
	adultDiscMu.Unlock()

	// If candidate pool ran dry after many "换一批" clicks, pull fresh codes from other studios.
	if available < 6 && len(toFetch) < 6 {
		more := fetchStudioCandidates(3)
		adultDiscMu.Lock()
		existing := map[string]bool{}
		for _, c := range adultDiscCandidates {
			existing[c] = true
		}
		for _, code := range more {
			if !existing[code] {
				adultDiscCandidates = append(adultDiscCandidates, code)
				existing[code] = true
			}
			if len(toFetch) < 12 && !adultDiscTried[code] && !owned[code] && !excluded[code] {
				adultDiscTried[code] = true
				toFetch = append(toFetch, code)
			}
		}
		adultDiscMu.Unlock()
	}

	if len(toFetch) > 0 {
		var (
			wg  sync.WaitGroup
			mu  sync.Mutex
			sem = make(chan struct{}, 2) // gentle concurrency avoids r18.dev burst throttling
			add []AdultDiscoverItem
		)
		for _, code := range toFetch {
			wg.Add(1)
			go func(c string) {
				defer wg.Done()
				sem <- struct{}{}
				defer func() {
					time.Sleep(120 * time.Millisecond)
					<-sem
				}()
				tctx, tc := context.WithTimeout(ctx, 6*time.Second)
				defer tc()
				if item, ok := s.fetchR18DiscoverDetail(tctx, c); ok {
					mu.Lock()
					add = append(add, *item)
					mu.Unlock()
				}
			}(code)
		}
		wg.Wait()
		if len(add) > 0 {
			adultDiscMu.Lock()
			adultDiscPool = append(adultDiscPool, add...)
			adultDiscMu.Unlock()
		}
	}

	adultDiscMu.Lock()
	pool := append([]AdultDiscoverItem(nil), adultDiscPool...)
	adultDiscMu.Unlock()

	// Prefer un-excluded items; only fall back to full pool if user cycled through everything.
	fresh := make([]AdultDiscoverItem, 0, len(pool))
	fallback := make([]AdultDiscoverItem, 0, len(pool))
	for _, it := range pool {
		c := strings.ToUpper(it.Code)
		if owned[c] {
			continue
		}
		if !excluded[c] {
			fresh = append(fresh, it)
		} else {
			fallback = append(fallback, it)
		}
	}
	chosen := fresh
	if len(chosen) < 6 {
		rand.Shuffle(len(fallback), func(i, j int) { fallback[i], fallback[j] = fallback[j], fallback[i] })
		chosen = append(chosen, fallback...)
	} else {
		rand.Shuffle(len(chosen), func(i, j int) { chosen[i], chosen[j] = chosen[j], chosen[i] })
	}
	if len(chosen) > 6 {
		chosen = chosen[:6]
	}
	// In mixed mode ("all" or default ""), blend in 2 fresh FC2 amateur picks alongside 4 studio picks.
	if category == "" || category == "all" {
		if fc2Items, err := s.discoverFC2Adult(ctx, excludeCodes, 2); err == nil && len(fc2Items) > 0 {
			if len(chosen) > 4 {
				chosen = chosen[:4]
			}
			chosen = append(chosen, fc2Items...)
			rand.Shuffle(len(chosen), func(i, j int) { chosen[i], chosen[j] = chosen[j], chosen[i] })
		}
	}
	return chosen, nil
}

func (s *AdultStore) discoverFC2Adult(ctx context.Context, excludeCodes []string, want int) ([]AdultDiscoverItem, error) {
	owned := map[string]bool{}
	for _, it := range s.Library() {
		if it.Code != "" {
			owned[strings.ToUpper(it.Code)] = true
		}
	}
	excluded := map[string]bool{}
	for _, c := range excludeCodes {
		if cc := strings.ToUpper(strings.TrimSpace(c)); cc != "" {
			excluded[cc] = true
		}
	}

	adultFC2Mu.Lock()
	stale := len(adultFC2Candidates) == 0 || time.Since(adultFC2At) >= 2*time.Hour
	adultFC2Mu.Unlock()

	if stale {
		queries := []string{"FC2-PPV", "FC2-PPV 无码", "FC2-PPV 素人"}
		rand.Shuffle(len(queries), func(i, j int) { queries[i], queries[j] = queries[j], queries[i] })
		seen := map[string]bool{}
		all := make([]string, 0, 120)
		for idx, q := range queries[:2] {
			if ctx.Err() != nil {
				break
			}
			if idx > 0 {
				select {
				case <-ctx.Done():
				case <-time.After(300 * time.Millisecond):
				}
			}
			u := "https://sukebei.nyaa.si/?page=rss&c=2_2&q=" + url.QueryEscape(q)
			fctx, fc := context.WithTimeout(ctx, 6*time.Second)
			req, err := http.NewRequestWithContext(fctx, http.MethodGet, u, nil)
			if err != nil {
				fc()
				continue
			}
			req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
			resp, err := s.httpClient().Do(req)
			if err != nil {
				fc()
				continue
			}
			raw, _ := io.ReadAll(io.LimitReader(resp.Body, 512<<10))
			resp.Body.Close()
			fc()
			for _, m := range reFC2Code.FindAllStringSubmatch(string(raw), -1) {
				if len(m) < 2 {
					continue
				}
				id := m[1]
				code := "FC2-PPV-" + id
				if !seen[id] && !owned[code] {
					seen[id] = true
					all = append(all, id)
				}
			}
		}
		rand.Shuffle(len(all), func(i, j int) { all[i], all[j] = all[j], all[i] })
		adultFC2Mu.Lock()
		adultFC2Candidates = all
		adultFC2Pool = nil
		adultFC2Tried = map[string]bool{}
		adultFC2At = time.Now()
		adultFC2Mu.Unlock()
	}

	adultFC2Mu.Lock()
	available := 0
	for _, it := range adultFC2Pool {
		c := strings.ToUpper(it.Code)
		if !owned[c] && !excluded[c] {
			available++
		}
	}
	var toFetch []string
	if available < want {
		for _, id := range adultFC2Candidates {
			code := "FC2-PPV-" + id
			if !adultFC2Tried[id] && !owned[code] && !excluded[code] {
				adultFC2Tried[id] = true
				toFetch = append(toFetch, id)
				if len(toFetch) >= want*2+2 {
					break
				}
			}
		}
	}
	adultFC2Mu.Unlock()

	if len(toFetch) > 0 {
		var (
			wg  sync.WaitGroup
			mu  sync.Mutex
			sem = make(chan struct{}, 3)
			add []AdultDiscoverItem
		)
		for _, id := range toFetch {
			wg.Add(1)
			go func(fid string) {
				defer wg.Done()
				sem <- struct{}{}
				defer func() {
					time.Sleep(100 * time.Millisecond)
					<-sem
				}()
				tctx, tc := context.WithTimeout(ctx, 6*time.Second)
				defer tc()
				if item, ok := s.fetchFC2DiscoverDetail(tctx, fid); ok {
					mu.Lock()
					add = append(add, *item)
					mu.Unlock()
				}
			}(id)
		}
		wg.Wait()
		if len(add) > 0 {
			adultFC2Mu.Lock()
			adultFC2Pool = append(adultFC2Pool, add...)
			adultFC2Mu.Unlock()
		}
	}

	adultFC2Mu.Lock()
	pool := append([]AdultDiscoverItem(nil), adultFC2Pool...)
	adultFC2Mu.Unlock()

	fresh := make([]AdultDiscoverItem, 0, len(pool))
	fallback := make([]AdultDiscoverItem, 0, len(pool))
	for _, it := range pool {
		c := strings.ToUpper(it.Code)
		if owned[c] {
			continue
		}
		if !excluded[c] {
			fresh = append(fresh, it)
		} else {
			fallback = append(fallback, it)
		}
	}
	chosen := fresh
	if len(chosen) < want {
		rand.Shuffle(len(fallback), func(i, j int) { fallback[i], fallback[j] = fallback[j], fallback[i] })
		chosen = append(chosen, fallback...)
	} else {
		rand.Shuffle(len(chosen), func(i, j int) { chosen[i], chosen[j] = chosen[j], chosen[i] })
	}
	if len(chosen) > want {
		chosen = chosen[:want]
	}
	return chosen, nil
}

// ActorWorks finds other releases starring the given actor/actress (or FC2 seller),
// enriched with HD covers, highlight stills, and whether each title is already in the private library.
func (s *AdultStore) ActorWorks(ctx context.Context, actor string, page int) ([]AdultDiscoverItem, bool, error) {
	actor = strings.TrimSpace(actor)
	if actor == "" {
		return nil, false, nil
	}
	if page < 1 {
		page = 1
	}
	owned := map[string]bool{}
	for _, it := range s.Library() {
		if it.Code != "" {
			owned[strings.ToUpper(it.Code)] = true
		}
	}

	cacheKey := strings.ToLower(actor) + "#" + strconv.Itoa(page)
	actorWorksMu.Lock()
	if hit, ok := actorWorksCache[cacheKey]; ok && time.Since(hit.at) < 30*time.Minute {
		actorWorksMu.Unlock()
		out := make([]AdultDiscoverItem, len(hit.items))
		for i, it := range hit.items {
			it.InLibrary = owned[strings.ToUpper(it.Code)]
			out[i] = it
		}
		return out, hit.hasMore, nil
	}
	actorWorksMu.Unlock()

	u := "https://sukebei.nyaa.si/?page=rss&c=2_2&q=" + url.QueryEscape(actor)
	fctx, fc := context.WithTimeout(ctx, 7*time.Second)
	defer fc()
	req, err := http.NewRequestWithContext(fctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, false, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
	resp, err := s.httpClient().Do(req)
	if err != nil {
		return nil, false, err
	}
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 512<<10))
	resp.Body.Close()

	body := string(raw)
	seen := map[string]bool{}
	codes := make([]string, 0, 48)
	for _, m := range reFC2Code.FindAllStringSubmatch(body, -1) {
		if len(m) >= 2 {
			code := "FC2-PPV-" + m[1]
			if !seen[code] {
				seen[code] = true
				codes = append(codes, code)
			}
		}
	}
	for _, m := range reStdAdultCode.FindAllStringSubmatch(body, -1) {
		if len(m) < 3 {
			continue
		}
		prefix := strings.ToUpper(m[1])
		if reResSkip.MatchString(prefix) {
			continue
		}
		code := prefix + "-" + m[2]
		if !seen[code] {
			seen[code] = true
			codes = append(codes, code)
		}
	}

	const perPage = 8
	start := (page - 1) * perPage
	if start >= len(codes) {
		return []AdultDiscoverItem{}, false, nil
	}
	end := start + perPage
	if end > len(codes) {
		end = len(codes)
	}
	hasMore := end < len(codes)
	slice := codes[start:end]

	var (
		wg  sync.WaitGroup
		mu  sync.Mutex
		sem = make(chan struct{}, 3)
		res = make([]AdultDiscoverItem, 0, len(slice))
	)
	for _, code := range slice {
		wg.Add(1)
		go func(c string) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() {
				time.Sleep(100 * time.Millisecond)
				<-sem
			}()
			tctx, tc := context.WithTimeout(ctx, 6*time.Second)
			defer tc()
			var item *AdultDiscoverItem
			var ok bool
			if strings.HasPrefix(c, "FC2-PPV-") {
				item, ok = s.fetchFC2DiscoverDetail(tctx, strings.TrimPrefix(c, "FC2-PPV-"))
			} else {
				item, ok = s.fetchR18DiscoverDetail(tctx, c)
			}
			if ok && item != nil {
				item.InLibrary = owned[strings.ToUpper(item.Code)]
				mu.Lock()
				res = append(res, *item)
				mu.Unlock()
			}
		}(code)
	}
	wg.Wait()

	actorWorksMu.Lock()
	actorWorksCache[cacheKey] = struct {
		at      time.Time
		items   []AdultDiscoverItem
		hasMore bool
	}{at: time.Now(), items: res, hasMore: hasMore}
	actorWorksMu.Unlock()

	return res, hasMore, nil
}

// --- 6. Additional Verified High-Quality Adult Magnet Sources (ApiBay + Torrents-CSV) ---

func (s *AdultStore) searchApiBayAdult(ctx context.Context, query string) ([]ResourceHit, error) {
	u := "https://apibay.org/q.php?q=" + url.QueryEscape(query) + "&cat=500"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
	resp, err := s.httpClient().Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	var rows []struct {
		Name     string `json:"name"`
		InfoHash string `json:"info_hash"`
		Seeders  string `json:"seeders"`
		Size     string `json:"size"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&rows); err != nil {
		return nil, err
	}
	out := make([]ResourceHit, 0, len(rows))
	for _, r := range rows {
		if r.InfoHash == "" || strings.HasPrefix(r.InfoHash, "00000000") || r.Name == "" {
			continue
		}
		sz, _ := strconv.ParseInt(r.Size, 10, 64)
		sd, _ := strconv.Atoi(r.Seeders)
		mag := "magnet:?xt=urn:btih:" + strings.ToUpper(r.InfoHash) + "&dn=" + url.QueryEscape(r.Name)
		out = append(out, ResourceHit{
			ID:      "ab_" + strings.ToLower(r.InfoHash[:min(12, len(r.InfoHash))]),
			Kind:    "magnet",
			Title:   r.Name,
			URL:     mag,
			Size:    sz,
			Seeders: sd,
			Source:  "ApiBay",
		})
		if len(out) >= 25 {
			break
		}
	}
	return out, nil
}

func (s *AdultStore) searchTorrentsCSV(ctx context.Context, query string) ([]ResourceHit, error) {
	u := "https://torrents-csv.com/service/search?q=" + url.QueryEscape(query) + "&size=25"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
	resp, err := s.httpClient().Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	var payload struct {
		Torrents []struct {
			InfoHash string `json:"infohash"`
			Name     string `json:"name"`
			Size     int64  `json:"size_bytes"`
			Seeders  int    `json:"seeders"`
		} `json:"torrents"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&payload); err != nil {
		return nil, err
	}
	out := make([]ResourceHit, 0, len(payload.Torrents))
	for _, r := range payload.Torrents {
		if r.InfoHash == "" || r.Name == "" {
			continue
		}
		mag := "magnet:?xt=urn:btih:" + strings.ToUpper(r.InfoHash) + "&dn=" + url.QueryEscape(r.Name)
		out = append(out, ResourceHit{
			ID:      "tc_" + strings.ToLower(r.InfoHash[:min(12, len(r.InfoHash))]),
			Kind:    "magnet",
			Title:   r.Name,
			URL:     mag,
			Size:    r.Size,
			Seeders: r.Seeders,
			Source:  "Torrents-CSV",
		})
	}
	return out, nil
}
