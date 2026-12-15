package ppeelist

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

type AdultWishRule string

const (
	WishRuleCNSub      AdultWishRule = "cnsub"
	WishRuleUncensored AdultWishRule = "uncensored"
	WishRuleHD         AdultWishRule = "hd"
)

type AdultWishItem struct {
	Code         string        `json:"code"`
	Title        string        `json:"title,omitempty"`
	CoverURL     string        `json:"cover_url,omitempty"`
	Actors       []string      `json:"actors,omitempty"`
	Rule         AdultWishRule `json:"rule"` // "cnsub" | "uncensored" | "hd"
	AutoOffline  bool          `json:"auto_offline"`
	Status       string        `json:"status"` // "waiting" | "queued" | "completed"
	MatchedTitle string        `json:"matched_title,omitempty"`
	MatchedURL   string        `json:"matched_url,omitempty"`
	CheckedAt    int64         `json:"checked_at,omitempty"`
	CompletedAt  int64         `json:"completed_at,omitempty"`
	LastError    string        `json:"last_error,omitempty"`
	CreatedAt    int64         `json:"created_at"`
}

var (
	wishlistMu          sync.Mutex
	wishlistHookMu      sync.Mutex
	adultOfflineSubmit  func(ctx context.Context, magnetURL string) error
	wishlistWorkerOnce  sync.Once
)

// SetAdultOfflineSubmit registers the server-layer 115 offline download submitter.
func SetAdultOfflineSubmit(fn func(ctx context.Context, magnetURL string) error) {
	wishlistHookMu.Lock()
	adultOfflineSubmit = fn
	wishlistHookMu.Unlock()
}

func (s *AdultStore) wishlistPath() string {
	return filepath.Join(s.dir, "adult_wishlist.json")
}

func (s *AdultStore) loadWishlistLocked() []AdultWishItem {
	raw, err := os.ReadFile(s.wishlistPath())
	if err != nil {
		return []AdultWishItem{}
	}
	var list []AdultWishItem
	if err := json.Unmarshal(raw, &list); err != nil {
		return []AdultWishItem{}
	}
	return list
}

func (s *AdultStore) saveWishlistLocked(list []AdultWishItem) {
	_ = os.MkdirAll(s.dir, 0o700)
	if raw, err := json.MarshalIndent(list, "", "  "); err == nil {
		_ = os.WriteFile(s.wishlistPath(), raw, 0o600)
	}
}

// StartWishlistWorker launches the low-frequency 6-hour background wishlist monitor.
func (s *AdultStore) StartWishlistWorker() {
	wishlistWorkerOnce.Do(func() {
		go func() {
			ticker := time.NewTicker(6 * time.Hour)
			defer ticker.Stop()
			for range ticker.C {
				if !s.Config().Enabled || DriveBusy() {
					continue
				}
				ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
				_ = s.CheckWishlist(ctx, false)
				cancel()
			}
		}()
	})
}

func itemSatisfiesWishRule(it AdultItem, rule AdultWishRule) bool {
	hasTag := func(target string) bool {
		for _, t := range it.FileTags {
			if t == target {
				return true
			}
		}
		return false
	}
	switch rule {
	case WishRuleCNSub:
		return hasTag("中字")
	case WishRuleUncensored:
		return hasTag("破解") || hasTag("无码")
	default:
		return true
	}
}

// ScoreAdultMagnet scores a magnet hit for a target release code and optional wish rule.
// Returns (score, matchesRule). Negative score means rejected (ad/mismatch/too small).
func ScoreAdultMagnet(hit ResourceHit, targetCode string, rule AdultWishRule) (int, bool) {
	if hit.Kind != "magnet" || !strings.HasPrefix(strings.ToLower(hit.URL), "magnet:") {
		return -1, false
	}
	if reAdultAdVideo.MatchString(hit.Title) {
		return -1, false
	}
	// Reject tiny samples/fakes (< 300 MiB) when size is known.
	if hit.Size > 0 && hit.Size < 300<<20 {
		return -1, false
	}
	if targetCode != "" {
		if parsed, _ := ParseAdultCode(hit.Title); parsed != "" && canonicalAdultCodeKey(parsed) != canonicalAdultCodeKey(targetCode) {
			return -1, false
		}
	}

	tags := hit.Tags
	if len(tags) == 0 {
		_, tags = ParseAdultCode(hit.Title)
	}
	hasTag := func(t string) bool {
		for _, x := range tags {
			if x == t {
				return true
			}
		}
		return false
	}

	switch rule {
	case WishRuleCNSub:
		if !hasTag("中字") {
			return 0, false
		}
	case WishRuleUncensored:
		if !hasTag("破解") && !hasTag("无码") {
			return 0, false
		}
	case WishRuleHD:
		if hit.Size > 0 && hit.Size < 800<<20 {
			return 0, false
		}
	}

	score := 100
	if hasTag("中字") {
		score += 400
	}
	if hasTag("4K") {
		score += 220
	}
	if hasTag("破解") || hasTag("无码") {
		score += 180
	}
	maxGolden := int64(14) << 30
	if hasTag("4K") {
		maxGolden = int64(28) << 30
	}
	if hit.Size >= int64(1500)<<20 && hit.Size <= maxGolden {
		score += 150
	} else if hit.Size >= 800<<20 {
		score += 60
	}
	if hit.Seeders > 0 {
		bonus := hit.Seeders * 5
		if bonus > 120 {
			bonus = 120
		}
		score += bonus
	}
	if hit.Source == "JavDB" || hit.Source == "Sukebei" {
		score += 60
	}
	return score, true
}

func (s *AdultStore) reconcileWishlistLocked(list []AdultWishItem) bool {
	lib := s.Library()
	byCanon := map[string][]AdultItem{}
	for _, it := range lib {
		if it.Code != "" {
			ck := canonicalAdultCodeKey(it.Code)
			byCanon[ck] = append(byCanon[ck], it)
		}
	}
	changed := false
	now := time.Now().UnixMilli()
	for i := range list {
		if list[i].Status == "completed" {
			continue
		}
		for _, it := range byCanon[canonicalAdultCodeKey(list[i].Code)] {
			if itemSatisfiesWishRule(it, list[i].Rule) {
				list[i].Status = "completed"
				list[i].CompletedAt = now
				list[i].LastError = ""
				changed = true
				break
			}
		}
	}
	return changed
}

func (s *AdultStore) ListWishlist() []AdultWishItem {
	wishlistMu.Lock()
	defer wishlistMu.Unlock()
	list := s.loadWishlistLocked()
	if s.reconcileWishlistLocked(list) {
		s.saveWishlistLocked(list)
	}
	sort.SliceStable(list, func(i, j int) bool {
		return list[i].CreatedAt > list[j].CreatedAt
	})
	return list
}

func (s *AdultStore) AddWish(ctx context.Context, code string, rule AdultWishRule, autoOffline bool, title, coverURL string, actors []string) []AdultWishItem {
	parsed, _ := ParseAdultCode(code)
	if parsed != "" {
		code = parsed
	} else {
		code = strings.ToUpper(strings.TrimSpace(code))
	}
	if code == "" {
		return s.ListWishlist()
	}
	if rule != WishRuleCNSub && rule != WishRuleUncensored && rule != WishRuleHD {
		rule = WishRuleCNSub
	}

	// Best-effort metadata enrichment when added from bare code.
	if title == "" || coverURL == "" {
		eCtx, cancel := context.WithTimeout(ctx, 6*time.Second)
		if metas, err := s.ScrapeCode(eCtx, code); err == nil && len(metas) > 0 {
			if title == "" {
				title = metas[0].Title
			}
			if coverURL == "" {
				coverURL = metas[0].CoverURL
			}
			if len(actors) == 0 {
				actors = metas[0].Actors
			}
		}
		cancel()
	}

	wishlistMu.Lock()
	list := s.loadWishlistLocked()
	updated := false
	now := time.Now().UnixMilli()
	for i := range list {
		if canonicalAdultCodeKey(list[i].Code) == canonicalAdultCodeKey(code) {
			list[i].Rule = rule
			list[i].AutoOffline = autoOffline
			if title != "" {
				list[i].Title = title
			}
			if coverURL != "" {
				list[i].CoverURL = coverURL
			}
			if len(actors) > 0 {
				list[i].Actors = actors
			}
			if list[i].Status == "completed" {
				list[i].Status = "waiting"
			}
			updated = true
			break
		}
	}
	if !updated {
		list = append(list, AdultWishItem{
			Code:        code,
			Title:       title,
			CoverURL:    coverURL,
			Actors:      actors,
			Rule:        rule,
			AutoOffline: autoOffline,
			Status:      "waiting",
			CreatedAt:   now,
		})
	}
	s.reconcileWishlistLocked(list)
	s.saveWishlistLocked(list)
	wishlistMu.Unlock()
	return s.ListWishlist()
}

func (s *AdultStore) RemoveWish(code string) []AdultWishItem {
	canon := canonicalAdultCodeKey(code)
	wishlistMu.Lock()
	list := s.loadWishlistLocked()
	kept := make([]AdultWishItem, 0, len(list))
	for _, w := range list {
		if canonicalAdultCodeKey(w.Code) != canon && !strings.EqualFold(w.Code, code) {
			kept = append(kept, w)
		}
	}
	s.saveWishlistLocked(kept)
	wishlistMu.Unlock()
	return s.ListWishlist()
}

func (s *AdultStore) CheckWishlist(ctx context.Context, force bool) []AdultWishItem {
	wishlistMu.Lock()
	list := s.loadWishlistLocked()
	s.reconcileWishlistLocked(list)
	s.saveWishlistLocked(list)
	wishlistMu.Unlock()

	wishlistHookMu.Lock()
	submitFn := adultOfflineSubmit
	wishlistHookMu.Unlock()

	now := time.Now().UnixMilli()
	changed := false
	for i := range list {
		if ctx.Err() != nil {
			break
		}
		if list[i].Status != "waiting" {
			continue
		}
		if !force && list[i].CheckedAt > 0 && now-list[i].CheckedAt < int64(5*time.Hour/time.Millisecond) {
			continue
		}
		if i > 0 {
			select {
			case <-ctx.Done():
				break
			case <-time.After(2 * time.Second):
			}
		}
		res, err := s.SearchAdultResources(ctx, list[i].Code)
		list[i].CheckedAt = now
		changed = true
		if err != nil {
			list[i].LastError = err.Error()
			continue
		}
		var best *ResourceHit
		bestScore := 0
		for j := range res.Items {
			hit := res.Items[j]
			sc, ok := ScoreAdultMagnet(hit, list[i].Code, list[i].Rule)
			if ok && sc > bestScore {
				bestScore = sc
				cp := hit
				best = &cp
			}
		}
		if best == nil {
			list[i].LastError = ""
			continue
		}
		list[i].MatchedTitle = best.Title
		list[i].MatchedURL = best.URL
		if list[i].AutoOffline && submitFn != nil {
			if err := submitFn(ctx, best.URL); err != nil {
				list[i].LastError = err.Error()
			} else {
				list[i].Status = "queued"
				list[i].LastError = ""
			}
		} else {
			list[i].Status = "queued"
			list[i].LastError = ""
		}
	}

	if changed {
		wishlistMu.Lock()
		// Re-merge statuses cleanly with any concurrent edits
		cur := s.loadWishlistLocked()
		byCode := map[string]AdultWishItem{}
		for _, w := range list {
			byCode[canonicalAdultCodeKey(w.Code)] = w
		}
		for i := range cur {
			if up, ok := byCode[canonicalAdultCodeKey(cur[i].Code)]; ok && cur[i].Status != "completed" {
				cur[i].Status = up.Status
				cur[i].MatchedTitle = up.MatchedTitle
				cur[i].MatchedURL = up.MatchedURL
				cur[i].CheckedAt = up.CheckedAt
				cur[i].LastError = up.LastError
			}
		}
		s.reconcileWishlistLocked(cur)
		s.saveWishlistLocked(cur)
		wishlistMu.Unlock()
	}
	return s.ListWishlist()
}
