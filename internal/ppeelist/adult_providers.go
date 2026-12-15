package ppeelist

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"github.com/PuerkitoBio/goquery"
	"golang.org/x/text/encoding/japanese"
)

var (
	rePondoDateCode  = regexp.MustCompile(`^(?:1PONDO-|10MUSUME-|CARIB-|PACO-)?(\d{6})[-_](\d{2,3})$`)
	reHeyzoCode      = regexp.MustCompile(`^HEYZO-(\d{3,5})$`)
	reTokyoHotCode   = regexp.MustCompile(`^(?:TOKYO-HOT-)?(N|K|KB)-?(\d{3,4})$`)
	reCaribDate      = regexp.MustCompile(`(\d{4})/(\d{2})/(\d{2})`)
	reCaribDuration  = regexp.MustCompile(`(\d{2}):(\d{2}):(\d{2})`)
	reHeyzoLDDuration = regexp.MustCompile(`PT(?:(\d+)H)?(?:(\d+)M)?`)
	reFC2DBTitle     = regexp.MustCompile(`^\[\s*FC2[-_\s]?PPV[-_\s]?(\d+)\s*\]\s*(.*)$`)
)

func (s *AdultStore) getProviderBody(ctx context.Context, rawURL string) ([]byte, string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, "", err
	}
	req.Header.Set("User-Agent", javdbWebUserAgent)
	req.Header.Set("Accept-Language", "ja,zh-CN;q=0.9,en;q=0.7")
	resp, err := s.httpClient().Do(req)
	if err != nil {
		return nil, "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, "", fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return nil, "", err
	}
	if isCloudflarePage(body) {
		return nil, "", fmt.Errorf("cloudflare challenge")
	}
	return body, resp.Request.URL.String(), nil
}

func (s *AdultStore) scrapePondoFamily(ctx context.Context, code string) (*AdultMeta, error) {
	up := strings.ToUpper(strings.TrimSpace(code))
	m := rePondoDateCode.FindStringSubmatch(up)
	if m == nil {
		return nil, fmt.Errorf("not 1pondo/10musume code")
	}
	movieID := m[1] + "_" + m[2]
	is10Musume := strings.HasPrefix(up, "10MUSUME-") || len(m[2]) == 2
	baseURL := "https://www.1pondo.tv/"
	source := "1pondo"
	studio := "一本道"
	expectedSite := 2470
	if is10Musume {
		baseURL = "https://www.10musume.com/"
		source = "10musume"
		studio = "天然むすめ"
		expectedSite = 2471
	}
	body, _, err := s.getProviderBody(ctx, baseURL+"dyn/phpauto/movie_details/movie_id/"+movieID+".json")
	if err != nil {
		return nil, err
	}
	var doc struct {
		MovieID     string   `json:"MovieID"`
		SiteID      int      `json:"SiteID"`
		Title       string   `json:"Title"`
		TitleEn     string   `json:"TitleEn"`
		Release     string   `json:"Release"`
		Duration    int      `json:"Duration"`
		ThumbHigh   string   `json:"ThumbHigh"`
		ThumbUltra  string   `json:"ThumbUltra"`
		MovieThumb  string   `json:"MovieThumb"`
		ActressesJa []string `json:"ActressesJa"`
		ActressesEn []string `json:"ActressesEn"`
		UCNAME      []string `json:"UCNAME"`
		Series      string   `json:"Series"`
		Desc        string   `json:"Desc"`
		SampleFiles []struct {
			URL string `json:"URL"`
		} `json:"SampleFiles"`
	}
	if err := json.Unmarshal(body, &doc); err != nil {
		return nil, err
	}
	if doc.MovieID != movieID || (doc.SiteID != 0 && doc.SiteID != expectedSite) {
		return nil, fmt.Errorf("pondo id mismatch")
	}
	title := strings.TrimSpace(doc.Title)
	if title == "" {
		title = strings.TrimSpace(doc.TitleEn)
	}
	if title == "" {
		return nil, fmt.Errorf("empty pondo title")
	}
	cover := firstNonEmpty(doc.ThumbHigh, doc.ThumbUltra, doc.MovieThumb)
	actors := doc.ActressesJa
	if len(actors) == 0 {
		actors = doc.ActressesEn
	}
	date := strings.TrimSpace(doc.Release)
	if len(date) >= 10 {
		date = date[:10]
	}
	yr := 0
	if len(date) >= 4 {
		yr, _ = strconv.Atoi(date[:4])
	}
	trailer := ""
	if len(doc.SampleFiles) > 0 {
		trailer = strings.TrimSpace(doc.SampleFiles[0].URL)
	}
	return &AdultMeta{
		Code:       up,
		Title:      title,
		Date:       date,
		Year:       yr,
		Runtime:    doc.Duration / 60,
		Studio:     studio,
		Series:     strings.TrimSpace(doc.Series),
		Actors:     actors,
		Genres:     doc.UCNAME,
		Plot:       strings.TrimSpace(doc.Desc),
		CoverURL:   cover,
		ThumbURL:   cover,
		TrailerURL: trailer,
		Source:     source,
	}, nil
}

func (s *AdultStore) scrapeCaribbeancom(ctx context.Context, code string) (*AdultMeta, error) {
	up := strings.ToUpper(strings.TrimSpace(code))
	m := rePondoDateCode.FindStringSubmatch(up)
	if m == nil || len(m[2]) != 3 {
		return nil, fmt.Errorf("not caribbeancom code")
	}
	siteID := m[1] + "-" + m[2]
	raw, _, err := s.getProviderBody(ctx, "https://www.caribbeancom.com/moviepages/"+url.PathEscape(siteID)+"/index.html")
	if err != nil {
		return nil, err
	}
	decoded, err := japanese.EUCJP.NewDecoder().Bytes(raw)
	if err != nil {
		decoded = raw
	}
	if !bytes.Contains(decoded, []byte("moviepages")) || !bytes.Contains(decoded, []byte(siteID)) {
		return nil, fmt.Errorf("caribbeancom mismatch")
	}
	doc, err := goquery.NewDocumentFromReader(bytes.NewReader(decoded))
	if err != nil {
		return nil, err
	}
	title := strings.TrimSpace(doc.Find("#moviepages h1[itemprop='name']").First().Text())
	if title == "" {
		title = strings.TrimSpace(doc.Find("#moviepages h1").First().Text())
	}
	if title == "" {
		return nil, fmt.Errorf("caribbeancom no title")
	}
	var actors []string
	var genres []string
	var date string
	var runtime int
	doc.Find("#moviepages li").Each(func(_ int, li *goquery.Selection) {
		spec := strings.TrimSpace(li.Find("span.spec-title").First().Text())
		content := li.Find("span.spec-content").First()
		switch {
		case strings.Contains(spec, "出演"):
			content.Find("a").Each(func(_ int, a *goquery.Selection) {
				if n := strings.TrimSpace(a.Text()); n != "" {
					actors = append(actors, n)
				}
			})
		case strings.Contains(spec, "配信日"):
			if dm := reCaribDate.FindStringSubmatch(content.Text()); len(dm) == 4 {
				date = dm[1] + "-" + dm[2] + "-" + dm[3]
			}
		case strings.Contains(spec, "再生時間"):
			if tm := reCaribDuration.FindStringSubmatch(content.Text()); len(tm) == 4 {
				h, _ := strconv.Atoi(tm[1])
				mins, _ := strconv.Atoi(tm[2])
				runtime = h*60 + mins
			}
		case strings.Contains(spec, "タグ"):
			content.Find("a").Each(func(_ int, a *goquery.Selection) {
				if g := strings.TrimSpace(a.Text()); g != "" {
					genres = append(genres, g)
				}
			})
		}
	})
	yr := 0
	if len(date) >= 4 {
		yr, _ = strconv.Atoi(date[:4])
	}
	cover := "https://www.caribbeancom.com/moviepages/" + siteID + "/images/l_l.jpg"
	plot := strings.TrimSpace(doc.Find("p[itemprop='description']").First().Text())
	var samples []string
	doc.Find(".gallery-image-wrap a.fancy-gallery").Each(func(_ int, a *goquery.Selection) {
		if len(samples) >= 10 {
			return
		}
		href := strings.TrimSpace(a.AttrOr("href", ""))
		if href == "" || strings.Contains(href, "/member/") {
			return
		}
		if strings.HasPrefix(href, "/") {
			href = "https://www.caribbeancom.com" + href
		}
		samples = append(samples, href)
	})
	return &AdultMeta{
		Code:     up,
		Title:    title,
		Date:     date,
		Year:     yr,
		Runtime:  runtime,
		Studio:   "カリビアンコム",
		Actors:   actors,
		Genres:   genres,
		Plot:     plot,
		CoverURL: cover,
		ThumbURL: cover,
		Samples:  dedupStringsCap(samples, 10),
		Source:   "caribbeancom",
	}, nil
}

func (s *AdultStore) scrapeHEYZO(ctx context.Context, code string) (*AdultMeta, error) {
	up := strings.ToUpper(strings.TrimSpace(code))
	m := reHeyzoCode.FindStringSubmatch(up)
	if m == nil {
		return nil, fmt.Errorf("not heyzo code")
	}
	id := m[1]
	raw, _, err := s.getProviderBody(ctx, "https://www.heyzo.com/moviepages/"+id+"/index.html")
	if err != nil {
		return nil, err
	}
	doc, err := goquery.NewDocumentFromReader(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	ogURL := strings.TrimSpace(doc.Find("meta[property='og:url']").AttrOr("content", ""))
	if ogURL != "" && !strings.Contains(ogURL, "/moviepages/"+id+"/") {
		return nil, fmt.Errorf("heyzo mismatch")
	}
	title := strings.TrimSpace(doc.Find("#movie h1").First().Text())
	if title == "" {
		return nil, fmt.Errorf("heyzo no title")
	}
	date := strings.TrimSpace(doc.Find(".table-release-day td").Last().Text())
	if len(date) >= 10 {
		date = date[:10]
	}
	var actors []string
	doc.Find(".table-actor a").Each(func(_ int, a *goquery.Selection) {
		if n := strings.TrimSpace(a.Text()); n != "" {
			actors = append(actors, n)
		}
	})
	var genres []string
	doc.Find(".table-tag-keyword-big a").Each(func(_ int, a *goquery.Selection) {
		if g := strings.TrimSpace(a.Text()); g != "" {
			genres = append(genres, g)
		}
	})
	runtime := 0
	doc.Find("script[type='application/ld+json']").Each(func(_ int, sc *goquery.Selection) {
		var ld struct {
			Type     string `json:"@type"`
			Duration string `json:"duration"`
		}
		if json.Unmarshal([]byte(sc.Text()), &ld) == nil && ld.Type == "Movie" {
			if dm := reHeyzoLDDuration.FindStringSubmatch(ld.Duration); dm != nil {
				h, _ := strconv.Atoi(dm[1])
				mins, _ := strconv.Atoi(dm[2])
				runtime = h*60 + mins
			}
		}
	})
	yr := 0
	if len(date) >= 4 {
		yr, _ = strconv.Atoi(date[:4])
	}
	cover := "https://www.heyzo.com/contents/3000/" + id + "/images/player_thumbnail.jpg"
	return &AdultMeta{
		Code:     "HEYZO-" + id,
		Title:    title,
		Date:     date,
		Year:     yr,
		Runtime:  runtime,
		Studio:   "HEYZO",
		Actors:   actors,
		Genres:   genres,
		CoverURL: cover,
		ThumbURL: cover,
		Source:   "heyzo",
	}, nil
}

func (s *AdultStore) scrapeTokyoHot(ctx context.Context, code string) (*AdultMeta, error) {
	up := strings.ToUpper(strings.TrimSpace(code))
	m := reTokyoHotCode.FindStringSubmatch(up)
	if m == nil {
		return nil, fmt.Errorf("not tokyohot code")
	}
	id := strings.ToLower(m[1] + m[2])
	raw, _, err := s.getProviderBody(ctx, "https://my.tokyo-hot.com/product/"+url.PathEscape(id)+"/?lang=ja")
	if err != nil {
		return nil, err
	}
	doc, err := goquery.NewDocumentFromReader(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	title := strings.TrimSpace(doc.Find(".contents h2").First().Text())
	if title == "" {
		title = strings.TrimSpace(doc.Find("#main h2").First().Text())
	}
	if title == "" {
		return nil, fmt.Errorf("tokyohot no title")
	}
	cover := strings.TrimSpace(doc.Find(".flowplayer video").AttrOr("poster", ""))
	if cover == "" {
		cover = strings.TrimSpace(doc.Find(".contents img").First().AttrOr("src", ""))
	}
	if strings.HasPrefix(cover, "/") {
		cover = "https://my.tokyo-hot.com" + cover
	}
	var actors []string
	var date string
	var series string
	doc.Find(".infowrapper dl dt").Each(func(_ int, dt *goquery.Selection) {
		key := strings.TrimSpace(dt.Text())
		dd := dt.Next()
		switch {
		case strings.Contains(key, "出演"):
			dd.Find("a").Each(func(_ int, a *goquery.Selection) {
				if n := strings.TrimSpace(a.Text()); n != "" {
					actors = append(actors, n)
				}
			})
		case strings.Contains(key, "配信"):
			date = strings.TrimSpace(dd.Text())
			if len(date) >= 10 {
				date = strings.ReplaceAll(date[:10], "/", "-")
			}
		case strings.Contains(key, "シリーズ"):
			series = strings.TrimSpace(dd.Text())
		}
	})
	yr := 0
	if len(date) >= 4 {
		yr, _ = strconv.Atoi(date[:4])
	}
	return &AdultMeta{
		Code:     strings.ToUpper(id),
		Title:    title,
		Date:     date,
		Year:     yr,
		Studio:   "Tokyo-Hot",
		Series:   series,
		Actors:   actors,
		CoverURL: cover,
		ThumbURL: cover,
		Source:   "tokyohot",
	}, nil
}

func (s *AdultStore) scrapeFC2DB(ctx context.Context, fc2ID string) (*AdultMeta, error) {
	fc2ID = strings.TrimSpace(fc2ID)
	if fc2ID == "" {
		return nil, fmt.Errorf("empty fc2 id")
	}
	raw, _, err := s.getProviderBody(ctx, "https://fc2db.net/work/"+url.PathEscape(fc2ID)+"/")
	if err != nil {
		return nil, err
	}
	doc, err := goquery.NewDocumentFromReader(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	title := ""
	confirmed := false
	doc.Find("h1").EachWithBreak(func(_ int, h1 *goquery.Selection) bool {
		t := strings.TrimSpace(h1.Text())
		if m := reFC2DBTitle.FindStringSubmatch(t); m != nil {
			if m[1] == fc2ID {
				title = strings.TrimSpace(m[2])
				confirmed = true
				return false
			}
		}
		return true
	})
	if !confirmed || title == "" {
		return nil, fmt.Errorf("fc2db mismatch")
	}
	var actors []string
	doc.Find("a[href*='/actress/']").Each(func(_ int, a *goquery.Selection) {
		if n := strings.TrimSpace(a.Text()); n != "" {
			actors = append(actors, n)
		}
	})
	var genres []string
	doc.Find("a[href*='/work-tags/']").Each(func(_ int, a *goquery.Selection) {
		if g := strings.TrimSpace(a.Text()); g != "" {
			genres = append(genres, g)
		}
	})
	cover := strings.TrimSpace(doc.Find("meta[property='og:image']").AttrOr("content", ""))
	return &AdultMeta{
		Code:     "FC2-PPV-" + fc2ID,
		Title:    title,
		Studio:   "FC2 素人",
		Actors:   actors,
		Genres:   genres,
		CoverURL: cover,
		ThumbURL: cover,
		Source:   "fc2db",
	}, nil
}

func (s *AdultStore) scrapeJav321(ctx context.Context, code string) (*AdultMeta, error) {
	up := strings.ToUpper(strings.TrimSpace(code))
	if up == "" || strings.HasPrefix(up, "FC2") || strings.HasPrefix(up, "HEYZO") {
		return nil, fmt.Errorf("unsupported jav321 code")
	}
	form := url.Values{"sn": {up}}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://www.jav321.com/search", strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", javdbWebUserAgent)
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, err := s.httpClient().Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !strings.Contains(resp.Request.URL.Path, "/video/") {
		return nil, fmt.Errorf("jav321 not found")
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	doc, err := goquery.NewDocumentFromReader(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	title := strings.TrimSpace(doc.Find(".panel-heading h3").First().Text())
	if title == "" {
		return nil, fmt.Errorf("jav321 no title")
	}
	cover := strings.TrimSpace(doc.Find(".panel-body img.img-responsive").First().AttrOr("src", ""))
	if strings.HasPrefix(cover, "//") {
		cover = "https:" + cover
	}
	var actors []string
	doc.Find(".panel-body a[href*='/star/']").Each(func(_ int, a *goquery.Selection) {
		if n := strings.TrimSpace(a.Text()); n != "" {
			actors = append(actors, n)
		}
	})
	return &AdultMeta{
		Code:     up,
		Title:    title,
		Actors:   actors,
		CoverURL: cover,
		Source:   "jav321",
	}, nil
}

// mergeAdultMeta merges secondary metadata candidates into primary, filling missing fields
// (actors, genres, studio, cover, rating, runtime, date) without overwriting primary's title/source.
func mergeAdultMeta(primary *AdultMeta, extras ...*AdultMeta) *AdultMeta {
	if primary == nil {
		for _, e := range extras {
			if e != nil {
				cp := *e
				return &cp
			}
		}
		return nil
	}
	out := *primary
	for _, ex := range extras {
		if ex == nil {
			continue
		}
		if out.Title == "" {
			out.Title = ex.Title
		}
		if out.Date == "" {
			out.Date = ex.Date
		}
		if out.Year == 0 {
			out.Year = ex.Year
		}
		if out.Runtime == 0 {
			out.Runtime = ex.Runtime
		}
		if out.Rating == 0 {
			out.Rating = ex.Rating
		}
		if out.Studio == "" {
			out.Studio = ex.Studio
		}
		if out.Series == "" {
			out.Series = ex.Series
		}
		if len(out.Actors) == 0 && len(ex.Actors) > 0 {
			out.Actors = ex.Actors
		}
		if len(out.Genres) == 0 && len(ex.Genres) > 0 {
			out.Genres = ex.Genres
		}
		if out.Plot == "" && ex.Plot != "" {
			out.Plot = ex.Plot
		}
		if out.CoverURL == "" {
			out.CoverURL = ex.CoverURL
		}
		if out.ThumbURL == "" {
			out.ThumbURL = ex.ThumbURL
		}
		if len(out.Samples) == 0 && len(ex.Samples) > 0 {
			out.Samples = ex.Samples
		}
		if out.JavdbID == "" {
			out.JavdbID = ex.JavdbID
		}
		if out.TrailerURL == "" {
			out.TrailerURL = ex.TrailerURL
		}
	}
	return &out
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if s := strings.TrimSpace(v); s != "" {
			return s
		}
	}
	return ""
}
