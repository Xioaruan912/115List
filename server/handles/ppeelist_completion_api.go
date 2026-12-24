package handles

import (
	"errors"
	"net/http"
	"path"
	"sort"
	"time"

	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/organize"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
)

type fillRule struct {
	ID      int          `json:"id"`
	Title   string       `json:"title"`
	Year    int          `json:"year"`
	Paused  bool         `json:"paused"`
	Blocked bool         `json:"blocked"`
	Jobs    []fillStatus `json:"jobs"`
}
type fillStatus struct {
	Reason   string `json:"reason,omitempty"`
	Season   int    `json:"season"`
	Episode  int    `json:"episode"`
	State    string `json:"state"`
	Source   string `json:"source,omitempty"`
	Next     int64  `json:"next,omitempty"`
	Attempts int    `json:"attempts,omitempty"`
}
type fillPatch struct {
	ID      int   `json:"id"`
	Enabled *bool `json:"enabled"`
	Limit   *int  `json:"limit"`
}

func (patch fillPatch) apply(c *organize.Completion) error {
	if patch.Limit != nil {
		if *patch.Limit < 1 || *patch.Limit > 100 || patch.ID != 0 || patch.Enabled != nil {
			return errors.New("每日上限为 1 到 100 集")
		}
		c.Limit = *patch.Limit
	} else if patch.Enabled == nil || patch.ID < 0 {
		return errors.New("请选择补集规则")
	} else if patch.ID == 0 {
		c.Enabled = *patch.Enabled
	} else if *patch.Enabled {
		delete(c.Paused, patch.ID)
	} else {
		c.Paused[patch.ID] = true
	}
	return nil
}
func fillRules(cat fillCatalog, c organize.Completion) []*fillRule {
	rules := map[int]*fillRule{}
	out := []*fillRule{}
	for id, p := range cat.shows {
		r := &fillRule{ID: id, Title: p.Title, Year: p.Year, Paused: c.Paused[id], Blocked: cat.blocked[id], Jobs: []fillStatus{}}
		rules[id] = r
		out = append(out, r)
	}
	for _, j := range c.Jobs {
		if r := rules[j.ID]; r != nil {
			r.Jobs = append(r.Jobs, fillStatus{j.Reason, j.Season, j.Episode, j.State, j.Source, j.Next, j.Attempts})
		}
	}
	for _, r := range out {
		sort.Slice(r.Jobs, func(i, k int) bool {
			a, b := r.Jobs[i], r.Jobs[k]
			if a.Season != b.Season {
				return a.Season < b.Season
			}
			return a.Episode < b.Episode
		})
	}
	sort.Slice(out, func(i, k int) bool {
		a, b := out[i], out[k]
		if len(a.Jobs) != len(b.Jobs) {
			return len(a.Jobs) > len(b.Jobs)
		}
		if a.Title != b.Title {
			return a.Title < b.Title
		}
		return a.ID < b.ID
	})
	return out
}
func PpeelistCompletion(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	u, _ := c.Request.Context().Value(conf.UserKey).(*model.User)
	if u == nil || !u.IsAdmin() || u.Disabled || isSubProfileRequest(c) {
		common.ErrorStrResp(c, "仅主档案管理员可设置补集", 403)
		return
	}
	fullCat := fillLibrary()
	var gaps []organize.EpisodeKey
	if posters().Enabled() && posters().Config().Enabled {
		gaps = fullCat.missing()
	}
	cat := fullCat
	cat.shows = make(map[int]ppeelist.Poster, len(fullCat.shows))
	for id, p := range fullCat.shows {
		if inboxVisible(u, path.Join(p.Dir, p.Name)) {
			cat.shows[id] = p
		}
	}
	var patchFn func(*organize.Completion) error
	if c.Request.Method == http.MethodPost {
		var patch fillPatch
		if c.ShouldBindJSON(&patch) != nil || patch.ID != 0 && cat.shows[patch.ID].ID == 0 {
			common.ErrorStrResp(c, "补集规则无效", 400)
			return
		}
		if err := patch.apply(&organize.Completion{Paused: map[int]bool{}}); err != nil {
			common.ErrorStrResp(c, err.Error(), 400)
			return
		}
		patchFn = patch.apply
	}
	var updateFn func(*organize.Completion) error
	if posters().Enabled() && posters().Config().Enabled || patchFn != nil {
		updateFn = func(comp *organize.Completion) error {
			if posters().Enabled() && posters().Config().Enabled {
				comp.Sync(gaps, time.Now())
			}
			if patchFn != nil {
				return patchFn(comp)
			}
			return nil
		}
	}
	ledger, err := completionLedger.update(updateFn)
	if err != nil {
		common.ErrorStrResp(c, "无法读写补集队列", 500)
		return
	}
	if patchFn != nil {
		select {
		case completionWake <- struct{}{}:
		default:
		}
	}
	cfg := resourceSites().Config()
	reason := ""
	switch {
	case !posters().Enabled() || !posters().Config().Enabled:
		reason = "影视库未开启"
	case cfg.ManualOrganize:
		reason = "当前为手动整理"
	case !cfg.Enabled || !hasDirectSearchEngine(cfg):
		reason = "请先启用资源搜索"
	}
	common.SuccessResp(c, gin.H{"enabled": ledger.Enabled, "limit": ledger.Limit, "used": ledger.Used, "reason": reason, "shows": fillRules(cat, ledger), "at": time.Now().Unix()})
}
