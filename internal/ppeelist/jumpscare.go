package ppeelist

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/PuerkitoBio/goquery"
)

const (
	notScareHitTTL    = 30 * 24 * time.Hour
	notScareMissTTL   = 7 * 24 * time.Hour
	jumpscareCacheVer = 5
)

// HighEnergyMarker denotes a jump-scare or high-intensity moment along a video timeline.
type HighEnergyMarker struct {
	At        float64 `json:"at"`
	Intensity string  `json:"intensity"` // "major" | "minor"
	Source    string  `json:"source"`    // "notscare" | "danmaku"
	Label     string  `json:"label"`
}

type notScareCacheEntry struct {
	Version int                `json:"v,omitempty"`
	At      int64              `json:"at"`
	Markers []HighEnergyMarker `json:"markers"`
}

// IsHorrorOrThriller reports whether a poster's genres classify it as horror or thriller.
func IsHorrorOrThriller(poster *Poster) bool {
	if poster == nil {
		return false
	}
	for _, g := range poster.Genres {
		low := strings.ToLower(strings.TrimSpace(g))
		switch low {
		case "恐怖", "惊悚", "horror", "thriller":
			return true
		}
	}
	return false
}

var (
	reNotScareClock = regexp.MustCompile(`\b(\d{1,2}):(\d{2})(?::(\d{2}))?\b`)
	scareKeywords = []string{
		"前方高能", "高能预警", "弹幕护体",
		"吓死", "吓一跳", "吓了我", "吓到", "吓哭",
		"核能", "突脸", "回头杀",
	}
)

func swapSlugSequelToken(parts []string) ([]string, bool) {
	arabicToRoman := map[string]string{
		"2": "ii", "3": "iii", "4": "iv", "5": "v",
		"6": "vi", "7": "vii", "8": "viii", "9": "ix",
	}
	romanToArabic := map[string]string{
		"ii": "2", "iii": "3", "iv": "4", "v": "5",
		"vi": "6", "vii": "7", "viii": "8", "ix": "9",
	}
	for i := len(parts) - 1; i >= 1; i-- {
		if r, ok := arabicToRoman[parts[i]]; ok {
			alt := append([]string(nil), parts...)
			alt[i] = r
			return alt, true
		}
		if a, ok := romanToArabic[parts[i]]; ok {
			alt := append([]string(nil), parts...)
			alt[i] = a
			return alt, true
		}
	}
	return nil, false
}

func buildNotScareSlugs(original, title string, year int) []string {
	if year <= 0 {
		return nil
	}
	raw := strings.TrimSpace(original)
	if !isASCIIAlphaTitle(raw) {
		raw = strings.TrimSpace(title)
	}
	if !isASCIIAlphaTitle(raw) {
		return nil
	}
	var parts []string
	var cur strings.Builder
	for _, r := range strings.ToLower(raw) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			cur.WriteRune(r)
		} else if unicode.IsSpace(r) || r == '-' || r == '_' || r == ':' || r == '/' || r == '.' {
			if cur.Len() > 0 {
				parts = append(parts, cur.String())
				cur.Reset()
			}
		}
	}
	if cur.Len() > 0 {
		parts = append(parts, cur.String())
	}
	if len(parts) == 0 {
		return nil
	}
	var stems []string
	seenStem := map[string]bool{}
	addStem := func(p []string) {
		if len(p) == 0 {
			return
		}
		s := strings.Join(p, "-")
		if !seenStem[s] {
			seenStem[s] = true
			stems = append(stems, s)
		}
	}
	addStem(parts)
	if swapped, ok := swapSlugSequelToken(parts); ok {
		addStem(swapped)
	}
	if len(parts) > 1 && (parts[0] == "the" || parts[0] == "a" || parts[0] == "an") {
		addStem(parts[1:])
		if swapped, ok := swapSlugSequelToken(parts[1:]); ok {
			addStem(swapped)
		}
	}

	var out []string
	seenSlug := map[string]bool{}
	addSlug := func(stem string, y int) {
		if y <= 1900 || len(out) >= 6 {
			return
		}
		slug := fmt.Sprintf("%s-%d", stem, y)
		if !seenSlug[slug] {
			seenSlug[slug] = true
			out = append(out, slug)
		}
	}
	// Exact year first across all stems, then year-1 (festival premiere year, e.g. Insidious 2010 vs 2011) and year+1.
	for _, stem := range stems {
		addSlug(stem, year)
	}
	for i := 0; i < len(stems) && i < 2; i++ {
		addSlug(stems[i], year-1)
	}
	addSlug(stems[0], year+1)
	return out
}

func parseClockToSeconds(match []string) (float64, bool) {
	if len(match) < 4 {
		return 0, false
	}
	a, err1 := strconv.Atoi(match[1])
	b, err2 := strconv.Atoi(match[2])
	if err1 != nil || err2 != nil {
		return 0, false
	}
	if match[3] != "" {
		c, err3 := strconv.Atoi(match[3])
		if err3 != nil || b >= 60 || c >= 60 {
			return 0, false
		}
		return float64(a*3600 + b*60 + c), true
	}
	if b >= 60 {
		return 0, false
	}
	return float64(a*60 + b), true
}

func parseJumpScareHTML(body io.Reader, source string) []HighEnergyMarker {
	doc, err := goquery.NewDocumentFromReader(io.LimitReader(body, 2<<20))
	if err != nil {
		return nil
	}
	seen := map[int]bool{}
	var out []HighEnergyMarker
	root := doc.Find(".entry-content, .post-content, article, main").First()
	if root.Length() == 0 {
		root = doc.Selection
	}
	root.Find("li, p, tr, div.jump-scare, div.scare").Each(func(_ int, sel *goquery.Selection) {
		if sel.Children().Filter("li, p, tr").Length() > 0 {
			return
		}
		text := strings.TrimSpace(sel.Text())
		if text == "" || len(text) > 900 {
			return
		}
		loc := reNotScareClock.FindStringSubmatchIndex(text)
		if loc == nil || loc[0] > 32 {
			return
		}
		m := reNotScareClock.FindStringSubmatch(text[loc[0]:loc[1]])
		sec, ok := parseClockToSeconds(m)
		if !ok || sec <= 10 || sec > 6*3600 {
			return
		}
		bucket := int(sec)
		if seen[bucket] {
			return
		}
		low := strings.ToLower(text)
		isMajor := sel.Find("strong, b").Length() > 0 ||
			strings.Contains(low, "major") ||
			strings.Contains(low, "big jump")
		seen[bucket] = true
		intensity := "minor"
		label := "高能点"
		if isMajor {
			intensity = "major"
			label = "强高能"
		}
		out = append(out, HighEnergyMarker{
			At:        sec,
			Intensity: intensity,
			Source:    source,
			Label:     label,
		})
	})
	sort.Slice(out, func(i, j int) bool { return out[i].At < out[j].At })
	// notscare.me serves HTTP 200 shell pages for missing/unreleased titles that often contain
	// a single unrelated header/runtime clock; require at least 2 timestamps from notscare.
	if source == "notscare" && len(out) < 2 {
		return nil
	}
	return out
}

func parseNotScareHTML(body io.Reader) []HighEnergyMarker {
	return parseJumpScareHTML(body, "notscare")
}

// FetchNotScareMarkers fetches and caches movie jump-scare timestamps from
// wheresthejump.com (primary) and notscare.me (fallback).
func FetchNotScareMarkers(ctx context.Context, dataDir string, httpClient *http.Client, poster *Poster) []HighEnergyMarker {
	if poster == nil || poster.Kind != "movie" || !IsHorrorOrThriller(poster) || poster.ID <= 0 || poster.Year <= 0 {
		return nil
	}
	cacheFile := DataDir(dataDir, "jumpscares", fmt.Sprintf("%d.json", poster.ID))
	if raw, err := os.ReadFile(cacheFile); err == nil {
		var cached notScareCacheEntry
		if json.Unmarshal(raw, &cached) == nil && cached.At > 0 && cached.Version >= jumpscareCacheVer {
			ttl := notScareMissTTL
			if len(cached.Markers) > 0 {
				ttl = notScareHitTTL
			}
			if time.Since(time.Unix(cached.At, 0)) < ttl {
				return cached.Markers
			}
		}
	}
	slugs := buildNotScareSlugs(poster.Original, poster.Title, poster.Year)
	if len(slugs) == 0 {
		return nil
	}
	if httpClient == nil {
		httpClient = &http.Client{Timeout: 4500 * time.Millisecond}
	}
	type sourceSpec struct {
		name string
		url  func(slug string) string
	}
	sources := []sourceSpec{
		{name: "wheresthejump", url: func(slug string) string { return "https://wheresthejump.com/jump-scares-in-" + slug + "/" }},
		{name: "notscare", url: func(slug string) string { return "https://notscare.me/movies/jump-scares-in-" + slug }},
	}
	var markers []HighEnergyMarker
	authoritativeMiss := false
	for _, src := range sources {
		for _, slug := range slugs {
			qCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			req, err := http.NewRequestWithContext(qCtx, http.MethodGet, src.url(slug), nil)
			if err != nil {
				cancel()
				continue
			}
			req.Header.Set("User-Agent", danmakuDefaultUA)
			req.Header.Set("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")
			req.Header.Set("Accept-Language", "en-US,en;q=0.9")
			resp, err := httpClient.Do(req)
			if err != nil {
				cancel()
				continue
			}
			if resp.StatusCode == http.StatusOK {
				markers = parseJumpScareHTML(resp.Body, src.name)
				resp.Body.Close()
				cancel()
				if len(markers) > 0 {
					break
				}
				authoritativeMiss = true
				continue
			}
			if resp.StatusCode == http.StatusNotFound {
				authoritativeMiss = true
			}
			resp.Body.Close()
			cancel()
		}
		if len(markers) > 0 {
			break
		}
	}
	if len(markers) > 0 || authoritativeMiss {
		if err := os.MkdirAll(filepath.Dir(cacheFile), 0o700); err == nil {
			entry := notScareCacheEntry{Version: jumpscareCacheVer, At: time.Now().Unix(), Markers: markers}
			if data, mErr := json.Marshal(entry); mErr == nil {
				_ = writeAtomic(cacheFile, data)
			}
		}
	}
	return markers
}

func isScareDanmaku(text string) (hit bool, ahead bool) {
	for _, kw := range scareKeywords {
		if strings.Contains(text, kw) {
			return true, strings.Contains(text, "前方") || strings.Contains(text, "预警")
		}
	}
	return false, false
}

// DetectDanmakuHighEnergy scans loaded danmaku in sliding 10s windows (2s step)
// for scare-keyword surges and shifts reaction peaks slightly earlier.
func DetectDanmakuHighEnergy(items []DanmakuItem, isHorror bool) []HighEnergyMarker {
	if len(items) == 0 {
		return nil
	}
	type scareEvent struct {
		t     float64
		ahead bool
	}
	var events []scareEvent
	maxT := 0.0
	for _, it := range items {
		if it.Time > maxT {
			maxT = it.Time
		}
		if ok, ahead := isScareDanmaku(it.Text); ok {
			events = append(events, scareEvent{t: it.Time, ahead: ahead})
		}
	}
	if len(events) == 0 || maxT <= 0 {
		return nil
	}
	sort.Slice(events, func(i, j int) bool { return events[i].t < events[j].t })

	minCount := 8
	if isHorror && len(items) < 2500 {
		minCount = 3
	} else if isHorror {
		scaled := len(items) / 900
		if scaled < 6 {
			scaled = 6
		}
		if scaled > 10 {
			scaled = 10
		}
		minCount = scaled
	} else if scaled := len(items) / 500; scaled > minCount {
		minCount = scaled
	}

	const win = 10.0
	const step = 2.0
	var counts []int
	for start := 0.0; start <= maxT; start += step {
		c := 0
		for _, ev := range events {
			if ev.t >= start && ev.t < start+win {
				c++
			}
		}
		counts = append(counts, c)
	}
	sortedCounts := append([]int(nil), counts...)
	sort.Ints(sortedCounts)
	median := float64(sortedCounts[len(sortedCounts)/2])
	surgeFloor := math.Max(float64(minCount), median*2.2+1.0)

	type peak struct {
		at    float64
		score int
	}
	var peaks []peak
	left := 0
	for i := range counts {
		if float64(counts[i]) < surgeFloor {
			continue
		}
		start := float64(i) * step
		for left < len(events) && events[left].t < start {
			left++
		}
		aheadN := 0
		total := 0
		sumT := 0.0
		for j := left; j < len(events) && events[j].t < start+win; j++ {
			total++
			sumT += events[j].t
			if events[j].ahead {
				aheadN++
			}
		}
		if total == 0 {
			continue
		}
		shift := 3.0
		if aheadN*2 >= total {
			shift = 1.5
		}
		at := math.Max(0, sumT/float64(total)-shift)
		// Skip opening-credits chatter ("弹幕护体", "有高能君吗") in the first 35s.
		if at < 35 {
			continue
		}
		peaks = append(peaks, peak{at: math.Round(at*10) / 10, score: total})
	}
	if len(peaks) == 0 {
		return nil
	}
	sort.Slice(peaks, func(i, j int) bool { return peaks[i].score > peaks[j].score })

	var merged []peak
	for _, p := range peaks {
		dup := false
		for _, m := range merged {
			if math.Abs(m.at-p.at) < 20.0 {
				dup = true
				break
			}
		}
		if dup {
			continue
		}
		merged = append(merged, p)
		if len(merged) >= 18 {
			break
		}
	}
	sort.Slice(merged, func(i, j int) bool { return merged[i].at < merged[j].at })

	out := make([]HighEnergyMarker, 0, len(merged))
	for _, m := range merged {
		intensity := "minor"
		label := "高能预警"
		if m.score >= minCount*2 {
			intensity = "major"
			label = "强高能"
		}
		out = append(out, HighEnergyMarker{
			At:        m.at,
			Intensity: intensity,
			Source:    "danmaku",
			Label:     label,
		})
	}
	return out
}

var alignReactionKeywords = []string{
	"吓", "高能", "预警", "突脸", "卧槽", "我靠", "妈呀", "啊啊", "护体", "核能", "回头杀",
}

func isAlignReactionDanmaku(text string) bool {
	for _, kw := range alignReactionKeywords {
		if strings.Contains(text, kw) {
			return true
		}
	}
	return false
}

// alignCuratedMarkers detects a constant opening-logo/cut offset (in [-90s, +90s])
// between external curated jump-scare timestamps (e.g. wheresthejump.com) and the
// aligned danmaku track, snapping all curated markers when a sharp consensus peak exists.
func alignCuratedMarkers(curated []HighEnergyMarker, items []DanmakuItem) []HighEnergyMarker {
	if len(curated) < 2 || len(items) < 200 {
		return curated
	}
	var reactT []float64
	for _, it := range items {
		if it.Time > 20 && isAlignReactionDanmaku(it.Text) {
			reactT = append(reactT, it.Time)
		}
	}
	if len(reactT) < 12 {
		return curated
	}
	sort.Float64s(reactT)

	countRange := func(lo, hi float64) int {
		i := sort.SearchFloat64s(reactT, lo)
		j := sort.SearchFloat64s(reactT, hi)
		return j - i
	}

	bestS := 0
	bestHits := -1
	zeroHits := 0
	sumHits := 0
	steps := 0
	for s := -90; s <= 90; s += 2 {
		hits := 0
		sf := float64(s)
		for _, m := range curated {
			at := m.At + sf
			if at < 10 {
				continue
			}
			hits += countRange(at-2.0, at+8.0)
		}
		if s == 0 {
			zeroHits = hits
		}
		if hits > bestHits {
			bestHits = hits
			bestS = s
		}
		sumHits += hits
		steps++
	}
	if steps == 0 || bestHits < 6 || math.Abs(float64(bestS)) < 4 {
		return curated
	}
	meanHits := float64(sumHits) / float64(steps)
	if bestHits < zeroHits+4 || float64(bestHits) < float64(zeroHits)*1.6 || float64(bestHits) < meanHits*1.8 {
		return curated
	}
	shifted := make([]HighEnergyMarker, 0, len(curated))
	for _, m := range curated {
		m.At = math.Max(10, m.At+float64(bestS))
		shifted = append(shifted, m)
	}
	return shifted
}

// BuildHighEnergyTimelineWithCurated fuses pre-fetched curated jump-scare markers
// with danmaku spike detections, deduplicating within +/-15s and preferring curated timestamps.
func BuildHighEnergyTimelineWithCurated(poster *Poster, curated []HighEnergyMarker, items []DanmakuItem) []HighEnergyMarker {
	isHorror := IsHorrorOrThriller(poster)
	notScare := alignCuratedMarkers(curated, items)
	fromDM := DetectDanmakuHighEnergy(items, isHorror)
	if len(notScare) == 0 && len(fromDM) == 0 {
		return nil
	}
	out := append([]HighEnergyMarker(nil), notScare...)
	hasCurated := len(notScare) > 0
	for _, dm := range fromDM {
		near := false
		for i := range out {
			if math.Abs(out[i].At-dm.At) <= 15.0 {
				if dm.Intensity == "major" {
					out[i].Intensity = "major"
					out[i].Label = "强高能"
				}
				near = true
				break
			}
		}
		// When authoritative human-curated timestamps exist, only append extra
		// danmaku markers if they represent an overwhelming consensus ("major").
		if !near && (!hasCurated || dm.Intensity == "major") {
			out = append(out, dm)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].At < out[j].At })
	if len(out) > 30 {
		out = out[:30]
	}
	return out
}

// BuildHighEnergyTimeline fuses external jump-scare markers with danmaku spike
// detections, deduplicating within +/-15s and preferring exact NotScare timestamps.
func BuildHighEnergyTimeline(ctx context.Context, dataDir string, httpClient *http.Client, poster *Poster, items []DanmakuItem) []HighEnergyMarker {
	curated := FetchNotScareMarkers(ctx, dataDir, httpClient, poster)
	return BuildHighEnergyTimelineWithCurated(poster, curated, items)
}
