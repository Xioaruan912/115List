package ppeelist

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"math/rand"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// JavDBAccountView is the redacted account info exposed to the admin UI.
type JavDBAccountView struct {
	UserID      int64  `json:"user_id,omitempty"`
	Username    string `json:"username"`
	HasToken    bool   `json:"has_token"`
	AutoRelogin bool   `json:"auto_relogin"`
	Updated     int64  `json:"updated,omitempty"`
}

// AdultMovieReview is one community review returned by JavDB's anonymous review endpoint.
type AdultMovieReview struct {
	ID           int64  `json:"id"`
	Username     string `json:"username"`
	Score        int    `json:"score"`
	Content      string `json:"content"`
	Likes        int    `json:"likes"`
	WatchedCount int    `json:"watched_count,omitempty"`
	CreatedAt    string `json:"created_at,omitempty"`
}

// AdultPlaylistMeta summarizes a JavDB curated movie list.
type AdultPlaylistMeta struct {
	ID               string `json:"id"`
	Name             string `json:"name"`
	Description      string `json:"description,omitempty"`
	MoviesCount      int    `json:"movies_count"`
	CollectionsCount int    `json:"collections_count,omitempty"`
}

// AdultPlaylistDetail contains a curated list's metadata and paginated items.
type AdultPlaylistDetail struct {
	List    AdultPlaylistMeta   `json:"list"`
	Items   []AdultDiscoverItem `json:"items"`
	Page    int                 `json:"page"`
	HasMore bool                `json:"has_more"`
}

var (
	reJavDBListURL = regexp.MustCompile(`(?i)(?:javdb[^/]*/lists/|/lists/)([A-Za-z0-9]{3,16})`)
	reJavDBListID  = regexp.MustCompile(`^[A-Za-z0-9]{3,16}$`)

	javdbReviewsMu  sync.Mutex
	javdbReviewsMap = map[string]javdbReviewsCacheEntry{}
)

type javdbReviewsCacheEntry struct {
	reviews []AdultMovieReview
	lists   []AdultPlaylistMeta
	at      time.Time
}

// ParseJavDBListID extracts a JavDB list ID from a full URL or bare ID string.
func ParseJavDBListID(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if m := reJavDBListURL.FindStringSubmatch(s); len(m) > 1 {
		return m[1]
	}
	if reJavDBListID.MatchString(s) {
		return s
	}
	return ""
}

// HasJavDBAuth reports whether at least one authenticated JavDB App account is configured.
func (s *AdultStore) HasJavDBAuth() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, a := range s.cfg.JavDBAccounts {
		if strings.TrimSpace(a.Token) != "" {
			return true
		}
	}
	return false
}

// ListJavDBAccounts returns redacted account summaries (never exposes passwords or JWT tokens).
func (s *AdultStore) ListJavDBAccounts() []JavDBAccountView {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]JavDBAccountView, 0, len(s.cfg.JavDBAccounts))
	for _, a := range s.cfg.JavDBAccounts {
		out = append(out, JavDBAccountView{
			UserID:      a.UserID,
			Username:    a.Username,
			HasToken:    strings.TrimSpace(a.Token) != "",
			AutoRelogin: strings.TrimSpace(a.Password) != "",
			Updated:     a.Updated,
		})
	}
	return out
}

func (s *AdultStore) pickJavDBAccount() (JavDBAccount, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var valid []JavDBAccount
	for _, a := range s.cfg.JavDBAccounts {
		if strings.TrimSpace(a.Token) != "" {
			valid = append(valid, a)
		}
	}
	if len(valid) == 0 {
		return JavDBAccount{}, false
	}
	idx := int(atomic.AddUint64(&s.javdbAcctSeq, 1)-1) % len(valid)
	return valid[idx], true
}

func (s *AdultStore) updateJavDBAccountToken(username, token string) {
	s.mu.Lock()
	for i := range s.cfg.JavDBAccounts {
		if strings.EqualFold(s.cfg.JavDBAccounts[i].Username, username) {
			s.cfg.JavDBAccounts[i].Token = token
			s.cfg.JavDBAccounts[i].Updated = time.Now().Unix()
		}
	}
	cfg := s.cfg
	s.mu.Unlock()
	_ = s.SaveConfig(cfg)
}

func decodeJWTUserID(token string) int64 {
	parts := strings.Split(token, ".")
	if len(parts) < 2 {
		return 0
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return 0
	}
	var claims struct {
		UserID int64 `json:"user_id"`
		Sub    int64 `json:"sub"`
	}
	if err := json.Unmarshal(raw, &claims); err != nil {
		return 0
	}
	if claims.UserID > 0 {
		return claims.UserID
	}
	return claims.Sub
}

func (s *AdultStore) doJavdbSessionLogin(ctx context.Context, username, password string) (string, int64, error) {
	host := s.javdbAPIHost(ctx)
	q := s.javdbPublicParams()
	form := url.Values{"username": {username}, "password": {password}}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, host+"/api/v1/sessions?"+q.Encode(), strings.NewReader(form.Encode()))
	if err != nil {
		return "", 0, err
	}
	req.Header.Set("accept-language", "zh-TW")
	req.Header.Set("content-type", "application/x-www-form-urlencoded")
	req.Header.Set("jdsignature", javdbSignature(time.Now().Unix()))
	req.Header.Set("user-agent", javdbAppUserAgent)

	resp, err := s.httpClient().Do(req)
	if err != nil {
		return "", 0, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return "", 0, err
	}
	var env struct {
		Success javdbWireSuccess `json:"success"`
		Message string           `json:"message"`
		Data    struct {
			Token       string `json:"token"`
			AccessToken string `json:"access_token"`
			User        struct {
				ID int64 `json:"id"`
			} `json:"user"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &env); err != nil {
		return "", 0, fmt.Errorf("javdb login decode: %w", err)
	}
	if !bool(env.Success) {
		return "", 0, fmt.Errorf("javdb login failed: %s", env.Message)
	}
	tok := firstNonEmpty(env.Data.Token, env.Data.AccessToken)
	if tok == "" {
		return "", 0, fmt.Errorf("javdb login returned empty token")
	}
	uid := env.Data.User.ID
	if uid == 0 {
		uid = decodeJWTUserID(tok)
	}
	return tok, uid, nil
}

// LoginJavDBAccount authenticates with JavDB App API and adds/updates the account in the pool.
func (s *AdultStore) LoginJavDBAccount(ctx context.Context, username, password string, rememberPwd bool) (JavDBAccountView, error) {
	username = strings.TrimSpace(username)
	if username == "" || password == "" {
		return JavDBAccountView{}, fmt.Errorf("username and password are required")
	}
	tok, uid, err := s.doJavdbSessionLogin(ctx, username, password)
	if err != nil {
		return JavDBAccountView{}, err
	}
	storedPwd := ""
	if rememberPwd {
		storedPwd = password
	}
	acct := JavDBAccount{
		UserID:   uid,
		Username: username,
		Password: storedPwd,
		Token:    tok,
		Updated:  time.Now().Unix(),
	}
	s.mu.Lock()
	replaced := false
	for i := range s.cfg.JavDBAccounts {
		if strings.EqualFold(s.cfg.JavDBAccounts[i].Username, username) {
			s.cfg.JavDBAccounts[i] = acct
			replaced = true
			break
		}
	}
	if !replaced {
		s.cfg.JavDBAccounts = append(s.cfg.JavDBAccounts, acct)
	}
	cfg := s.cfg
	s.mu.Unlock()
	if err := s.SaveConfig(cfg); err != nil {
		return JavDBAccountView{}, err
	}
	return JavDBAccountView{
		UserID:      uid,
		Username:    username,
		HasToken:    true,
		AutoRelogin: rememberPwd,
		Updated:     acct.Updated,
	}, nil
}

// RemoveJavDBAccount removes an account from the pool by username.
func (s *AdultStore) RemoveJavDBAccount(username string) []JavDBAccountView {
	username = strings.TrimSpace(username)
	s.mu.Lock()
	next := make([]JavDBAccount, 0, len(s.cfg.JavDBAccounts))
	for _, a := range s.cfg.JavDBAccounts {
		if !strings.EqualFold(a.Username, username) {
			next = append(next, a)
		}
	}
	s.cfg.JavDBAccounts = next
	cfg := s.cfg
	s.mu.Unlock()
	_ = s.SaveConfig(cfg)
	return s.ListJavDBAccounts()
}

func isJavdbAuthAction(action string) bool {
	switch action {
	case "JWTVerificationError", "Unauthorized", "LoginRequired", "TokenInvalid", "TokenExpired":
		return true
	}
	return false
}

func (s *AdultStore) javdbAppGet(ctx context.Context, path string, extra map[string]string, useAuth bool) ([]byte, error) {
	if err := javdbLimiter.Wait(ctx); err != nil {
		return nil, err
	}
	host := s.javdbAPIHost(ctx)
	q := s.javdbPublicParams()
	for k, v := range extra {
		q.Set(k, v)
	}

	var acct JavDBAccount
	var hasAcct bool
	if useAuth {
		acct, hasAcct = s.pickJavDBAccount()
		if !hasAcct {
			return nil, fmt.Errorf("no javdb account configured")
		}
	}

	doOnce := func(bearer string) ([]byte, string, string, error) {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, host+path+"?"+q.Encode(), nil)
		if err != nil {
			return nil, "", "", err
		}
		req.Header.Set("accept-language", "zh-TW")
		req.Header.Set("jdsignature", javdbSignature(time.Now().Unix()))
		req.Header.Set("user-agent", javdbAppUserAgent)
		if bearer != "" {
			req.Header.Set("authorization", "Bearer "+bearer)
		}
		resp, err := s.httpClient().Do(req)
		if err != nil {
			return nil, "", "", err
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			return nil, "", "", fmt.Errorf("javdb app HTTP %d", resp.StatusCode)
		}
		body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
		if err != nil {
			return nil, "", "", err
		}
		var env struct {
			Success javdbWireSuccess `json:"success"`
			Action  string           `json:"action"`
			Message string           `json:"message"`
		}
		if err := json.Unmarshal(body, &env); err == nil && !bool(env.Success) {
			return body, env.Action, env.Message, fmt.Errorf("javdb api error (%s): %s", env.Action, env.Message)
		}
		return body, "", "", nil
	}

	body, action, _, err := doOnce(acct.Token)
	if err != nil && useAuth && hasAcct && isJavdbAuthAction(action) && strings.TrimSpace(acct.Password) != "" {
		if newTok, _, loginErr := s.doJavdbSessionLogin(ctx, acct.Username, acct.Password); loginErr == nil && newTok != "" {
			s.updateJavDBAccountToken(acct.Username, newTok)
			body, _, _, err = doOnce(newTok)
		}
	}
	return body, err
}

// javdbAppLookupByCode fetches movie metadata, trailer URL, stills, and pure-JSON magnets
// via JavDB's authenticated App API (bypassing Cloudflare HTML checks).
func (s *AdultStore) javdbAppLookupByCode(ctx context.Context, code string) (*javdbDetail, error) {
	if !s.HasJavDBAuth() {
		return nil, fmt.Errorf("no javdb account configured")
	}
	searchBody, err := s.javdbAppGet(ctx, "/api/v2/search", map[string]string{
		"q":     code,
		"type":  "movie",
		"page":  "1",
		"limit": "10",
	}, true)
	if err != nil {
		return nil, err
	}
	var sEnv struct {
		Data struct {
			Movies []struct {
				ID     string `json:"id"`
				Number string `json:"number"`
			} `json:"movies"`
		} `json:"data"`
	}
	if err := json.Unmarshal(searchBody, &sEnv); err != nil {
		return nil, err
	}
	canon := canonicalAdultCodeKey(code)
	movieID := ""
	for _, m := range sEnv.Data.Movies {
		if canonicalAdultCodeKey(m.Number) == canon {
			movieID = m.ID
			break
		}
	}
	if movieID == "" {
		return nil, fmt.Errorf("not found in javdb app search")
	}

	var (
		wg      sync.WaitGroup
		detBody []byte
		magBody []byte
		detErr  error
	)
	wg.Add(2)
	go func() {
		defer wg.Done()
		detBody, detErr = s.javdbAppGet(ctx, "/api/v4/movies/"+url.PathEscape(movieID), nil, true)
	}()
	go func() {
		defer wg.Done()
		magBody, _ = s.javdbAppGet(ctx, "/api/v1/movies/"+url.PathEscape(movieID)+"/magnets", nil, true)
	}()
	wg.Wait()

	if detErr != nil {
		return nil, detErr
	}
	var dEnv struct {
		Data struct {
			Movie struct {
				ID               string          `json:"id"`
				Number           string          `json:"number"`
				Title            string          `json:"title"`
				ReleaseDate      string          `json:"release_date"`
				Duration         int             `json:"duration"`
				Score            javdbWireRating `json:"score"`
				CoverURL         string          `json:"cover_url"`
				ThumbURL         string          `json:"thumb_url"`
				MakerName        string          `json:"maker_name"`
				SeriesName       string          `json:"series_name"`
				PreviewVideoURL  string          `json:"preview_video_url"`
				PreviewVideoHLS  string          `json:"preview_video_hls_url"`
				Actors           []struct {
					Name   string `json:"name"`
					Gender *int   `json:"gender"`
				} `json:"actors"`
				Tags []struct {
					Name string `json:"name"`
				} `json:"tags"`
				PreviewImages []struct {
					LargeURL string `json:"large_url"`
					ThumbURL string `json:"thumb_url"`
				} `json:"preview_images"`
			} `json:"movie"`
		} `json:"data"`
	}
	if err := json.Unmarshal(detBody, &dEnv); err != nil {
		return nil, err
	}
	mv := dEnv.Data.Movie
	if mv.ID == "" && mv.Title == "" {
		return nil, fmt.Errorf("empty javdb v4 detail")
	}
	var actors []string
	for _, a := range mv.Actors {
		if a.Gender != nil && *a.Gender == 1 {
			continue
		}
		if n := strings.TrimSpace(a.Name); n != "" {
			actors = append(actors, n)
		}
	}
	var genres []string
	for _, t := range mv.Tags {
		if g := strings.TrimSpace(t.Name); g != "" {
			genres = append(genres, g)
		}
	}
	var samples []string
	for _, p := range mv.PreviewImages {
		u := firstNonEmpty(p.LargeURL, p.ThumbURL)
		if u != "" {
			samples = append(samples, u)
		}
	}
	cover := firstNonEmpty(mv.CoverURL, mv.ThumbURL)
	trailer := firstNonEmpty(mv.PreviewVideoURL, mv.PreviewVideoHLS)

	var magnets []ResourceHit
	if len(magBody) > 0 {
		var mEnv struct {
			Data struct {
				Magnets []struct {
					Hash    string `json:"hash"`
					Name    string `json:"name"`
					Size    int64  `json:"size"` // MB in JavDB App API
					CNSub   bool   `json:"cnsub"`
					HD      bool   `json:"hd"`
					Urge    bool   `json:"uncensored"`
					URI     string `json:"uri"`
				} `json:"magnets"`
			} `json:"data"`
		}
		if err := json.Unmarshal(magBody, &mEnv); err == nil {
			for _, mg := range mEnv.Data.Magnets {
				uri := strings.TrimSpace(mg.URI)
				if uri == "" && strings.TrimSpace(mg.Hash) != "" {
					uri = "magnet:?xt=urn:btih:" + strings.TrimSpace(mg.Hash)
				}
				if uri == "" {
					continue
				}
				sizeBytes := mg.Size << 20
				sizeStr := ""
				if mg.Size >= 1024 {
					sizeStr = fmt.Sprintf("%.2f GB", float64(mg.Size)/1024.0)
				} else if mg.Size > 0 {
					sizeStr = fmt.Sprintf("%d MB", mg.Size)
				}
				var tags []string
				if mg.CNSub {
					tags = append(tags, "中字")
				}
				upName := strings.ToUpper(mg.Name)
				if strings.Contains(upName, "4K") || strings.Contains(upName, "2160P") {
					tags = append(tags, "4K")
				}
				if mg.Urge {
					tags = append(tags, "无码")
				}
				if strings.Contains(upName, "-UC") || strings.Contains(mg.Name, "破解") {
					tags = append(tags, "破解")
				}
				idKey := mg.Hash
				if idKey == "" {
					idKey = mg.Name
				}
				magnets = append(magnets, ResourceHit{
					ID:      "jdb_" + idKey[:min(12, len(idKey))],
					Kind:    "magnet",
					Title:   firstNonEmpty(mg.Name, mv.Number, code),
					URL:     uri,
					Size:    sizeBytes,
					SizeStr: sizeStr,
					Source:  "JavDB",
					Tags:    tags,
				})
			}
		}
	}

	return &javdbDetail{
		ID:         mv.ID,
		Code:       firstNonEmpty(strings.ToUpper(mv.Number), strings.ToUpper(code)),
		Title:      strings.TrimSpace(mv.Title),
		Date:       strings.TrimSpace(mv.ReleaseDate),
		Runtime:    mv.Duration,
		Rating:     float64(mv.Score),
		Studio:     strings.TrimSpace(mv.MakerName),
		Series:     strings.TrimSpace(mv.SeriesName),
		Actors:     actors,
		Genres:     genres,
		CoverURL:   cover,
		Samples:    dedupStringsCap(samples, 10),
		TrailerURL: trailer,
		Magnets:    magnets,
	}, nil
}

// discoverJavDBRankings fetches weekly rankings or TOP250 via authenticated App API,
// falling back to anonymous javdbBrowse when no JavDB account is configured.
func (s *AdultStore) discoverJavDBRankings(ctx context.Context, category string) ([]AdultDiscoverItem, error) {
	if s.HasJavDBAuth() {
		var body []byte
		var err error
		if category == "top250" {
			page := 1 + rand.Intn(3)
			body, err = s.javdbAppGet(ctx, "/api/v1/movies/top", map[string]string{
				"type":           "all",
				"type_value":     "all",
				"start_rank":     "1",
				"page":           strconv.Itoa(page),
				"limit":          "24",
				"ignore_watched": "false",
			}, true)
		} else {
			body, err = s.javdbAppGet(ctx, "/api/v1/rankings", map[string]string{
				"type":   "0",
				"period": "weekly",
			}, true)
		}
		if err == nil {
			if items, perr := parseJavdbBrowseJSON(body); perr == nil && len(items) > 0 {
				return items, nil
			}
		}
	}
	if category == "top250" {
		return s.javdbBrowse(ctx, ":t:::::", "score", 1+rand.Intn(3), 24)
	}
	return s.javdbBrowse(ctx, ":t:::::", "watched_count", 1, 24)
}

// FetchMovieReviewsAndLists fetches community reviews and related curated playlists
// anonymously via JavDB App API (no login required).
func (s *AdultStore) FetchMovieReviewsAndLists(ctx context.Context, javdbID, code string) ([]AdultMovieReview, []AdultPlaylistMeta, error) {
	javdbID = strings.TrimSpace(javdbID)
	code = strings.ToUpper(strings.TrimSpace(code))
	if javdbID == "" && code != "" {
		if d, err := s.javdbLookupByCode(ctx, code); err == nil && d != nil {
			javdbID = d.ID
		}
	}
	if javdbID == "" {
		return nil, nil, nil
	}

	javdbReviewsMu.Lock()
	if hit, ok := javdbReviewsMap[javdbID]; ok && time.Since(hit.at) < 30*time.Minute {
		javdbReviewsMu.Unlock()
		return append([]AdultMovieReview(nil), hit.reviews...), append([]AdultPlaylistMeta(nil), hit.lists...), nil
	}
	javdbReviewsMu.Unlock()

	var (
		wg      sync.WaitGroup
		revBody []byte
		lstBody []byte
	)
	wg.Add(2)
	go func() {
		defer wg.Done()
		revBody, _ = s.javdbAppGet(ctx, "/api/v1/movies/"+url.PathEscape(javdbID)+"/reviews", map[string]string{
			"page":    "1",
			"limit":   "12",
			"sort_by": "hotly",
		}, false)
	}()
	go func() {
		defer wg.Done()
		lstBody, _ = s.javdbAppGet(ctx, "/api/v1/lists/related", map[string]string{
			"movie_id": javdbID,
			"page":     "1",
			"limit":    "8",
		}, false)
	}()
	wg.Wait()

	var reviews []AdultMovieReview
	if len(revBody) > 0 {
		var rEnv struct {
			Data struct {
				Reviews []struct {
					ID           int64  `json:"id"`
					Username     string `json:"username"`
					Score        int    `json:"score"`
					Content      string `json:"content"`
					LikesCount   int    `json:"likes_count"`
					WatchedCount int    `json:"watched_count"`
					CreatedAt    string `json:"created_at"`
				} `json:"reviews"`
			} `json:"data"`
		}
		if err := json.Unmarshal(revBody, &rEnv); err == nil {
			for _, r := range rEnv.Data.Reviews {
				txt := strings.TrimSpace(r.Content)
				if txt == "" {
					continue
				}
				date := r.CreatedAt
				if len(date) >= 10 {
					date = date[:10]
				}
				reviews = append(reviews, AdultMovieReview{
					ID:           r.ID,
					Username:     firstNonEmpty(r.Username, "匿名影迷"),
					Score:        r.Score,
					Content:      txt,
					Likes:        r.LikesCount,
					WatchedCount: r.WatchedCount,
					CreatedAt:    date,
				})
			}
		}
	}

	var lists []AdultPlaylistMeta
	if len(lstBody) > 0 {
		var lEnv struct {
			Data struct {
				Lists []AdultPlaylistMeta `json:"lists"`
			} `json:"data"`
		}
		if err := json.Unmarshal(lstBody, &lEnv); err == nil {
			for _, l := range lEnv.Data.Lists {
				if l.ID != "" && l.Name != "" {
					lists = append(lists, l)
				}
			}
		}
	}

	javdbReviewsMu.Lock()
	if len(javdbReviewsMap) > 128 {
		javdbReviewsMap = map[string]javdbReviewsCacheEntry{}
	}
	javdbReviewsMap[javdbID] = javdbReviewsCacheEntry{reviews: reviews, lists: lists, at: time.Now()}
	javdbReviewsMu.Unlock()

	return reviews, lists, nil
}

// FetchJavDBPlaylist fetches metadata and paginated movies for a JavDB curated list anonymously.
func (s *AdultStore) FetchJavDBPlaylist(ctx context.Context, rawInput string, page int) (*AdultPlaylistDetail, error) {
	listID := ParseJavDBListID(rawInput)
	if listID == "" {
		return nil, fmt.Errorf("无效的 JavDB 片单 ID 或链接")
	}
	if page < 1 {
		page = 1
	}
	var (
		wg       sync.WaitGroup
		infoBody []byte
		infoErr  error
		movies   []AdultDiscoverItem
		movErr   error
	)
	wg.Add(2)
	go func() {
		defer wg.Done()
		infoBody, infoErr = s.javdbAppGet(ctx, "/api/v1/lists/"+url.PathEscape(listID), nil, false)
	}()
	go func() {
		defer wg.Done()
		movies, movErr = s.javdbBrowse(ctx, "::::l:"+listID, "hit", page, 24)
	}()
	wg.Wait()

	if movErr != nil && infoErr != nil {
		return nil, movErr
	}
	meta := AdultPlaylistMeta{ID: listID, Name: "片单 " + listID}
	if len(infoBody) > 0 {
		var env struct {
			Data struct {
				List AdultPlaylistMeta `json:"list"`
			} `json:"data"`
		}
		if err := json.Unmarshal(infoBody, &env); err == nil && env.Data.List.ID != "" {
			meta = env.Data.List
		}
	}
	owned := map[string]bool{}
	for _, it := range s.Library() {
		if it.Code != "" {
			owned[strings.ToUpper(it.Code)] = true
		}
	}
	for i := range movies {
		movies[i].InLibrary = owned[strings.ToUpper(movies[i].Code)]
	}
	return &AdultPlaylistDetail{
		List:    meta,
		Items:   movies,
		Page:    page,
		HasMore: len(movies) >= 24,
	}, nil
}
