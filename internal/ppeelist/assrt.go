package ppeelist

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/mholt/archives"
	"golang.org/x/time/rate"
)

// Subtitles from 射手网 (assrt.net): search by a video's file name or a title,
// list a subtitle's files, download one. The free API allows 20 requests a
// minute per token and address; calls queue behind a limiter well under that.
// The token lives in <data>/ppeelist/assrt_token (0600) or PPEELIST_ASSRT_TOKEN.

// SubtitleResult is one subtitle found on assrt or an external subtitle provider.
type SubtitleResult struct {
	ID         int     `json:"id"`
	Name       string  `json:"name"`
	Video      string  `json:"video,omitempty"`
	Lang       string  `json:"lang,omitempty"`
	Type       string  `json:"type,omitempty"`
	Score      float64 `json:"score,omitempty"`
	Uploaded   string  `json:"uploaded,omitempty"`
	Provider   string  `json:"provider,omitempty"`
	Ref        string  `json:"ref,omitempty"`
	DirectFile string  `json:"direct_file,omitempty"`
}

// SubtitleHints provides optional library metadata (original title, aliases,
// season/episode, TMDB id) to improve recall and ranking across providers.
type SubtitleHints struct {
	Titles  []string
	Season  int
	Episode int
	Year    int
	TMDBID  int
	Kind    string
}

// SubtitleFile is one downloadable file of a subtitle.
type SubtitleFile struct {
	Name string `json:"name"`
	Size string `json:"size,omitempty"`
	url  string
}

type Assrt struct {
	dir     string
	base    string
	http    *http.Client
	limiter *rate.Limiter
	mu      sync.Mutex
	token   string
	packs   map[int]assrtPackEntry
}

type assrtPackEntry struct {
	at   time.Time
	sub  assrtSub
	pack []byte
}

var (
	assrtOnce     sync.Once
	assrtInstance *Assrt
)

// Subtitles returns the process-wide assrt client rooted in the data directory.
func Subtitles(dataDir string) *Assrt {
	assrtOnce.Do(func() {
		dir := DataDir(dataDir)
		token := strings.TrimSpace(Env("ASSRT_TOKEN"))
		if token == "" {
			if raw, err := os.ReadFile(filepath.Join(dir, "assrt_token")); err == nil {
				token = strings.TrimSpace(string(raw))
			}
		}
		base := "https://api.assrt.net/v1/"
		if alt := strings.TrimSpace(Env("ASSRT_BASE")); alt != "" { // tests point it at a stand-in
			base = strings.TrimRight(alt, "/") + "/"
		}
		assrtInstance = &Assrt{dir: dir, base: base, token: token,
			http: &http.Client{Timeout: 20 * time.Second}, limiter: rate.NewLimiter(rate.Every(4*time.Second), 4),
			packs: map[int]assrtPackEntry{}}
	})
	return assrtInstance
}

func (a *Assrt) Enabled() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.token != ""
}

func (a *Assrt) TokenHint() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	if len(a.token) < 8 {
		return ""
	}
	return "…" + a.token[len(a.token)-4:]
}

// SetToken stores the token (empty removes it).
func (a *Assrt) SetToken(token string) error {
	token = strings.TrimSpace(token)
	if err := os.MkdirAll(a.dir, 0o700); err != nil {
		return err
	}
	path := filepath.Join(a.dir, "assrt_token")
	if token == "" {
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			return err
		}
	} else if err := os.WriteFile(path, []byte(token), 0o600); err != nil {
		return err
	}
	a.mu.Lock()
	a.token = token
	a.mu.Unlock()
	return nil
}

// AssrtError is an error answer of the API.
type AssrtError struct {
	Status int
}

func (e AssrtError) Error() string {
	switch e.Status {
	case 20001, 1:
		return "assrt: invalid token"
	case 30900:
		return "assrt: request limit exceeded"
	case 20900:
		return "assrt: subtitle not found"
	case 101:
		return "assrt: keyword too short"
	}
	return fmt.Sprintf("assrt: error %d", e.Status)
}

func (a *Assrt) call(ctx context.Context, endpoint string, query url.Values, out any) error {
	a.mu.Lock()
	token := a.token
	a.mu.Unlock()
	if token == "" {
		return errors.New("assrt is not configured")
	}
	if err := a.limiter.Wait(ctx); err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, a.base+endpoint+"?"+query.Encode(), nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	Inc("assrt_api")
	resp, err := a.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return err
	}
	var head struct {
		Status int `json:"status"`
	}
	if err := json.Unmarshal(raw, &head); err != nil {
		return fmt.Errorf("assrt: HTTP %d", resp.StatusCode)
	}
	if head.Status != 0 {
		return AssrtError{head.Status}
	}
	return json.Unmarshal(raw, out)
}

// assrt answers a search in one of two shapes, and which one comes back has
// changed between calls: the plain one (id/native_name/lang.desc) and the
// older m_-prefixed one (fileid/sub_name/m_title/m_lang). Both are read here.
type assrtSub struct {
	ID          int     `json:"id"`
	FileID      string  `json:"fileid"`
	NativeName  string  `json:"native_name"`
	MTitle      string  `json:"m_title"`
	Chinese     string  `json:"video_chinese_name"`
	SubName     string  `json:"sub_name"`
	VideoName   string  `json:"videoname"`
	MVideoName  string  `json:"m_videoname"`
	Subtype     string  `json:"subtype"`
	MSubtype    string  `json:"m_subtype"`
	UploadTime  string  `json:"upload_time"`
	UploadTime2 string  `json:"uploadtime"`
	VoteScore   float64 `json:"vote_score"`
	Score       string  `json:"score"`
	Lang        struct {
		Desc string `json:"desc"`
	} `json:"lang"`
	MLang    string `json:"m_lang"`
	Filename string `json:"filename"`
	Size     any    `json:"size"`
	URL      string `json:"url"`
	FileList []struct {
		URL string `json:"url"`
		F   string `json:"f"`
		S   string `json:"s"`
	} `json:"filelist"`
}

// result turns either shape into what the page shows.
func (s assrtSub) result() (SubtitleResult, bool) {
	id := s.ID
	if id <= 0 {
		if n, err := strconv.Atoi(strings.TrimSpace(s.FileID)); err == nil {
			id = n
		}
	}
	if id <= 0 {
		return SubtitleResult{}, false
	}
	name := s.NativeName
	if name == "" {
		name = s.MTitle
	}
	if name == "" {
		name = s.Chinese
	}
	if name == "" {
		name = strings.TrimSuffix(s.SubName, filepath.Ext(s.SubName))
	}
	video := s.VideoName
	if video == "" {
		video = s.MVideoName
	}
	kind := s.Subtype
	if len(kind) < 3 { // "2", "5" and the like are codes, not a format
		kind = s.MSubtype
	}
	lang := s.Lang.Desc
	if lang == "" {
		lang = strings.NewReplacer("&nbsp;", " ", "&amp;", "&").Replace(s.MLang)
	}
	score := s.VoteScore
	if score == 0 {
		if n, err := strconv.ParseFloat(strings.TrimSpace(s.Score), 64); err == nil {
			score = n
		}
	}
	uploaded := s.UploadTime
	if uploaded == "" {
		uploaded = s.UploadTime2
	}
	return SubtitleResult{ID: id, Name: name, Video: video, Lang: strings.TrimSpace(lang), Type: kind, Score: score, Uploaded: uploaded, Provider: "射手网"}, true
}

// Assrt sometimes encodes zero matches as {} rather than []. Only accept
// an empty object so an unexpected response shape still surfaces as an error.
type assrtSubs []assrtSub

func (subs *assrtSubs) UnmarshalJSON(raw []byte) error {
	if len(raw) > 0 && raw[0] == '{' {
		var obj map[string]json.RawMessage
		if err := json.Unmarshal(raw, &obj); err != nil {
			return err
		}
		if len(obj) == 0 {
			*subs = assrtSubs{}
			return nil
		}
		return errors.New("assrt: unexpected subtitle result object")
	}
	return json.Unmarshal(raw, (*[]assrtSub)(subs))
}

type assrtAnswer struct {
	Sub struct {
		Subs assrtSubs `json:"subs"`
	} `json:"sub"`
}

var videoExtension = regexp.MustCompile(`(?i)\.[a-z0-9]{2,4}$`)

// episodeSuffix cuts a video's name down to its title: "好想告诉你 - S01E01 -
// 序曲.mkv" names 好想告诉你, "[Group] Show - 03 [1080p].mkv" names Show.
var episodeSuffix = regexp.MustCompile(`(?i)\s*[-_. ]?\s*(?:s\d{1,2}\s*e\d{1,4}|s\d{1,2}\b|e\d{1,4}\b|第\s*\d{1,3}\s*[集话話]|ep?\s*\d{1,4}\b).*$`)
var bracketGroup = regexp.MustCompile(`\[[^\]]*\]|【[^】]*】|\([^)]*\)|（[^）]*）`)
var assrtYearSuffix = regexp.MustCompile(`(?i)[\s._-]*(19|20)\d{2}[\s._-]*$`)

func videoTitle(name string) string {
	title := videoExtension.ReplaceAllString(name, "")
	title = bracketGroup.ReplaceAllString(title, " ")
	title = episodeSuffix.ReplaceAllString(title, "")
	title = assrtYearSuffix.ReplaceAllString(title, "")
	title = strings.NewReplacer("_", " ", ".", " ", "　", " ").Replace(title)
	return strings.Join(strings.Fields(title), " ")
}

// matchesAny reports whether a result names any candidate title anywhere it may appear.
func matchesAny(item SubtitleResult, extra []string, titles []string) bool {
	wants := make([]string, 0, len(titles))
	for _, t := range titles {
		w := strings.ToLower(strings.ReplaceAll(strings.TrimSpace(t), " ", ""))
		if len([]rune(w)) >= 2 {
			wants = append(wants, w)
		}
	}
	if len(wants) == 0 {
		return true
	}
	for _, text := range append([]string{item.Name, item.Video}, extra...) {
		hay := strings.ToLower(strings.ReplaceAll(text, " ", ""))
		for _, want := range wants {
			if strings.Contains(hay, want) {
				return true
			}
		}
	}
	return false
}

// matches reports whether a result names this title anywhere it may appear.
func matches(item SubtitleResult, extra []string, title string) bool {
	return matchesAny(item, extra, []string{title})
}

// Search finds subtitles. fileName is a video's name; query a free search when the person typed one.
func (a *Assrt) Search(ctx context.Context, fileName, query string) ([]SubtitleResult, error) {
	return a.SearchInDir(ctx, fileName, "", query)
}

func cnSeasonLabel(season int) string {
	cn := []string{"", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"}
	if season > 0 && season < len(cn) {
		return "第" + cn[season] + "季"
	}
	if season > 0 {
		return "第" + strconv.Itoa(season) + "季"
	}
	return ""
}

var multiSeasonPackRe = regexp.MustCompile(`(?i)全\s*\d+\s*季|s0?1\s*[-~]\s*s0?\d`)

func isLikelySeasonPack(r SubtitleResult, targetSeason int) bool {
	if targetSeason <= 0 {
		return false
	}
	text := strings.ToLower(r.Name + " " + r.Video)
	_, candEp := ParseEpisode(r.Name + " " + r.Video)
	if candEp > 0 {
		return false
	}
	sTag := fmt.Sprintf("s%02d", targetSeason)
	cnLbl := cnSeasonLabel(targetSeason)
	dLbl := fmt.Sprintf("第%d季", targetSeason)
	return strings.Contains(text, sTag) || (cnLbl != "" && strings.Contains(text, cnLbl)) || strings.Contains(text, dLbl) || multiSeasonPackRe.MatchString(text)
}

func scoreSeasonPack(r SubtitleResult, targetSeason int) int {
	return scoreSubtitleCandidate(r, targetSeason, 0)
}

func scoreSubtitleCandidate(r SubtitleResult, targetSeason, targetEp int) int {
	score := 0
	text := strings.ToLower(r.Name + " " + r.Video + " " + r.Lang + " " + r.Type)
	if strings.Contains(text, "双语") || strings.Contains(text, "简英") || strings.Contains(text, "中英") {
		score += 40
	} else if strings.Contains(text, "简") || strings.Contains(text, "chs") {
		score += 25
	}
	if strings.EqualFold(r.Type, "ass") || strings.Contains(text, "ass") {
		score += 12
	}
	candSeason, candEp := ParseEpisode(r.Name + " " + r.Video)
	if targetSeason > 0 {
		sTag := fmt.Sprintf("s%02d", targetSeason)
		cnLbl := cnSeasonLabel(targetSeason)
		dLbl := fmt.Sprintf("第%d季", targetSeason)
		if isLikelySeasonPack(r, targetSeason) {
			score += 85
		} else if strings.Contains(text, sTag) || (cnLbl != "" && strings.Contains(text, cnLbl)) || strings.Contains(text, dLbl) || multiSeasonPackRe.MatchString(text) {
			score += 55
		} else if candSeason > 0 && candSeason != targetSeason {
			score -= 50
		} else {
			for other := 1; other <= 15; other++ {
				if other == targetSeason {
					continue
				}
				oTag := fmt.Sprintf("s%02d", other)
				oCn := cnSeasonLabel(other)
				if strings.Contains(text, oTag) || (oCn != "" && strings.Contains(text, oCn)) {
					score -= 50
					break
				}
			}
		}
	}
	if targetEp > 0 && candEp > 0 {
		if candEp == targetEp {
			score += 55
		} else {
			score -= 70
		}
	}
	if r.Score > 0 {
		score += int(r.Score * 2)
	}
	return score
}

func isASCIIAlphaTitle(s string) bool {
	hasLetter := false
	for _, r := range s {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') {
			hasLetter = true
			continue
		}
		if r > 127 {
			return false
		}
	}
	return hasLetter
}

// SearchInDir finds subtitles using both the video filename and its parent folder
// (for season context like "嗜血法医 第一季 (2006)"), ranking season packs highest.
func (a *Assrt) SearchInDir(ctx context.Context, fileName, dirName, query string) ([]SubtitleResult, error) {
	return a.SearchWithHints(ctx, fileName, dirName, query, SubtitleHints{})
}

// SearchWithHints expands search recall and outer-title matching across localized,
// original, and alias titles so English-named season packs are never discarded.
func (a *Assrt) SearchWithHints(ctx context.Context, fileName, dirName, query string, hints SubtitleHints) ([]SubtitleResult, error) {
	title := videoTitle(fileName)
	season, ep := ParseEpisode(fileName)
	if season == 0 {
		season = hints.Season
	}
	if season == 0 && dirName != "" {
		season = SeasonOf(dirName)
	}
	if ep == 0 {
		ep = hints.Episode
	}

	addUnique := func(dst []string, val string) []string {
		v := strings.TrimSpace(val)
		if v == "" {
			return dst
		}
		low := strings.ToLower(v)
		for _, prev := range dst {
			if strings.ToLower(prev) == low {
				return dst
			}
		}
		return append(dst, v)
	}

	var matchTitles []string
	var queries []string
	trimmed := strings.TrimSpace(query)
	if trimmed != "" {
		queries = []string{trimmed}
		matchTitles = []string{trimmed}
	} else {
		matchTitles = addUnique(matchTitles, title)
		for _, t := range hints.Titles {
			matchTitles = addUnique(matchTitles, t)
		}
		if season > 0 && title != "" {
			queries = addUnique(queries, title+" "+cnSeasonLabel(season))
			queries = addUnique(queries, title)
		} else if title != "" {
			queries = addUnique(queries, title)
		}
		// Include one distinct original/Latin title to recover English-only season packs.
		normPrimary := strings.ToLower(strings.ReplaceAll(title, " ", ""))
		for _, t := range hints.Titles {
			cand := strings.TrimSpace(t)
			if cand == "" || strings.ToLower(strings.ReplaceAll(cand, " ", "")) == normPrimary {
				continue
			}
			if isASCIIAlphaTitle(cand) {
				if season > 0 {
					queries = addUnique(queries, fmt.Sprintf("%s S%02d", cand, season))
				}
				queries = addUnique(queries, cand)
				break
			}
		}
	}

	seen := map[int]bool{}
	kept, others := []SubtitleResult{}, []SubtitleResult{}
	maxQueries := len(queries)
	if maxQueries > 4 {
		maxQueries = 4
	}
	for i := 0; i < maxQueries; i++ {
		qStr := queries[i]
		if len([]rune(qStr)) < 3 {
			if i == 0 && len(queries) == 1 {
				return nil, AssrtError{101}
			}
			continue
		}
		if i > 0 && len(kept) >= 2 {
			hasPack := false
			if season > 0 {
				for _, k := range kept {
					if isLikelySeasonPack(k, season) {
						hasPack = true
						break
					}
				}
			}
			if season == 0 || hasPack || i >= 3 {
				break
			}
		}
		q := url.Values{"cnt": {"15"}, "q": {qStr}}
		var answer assrtAnswer
		if err := a.call(ctx, "sub/search", q, &answer); err != nil {
			if len(kept) > 0 || len(others) > 0 {
				break
			}
			return nil, err
		}
		for _, s := range answer.Sub.Subs {
			item, ok := s.result()
			if !ok || seen[item.ID] {
				continue
			}
			seen[item.ID] = true
			if matchesAny(item, []string{s.MTitle, s.Chinese, s.SubName}, matchTitles) {
				kept = append(kept, item)
			} else {
				others = append(others, item)
			}
		}
	}
	if len(kept) == 0 {
		kept = others
	}
	sort.SliceStable(kept, func(i, j int) bool {
		return scoreSubtitleCandidate(kept[i], season, ep) > scoreSubtitleCandidate(kept[j], season, ep)
	})
	return kept, nil
}

var subtitleFile = regexp.MustCompile(`(?i)\.(ass|ssa|srt|vtt|sup|idx|sub)$`)

func (a *Assrt) cachedDetailAndPack(ctx context.Context, id int, needPack bool) (assrtSub, []byte, error) {
	a.mu.Lock()
	if a.packs == nil {
		a.packs = map[int]assrtPackEntry{}
	}
	ent, ok := a.packs[id]
	a.mu.Unlock()
	if ok && time.Since(ent.at) < 5*time.Minute && (!needPack || len(ent.pack) > 0) {
		return ent.sub, ent.pack, nil
	}
	sub := ent.sub
	if !ok || time.Since(ent.at) >= 5*time.Minute {
		var err error
		sub, err = a.detail(ctx, id)
		if err != nil {
			return assrtSub{}, nil, err
		}
	}
	var pack []byte
	if needPack && sub.URL != "" && archiveName.MatchString(strings.Split(sub.URL, "?")[0]) {
		var err error
		pack, err = a.fetch(ctx, sub.URL, packSizeLimit)
		if err != nil {
			return sub, nil, err
		}
	}
	a.mu.Lock()
	if len(a.packs) >= 8 {
		for k, v := range a.packs {
			if time.Since(v.at) >= 5*time.Minute || len(a.packs) >= 8 {
				delete(a.packs, k)
				if len(a.packs) < 6 {
					break
				}
			}
		}
	}
	a.packs[id] = assrtPackEntry{at: time.Now(), sub: sub, pack: pack}
	a.mu.Unlock()
	return sub, pack, nil
}

// Files lists the subtitle files of one result (from filelist or inside its archive).
func (a *Assrt) Files(ctx context.Context, id int) ([]SubtitleFile, error) {
	s, _, err := a.cachedDetailAndPack(ctx, id, false)
	if err != nil {
		return nil, err
	}
	var out []SubtitleFile
	for _, f := range s.FileList {
		if f.URL != "" && subtitleFile.MatchString(f.F) {
			out = append(out, SubtitleFile{Name: filepath.Base(f.F), Size: f.S, url: f.URL})
		}
	}
	if len(out) == 0 && s.URL != "" && subtitleFile.MatchString(s.Filename) {
		out = append(out, SubtitleFile{Name: s.Filename, url: s.URL})
	}
	if len(out) == 0 && s.URL != "" && archiveName.MatchString(strings.Split(s.URL, "?")[0]) {
		sub, pack, pErr := a.cachedDetailAndPack(ctx, id, true)
		if pErr == nil && len(pack) > 0 {
			label := sub.Filename
			if label == "" {
				label = sub.URL
			}
			if fsys, fsErr := archives.FileSystem(ctx, label, bytes.NewReader(pack)); fsErr == nil {
				_ = fs.WalkDir(fsys, ".", func(p string, d fs.DirEntry, err error) error {
					if err != nil || d.IsDir() {
						return nil
					}
					base := filepath.Base(p)
					if subtitleFile.MatchString(base) {
						out = append(out, SubtitleFile{Name: base})
					}
					return nil
				})
			}
		}
	}
	return out, nil
}

// detail is one result with its files and its pack link.
func (a *Assrt) detail(ctx context.Context, id int) (assrtSub, error) {
	var answer assrtAnswer
	if err := a.call(ctx, "sub/detail", url.Values{"id": {strconv.Itoa(id)}}, &answer); err != nil {
		return assrtSub{}, err
	}
	if len(answer.Sub.Subs) == 0 {
		return assrtSub{}, AssrtError{20900}
	}
	return answer.Sub.Subs[0], nil
}

const subtitleSizeLimit = 8 << 20
const packSizeLimit = 64 << 20

var archiveName = regexp.MustCompile(`(?i)\.(zip|rar|7z|tar|tgz|tar\.gz|tar\.bz2|tar\.xz|gz|bz2|xz)$`)

// fetch reads a small file from assrt's file server.
func (a *Assrt) fetch(ctx context.Context, link string, limit int64) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, link, nil)
	if err != nil {
		return nil, err
	}
	resp, err := a.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		// assrt answers 49x with its own error page when a file cannot be
		// served (a bad mirror, a fault on their side).
		if resp.StatusCode >= 490 && resp.StatusCode < 500 {
			return nil, errors.New("这个字幕文件射手网暂时取不到，换一个试试")
		}
		return nil, fmt.Errorf("assrt download: HTTP %d", resp.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > limit {
		return nil, errors.New("assrt download: file too large")
	}
	return data, nil
}

// fromPack reads a file out of the result's own archive. Older packs answer
// their per-file links with assrt's error page while the pack still downloads,
// so this is the way in.
func (a *Assrt) fromPack(ctx context.Context, sub assrtSub, name string) ([]byte, error) {
	if sub.URL == "" || !archiveName.MatchString(strings.Split(sub.URL, "?")[0]) {
		return nil, errors.New("这个字幕没有打包下载")
	}
	pack, err := a.fetch(ctx, sub.URL, packSizeLimit)
	if err != nil {
		return nil, err
	}
	label := sub.Filename
	if label == "" {
		label = sub.URL
	}
	fsys, err := archives.FileSystem(ctx, label, bytes.NewReader(pack))
	if err != nil {
		return nil, errors.New("这个字幕包打不开")
	}
	want := strings.ToLower(filepath.Base(name))
	stem := strings.ToLower(strings.TrimSuffix(want, filepath.Ext(want)))
	var found, similar string
	_ = fs.WalkDir(fsys, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		base := strings.ToLower(filepath.Base(p))
		if base == want {
			found = p
			return fs.SkipAll
		}
		if similar == "" && stem != "" && strings.Contains(base, stem) {
			similar = p
		}
		return nil
	})
	if found == "" {
		found = similar
	}
	if found == "" {
		return nil, errors.New("这个字幕包里没有这个文件")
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
		return nil, errors.New("assrt download: file too large")
	}
	return data, nil
}

// Download fetches one file of a result by name (download links expire, so the
// detail is asked again). Subtitles are small: more than 8 MB is refused. When
// the file's own link is dead, the whole pack is fetched and the file taken
// from it.
func (a *Assrt) Download(ctx context.Context, id int, name string) ([]byte, error) {
	sub, err := a.detail(ctx, id)
	if err != nil {
		return nil, err
	}
	var lastErr error
	for _, f := range sub.FileList {
		if f.URL == "" || filepath.Base(f.F) != name {
			continue
		}
		data, err := a.fetch(ctx, f.URL, subtitleSizeLimit)
		if err == nil {
			return data, nil
		}
		lastErr = err
	}
	if data, err := a.fromPack(ctx, sub, name); err == nil {
		return data, nil
	} else if lastErr == nil {
		lastErr = err
	}
	if lastErr == nil {
		return nil, AssrtError{20900}
	}
	return nil, lastErr
}

// DownloadBatch extracts multiple files from one subtitle pack in a single archive pass,
// falling back to individual FileList URLs for any remaining files.
func (a *Assrt) DownloadBatch(ctx context.Context, id int, wantFiles []string) (map[string][]byte, error) {
	if len(wantFiles) == 0 {
		return map[string][]byte{}, nil
	}
	sub, _, err := a.cachedDetailAndPack(ctx, id, false)
	if err != nil {
		return nil, err
	}
	out := make(map[string][]byte, len(wantFiles))
	wantByLower := make(map[string]string, len(wantFiles))
	for _, w := range wantFiles {
		base := filepath.Base(strings.TrimSpace(w))
		if base != "" {
			wantByLower[strings.ToLower(base)] = w
		}
	}

	if sub.URL != "" && archiveName.MatchString(strings.Split(sub.URL, "?")[0]) {
		_, pack, pErr := a.cachedDetailAndPack(ctx, id, true)
		if pErr == nil && len(pack) > 0 {
			label := sub.Filename
			if label == "" {
				label = sub.URL
			}
			if fsys, fsErr := archives.FileSystem(ctx, label, bytes.NewReader(pack)); fsErr == nil {
				_ = fs.WalkDir(fsys, ".", func(p string, d fs.DirEntry, err error) error {
					if err != nil || d.IsDir() {
						return nil
					}
					base := strings.ToLower(filepath.Base(p))
					origWant, ok := wantByLower[base]
					if !ok || out[origWant] != nil {
						return nil
					}
					f, openErr := fsys.Open(p)
					if openErr != nil {
						return nil
					}
					data, readErr := io.ReadAll(io.LimitReader(f, subtitleSizeLimit+1))
					f.Close()
					if readErr == nil && len(data) <= subtitleSizeLimit {
						out[origWant] = data
					}
					return nil
				})
			}
		}
	}

	for _, f := range sub.FileList {
		if f.URL == "" {
			continue
		}
		base := strings.ToLower(filepath.Base(f.F))
		origWant, ok := wantByLower[base]
		if !ok || out[origWant] != nil {
			continue
		}
		if data, fErr := a.fetch(ctx, f.URL, subtitleSizeLimit); fErr == nil {
			out[origWant] = data
		}
	}
	if len(out) == 0 {
		return nil, AssrtError{20900}
	}
	return out, nil
}

// SeasonSubMatch pairs one video file in a season folder with its matched subtitle file in a pack.
type SeasonSubMatch struct {
	Video   string `json:"video"`
	File    string `json:"file"`
	Season  int    `json:"season,omitempty"`
	Episode int    `json:"episode"`
}

func subtitleFileScore(name string) int {
	low := strings.ToLower(name)
	score := 0
	switch {
	case strings.Contains(low, "双语") || strings.Contains(low, "简英") || strings.Contains(low, "chs&eng") || strings.Contains(low, "chs.eng"):
		score += 50
	case strings.Contains(low, "简") || strings.Contains(low, "chs") || strings.Contains(low, ".sc."):
		score += 40
	case strings.Contains(low, "繁") || strings.Contains(low, "cht") || strings.Contains(low, ".tc."):
		score += 30
	case strings.Contains(low, ".zh") || strings.Contains(low, ".chi"):
		score += 25
	case strings.Contains(low, ".eng") || strings.Contains(low, ".en."):
		score += 10
	default:
		score += 20
	}
	switch strings.ToLower(filepath.Ext(low)) {
	case ".ass", ".ssa":
		score += 5
	case ".srt":
		score += 3
	case ".vtt":
		score += 1
	}
	return score
}

// MatchSeasonSubtitles pairs episode videos with subtitle files from a pack using (season, episode).
func MatchSeasonSubtitles(videos []string, files []SubtitleFile, defaultSeason int) []SeasonSubMatch {
	type parsedSub struct {
		file   SubtitleFile
		season int
		ep     int
		score  int
	}
	var subs []parsedSub
	for _, f := range files {
		s, e := ParseEpisode(f.Name)
		if e <= 0 {
			continue
		}
		subs = append(subs, parsedSub{file: f, season: s, ep: e, score: subtitleFileScore(f.Name)})
	}
	if len(subs) == 0 {
		return nil
	}
	var out []SeasonSubMatch
	for _, v := range videos {
		vs, ve := ParseEpisode(v)
		if ve <= 0 {
			continue
		}
		if vs == 0 {
			vs = defaultSeason
		}
		var best *parsedSub
		for i := range subs {
			cand := &subs[i]
			if cand.ep != ve {
				continue
			}
			if vs > 0 && cand.season > 0 && cand.season != vs {
				continue
			}
			if best == nil || cand.score > best.score {
				best = cand
			}
		}
		if best != nil {
			out = append(out, SeasonSubMatch{
				Video:   v,
				File:    best.file.Name,
				Season:  vs,
				Episode: ve,
			})
		}
	}
	return out
}

// Quota asks how many requests are left this minute (a token check).
func (a *Assrt) Quota(ctx context.Context) (int, error) {
	var answer struct {
		User struct {
			Quota int `json:"quota"`
		} `json:"user"`
	}
	if err := a.call(ctx, "user/quota", url.Values{}, &answer); err != nil {
		return 0, err
	}
	return answer.User.Quota, nil
}

// SubtitleName is the name a downloaded subtitle gets beside its video:
// "<video>.<lang>.<ext>", the language read from the file's own name or the
// result's description.
func SubtitleName(video, file, lang string) string {
	base := strings.TrimSuffix(video, filepath.Ext(video))
	ext := strings.ToLower(filepath.Ext(file))
	tag := ""
	text := strings.ToLower(file + " " + lang)
	switch {
	case strings.Contains(text, "双语") || strings.Contains(text, "简英") || strings.Contains(text, "chs&eng") || strings.Contains(text, "chs.eng"):
		tag = "chs&eng"
	case strings.Contains(text, "繁") || strings.Contains(text, "cht") || strings.Contains(text, "big5"):
		tag = "cht"
	case strings.Contains(text, "简") || strings.Contains(text, "chs") || strings.Contains(text, "gb"):
		tag = "chs"
	case strings.Contains(text, "英") || strings.Contains(text, "eng"):
		tag = "eng"
	default:
		tag = "zh"
	}
	return base + "." + tag + ext
}
