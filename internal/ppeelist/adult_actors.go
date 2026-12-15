package ppeelist

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/PuerkitoBio/goquery"
	"golang.org/x/time/rate"
)

const (
	gfriendsFastlyBase = "https://fastly.jsdelivr.net/gh/gfriends/gfriends@master"
	gfriendsRawBase    = "https://raw.githubusercontent.com/gfriends/gfriends/master"
	gfriendsCacheTTL   = 7 * 24 * time.Hour
	gfriendsRetryDelay = 5 * time.Minute
	gfriendsMaxBytes   = 32 << 20
	actorProfileTTL    = 30 * 24 * time.Hour
)

type AdultActorProfile struct {
	Name         string   `json:"name"`
	Aliases      []string `json:"aliases,omitempty"`
	Avatar       string   `json:"avatar,omitempty"`
	Birthday     string   `json:"birthday,omitempty"`
	Height       string   `json:"height,omitempty"`
	Cup          string   `json:"cup,omitempty"`
	Measurements string   `json:"measurements,omitempty"`
	Debut        string   `json:"debut,omitempty"`
	FetchedAt    int64    `json:"fetched_at,omitempty"`
}

type AdultActorCard struct {
	Name          string   `json:"name"`
	Aliases       []string `json:"aliases,omitempty"`
	MatchNames    []string `json:"match_names"`
	Count         int      `json:"count"`
	Avatar        string   `json:"avatar,omitempty"`
	FallbackCover string   `json:"fallback_cover,omitempty"`
	Followed      bool     `json:"followed,omitempty"`
	Cup           string   `json:"cup,omitempty"`
	Height        string   `json:"height,omitempty"`
}

var (
	gfriendsMu       sync.RWMutex
	gfriendsLoadedAt time.Time
	gfriendsRetryAt  time.Time
	gfriendsMap      map[string]string // normalized actor name -> relative path under Content/

	actorStoreMu    sync.Mutex
	actorProfiles   map[string]*AdultActorProfile
	actorLoaded     bool
	avLeagueLimiter = rate.NewLimiter(rate.Every(3*time.Second), 1)
	avLeagueCoolMu  sync.Mutex
	avLeagueCoolTil time.Time
	avLeague403Cnt  int

	reActorParen  = regexp.MustCompile(`[\(（\[【].*?[\)）\]】]`)
	reActorSpace  = regexp.MustCompile(`[\s・·._-]+`)
	reAVLeagueID  = regexp.MustCompile(`/actress/(\d+)\.html`)
	reAVBirth     = regexp.MustCompile(`(\d{4}年\d{1,2}月\d{1,2}日|\d{4}[-/]\d{1,2}[-/]\d{1,2})`)
	reAVHeight    = regexp.MustCompile(`(\d{3})\s*cm`)
	reAVCup       = regexp.MustCompile(`([A-K])カップ`)
	reAVMeasure   = regexp.MustCompile(`B(\d{2,3}).*?W(\d{2,3}).*?H(\d{2,3})`)
	reAVDebut     = regexp.MustCompile(`(\d{4}年\d{1,2}月|\d{4}[-/]\d{1,2})`)
)

// knownActorAliasGroups maps well-known stage-name changes and canonical zh/ja names.
// First element in each group is treated as the preferred canonical display name.
var knownActorAliasGroups = [][]string{
	{"河北彩伽", "河北彩花"},
	{"新ありな", "橋本ありな", "桥本有菜", "新有菜"},
	{"八掛うみ", "八卦海"},
	{"涼森れむ", "凉森玲梦"},
	{"miru", "坂道みる"},
	{"森沢かな", "飯岡かなこ", "饭冈加奈子", "森泽佳奈"},
	{"深田えいみ", "天海こころ", "深田咏美"},
	{"三上悠亜", "鬼頭桃菜", "三上悠亚"},
	{"桃乃木かな", "桃乃木香奈"},
	{"楓カレン", "田中レモン", "枫可怜"},
	{"石川澪"},
	{"瀬戸環奈", "濑户环奈"},
	{"櫻空もも", "樱空桃"},
	{"JULIA", "京香JULIA"},
	{"本郷愛", "二階堂夢", "本乡爱"},
	{"小湊よつ葉", "小凑四叶"},
	{"白桃はな", "白桃华"},
	{"松本いちか", "松本一香"},
	{"美園和花", "美园和花"},
	{"枢木あおい", "枢木葵"},
	{"楪カレン", "楪可怜"},
	{"伊藤舞雪"},
	{"神宮寺ナオ", "神宫寺奈绪"},
	{"明里つむぎ", "明里紬"},
	{"相沢みなみ", "相泽南"},
	{"天使もえ", "天使萌"},
	{"葵つかさ", "葵司"},
	{"小島みなみ", "小岛南"},
	{"架乃ゆら", "架乃由罗"},
	{"小野六花"},
	{"うんぱい", "Unpai"},
	{"東條なつ", "东条夏"},
	{"木下ひまり", "木下日葵"},
	{"弥生みづき", "弥生美月"},
	{"沙月恵奈", "沙月惠奈"},
}

func NormalizeActorKey(name string) string {
	s := strings.TrimSpace(name)
	if s == "" {
		return ""
	}
	s = reActorParen.ReplaceAllString(s, "")
	s = reActorSpace.ReplaceAllString(s, "")
	return strings.ToLower(strings.TrimSpace(s))
}

func (s *AdultStore) actorsPath() string {
	return filepath.Join(s.dir, "adult_actors.json")
}

func (s *AdultStore) gfriendsTreePath() string {
	return filepath.Join(s.dir, "gfriends_tree.json")
}

func (s *AdultStore) loadActorsLocked() map[string]*AdultActorProfile {
	if actorLoaded && actorProfiles != nil {
		return actorProfiles
	}
	actorProfiles = map[string]*AdultActorProfile{}
	if raw, err := os.ReadFile(s.actorsPath()); err == nil {
		_ = json.Unmarshal(raw, &actorProfiles)
	}
	actorLoaded = true
	return actorProfiles
}

func (s *AdultStore) saveActorsLocked() {
	if actorProfiles == nil {
		return
	}
	_ = os.MkdirAll(s.dir, 0o700)
	if raw, err := json.MarshalIndent(actorProfiles, "", "  "); err == nil {
		_ = os.WriteFile(s.actorsPath(), raw, 0o600)
	}
}

// buildActorAliasLookup builds a union-find / canonical group map from
// knownActorAliasGroups, adultChineseAliases, and persisted AV-League profiles.
func (s *AdultStore) buildActorAliasLookup() (canonOf map[string]string, groupNames map[string][]string) {
	parent := map[string]string{}
	displayOf := map[string]string{}
	var find func(string) string
	find = func(x string) string {
		p, ok := parent[x]
		if !ok {
			parent[x] = x
			return x
		}
		if p != x {
			parent[x] = find(p)
		}
		return parent[x]
	}
	union := func(a, b string) {
		ka, kb := NormalizeActorKey(a), NormalizeActorKey(b)
		if ka == "" || kb == "" {
			return
		}
		if _, ok := displayOf[ka]; !ok {
			displayOf[ka] = strings.TrimSpace(a)
		}
		if _, ok := displayOf[kb]; !ok {
			displayOf[kb] = strings.TrimSpace(b)
		}
		ra, rb := find(ka), find(kb)
		if ra != rb {
			// Keep ra (first item in group) as root
			parent[rb] = ra
		}
	}

	for _, grp := range knownActorAliasGroups {
		if len(grp) == 0 {
			continue
		}
		head := grp[0]
		kHead := NormalizeActorKey(head)
		displayOf[kHead] = head
		find(kHead)
		for _, alias := range grp[1:] {
			union(head, alias)
		}
	}
	for zh, pair := range adultChineseAliases {
		if pair[0] != "" {
			union(pair[0], zh)
		}
	}

	actorStoreMu.Lock()
	profs := s.loadActorsLocked()
	for _, p := range profs {
		if p == nil || p.Name == "" {
			continue
		}
		for _, al := range p.Aliases {
			union(p.Name, al)
		}
	}
	actorStoreMu.Unlock()

	canonOf = map[string]string{}
	groupNames = map[string][]string{}
	seenInGroup := map[string]map[string]bool{}
	for k, orig := range displayOf {
		r := find(k)
		cName := displayOf[r]
		canonOf[k] = cName
		if seenInGroup[cName] == nil {
			seenInGroup[cName] = map[string]bool{}
		}
		if !seenInGroup[cName][orig] {
			seenInGroup[cName][orig] = true
			groupNames[cName] = append(groupNames[cName], orig)
		}
	}
	return canonOf, groupNames
}

// ensureGFriendsIndex loads Filetree.json from disk cache or CDN (7d TTL).
func (s *AdultStore) ensureGFriendsIndex(ctx context.Context) {
	gfriendsMu.RLock()
	if gfriendsMap != nil && time.Since(gfriendsLoadedAt) < gfriendsCacheTTL {
		gfriendsMu.RUnlock()
		return
	}
	if !gfriendsRetryAt.IsZero() && time.Now().Before(gfriendsRetryAt) {
		gfriendsMu.RUnlock()
		return
	}
	gfriendsMu.RUnlock()

	treePath := s.gfriendsTreePath()
	if info, err := os.Stat(treePath); err == nil && time.Since(info.ModTime()) < gfriendsCacheTTL {
		if raw, rerr := os.ReadFile(treePath); rerr == nil {
			if idx, perr := parseGFriendsTree(raw); perr == nil && len(idx) > 0 {
				gfriendsMu.Lock()
				gfriendsMap = idx
				gfriendsLoadedAt = info.ModTime()
				gfriendsMu.Unlock()
				return
			}
		}
	}

	var body []byte
	for _, mirror := range []string{gfriendsFastlyBase, gfriendsRawBase} {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, mirror+"/Filetree.json", nil)
		if err != nil {
			continue
		}
		req.Header.Set("User-Agent", javdbWebUserAgent)
		resp, err := s.httpClient().Do(req)
		if err != nil {
			continue
		}
		raw, rerr := io.ReadAll(io.LimitReader(resp.Body, gfriendsMaxBytes))
		resp.Body.Close()
		if resp.StatusCode == http.StatusOK && rerr == nil && len(raw) > 1024 {
			if idx, perr := parseGFriendsTree(raw); perr == nil && len(idx) > 0 {
				body = raw
				gfriendsMu.Lock()
				gfriendsMap = idx
				gfriendsLoadedAt = time.Now()
				gfriendsRetryAt = time.Time{}
				gfriendsMu.Unlock()
				_ = os.MkdirAll(s.dir, 0o700)
				_ = os.WriteFile(treePath, body, 0o600)
				return
			}
		}
	}
	gfriendsMu.Lock()
	gfriendsRetryAt = time.Now().Add(gfriendsRetryDelay)
	gfriendsMu.Unlock()
}

func parseGFriendsTree(raw []byte) (map[string]string, error) {
	var tree struct {
		Content map[string]map[string]string `json:"Content"`
	}
	if err := json.Unmarshal(raw, &tree); err != nil {
		return nil, err
	}
	out := make(map[string]string, 16000)
	for folder, files := range tree.Content {
		for fileName, rel := range files {
			base := strings.TrimSuffix(fileName, filepath.Ext(fileName))
			if idx := strings.Index(base, "（"); idx > 0 {
				base = base[:idx]
			}
			key := NormalizeActorKey(base)
			if key == "" {
				continue
			}
			// Prefer AI-Fix-* high-res avatars when multiple images exist for the same actor
			candidate := folder + "/" + rel
			if prev, ok := out[key]; !ok || (strings.Contains(rel, "AI-Fix-") && !strings.Contains(prev, "AI-Fix-")) {
				out[key] = candidate
			}
		}
	}
	return out, nil
}

// LookupGFriendsAvatar returns the CDN URL for an actor's portrait if indexed.
func (s *AdultStore) LookupGFriendsAvatar(ctx context.Context, name string) string {
	s.ensureGFriendsIndex(ctx)
	canonOf, groupNames := s.buildActorAliasLookup()

	candidates := []string{name}
	if canon, ok := canonOf[NormalizeActorKey(name)]; ok {
		candidates = append(candidates, canon)
		candidates = append(candidates, groupNames[canon]...)
	}
	if jp, _ := ExpandAdultChineseQuery(ctx, nil, name); jp != "" {
		candidates = append(candidates, jp)
	}

	gfriendsMu.RLock()
	defer gfriendsMu.RUnlock()
	if gfriendsMap == nil {
		return ""
	}
	for _, cand := range candidates {
		if rel, ok := gfriendsMap[NormalizeActorKey(cand)]; ok && rel != "" {
			pathPart, queryPart, hasQ := strings.Cut(rel, "?")
			parts := strings.Split(pathPart, "/")
			for i := range parts {
				parts[i] = url.PathEscape(parts[i])
			}
			outURL := gfriendsFastlyBase + "/Content/" + strings.Join(parts, "/")
			if hasQ && queryPart != "" {
				outURL += "?" + queryPart
			}
			return outURL
		}
	}
	return ""
}

// ResolveActorAvatarFile downloads and caches the actor's GFriends avatar locally.
func (s *AdultStore) ResolveActorAvatarFile(ctx context.Context, name string) (string, bool) {
	u := s.LookupGFriendsAvatar(ctx, name)
	if u == "" {
		return "", false
	}
	fn, err := s.cacheImage(ctx, u)
	if err != nil || fn == "" {
		return "", false
	}
	return s.ImagePath(fn)
}

func (s *AdultStore) fetchAVLeagueProfile(ctx context.Context, name string) (*AdultActorProfile, error) {
	avLeagueCoolMu.Lock()
	cooling := !avLeagueCoolTil.IsZero() && time.Now().Before(avLeagueCoolTil)
	avLeagueCoolMu.Unlock()
	if cooling {
		return nil, fmt.Errorf("av-league cooling down")
	}
	if err := avLeagueLimiter.Wait(ctx); err != nil {
		return nil, err
	}
	searchURL := "https://www.av-league.com/search/search.php?k=" + url.QueryEscape(name)
	raw, finalURL, err := s.getProviderBody(ctx, searchURL)
	if err != nil {
		if strings.Contains(err.Error(), "403") {
			avLeagueCoolMu.Lock()
			avLeague403Cnt++
			if avLeague403Cnt >= 3 {
				avLeagueCoolTil = time.Now().Add(30 * time.Minute)
			}
			avLeagueCoolMu.Unlock()
		}
		return nil, err
	}
	avLeagueCoolMu.Lock()
	avLeague403Cnt = 0
	avLeagueCoolMu.Unlock()

	doc, err := goquery.NewDocumentFromReader(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	// If search redirected to /actress/<id>.html directly, parse it; otherwise take first match link.
	if !strings.Contains(finalURL, "/actress/") {
		var target string
		doc.Find("a[href*='/actress/']").EachWithBreak(func(_ int, a *goquery.Selection) bool {
			href := strings.TrimSpace(a.AttrOr("href", ""))
			if reAVLeagueID.MatchString(href) {
				target = href
				return false
			}
			return true
		})
		if target == "" {
			return nil, fmt.Errorf("not found on av-league")
		}
		if strings.HasPrefix(target, "/") {
			target = "https://www.av-league.com" + target
		}
		if err := avLeagueLimiter.Wait(ctx); err != nil {
			return nil, err
		}
		raw, _, err = s.getProviderBody(ctx, target)
		if err != nil {
			return nil, err
		}
		doc, err = goquery.NewDocumentFromReader(bytes.NewReader(raw))
		if err != nil {
			return nil, err
		}
	}

	prof := &AdultActorProfile{
		Name:      name,
		FetchedAt: time.Now().UnixMilli(),
	}
	h1 := strings.TrimSpace(doc.Find("h1").First().Text())
	if h1 != "" {
		// e.g. "河北彩伽（河北彩花）"
		if idx := strings.IndexAny(h1, "（("); idx > 0 {
			mainName := strings.TrimSpace(h1[:idx])
			if mainName != "" {
				prof.Name = mainName
			}
			rest := strings.TrimRight(h1[idx+1:], "）)")
			for _, al := range strings.FieldsFunc(rest, func(r rune) bool { return r == '、' || r == ',' || r == '/' }) {
				if t := strings.TrimSpace(al); t != "" && t != prof.Name {
					prof.Aliases = append(prof.Aliases, t)
				}
			}
		} else {
			prof.Name = h1
		}
	}

	doc.Find("table tr").Each(func(_ int, tr *goquery.Selection) {
		th := strings.TrimSpace(tr.Find("th").First().Text())
		td := strings.TrimSpace(tr.Find("td").First().Text())
		if th == "" || td == "" {
			return
		}
		switch {
		case strings.Contains(th, "別名"):
			for _, al := range strings.FieldsFunc(td, func(r rune) bool { return r == '、' || r == ',' || r == '/' }) {
				if t := strings.TrimSpace(al); t != "" && t != prof.Name {
					prof.Aliases = append(prof.Aliases, t)
				}
			}
		case strings.Contains(th, "生年月日") || strings.Contains(th, "誕生日"):
			if m := reAVBirth.FindStringSubmatch(td); len(m) > 1 {
				prof.Birthday = m[1]
			}
		case strings.Contains(th, "身長") || strings.Contains(th, "スリーサイズ") || strings.Contains(th, "サイズ"):
			if m := reAVHeight.FindStringSubmatch(td); len(m) > 1 {
				prof.Height = m[1] + "cm"
			}
			if m := reAVCup.FindStringSubmatch(td); len(m) > 1 {
				prof.Cup = m[1] + "罩杯"
			}
			if m := reAVMeasure.FindStringSubmatch(td); len(m) == 4 {
				prof.Measurements = fmt.Sprintf("B%s / W%s / H%s", m[1], m[2], m[3])
			}
		case strings.Contains(th, "デビュー"):
			if m := reAVDebut.FindStringSubmatch(td); len(m) > 1 {
				prof.Debut = m[1]
			}
		}
	})
	return prof, nil
}

// GetActorProfile returns cached or freshly fetched actor profile + GFriends avatar URL.
func (s *AdultStore) GetActorProfile(ctx context.Context, name string) AdultActorProfile {
	name = strings.TrimSpace(name)
	if name == "" {
		return AdultActorProfile{}
	}
	canonOf, groupNames := s.buildActorAliasLookup()
	canon := name
	if c, ok := canonOf[NormalizeActorKey(name)]; ok && c != "" {
		canon = c
	}
	key := NormalizeActorKey(canon)

	actorStoreMu.Lock()
	profs := s.loadActorsLocked()
	cached := profs[key]
	actorStoreMu.Unlock()

	if cached != nil && cached.FetchedAt > 0 && time.Since(time.UnixMilli(cached.FetchedAt)) < actorProfileTTL {
		cp := *cached
		if cp.Avatar == "" && s.LookupGFriendsAvatar(ctx, canon) != "" {
			cp.Avatar = "/api/ppeelist/adult/actor-avatar?name=" + url.QueryEscape(canon)
		}
		if len(cp.Aliases) == 0 {
			for _, gn := range groupNames[canon] {
				if gn != canon {
					cp.Aliases = append(cp.Aliases, gn)
				}
			}
		}
		return cp
	}

	// Best-effort fetch from AV-League (falls back gracefully on block/timeout)
	lookupName := canon
	if jp, _ := ExpandAdultChineseQuery(ctx, nil, canon); jp != "" {
		lookupName = jp
	}
	prof, err := s.fetchAVLeagueProfile(ctx, lookupName)
	if err != nil || prof == nil {
		prof = &AdultActorProfile{
			Name:      canon,
			FetchedAt: time.Now().UnixMilli(),
		}
	}
	if prof.Name == "" {
		prof.Name = canon
	}
	for _, gn := range groupNames[canon] {
		if gn != prof.Name && !containsFold(prof.Aliases, gn) {
			prof.Aliases = append(prof.Aliases, gn)
		}
	}
	if s.LookupGFriendsAvatar(ctx, prof.Name) != "" {
		prof.Avatar = "/api/ppeelist/adult/actor-avatar?name=" + url.QueryEscape(prof.Name)
	}

	actorStoreMu.Lock()
	profs = s.loadActorsLocked()
	profs[NormalizeActorKey(prof.Name)] = prof
	s.saveActorsLocked()
	actorStoreMu.Unlock()
	return *prof
}

// ListActors aggregates all actors in the library, merging known aliases into canonical cards.
func (s *AdultStore) ListActors(followed []string) []AdultActorCard {
	items := s.Library()
	canonOf, _ := s.buildActorAliasLookup()

	followedNorm := map[string]bool{}
	for _, f := range followed {
		nk := NormalizeActorKey(f)
		if nk != "" {
			followedNorm[nk] = true
			if c, ok := canonOf[nk]; ok {
				followedNorm[NormalizeActorKey(c)] = true
			}
		}
	}

	actorStoreMu.Lock()
	profs := s.loadActorsLocked()
	actorStoreMu.Unlock()

	type acc struct {
		card       AdultActorCard
		seenItems  map[string]bool
		seenMatch  map[string]bool
		seenAlias  map[string]bool
	}
	byCanon := map[string]*acc{}
	for _, it := range items {
		cover := ""
		if it.CoverFile != "" {
			cover = "/api/ppeelist/adult/image/" + it.CoverFile
		} else if it.ThumbFile != "" {
			cover = "/api/ppeelist/adult/image/" + it.ThumbFile
		}
		for _, rawName := range it.Actors {
			rawName = strings.TrimSpace(rawName)
			if rawName == "" {
				continue
			}
			nk := NormalizeActorKey(rawName)
			canon := rawName
			if c, ok := canonOf[nk]; ok && c != "" {
				canon = c
			}
			ck := NormalizeActorKey(canon)
			a, ok := byCanon[ck]
			if !ok {
				a = &acc{
					card: AdultActorCard{
						Name:     canon,
						Avatar:   "/api/ppeelist/adult/actor-avatar?name=" + url.QueryEscape(canon),
						Followed: followedNorm[ck] || followedNorm[nk],
					},
					seenItems: map[string]bool{},
					seenMatch: map[string]bool{},
					seenAlias: map[string]bool{},
				}
				if p := profs[ck]; p != nil {
					a.card.Cup = p.Cup
					a.card.Height = p.Height
				}
				byCanon[ck] = a
			}
			if !a.seenItems[it.Key] {
				a.seenItems[it.Key] = true
				a.card.Count++
			}
			if a.card.FallbackCover == "" && cover != "" {
				a.card.FallbackCover = cover
			}
			if !a.seenMatch[rawName] {
				a.seenMatch[rawName] = true
				a.card.MatchNames = append(a.card.MatchNames, rawName)
			}
			if rawName != canon && !a.seenAlias[rawName] {
				a.seenAlias[rawName] = true
				a.card.Aliases = append(a.card.Aliases, rawName)
			}
		}
	}

	out := make([]AdultActorCard, 0, len(byCanon))
	for _, a := range byCanon {
		if len(a.card.MatchNames) == 0 {
			a.card.MatchNames = []string{a.card.Name}
		}
		out = append(out, a.card)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Followed != out[j].Followed {
			return out[i].Followed
		}
		if out[i].Count != out[j].Count {
			return out[i].Count > out[j].Count
		}
		return out[i].Name < out[j].Name
	})
	return out
}

func containsFold(list []string, target string) bool {
	for _, s := range list {
		if strings.EqualFold(s, target) {
			return true
		}
	}
	return false
}
