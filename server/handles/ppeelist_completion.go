package handles

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path"
	"sort"
	"sync"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/organize"
	log "github.com/sirupsen/logrus"
)

// The ledger contains internal paths. Only the admin projection may leave the server.
type fillStore struct {
	mu   sync.Mutex
	file string
}

var completionLedger fillStore
var completionWake = make(chan struct{}, 1)
var acquisitionMu sync.Mutex
var errFillPaused = errors.New("completion paused")

func (s *fillStore) update(fn func(*organize.Completion) error) (organize.Completion, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.file == "" {
		s.file = ppeelist.DataDir(flags.DataDir, "completion.json")
	}
	c := organize.NewCompletion()
	raw, err := os.ReadFile(s.file)
	if err == nil {
		if json.Unmarshal(raw, &c) != nil || c.Jobs == nil || c.Paused == nil || c.Limit < 1 || c.Limit > 100 || c.Used < 0 {
			return c, errors.New("invalid completion ledger")
		}
	} else if !os.IsNotExist(err) {
		return c, err
	}
	c.Today(time.Now())
	if fn == nil {
		return c, nil
	}
	if err = fn(&c); err != nil {
		return c, err
	}
	buf, err := json.Marshal(c)
	if err != nil {
		return c, err
	}
	tmp, err := os.CreateTemp(path.Dir(s.file), ".completion-*")
	if err != nil {
		return c, err
	}
	defer os.Remove(tmp.Name())
	_, err = tmp.Write(buf)
	if err == nil {
		err = tmp.Sync()
	}
	closeErr := tmp.Close()
	if err != nil {
		return c, err
	}
	if closeErr != nil {
		return c, closeErr
	}
	return c, os.Rename(tmp.Name(), s.file)
}
func saveFill(j organize.FillJob) error {
	_, err := completionLedger.update(func(c *organize.Completion) error { c.Jobs[j.Key()] = j; return nil })
	return err
}
func retryFill(j organize.FillJob, reason string) error {
	j.Reason = reason
	_, err := completionLedger.update(func(c *organize.Completion) error { c.Retry(j, time.Now()); return nil })
	return err
}
func fillActive(id int) bool {
	c, err := completionLedger.update(nil)
	return err == nil && c.Enabled && !c.Paused[id] && posters().Enabled() && posters().Config().Enabled && !resourceSites().Config().ManualOrganize && resourceSites().Config().Enabled
}

type fillCatalog struct {
	folders map[string]ppeelist.Poster
	shows   map[int]ppeelist.Poster
	blocked map[int]bool
}

func fillSafe(dir string) bool {
	return dir != "" && dir != "/" && path.Clean(dir) == dir && posters().InLibrary(dir) && !isLibraryRoot(dir) && !isPrivateOrLockedRealPath(dir) && !ppeelist.HasAuxPath(dir)
}
func fillLibrary() fillCatalog {
	cat := fillCatalog{map[string]ppeelist.Poster{}, map[int]ppeelist.Poster{}, map[int]bool{}}
	for _, p := range posters().Library() {
		if p.Kind != "tv" || p.ID <= 0 || p.None || p.Dir == "" || !organize.SafeTarget(p.Name) {
			continue
		}
		dir := path.Join(p.Dir, p.Name)
		if ppeelist.IsMediaFile(p.Name) || !fillSafe(dir) {
			cat.blocked[p.ID] = true
			continue
		}
		cat.folders[dir] = p
		if p.Season == 0 && ppeelist.SeasonOf(p.Name) == 0 {
			if _, ok := cat.shows[p.ID]; ok {
				cat.blocked[p.ID] = true
			}
			cat.shows[p.ID] = p
		}
	}
	// A standalone season is safe only when its own folder unambiguously supplies the season.
	standalone := map[int]bool{}
	for dir, p := range cat.folders {
		if root, ok := cat.shows[p.ID]; !ok {
			cat.shows[p.ID] = p
			standalone[p.ID] = true
			if p.Season <= 0 || p.Season != ppeelist.SeasonOf(p.Name) {
				cat.blocked[p.ID] = true
			}
		} else if d := path.Join(root.Dir, root.Name); dir != d && (standalone[p.ID] || path.Dir(dir) != d) {
			cat.blocked[p.ID] = true
		}
	}
	// A name shared by two TMDB identities is not enough evidence for automatic import.
	byName := map[string]int{}
	for id, p := range cat.shows {
		for _, n := range append([]string{p.Title, p.Original}, p.Aliases...) {
			k := ppeelist.Fold(n)
			if k == "" {
				continue
			}
			if prev := byName[k]; prev != 0 && prev != id {
				cat.blocked[id] = true
				cat.blocked[prev] = true
			}
			byName[k] = id
		}
	}
	return cat
}
func (cat fillCatalog) missing() []organize.EpisodeKey {
	a := indexedAudit(cat.folders, func(d string) bool {
		_, ok := cat.folders[d]
		_, parent := cat.folders[path.Dir(d)]
		return ok || parent
	}, func(d string) (string, bool) { return d, true })
	gaps, _, _ := a.results(posters().CachedAirDates, time.Now())
	var out []organize.EpisodeKey
	for _, g := range gaps {
		if !g.Aired || g.Season <= 0 || cat.blocked[g.ID] || a.unparsed[g.ID] {
			continue
		}
		for _, n := range g.Missing {
			out = append(out, organize.EpisodeKey{ID: g.ID, Season: g.Season, Episode: n})
		}
	}
	return out
}

func completionWorker() {
	timer := time.NewTimer(90 * time.Second)
	for {
		select {
		case <-completionWake:
		case <-timer.C:
		}
		func() {
			defer func() {
				if recover() != nil {
					log.Error("[ppeelist] 补集轮次异常，保留任务")
				}
			}()
			if err := completionRound(); err != nil && !errors.Is(err, errFillPaused) {
				log.Warn("[ppeelist] 补集状态暂不可用，已停止本轮")
			}
		}()
		timer.Reset(5 * time.Minute)
	}
}
func completionRound() error {
	if !posters().Enabled() || !posters().Config().Enabled {
		return nil
	}
	admin, err := op.GetAdmin()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.WithValue(context.Background(), conf.UserKey, admin), 3*time.Minute)
	defer cancel()
	cat := fillLibrary()
	gaps := cat.missing()
	c, err := completionLedger.update(func(c *organize.Completion) error { c.Sync(gaps, time.Now()); return nil })
	if err != nil {
		return err
	}
	if !c.Enabled || !resourceSites().Config().Enabled || resourceSites().Config().ManualOrganize {
		return nil
	}
	var active []organize.FillJob
	var reviews []organize.FillJob
	nowUnix := time.Now().Unix()
	for _, j := range c.Jobs {
		if c.Paused[j.ID] || cat.blocked[j.ID] || j.Next > nowUnix {
			continue
		}
		if j.State == organize.Downloading || j.State == organize.Organizing || j.State == organize.Moving {
			active = append(active, j)
		} else if j.State == organize.Review {
			reviews = append(reviews, j)
		}
	}
	sort.Slice(active, func(i, j int) bool { return active[i].Next < active[j].Next })
	for _, j := range active[:min(len(active), 6)] {
		if p, ok := cat.shows[j.ID]; ok && ctx.Err() == nil {
			if err := processFill(ctx, p, j, false); err != nil {
				return err
			}
		}
	}
	sort.Slice(reviews, func(i, j int) bool { return reviews[i].Next < reviews[j].Next })
	for _, j := range reviews[:min(len(reviews), 2)] {
		if p, ok := cat.shows[j.ID]; ok && ctx.Err() == nil {
			if err := reconcileReviewFill(ctx, p, j); err != nil {
				return err
			}
		}
	}
	if !hasDirectSearchEngine(resourceSites().Config()) {
		return nil
	}
	due := c.Due(time.Now())
	for _, j := range due[:min(len(due), 3, max(0, c.Limit-c.Used))] {
		if p, ok := cat.shows[j.ID]; ok && ctx.Err() == nil {
			if err := processFill(ctx, p, j, true); err != nil {
				return err
			}
		}
	}
	return nil
}
