package ppeelist

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// SegmentRange describes one recognized intro, recap, outro, or preview interval.
type SegmentRange struct {
	Start      float64 `json:"start"`
	End        float64 `json:"end"`
	Source     string  `json:"source,omitempty"`
	Confidence float64 `json:"confidence,omitempty"`
	Label      string  `json:"label,omitempty"`
}

// ChapterMark represents one normalized container chapter entry.
type ChapterMark struct {
	Start float64 `json:"start"`
	End   float64 `json:"end"`
	Title string  `json:"title,omitempty"`
	Kind  string  `json:"kind,omitempty"`
}

// MediaSegments bundles all recognized intervals and container chapters for a video.
type MediaSegments struct {
	Intro    *SegmentRange `json:"intro,omitempty"`
	Recap    *SegmentRange `json:"recap,omitempty"`
	Outro    *SegmentRange `json:"outro,omitempty"`
	Preview  *SegmentRange `json:"preview,omitempty"`
	Chapters []ChapterMark `json:"chapters,omitempty"`
	Duration float64       `json:"duration,omitempty"`
	Episodic bool          `json:"episodic"`
}

// RawProbeChapter matches the relevant subset of `ffprobe -show_chapters -print_format json`.
type RawProbeChapter struct {
	StartTime string `json:"start_time"`
	EndTime   string `json:"end_time"`
	Tags      struct {
		Title string `json:"title"`
	} `json:"tags"`
}

// CloudSegmentQuery carries metadata used to query AniSkip (via AniList) and IntroDB.
type CloudSegmentQuery struct {
	Kind       string
	TMDBID     int
	IMDbID     string
	Title      string
	Original   string
	EnTitle    string
	Year       int
	SeasonYear int
	IsAnime    bool
	Season     int
	Episode    int
	Duration   float64
}

// ManualSegmentRule stores user-defined overrides scoped by account and profile.
type ManualSegmentRule struct {
	IntroStart  float64 `json:"intro_start,omitempty"`
	IntroEnd    float64 `json:"intro_end,omitempty"`
	IntroSpan   float64 `json:"intro_span,omitempty"`
	OutroStart  float64 `json:"outro_start,omitempty"`
	OutroRemain float64 `json:"outro_remain,omitempty"`
	UpdatedAt   int64   `json:"updated_at,omitempty"`
}

type cachedAutoSegment struct {
	Segments       MediaSegments `json:"segments"`
	ChaptersProbed bool          `json:"chapters_probed,omitempty"`
	ChaptersAt     int64         `json:"chapters_at,omitempty"`
	UpdatedAt      int64         `json:"updated_at"`
}

type cachedCloudSegment struct {
	Segments      MediaSegments `json:"segments"`
	EpisodeLength float64       `json:"episode_length,omitempty"`
	Found         bool          `json:"found"`
	UpdatedAt     int64         `json:"updated_at"`
}

type cachedMALEntry struct {
	MALID     int   `json:"mal_id"`
	UpdatedAt int64 `json:"updated_at"`
}

type segmentStoreFile struct {
	AutoByPath    map[string]cachedAutoSegment            `json:"auto_by_path,omitempty"`
	CloudMemo     map[string]cachedCloudSegment           `json:"cloud_memo,omitempty"`
	MALMap        map[string]cachedMALEntry               `json:"mal_map,omitempty"`
	ManualByScope map[string]map[string]ManualSegmentRule `json:"manual_by_scope,omitempty"`
}

const (
	defaultAniListEndpoint = "https://graphql.anilist.co"
	defaultAniSkipBase     = "https://api.aniskip.com"
	defaultIntroDBBase     = "https://api.introdb.app"

	maxAutoSegmentEntries  = 4000
	maxCloudSegmentEntries = 4000
	maxMALMapEntries       = 2000
	maxManualRulesPerScope = 1000

	segmentChapterCacheTTL = 24 * time.Hour
	segmentCloudHitTTL     = 30 * 24 * time.Hour
	segmentCloudMissTTL    = 7 * 24 * time.Hour
	segmentMALHitTTL       = 30 * 24 * time.Hour
	segmentMALMissTTL      = 24 * time.Hour
)

var (
	segmentStoresMu sync.Mutex
	segmentStores   = map[string]*SegmentStore{}

	reChapterRecap   = regexp.MustCompile(`(?i)^(?:recap|previously(?:\s+on)?|前情(?:提要|回顾|回顧)?|上集回顾|上集回顧)$`)
	reChapterIntro   = regexp.MustCompile(`(?i)(?:^(?:op|opening|intro|theme|title\s*sequence|main\s*titles?|opening\s*credits?|片头|片头曲|片頭|片頭曲|主题曲|主題曲|オープニング)(?:\s*\d*|\s*[:\-_].*)?$|\b(?:opening\s*credits?|title\s*sequence)\b)`)
	reChapterOutro   = regexp.MustCompile(`(?i)(?:^(?:ed|ending|outro|credits?|end\s*credits?|closing(?:\s*credits?)?|片尾|片尾曲|エンディング)(?:\s*\d*|\s*[:\-_].*)?$|\b(?:end\s*credits?|closing\s*credits?)\b)`)
	reChapterPreview = regexp.MustCompile(`(?i)^(?:preview|next(?:\s*episode|\s*time)?|次回予告|下集预告|下集預告|预告|預告|おまけ)$`)
	reChapterGeneric = regexp.MustCompile(`(?i)^(?:chapter\s*\d+|章节\s*\d+|章節\s*\d+|\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?|\d+)$`)

	reAssOPStyle = regexp.MustCompile(`(?i)^(?:op|opening|intro|片头|片头曲|片頭|片頭曲)(?:[-_\s].*|\d*)$`)
	reAssEDStyle = regexp.MustCompile(`(?i)^(?:ed|ending|outro|片尾|片尾曲)(?:[-_\s].*|\d*)$`)

	reDanmakuCallout = regexp.MustCompile(`(?:空降|指路|片头(?:结束|到)?|片頭(?:結束|到)?|跳过片头|跳過片頭|指挥部|指揮部)[^\d]{0,8}(\d{1,2})\s*[:：分]\s*(\d{2})`)
	reDanmakuLand    = regexp.MustCompile(`(?:空降成功|安全着陆|安全著陸|感谢(?:指路|指挥部|空降)|感謝(?:指路|指揮部|空降)|谢谢(?:指路|指挥部)|謝謝(?:指路|指揮部)|片头结束|片頭結束)`)
	reDanmakuOPHint  = regexp.MustCompile(`(?i)(?:片头|片頭|\bOP\b|主题曲|主題曲|前戏结束|前戲結束)`)
	reDanmakuFarewell = regexp.MustCompile(`(?i)(?:完结撒花|完結撒花|撒花|本集完|下集(?:再)?见|下集(?:再)?見|下周见|下週見|片尾好听|片尾好聽|ED好听|ED好聽|进度条撑住|進度條撐住)`)

	reSeasonSuffixForAniList = regexp.MustCompile(`(?i)\s+(?:season|s)\s*\d+$`)
)

// SegmentStore persists recognized container chapters, cloud skip-time lookups,
// AniList->MAL mappings, and per-profile manual overrides.
type SegmentStore struct {
	mu              sync.Mutex
	file            string
	data            segmentStoreFile
	httpClient      *http.Client
	aniListEndpoint string
	aniSkipBase     string
	introDBBase     string
}

// Segments returns the shared SegmentStore for dataDir.
func Segments(dataDir string) *SegmentStore {
	base := strings.TrimSpace(dataDir)
	segmentStoresMu.Lock()
	defer segmentStoresMu.Unlock()
	if s, ok := segmentStores[base]; ok {
		return s
	}
	file := filepath.Join(DataDir(base), "media_segments.json")
	s := newSegmentStore(file)
	segmentStores[base] = s
	return s
}

func newSegmentStore(file string) *SegmentStore {
	s := &SegmentStore{
		file: file,
		data: segmentStoreFile{
			AutoByPath:    map[string]cachedAutoSegment{},
			CloudMemo:     map[string]cachedCloudSegment{},
			MALMap:        map[string]cachedMALEntry{},
			ManualByScope: map[string]map[string]ManualSegmentRule{},
		},
		httpClient:      &http.Client{Timeout: 4 * time.Second},
		aniListEndpoint: defaultAniListEndpoint,
		aniSkipBase:     defaultAniSkipBase,
		introDBBase:     defaultIntroDBBase,
	}
	if raw, err := os.ReadFile(file); err == nil && len(raw) > 0 {
		var loaded segmentStoreFile
		if json.Unmarshal(raw, &loaded) == nil {
			if loaded.AutoByPath != nil {
				s.data.AutoByPath = loaded.AutoByPath
			}
			if loaded.CloudMemo != nil {
				s.data.CloudMemo = loaded.CloudMemo
			}
			if loaded.MALMap != nil {
				s.data.MALMap = loaded.MALMap
			}
			if loaded.ManualByScope != nil {
				s.data.ManualByScope = loaded.ManualByScope
			}
		}
	}
	pruned := false
	for k := range s.data.AutoByPath {
		if !IsVideo(path.Base(k)) {
			delete(s.data.AutoByPath, k)
			pruned = true
		}
	}
	if pruned {
		s.saveLocked()
	}
	return s
}

func (s *SegmentStore) saveLocked() {
	if s.file == "" {
		return
	}
	_ = os.MkdirAll(filepath.Dir(s.file), 0o700)
	b, err := json.Marshal(s.data)
	if err != nil {
		return
	}
	tmp := s.file + ".tmp"
	if os.WriteFile(tmp, b, 0o600) == nil {
		_ = os.Rename(tmp, s.file)
	}
}

func segmentPriority(src string) int {
	switch strings.ToLower(strings.TrimSpace(src)) {
	case "manual":
		return 60
	case "chapter":
		return 50
	case "aniskip", "introdb":
		return 40
	case "ass":
		return 30
	case "danmaku":
		return 20
	case "learned":
		return 10
	default:
		return 0
	}
}

func pickSegmentRange(a, b *SegmentRange) *SegmentRange {
	if a == nil {
		if b == nil {
			return nil
		}
		cp := *b
		return &cp
	}
	if b == nil {
		cp := *a
		return &cp
	}
	pa, pb := segmentPriority(a.Source), segmentPriority(b.Source)
	if pb > pa || (pb == pa && b.Confidence > a.Confidence) {
		cp := *b
		return &cp
	}
	cp := *a
	return &cp
}

// MergeMediaSegments merges two MediaSegments independently per segment slot,
// keeping the higher-priority source (breaking ties by higher confidence).
func MergeMediaSegments(a, b MediaSegments) MediaSegments {
	out := MediaSegments{
		Intro:    pickSegmentRange(a.Intro, b.Intro),
		Recap:    pickSegmentRange(a.Recap, b.Recap),
		Outro:    pickSegmentRange(a.Outro, b.Outro),
		Preview:  pickSegmentRange(a.Preview, b.Preview),
		Duration: math.Max(a.Duration, b.Duration),
		Episodic: a.Episodic || b.Episodic,
	}
	if len(b.Chapters) > len(a.Chapters) {
		out.Chapters = append([]ChapterMark(nil), b.Chapters...)
	} else if len(a.Chapters) > 0 {
		out.Chapters = append([]ChapterMark(nil), a.Chapters...)
	}
	return out
}

// IsEpisodicMediaPath reports whether realPath refers to an episodic work
// (series, anime, variety issue, or documentary episode) rather than a movie.
func IsEpisodicMediaPath(realPath string, poster *Poster) bool {
	clean := path.Clean(realPath)
	base := path.Base(clean)
	if !IsVideo(base) || HasAuxPath(clean) || IsSeriesBonus(base) || IsExplicitSpecialEpisode(base) {
		return false
	}
	dir := path.Dir(clean)
	for i := 0; i < 6 && dir != "/" && dir != "."; i++ {
		seg := path.Base(dir)
		if isGenericLibraryContainerName(seg) {
			break
		}
		if IsSpecialsFolder(seg) || SkipDir(seg) {
			return false
		}
		parent := path.Dir(dir)
		if parent == dir {
			break
		}
		dir = parent
	}
	if poster != nil {
		if poster.Kind == "movie" {
			return false
		}
		if poster.Kind == "tv" {
			return true
		}
	}
	id := ParseDanmakuIdentity(clean, poster)
	if id.IsMovie {
		return false
	}
	if id.Season > 0 || id.Episode > 0 {
		return true
	}
	parent := path.Base(path.Dir(strings.TrimRight(clean, "/")))
	return SeasonOf(parent) > 0
}

// ParseProbeChapters converts raw ffprobe chapters into normalized ChapterMarks
// and classifies explicit intro/recap/outro/preview intervals (plus an untitled
// anime 90-second structural fallback).
func ParseProbeChapters(raw []RawProbeChapter, duration float64, isAnime bool) MediaSegments {
	out := MediaSegments{Duration: duration}
	if len(raw) == 0 {
		return out
	}
	marks := make([]ChapterMark, 0, len(raw))
	allGeneric := true
	maxEnd := duration
	for _, r := range raw {
		start, err1 := strconv.ParseFloat(strings.TrimSpace(r.StartTime), 64)
		end, err2 := strconv.ParseFloat(strings.TrimSpace(r.EndTime), 64)
		if err1 != nil || err2 != nil || math.IsNaN(start) || math.IsNaN(end) || start < 0 || end <= start {
			continue
		}
		title := strings.TrimSpace(r.Tags.Title)
		if title != "" && !reChapterGeneric.MatchString(title) {
			allGeneric = false
		}
		if end > maxEnd {
			maxEnd = end
		}
		kind := classifyChapterTitle(title)
		marks = append(marks, ChapterMark{
			Start: round2(start),
			End:   round2(end),
			Title: title,
			Kind:  kind,
		})
	}
	if len(marks) == 0 {
		return out
	}
	sort.SliceStable(marks, func(i, j int) bool { return marks[i].Start < marks[j].Start })
	out.Chapters = marks
	effDur := maxEnd
	if duration > 0 {
		effDur = duration
	}

	for _, m := range marks {
		span := m.End - m.Start
		switch m.Kind {
		case "recap":
			if out.Recap == nil && span >= 10 && span <= 240 && (effDur <= 0 || m.Start < math.Max(480, effDur*0.35)) {
				out.Recap = &SegmentRange{Start: m.Start, End: m.End, Source: "chapter", Confidence: 0.96, Label: m.Title}
			}
		case "intro":
			if out.Intro == nil && m.Start >= 0 && span >= 12 && span <= 220 && (effDur <= 0 || m.Start < math.Max(600, effDur*0.48)) {
				out.Intro = &SegmentRange{Start: m.Start, End: m.End, Source: "chapter", Confidence: 0.98, Label: m.Title}
			}
		case "outro":
			if out.Outro == nil && span >= 12 && span <= 360 && (effDur <= 0 || m.Start >= effDur*0.52) {
				out.Outro = &SegmentRange{Start: m.Start, End: m.End, Source: "chapter", Confidence: 0.98, Label: m.Title}
			}
		case "preview":
			if out.Preview == nil && span >= 5 && span <= 180 && (effDur <= 0 || m.Start >= effDur*0.6) {
				out.Preview = &SegmentRange{Start: m.Start, End: m.End, Source: "chapter", Confidence: 0.95, Label: m.Title}
			}
		}
	}

	// Untitled anime structural fallback: strict 3..7 generic chapters, TV anime length,
	// and exact ~90s OP/ED spans.
	if isAnime && allGeneric && len(marks) >= 3 && len(marks) <= 7 && effDur >= 1050 && effDur <= 1950 {
		if out.Intro == nil {
			for i, m := range marks {
				span := m.End - m.Start
				if m.Start < 420 && span >= 85.0 && span <= 94.0 {
					hasBodyAfter := false
					for j := i + 1; j < len(marks); j++ {
						if marks[j].End-marks[j].Start >= 420 {
							hasBodyAfter = true
							break
						}
					}
					if hasBodyAfter {
						out.Intro = &SegmentRange{Start: m.Start, End: m.End, Source: "chapter", Confidence: 0.92, Label: "OP"}
						marks[i].Kind = "intro"
						break
					}
				}
			}
		}
		if out.Outro == nil {
			for i := len(marks) - 1; i >= 0; i-- {
				m := marks[i]
				span := m.End - m.Start
				if m.Start >= effDur-360 && span >= 85.0 && span <= 94.0 {
					out.Outro = &SegmentRange{Start: m.Start, End: m.End, Source: "chapter", Confidence: 0.92, Label: "ED"}
					marks[i].Kind = "outro"
					break
				}
			}
		}
		out.Chapters = marks
	}
	return out
}

func classifyChapterTitle(title string) string {
	t := strings.TrimSpace(title)
	if t == "" || reChapterGeneric.MatchString(t) {
		return ""
	}
	switch {
	case reChapterRecap.MatchString(t):
		return "recap"
	case reChapterIntro.MatchString(t):
		return "intro"
	case reChapterOutro.MatchString(t):
		return "outro"
	case reChapterPreview.MatchString(t):
		return "preview"
	default:
		return ""
	}
}

// RecordProbedChapters saves container chapters and marks the path as probed even when empty.
func (s *SegmentStore) RecordProbedChapters(realPath string, raw []RawProbeChapter, duration float64, isAnime bool) MediaSegments {
	parsed := ParseProbeChapters(raw, duration, isAnime)
	parsed.Episodic = true
	now := time.Now().Unix()
	s.mu.Lock()
	defer s.mu.Unlock()
	cur := s.data.AutoByPath[realPath]
	merged := MergeMediaSegments(cur.Segments, parsed)
	// Always prefer fresh chapter probe marks when present.
	if len(parsed.Chapters) > 0 {
		merged.Chapters = parsed.Chapters
	}
	merged.Episodic = true
	s.data.AutoByPath[realPath] = cachedAutoSegment{
		Segments:       merged,
		ChaptersProbed: true,
		ChaptersAt:     now,
		UpdatedAt:      now,
	}
	s.pruneAutoLocked()
	s.saveLocked()
	return merged
}

// HasFreshChapterProbe reports whether realPath already had its container chapters probed recently.
func (s *SegmentStore) HasFreshChapterProbe(realPath string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	cur, ok := s.data.AutoByPath[realPath]
	if !ok || !cur.ChaptersProbed {
		return false
	}
	return time.Since(time.Unix(cur.ChaptersAt, 0)) < segmentChapterCacheTTL
}

// RecordInferred merges lower-priority inferred segments (ASS or danmaku) into AutoByPath.
func (s *SegmentStore) RecordInferred(realPath string, inferred MediaSegments) {
	if inferred.Intro == nil && inferred.Outro == nil && inferred.Recap == nil && inferred.Preview == nil {
		return
	}
	now := time.Now().Unix()
	s.mu.Lock()
	defer s.mu.Unlock()
	cur := s.data.AutoByPath[realPath]
	cur.Segments = MergeMediaSegments(cur.Segments, inferred)
	cur.Segments.Episodic = true
	cur.UpdatedAt = now
	s.data.AutoByPath[realPath] = cur
	s.pruneAutoLocked()
	s.saveLocked()
}

// ResolveAndCacheCloud runs Tier 2 lookups (AniList->AniSkip for anime, IntroDB for IMDb-backed series)
// and caches results for future playback and Emby chapter requests.
func (s *SegmentStore) ResolveAndCacheCloud(ctx context.Context, realPath string, q CloudSegmentQuery) MediaSegments {
	var cloudSeg MediaSegments
	if q.IsAnime && q.Episode > 0 {
		aniSeg := s.lookupAniSkip(ctx, q)
		cloudSeg = MergeMediaSegments(cloudSeg, aniSeg)
	}
	if cloudSeg.Intro == nil && strings.TrimSpace(q.IMDbID) != "" && q.Season > 0 && q.Episode > 0 {
		idbSeg := s.lookupIntroDB(ctx, q)
		cloudSeg = MergeMediaSegments(cloudSeg, idbSeg)
	}
	if cloudSeg.Intro != nil || cloudSeg.Outro != nil || cloudSeg.Recap != nil {
		now := time.Now().Unix()
		s.mu.Lock()
		cur := s.data.AutoByPath[realPath]
		cur.Segments = MergeMediaSegments(cur.Segments, cloudSeg)
		cur.Segments.Episodic = true
		cur.UpdatedAt = now
		s.data.AutoByPath[realPath] = cur
		s.pruneAutoLocked()
		s.saveLocked()
		s.mu.Unlock()
	}
	return cloudSeg
}

func (s *SegmentStore) lookupMALID(ctx context.Context, q CloudSegmentQuery) int {
	season := q.Season
	if season <= 0 {
		season = 1
	}
	var key string
	if q.TMDBID > 0 {
		key = fmt.Sprintf("tmdb:%d:s:%d", q.TMDBID, season)
	} else {
		base := Fold(firstNonEmpty(q.Original, q.EnTitle, q.Title))
		if base == "" {
			return 0
		}
		key = fmt.Sprintf("name:%s:s:%d", base, season)
	}
	s.mu.Lock()
	if memo, ok := s.data.MALMap[key]; ok {
		ttl := segmentMALHitTTL
		if memo.MALID <= 0 {
			ttl = segmentMALMissTTL
		}
		if time.Since(time.Unix(memo.UpdatedAt, 0)) < ttl {
			s.mu.Unlock()
			return memo.MALID
		}
	}
	endpoint := s.aniListEndpoint
	client := s.httpClient
	s.mu.Unlock()

	searchTerms := buildAniListQueries(q, season)
	malID := 0
	for _, term := range searchTerms {
		id, err := queryAniListMAL(ctx, client, endpoint, term, q, season)
		if err != nil {
			// Do not poison negative cache on transient network errors.
			return 0
		}
		if id > 0 {
			malID = id
			break
		}
	}
	s.mu.Lock()
	s.data.MALMap[key] = cachedMALEntry{MALID: malID, UpdatedAt: time.Now().Unix()}
	s.pruneMALLocked()
	s.saveLocked()
	s.mu.Unlock()
	return malID
}

func buildAniListQueries(q CloudSegmentQuery, season int) []string {
	var out []string
	seen := map[string]bool{}
	add := func(s string) {
		s = strings.TrimSpace(s)
		if s == "" {
			return
		}
		k := strings.ToLower(s)
		if seen[k] {
			return
		}
		seen[k] = true
		out = append(out, s)
	}
	if season > 1 {
		if en := strings.TrimSpace(q.EnTitle); en != "" {
			add(fmt.Sprintf("%s Season %d", en, season))
		}
		if orig := strings.TrimSpace(q.Original); orig != "" {
			add(fmt.Sprintf("%s %d", orig, season))
		}
	}
	add(q.Original)
	add(q.EnTitle)
	add(q.Title)
	return out
}

type aniListMedia struct {
	ID         int      `json:"id"`
	IDMal      int      `json:"idMal"`
	Format     string   `json:"format"`
	SeasonYear int      `json:"seasonYear"`
	Episodes   int      `json:"episodes"`
	Synonyms   []string `json:"synonyms"`
	Title      struct {
		Romaji  string `json:"romaji"`
		English string `json:"english"`
		Native  string `json:"native"`
	} `json:"title"`
}

func queryAniListMAL(ctx context.Context, client *http.Client, endpoint, search string, q CloudSegmentQuery, season int) (int, error) {
	gql := `query ($s: String) { Page(perPage: 10) { media(search: $s, type: ANIME) { id idMal format seasonYear episodes synonyms title { romaji english native } } } }`
	payload, _ := json.Marshal(map[string]any{
		"query":     gql,
		"variables": map[string]string{"s": search},
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return 0, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return 0, fmt.Errorf("anilist status %d", resp.StatusCode)
	}
	var parsed struct {
		Data struct {
			Page struct {
				Media []aniListMedia `json:"media"`
			} `json:"Page"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&parsed); err != nil {
		return 0, err
	}
	return pickBestAniListCandidate(parsed.Data.Page.Media, q, season), nil
}

func pickBestAniListCandidate(items []aniListMedia, q CloudSegmentQuery, season int) int {
	wantFolded := make([]string, 0, 3)
	for _, s := range []string{q.Original, q.EnTitle, q.Title} {
		if f := Fold(reSeasonSuffixForAniList.ReplaceAllString(strings.TrimSpace(s), "")); f != "" {
			wantFolded = append(wantFolded, f)
		}
	}
	targetYear := q.SeasonYear
	if targetYear <= 0 && season <= 1 {
		targetYear = q.Year
	}

	bestID := 0
	bestScore := -1
	for _, m := range items {
		if m.IDMal <= 0 {
			continue
		}
		if m.Episodes > 0 && q.Episode > m.Episodes+2 {
			continue
		}
		candNames := make([]string, 0, 3+len(m.Synonyms))
		candNames = append(candNames, m.Title.Native, m.Title.English, m.Title.Romaji)
		candNames = append(candNames, m.Synonyms...)
		titleHit := false
		exactHit := false
		for _, want := range wantFolded {
			for _, c := range candNames {
				cf := Fold(reSeasonSuffixForAniList.ReplaceAllString(strings.TrimSpace(c), ""))
				if cf == "" {
					continue
				}
				if cf == want {
					titleHit = true
					exactHit = true
					break
				}
				if len(cf) >= 3 && len(want) >= 3 && (strings.Contains(cf, want) || strings.Contains(want, cf)) {
					titleHit = true
				}
			}
			if exactHit {
				break
			}
		}
		if !titleHit {
			continue
		}
		score := 0
		if exactHit {
			score += 30
		} else {
			score += 10
		}
		switch strings.ToUpper(m.Format) {
		case "TV", "ONA", "TV_SHORT":
			score += 40
		case "OVA", "SPECIAL", "MOVIE":
			score -= 30
		}
		if targetYear > 0 && m.SeasonYear > 0 {
			diff := m.SeasonYear - targetYear
			if diff < 0 {
				diff = -diff
			}
			if diff <= 1 {
				score += 35
			} else if diff >= 3 {
				score -= 20
			}
		}
		if score > bestScore {
			bestScore = score
			bestID = m.IDMal
		}
	}
	if bestScore < 20 {
		return 0
	}
	return bestID
}

func (s *SegmentStore) lookupAniSkip(ctx context.Context, q CloudSegmentQuery) MediaSegments {
	malID := s.lookupMALID(ctx, q)
	if malID <= 0 {
		return MediaSegments{}
	}
	key := fmt.Sprintf("mal:%d:ep:%d", malID, q.Episode)
	s.mu.Lock()
	if memo, ok := s.data.CloudMemo[key]; ok {
		ttl := segmentCloudMissTTL
		if memo.Found {
			ttl = segmentCloudHitTTL
		}
		if time.Since(time.Unix(memo.UpdatedAt, 0)) < ttl {
			seg := memo.Segments
			epLen := memo.EpisodeLength
			s.mu.Unlock()
			if q.Duration > 300 && epLen > 300 && math.Abs(epLen-q.Duration) > 45 {
				return MediaSegments{}
			}
			return seg
		}
	}
	base := strings.TrimRight(s.aniSkipBase, "/")
	client := s.httpClient
	s.mu.Unlock()

	epURL := fmt.Sprintf("%s/v2/skip-times/%d/%d?types[]=op&types[]=ed&types[]=recap&episodeLength=0", base, malID, q.Episode)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, epURL, nil)
	if err != nil {
		return MediaSegments{}
	}
	resp, err := client.Do(req)
	if err != nil {
		return MediaSegments{}
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		s.storeCloudMemo(key, MediaSegments{}, 0, false)
		return MediaSegments{}
	}
	if resp.StatusCode != http.StatusOK {
		return MediaSegments{}
	}
	var parsed struct {
		Found   bool `json:"found"`
		Results []struct {
			SkipType      string  `json:"skipType"`
			EpisodeLength float64 `json:"episodeLength"`
			Interval      struct {
				StartTime float64 `json:"startTime"`
				EndTime   float64 `json:"endTime"`
			} `json:"interval"`
		} `json:"results"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 512<<10)).Decode(&parsed); err != nil {
		return MediaSegments{}
	}
	var rawSeg MediaSegments
	var refLen float64
	if parsed.Found {
		for _, item := range parsed.Results {
			start := item.Interval.StartTime
			end := item.Interval.EndTime
			if start < 0 || end <= start+12 {
				continue
			}
			if item.EpisodeLength > refLen {
				refLen = item.EpisodeLength
			}
			switch strings.ToLower(strings.TrimSpace(item.SkipType)) {
			case "op":
				if rawSeg.Intro == nil {
					rawSeg.Intro = &SegmentRange{Start: round2(start), End: round2(end), Source: "aniskip", Confidence: 0.90, Label: "OP"}
				}
			case "ed":
				if rawSeg.Outro == nil {
					rawSeg.Outro = &SegmentRange{Start: round2(start), End: round2(end), Source: "aniskip", Confidence: 0.90, Label: "ED"}
				}
			case "recap":
				if rawSeg.Recap == nil {
					rawSeg.Recap = &SegmentRange{Start: round2(start), End: round2(end), Source: "aniskip", Confidence: 0.88, Label: "Recap"}
				}
			}
		}
	}
	found := rawSeg.Intro != nil || rawSeg.Outro != nil || rawSeg.Recap != nil
	s.storeCloudMemo(key, rawSeg, refLen, found)
	if q.Duration > 300 && refLen > 300 && math.Abs(refLen-q.Duration) > 45 {
		return MediaSegments{}
	}
	return rawSeg
}

func (s *SegmentStore) lookupIntroDB(ctx context.Context, q CloudSegmentQuery) MediaSegments {
	imdbID := strings.TrimSpace(q.IMDbID)
	key := fmt.Sprintf("imdb:%s:s:%d:e:%d", strings.ToLower(imdbID), q.Season, q.Episode)
	s.mu.Lock()
	if memo, ok := s.data.CloudMemo[key]; ok {
		ttl := segmentCloudMissTTL
		if memo.Found {
			ttl = segmentCloudHitTTL
		}
		if time.Since(time.Unix(memo.UpdatedAt, 0)) < ttl {
			seg := memo.Segments
			s.mu.Unlock()
			return seg
		}
	}
	base := strings.TrimRight(s.introDBBase, "/")
	client := s.httpClient
	s.mu.Unlock()

	epURL := fmt.Sprintf("%s/intro?imdb_id=%s&season=%d&episode=%d", base, url.QueryEscape(imdbID), q.Season, q.Episode)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, epURL, nil)
	if err != nil {
		return MediaSegments{}
	}
	resp, err := client.Do(req)
	if err != nil {
		return MediaSegments{}
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		s.storeCloudMemo(key, MediaSegments{}, 0, false)
		return MediaSegments{}
	}
	if resp.StatusCode != http.StatusOK {
		return MediaSegments{}
	}
	var parsed struct {
		StartSec float64 `json:"start_sec"`
		EndSec   float64 `json:"end_sec"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 256<<10)).Decode(&parsed); err != nil {
		return MediaSegments{}
	}
	var out MediaSegments
	span := parsed.EndSec - parsed.StartSec
	if parsed.StartSec >= 0 && span > 12 && span <= 240 && (q.Duration <= 0 || parsed.EndSec < q.Duration*0.5) {
		out.Intro = &SegmentRange{
			Start:      round2(parsed.StartSec),
			End:        round2(parsed.EndSec),
			Source:     "introdb",
			Confidence: 0.90,
			Label:      "Intro",
		}
	}
	s.storeCloudMemo(key, out, 0, out.Intro != nil)
	return out
}

func (s *SegmentStore) storeCloudMemo(key string, seg MediaSegments, episodeLength float64, found bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.data.CloudMemo[key] = cachedCloudSegment{
		Segments:      seg,
		EpisodeLength: episodeLength,
		Found:         found,
		UpdatedAt:     time.Now().Unix(),
	}
	s.pruneCloudLocked()
	s.saveLocked()
}

type assTimeSpan struct {
	start float64
	end   float64
}

// InferSegmentsFromASS detects opening/ending lyric windows from ASS/SSA [Events] lines.
func InferSegmentsFromASS(content string, duration float64) MediaSegments {
	var out MediaSegments
	if !strings.Contains(content, "[Events]") {
		return out
	}
	inEvents := false
	styleIdx, actorIdx, startIdx, endIdx := 3, 4, 1, 2
	var opSpans, edSpans []assTimeSpan
	maxOpenEnd := 540.0
	if duration > 0 && duration*0.45 > maxOpenEnd {
		maxOpenEnd = duration * 0.45
	}
	for _, rawLine := range strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n") {
		line := strings.TrimSpace(rawLine)
		if strings.HasPrefix(line, "[") && strings.HasSuffix(line, "]") {
			inEvents = strings.EqualFold(line, "[Events]")
			continue
		}
		if !inEvents {
			continue
		}
		if strings.HasPrefix(line, "Format:") {
			cols := strings.Split(strings.TrimSpace(strings.TrimPrefix(line, "Format:")), ",")
			for i, c := range cols {
				switch strings.ToLower(strings.TrimSpace(c)) {
				case "start":
					startIdx = i
				case "end":
					endIdx = i
				case "style":
					styleIdx = i
				case "name", "actor":
					actorIdx = i
				}
			}
			continue
		}
		if !strings.HasPrefix(line, "Dialogue:") {
			continue
		}
		fields := strings.SplitN(strings.TrimSpace(strings.TrimPrefix(line, "Dialogue:")), ",", 10)
		need := maxInt(styleIdx, actorIdx, startIdx, endIdx)
		if len(fields) <= need {
			continue
		}
		st, ok1 := parseAssClock(fields[startIdx])
		et, ok2 := parseAssClock(fields[endIdx])
		if !ok1 || !ok2 || et <= st {
			continue
		}
		style := strings.TrimSpace(fields[styleIdx])
		actor := strings.TrimSpace(fields[actorIdx])
		if (reAssOPStyle.MatchString(style) || reAssOPStyle.MatchString(actor)) && st < maxOpenEnd {
			opSpans = append(opSpans, assTimeSpan{st, et})
		} else if (reAssEDStyle.MatchString(style) || reAssEDStyle.MatchString(actor)) && duration > 300 && st >= duration*0.55 {
			edSpans = append(edSpans, assTimeSpan{st, et})
		}
	}
	if rng := clusterAssSpans(opSpans, "OP"); rng != nil {
		out.Intro = rng
	}
	if rng := clusterAssSpans(edSpans, "ED"); rng != nil {
		out.Outro = rng
	}
	return out
}

func clusterAssSpans(spans []assTimeSpan, label string) *SegmentRange {
	if len(spans) < 3 {
		return nil
	}
	sort.Slice(spans, func(i, j int) bool { return spans[i].start < spans[j].start })
	first := spans[0].start
	last := spans[0].end
	for _, s := range spans[1:] {
		if s.end > last {
			last = s.end
		}
	}
	total := last - first
	if total < 25 || total > 185 {
		return nil
	}
	return &SegmentRange{
		Start:      round2(first),
		End:        round2(last),
		Source:     "ass",
		Confidence: 0.86,
		Label:      label,
	}
}

func parseAssClock(raw string) (float64, bool) {
	parts := strings.Split(strings.TrimSpace(raw), ":")
	if len(parts) != 3 {
		return 0, false
	}
	h, err1 := strconv.Atoi(parts[0])
	m, err2 := strconv.Atoi(parts[1])
	s, err3 := strconv.ParseFloat(parts[2], 64)
	if err1 != nil || err2 != nil || err3 != nil || h < 0 || m < 0 || m >= 60 || s < 0 || s >= 60 {
		return 0, false
	}
	return float64(h*3600+m*60) + s, true
}

// InferSegmentsFromDanmaku infers intro and outro intervals from timestamped danmaku
// callouts ("空降 03:48"), landing clusters ("空降成功"), and farewell bursts ("完结撒花").
func InferSegmentsFromDanmaku(items []DanmakuItem, duration float64) MediaSegments {
	var out MediaSegments
	if len(items) < 25 || (duration > 0 && duration < 480) {
		return out
	}
	effDur := duration
	if effDur <= 0 {
		for _, it := range items {
			if it.Time > effDur {
				effDur = it.Time
			}
		}
	}
	if effDur < 480 {
		return out
	}
	// 1. Opening callouts ("空降 03:48")
	callLimit := math.Min(300, effDur*0.38)
	type callout struct {
		post   float64
		target float64
	}
	var calls []callout
	for _, it := range items {
		if it.Time < 0 || it.Time > callLimit {
			continue
		}
		m := reDanmakuCallout.FindStringSubmatch(it.Text)
		if len(m) != 3 {
			continue
		}
		mm, err1 := strconv.Atoi(m[1])
		ss, err2 := strconv.Atoi(m[2])
		if err1 != nil || err2 != nil || ss >= 60 {
			continue
		}
		target := float64(mm*60 + ss)
		if target >= it.Time+25 && target-it.Time <= 190 && target < math.Min(480, effDur*0.48) {
			calls = append(calls, callout{post: it.Time, target: target})
		}
	}
	if len(calls) >= 2 {
		bestCluster := []callout{}
		for _, c := range calls {
			var cluster []callout
			for _, o := range calls {
				if math.Abs(o.target-c.target) <= 5 {
					cluster = append(cluster, o)
				}
			}
			if len(cluster) > len(bestCluster) {
				bestCluster = cluster
			}
		}
		if len(bestCluster) >= 2 {
			targets := make([]float64, len(bestCluster))
			minPost := bestCluster[0].post
			for i, c := range bestCluster {
				targets[i] = c.target
				if c.post < minPost {
					minPost = c.post
				}
			}
			out.Intro = &SegmentRange{
				Start:      round2(math.Max(0, minPost-2)),
				End:        round2(medianFloat(targets)),
				Source:     "danmaku",
				Confidence: 0.84,
				Label:      "空降坐标",
			}
		}
	}

	// 2. Landing confirmation cluster ("空降成功")
	landMax := math.Min(450, effDur*0.45)
	var lands []float64
	for _, it := range items {
		if it.Time >= 35 && it.Time <= landMax && reDanmakuLand.MatchString(it.Text) {
			lands = append(lands, it.Time)
		}
	}
	if out.Intro == nil && len(lands) >= 3 {
		sort.Float64s(lands)
		bestWin := []float64{}
		for i, t := range lands {
			var win []float64
			for j := i; j < len(lands) && lands[j]-t <= 10; j++ {
				win = append(win, lands[j])
			}
			if len(win) > len(bestWin) {
				bestWin = win
			}
		}
		if len(bestWin) >= 3 {
			endSec := math.Max(25, medianFloat(bestWin)-1.0)
			startSec := 0.0
			if endSec >= 85 {
				startSec = endSec - 90
			}
			var hints []float64
			for _, it := range items {
				if it.Time >= endSec-135 && it.Time <= endSec-40 && it.Time >= 0 && reDanmakuOPHint.MatchString(it.Text) {
					hints = append(hints, it.Time)
				}
			}
			if len(hints) >= 2 {
				sort.Float64s(hints)
				startSec = hints[0]
			}
			out.Intro = &SegmentRange{
				Start:      round2(math.Max(0, startSec)),
				End:        round2(endSec),
				Source:     "danmaku",
				Confidence: 0.78,
				Label:      "弹幕空降",
			}
		}
	}

	// 3. Outro farewell cluster ("完结撒花")
	if duration >= 600 {
		scanStart := math.Max(duration-260, 0)
		scanEnd := duration - 25
		var fare []float64
		for _, it := range items {
			if it.Time >= scanStart-30 && it.Time <= scanEnd && reDanmakuFarewell.MatchString(it.Text) {
				fare = append(fare, it.Time)
			}
		}
		sort.Float64s(fare)
		for i, t := range fare {
			if t < scanStart {
				continue
			}
			hits := 0
			for j := i; j < len(fare) && fare[j]-t <= 12; j++ {
				hits++
			}
			if hits < 5 {
				continue
			}
			prevHits := 0
			for j := i - 1; j >= 0 && t-fare[j] <= 30; j-- {
				prevHits++
			}
			baseline := math.Max(1.0, float64(prevHits)/2.5)
			if float64(hits) >= 3.0*baseline {
				out.Outro = &SegmentRange{
					Start:      round2(t),
					End:        round2(duration),
					Source:     "danmaku",
					Confidence: 0.78,
					Label:      "弹幕片尾",
				}
				break
			}
		}
	}
	return out
}

// ResolveForScope returns the effective MediaSegments for realPath under scopeKey,
// layering profile manual overrides (episode-level and folder-level) on top of AutoByPath.
func (s *SegmentStore) ResolveForScope(scopeKey, realPath string, duration float64) MediaSegments {
	s.mu.Lock()
	defer s.mu.Unlock()
	var seg MediaSegments
	if auto, ok := s.data.AutoByPath[realPath]; ok {
		seg = cloneMediaSegments(auto.Segments)
	}
	if duration > 0 {
		seg.Duration = duration
	}
	if scopeKey != "" {
		if rules := s.data.ManualByScope[scopeKey]; rules != nil {
			dirKey := "dir:" + path.Dir(realPath)
			epKey := "ep:" + realPath
			if dr, ok := rules[dirKey]; ok {
				applyManualRule(&seg, dr, seg.Duration, false)
			}
			if er, ok := rules[epKey]; ok {
				applyManualRule(&seg, er, seg.Duration, true)
			}
		}
	}
	return seg
}

func applyManualRule(seg *MediaSegments, r ManualSegmentRule, duration float64, isEpisode bool) {
	if r.IntroEnd > 12 {
		start := r.IntroStart
		if start < 0 || start >= r.IntroEnd {
			start = 0
		}
		if isEpisode || seg.Intro == nil || segmentPriority(seg.Intro.Source) < segmentPriority("manual") {
			seg.Intro = &SegmentRange{
				Start:      round2(start),
				End:        round2(r.IntroEnd),
				Source:     "manual",
				Confidence: 1.0,
				Label:      "手动标记",
			}
		}
	}
	if isEpisode && r.OutroStart > 60 {
		end := duration
		if end <= r.OutroStart {
			end = r.OutroStart + math.Max(15, r.OutroRemain)
		}
		seg.Outro = &SegmentRange{
			Start:      round2(r.OutroStart),
			End:        round2(end),
			Source:     "manual",
			Confidence: 1.0,
			Label:      "手动标记",
		}
	} else if r.OutroRemain >= 15 && duration > r.OutroRemain+60 {
		seg.Outro = &SegmentRange{
			Start:      round2(duration - r.OutroRemain),
			End:        round2(duration),
			Source:     "manual",
			Confidence: 1.0,
			Label:      "手动标记",
		}
	}
}

// SetManual persists a user-defined intro/outro override for scopeKey + realPath
// (and records a reusable folder template for outro remain) and returns the effective result.
func (s *SegmentStore) SetManual(scopeKey, realPath, kind string, start, end, remain, duration float64) MediaSegments {
	if scopeKey == "" {
		return s.ResolveForScope("", realPath, duration)
	}
	kind = strings.ToLower(strings.TrimSpace(kind))
	epKey := "ep:" + realPath
	dirKey := "dir:" + path.Dir(realPath)
	now := time.Now().Unix()

	s.mu.Lock()
	if s.data.ManualByScope[scopeKey] == nil {
		s.data.ManualByScope[scopeKey] = map[string]ManualSegmentRule{}
	}
	rules := s.data.ManualByScope[scopeKey]
	switch kind {
	case "intro":
		if end >= 15 && end <= 600 {
			if start < 0 || start >= end-5 {
				start = 0
			}
			r := rules[epKey]
			r.IntroStart = round2(start)
			r.IntroEnd = round2(end)
			r.IntroSpan = round2(end - start)
			r.UpdatedAt = now
			rules[epKey] = r
		}
	case "outro":
		if start > 60 && (duration <= 0 || start < duration-10) {
			r := rules[epKey]
			r.OutroStart = round2(start)
			if duration > start {
				r.OutroRemain = round2(duration - start)
			} else if remain >= 15 {
				r.OutroRemain = round2(remain)
			}
			r.UpdatedAt = now
			rules[epKey] = r
			if r.OutroRemain >= 15 && r.OutroRemain <= 300 {
				dr := rules[dirKey]
				dr.OutroRemain = r.OutroRemain
				dr.UpdatedAt = now
				rules[dirKey] = dr
			}
		} else if remain >= 15 && remain <= 300 {
			r := rules[epKey]
			r.OutroRemain = round2(remain)
			if duration > remain+60 {
				r.OutroStart = round2(duration - remain)
			}
			r.UpdatedAt = now
			rules[epKey] = r
			dr := rules[dirKey]
			dr.OutroRemain = round2(remain)
			dr.UpdatedAt = now
			rules[dirKey] = dr
		}
	case "clear":
		delete(rules, epKey)
		delete(rules, dirKey)
	}
	s.pruneManualLocked(scopeKey)
	s.saveLocked()
	s.mu.Unlock()
	return s.ResolveForScope(scopeKey, realPath, duration)
}

func cloneMediaSegments(in MediaSegments) MediaSegments {
	out := MediaSegments{
		Duration: in.Duration,
		Episodic: in.Episodic,
	}
	if in.Intro != nil {
		cp := *in.Intro
		out.Intro = &cp
	}
	if in.Recap != nil {
		cp := *in.Recap
		out.Recap = &cp
	}
	if in.Outro != nil {
		cp := *in.Outro
		out.Outro = &cp
	}
	if in.Preview != nil {
		cp := *in.Preview
		out.Preview = &cp
	}
	if len(in.Chapters) > 0 {
		out.Chapters = append([]ChapterMark(nil), in.Chapters...)
	}
	return out
}

func (s *SegmentStore) pruneAutoLocked() {
	if len(s.data.AutoByPath) <= maxAutoSegmentEntries {
		return
	}
	type kv struct {
		k  string
		at int64
	}
	arr := make([]kv, 0, len(s.data.AutoByPath))
	for k, v := range s.data.AutoByPath {
		arr = append(arr, kv{k, v.UpdatedAt})
	}
	sort.Slice(arr, func(i, j int) bool { return arr[i].at < arr[j].at })
	drop := len(arr) - maxAutoSegmentEntries
	for i := 0; i < drop; i++ {
		delete(s.data.AutoByPath, arr[i].k)
	}
}

func (s *SegmentStore) pruneCloudLocked() {
	if len(s.data.CloudMemo) <= maxCloudSegmentEntries {
		return
	}
	type kv struct {
		k  string
		at int64
	}
	arr := make([]kv, 0, len(s.data.CloudMemo))
	for k, v := range s.data.CloudMemo {
		arr = append(arr, kv{k, v.UpdatedAt})
	}
	sort.Slice(arr, func(i, j int) bool { return arr[i].at < arr[j].at })
	drop := len(arr) - maxCloudSegmentEntries
	for i := 0; i < drop; i++ {
		delete(s.data.CloudMemo, arr[i].k)
	}
}

func (s *SegmentStore) pruneMALLocked() {
	if len(s.data.MALMap) <= maxMALMapEntries {
		return
	}
	type kv struct {
		k  string
		at int64
	}
	arr := make([]kv, 0, len(s.data.MALMap))
	for k, v := range s.data.MALMap {
		arr = append(arr, kv{k, v.UpdatedAt})
	}
	sort.Slice(arr, func(i, j int) bool { return arr[i].at < arr[j].at })
	drop := len(arr) - maxMALMapEntries
	for i := 0; i < drop; i++ {
		delete(s.data.MALMap, arr[i].k)
	}
}

func (s *SegmentStore) pruneManualLocked(scopeKey string) {
	rules := s.data.ManualByScope[scopeKey]
	if len(rules) <= maxManualRulesPerScope {
		return
	}
	type kv struct {
		k  string
		at int64
	}
	arr := make([]kv, 0, len(rules))
	for k, v := range rules {
		arr = append(arr, kv{k, v.UpdatedAt})
	}
	sort.Slice(arr, func(i, j int) bool { return arr[i].at < arr[j].at })
	drop := len(arr) - maxManualRulesPerScope
	for i := 0; i < drop; i++ {
		delete(rules, arr[i].k)
	}
}

func medianFloat(vals []float64) float64 {
	if len(vals) == 0 {
		return 0
	}
	cp := append([]float64(nil), vals...)
	sort.Float64s(cp)
	mid := len(cp) / 2
	if len(cp)%2 == 1 {
		return cp[mid]
	}
	return (cp[mid-1] + cp[mid]) / 2
}

func round2(v float64) float64 {
	return math.Round(v*100) / 100
}

func maxInt(vals ...int) int {
	m := vals[0]
	for _, v := range vals[1:] {
		if v > m {
			m = v
		}
	}
	return m
}
