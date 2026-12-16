package ppeelist

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/classifier"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/core"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/repository"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/service"
)

// ReviewCounts summarizes pending recognition items by category.
type ReviewCounts struct {
	UnmatchedWork       int `json:"unmatched_work"`
	SuspectMatch        int `json:"suspect_match"`
	SeasonConflict      int `json:"season_conflict"`
	UnrecognizedEpisode int `json:"unrecognized_episode"`
	CollectionGroup     int `json:"collection_group"`
	Ignored             int `json:"ignored"`
	Actionable          int `json:"actionable"`
}

// ReviewTarget identifies one exact path-scoped entry.
type ReviewTarget struct {
	Dir  string `json:"dir"`
	Name string `json:"name"`
}

// ReviewItem is a single entry inside a folded ReviewGroup.
type ReviewItem struct {
	Dir    string `json:"dir"`
	Name   string `json:"name"`
	Kind   string `json:"kind,omitempty"`
	ID     int    `json:"id,omitempty"`
	Season int    `json:"season,omitempty"`
	Reason string `json:"reason,omitempty"`
}

// ReviewGroup folds related entries (e.g. multiple episodes of one series/season)
// into a single actionable review card.
type ReviewGroup struct {
	ID       string       `json:"id"`
	Category string       `json:"category"` // unmatched_work, suspect_match, season_conflict, unrecognized_episode, collection_group, ignored
	Title    string       `json:"title"`
	Subtitle string       `json:"subtitle"`
	Dir      string       `json:"dir"`
	Name     string       `json:"name"`
	Count    int          `json:"count"`
	Items    []ReviewItem `json:"items"`
}

// ReviewSummary powers the admin "识别待处理" workbench.
type ReviewSummary struct {
	Counts ReviewCounts  `json:"counts"`
	Groups []ReviewGroup `json:"groups"`
}

func (t *TMDB) buildReviewLocked() ReviewSummary {
	t.ensureIndexLocked()
	sum := ReviewSummary{Groups: []ReviewGroup{}}
	type bucket struct {
		category string
		title    string
		dir      string
		name     string
		season   int
		items    []ReviewItem
	}
	buckets := map[string]*bucket{}
	seen := map[string]bool{}

	addRec := func(dir, name, kind string, id, season int, manual, none, ignored bool, role core.NodeRole, issueKind, reason string) {
		if manual || !t.coversLocked(dir) || dir == "" || name == "" {
			return
		}
		if role == core.RoleAuxDir || role == core.RoleAuxFile || classifier.HasAuxAncestor(dir) || classifier.IsAuxDirName(name, t.isRoot(dir), nil) {
			return
		}
		cat := ""
		switch {
		case ignored:
			cat = "ignored"
		case issueKind == "season_conflict":
			cat = "season_conflict"
		case issueKind == "suspect_match":
			cat = "suspect_match"
		case role == core.RoleCollectionDir || role == core.RoleCategoryDir:
			if id == 0 {
				cat = "collection_group"
			}
		case role == core.RoleEpisode && none:
			cat = "unrecognized_episode"
		case none && role == core.RoleSeason:
			cat = "season_conflict"
		case none && core.PolicyFor(role, 100).ReportUnmatchedWork:
			cat = "unmatched_work"
		}
		if cat == "" {
			return
		}
		pk := core.InstanceKey(core.SpaceOrdinary, dir, name)
		if seen[pk] {
			return
		}
		seen[pk] = true

		switch cat {
		case "unmatched_work":
			sum.Counts.UnmatchedWork++
		case "suspect_match":
			sum.Counts.SuspectMatch++
		case "season_conflict":
			sum.Counts.SeasonConflict++
		case "unrecognized_episode":
			sum.Counts.UnrecognizedEpisode++
		case "collection_group":
			sum.Counts.CollectionGroup++
		case "ignored":
			sum.Counts.Ignored++
		}
		if cat != "ignored" {
			sum.Counts.Actionable++
		}

		groupTitle := name
		if q, _, _, _ := CleanName(name); q != "" {
			groupTitle = q
		}
		bKey := cat + "|" + dir + "|" + strings.ToLower(groupTitle) + "|" + strconv.Itoa(season)
		b := buckets[bKey]
		if b == nil {
			b = &bucket{category: cat, title: groupTitle, dir: dir, name: name, season: season}
			buckets[bKey] = b
		}
		b.items = append(b.items, ReviewItem{
			Dir:    dir,
			Name:   name,
			Kind:   kind,
			ID:     id,
			Season: season,
			Reason: reason,
		})
	}

	for _, rec := range t.index.All() {
		addRec(rec.Dir, rec.Name, rec.Kind, rec.ID, rec.Season, rec.Manual, rec.None, rec.Ignored, rec.Role, rec.IssueKind, rec.Reason)
	}
	for _, entry := range t.entries {
		if entry == nil || !entry.None || entry.Manual || entry.Dir == "" {
			continue
		}
		cls := classifier.Classify(core.ClassifyContext{
			Space:         core.SpaceOrdinary,
			Dir:           entry.Dir,
			IsLibraryRoot: t.isRoot(entry.Dir),
		}, core.EntryInput{Name: entry.Name})
		addRec(entry.Dir, entry.Name, entry.Kind, entry.ID, entry.Season, entry.Manual, entry.None, false, cls.Role, "", cls.Reason)
	}

	for id, b := range buckets {
		sub := b.dir
		if b.season > 0 {
			sub = "第 " + strconv.Itoa(b.season) + " 季 · " + strconv.Itoa(len(b.items)) + " 个相关条目"
		} else if len(b.items) > 1 {
			sub = strconv.Itoa(len(b.items)) + " 个相关条目 · " + b.dir
		}
		sum.Groups = append(sum.Groups, ReviewGroup{
			ID:       id,
			Category: b.category,
			Title:    b.title,
			Subtitle: sub,
			Dir:      b.dir,
			Name:     b.name,
			Count:    len(b.items),
			Items:    b.items,
		})
	}
	sort.Slice(sum.Groups, func(i, j int) bool {
		if sum.Groups[i].Category != sum.Groups[j].Category {
			return sum.Groups[i].Category < sum.Groups[j].Category
		}
		if sum.Groups[i].Count != sum.Groups[j].Count {
			return sum.Groups[i].Count > sum.Groups[j].Count
		}
		return sum.Groups[i].Title < sum.Groups[j].Title
	})
	return sum
}

// Reconcile audits historical cache entries and selectively repairs verified anomalies
// without touching valid or manual records.
func (t *TMDB) Reconcile(dryRun bool) (*service.ReconcileReport, error) {
	t.mu.Lock()
	t.ensureIndexLocked()
	if !dryRun && t.dir != "" {
		src := filepath.Join(t.dir, "posters.json")
		bak := filepath.Join(t.dir, "posters.json.reconcile.bak")
		if _, err := os.Stat(bak); os.IsNotExist(err) {
			if raw, rerr := os.ReadFile(src); rerr == nil {
				tmp := bak + ".tmp"
				if os.WriteFile(tmp, raw, 0o600) == nil {
					_ = os.Rename(tmp, bak)
				}
			}
		}
	}

	var nameIdx *NameIndex
	if t.baseDir != "" {
		if _, err := os.Stat(filepath.Join(t.dir, "names.json.gz")); err == nil {
			nameIdx = Names(t.baseDir)
		}
	}

	// Reuse unique, already indexed names only. Keep unresolved v1 choices unbound.
	synced := false
	if !dryRun {
		for _, entry := range t.entries {
			if entry == nil || !entry.Manual || entry.Name == "" {
				continue
			}
			dir := entry.Dir
			if dir == "" && nameIdx != nil {
				found := ""
				multi := false
				nameIdx.Walk(func(d string, entries []NameEntry) {
					if multi || !t.coversLocked(d) || classifier.HasAuxAncestor(d) {
						return
					}
					for _, ne := range entries {
						if ne.Name == entry.Name {
							if found == "" {
								found = d
							} else if found != d {
								multi = true
								return
							}
						}
					}
				})
				if !multi && found != "" {
					if t.index.Get(core.SpaceOrdinary, found, entry.Name) != nil {
						continue
					}
					if marker := t.index.Get(core.SpaceOrdinary, "/", entry.Name); marker != nil && marker.Manual && marker.Reason == "manual-sync" {
						if marker.ID != entry.ID || marker.Kind != entry.Kind {
							continue
						}
						t.index.Delete(core.SpaceOrdinary, "/", entry.Name, false)
					}
					dir = found
					entry.Dir = dir
				}
			}
			if dir != "" && t.index.Get(core.SpaceOrdinary, dir, entry.Name) == nil {
				t.storeEntryLocked(dir, entry.Name, entry, "", "", core.SourceManual, 100, "manual-sync")
				synced = true
			}
		}
	}

	rep := service.ReconcileIndex(
		t.index,
		dryRun,
		t.isRoot,
		func(dir string) *repository.InstanceRecord {
			p := t.parentSeriesLocked(dir)
			if p == nil {
				return nil
			}
			return &repository.InstanceRecord{
				Kind:     p.Kind,
				ID:       p.ID,
				Title:    p.Title,
				Original: p.Original,
				Year:     p.Year,
			}
		},
		func(name string) string {
			if nameIdx == nil {
				return ""
			}
			found := ""
			multi := false
			nameIdx.Walk(func(dir string, entries []NameEntry) {
				if multi || !t.coversLocked(dir) || classifier.HasAuxAncestor(dir) {
					return
				}
				for _, e := range entries {
					if e.Name == name {
						if found == "" {
							found = dir
						} else if found != dir {
							multi = true
							return
						}
					}
				}
			})
			if multi {
				return ""
			}
			return found
		},
	)

	if !dryRun && rep.Touched > 0 {
		for _, act := range rep.Actions {
			switch act.Action {
			case "purge_aux", "reclassify_collection":
				delete(t.byPath, act.Key)
				if e := t.entries[Key(act.Name)]; e != nil && !e.Manual && e.Dir == act.Dir {
					delete(t.entries, Key(act.Name))
				}
			case "clear_false_inheritance":
				delete(t.byPath, act.Key)
				if e := t.entries[Key(act.Name)]; e != nil && !e.Manual && e.Dir == act.Dir {
					delete(t.entries, Key(act.Name))
				}
				if t.token != "" && t.coversLocked(act.Dir) {
					qKey := core.InstanceKey(core.SpaceOrdinary, act.Dir, act.Name)
					if !t.queued[qKey] {
						select {
						case t.queue <- lookupJob{name: act.Name, rawName: act.Name, dir: act.Dir}:
							t.queued[qKey] = true
						default:
						}
					}
				}
			case "repair_dir":
				delete(t.byPath, act.Key)
				if rec := t.index.Get(core.SpaceOrdinary, act.AfterDir, act.Name); rec != nil {
					t.byPath[core.InstanceKey(core.SpaceOrdinary, act.AfterDir, act.Name)] = posterFromRecord(rec)
				}
				if e := t.entries[Key(act.Name)]; e != nil && !e.Manual && e.Dir == act.BeforeDir {
					cp := *e
					cp.Dir = act.AfterDir
					t.entries[Key(act.Name)] = &cp
					t.byPath[core.InstanceKey(core.SpaceOrdinary, act.AfterDir, act.Name)] = &cp
				}
			}
		}
	}
	t.mu.Unlock()

	if !dryRun {
		if rep.Touched > 0 || synced {
			if err := t.index.SaveNow(); err != nil {
				return rep, err
			}
		}
		if t.dir != "" {
			if raw, err := json.MarshalIndent(rep, "", "  "); err == nil {
				_ = os.MkdirAll(t.dir, 0o700)
				_ = os.WriteFile(filepath.Join(t.dir, "reconcile_report.json"), raw, 0o600)
			}
		}
		if rep.Touched > 0 || synced {
			t.save()
		}
	}
	return rep, nil
}

// ResolveRequest describes an admin review resolution action on one or more targets.
type ResolveRequest struct {
	Targets []ReviewTarget `json:"targets"`
	Action  string         `json:"action"` // assign, set_role, ignore, unignore, retry
	Kind    string         `json:"kind,omitempty"`
	ID      int            `json:"id,omitempty"`
	Season  int            `json:"season,omitempty"`
	Role    string         `json:"role,omitempty"` // collection_dir, category_dir, aux_dir
}

// ResolveReview applies an admin review resolution across exact path-scoped targets.
func (t *TMDB) ResolveReview(ctx context.Context, req ResolveRequest) (int, error) {
	updated := 0
	switch req.Action {
	case "assign":
		p, err := t.Details(ctx, req.Kind, req.ID)
		if err != nil {
			return 0, err
		}
		if req.Kind == "tv" && req.Season > 0 {
			t.ApplySeason(ctx, p, req.Season)
		}
		for _, target := range req.Targets {
			cp := *p
			t.Set(target.Name, target.Dir, &cp)
			updated++
		}
	case "set_role":
		role := core.NodeRole(req.Role)
		if role != core.RoleCollectionDir && role != core.RoleCategoryDir && role != core.RoleAuxDir {
			role = core.RoleCollectionDir
		}
		t.mu.Lock()
		t.ensureIndexLocked()
		for _, target := range req.Targets {
			if old := t.index.Get(core.SpaceOrdinary, target.Dir, target.Name); old != nil && old.Manual && old.ID > 0 {
				continue
			}
			pk := core.InstanceKey(core.SpaceOrdinary, target.Dir, target.Name)
			delete(t.byPath, pk)
			if e := t.entries[Key(target.Name)]; e != nil && !e.Manual && e.Dir == target.Dir {
				delete(t.entries, Key(target.Name))
			}
			mType := core.TypeCollection
			if role == core.RoleAuxDir {
				mType = core.TypeUnknown
			}
			t.index.ForcePut(&repository.InstanceRecord{
				Space:      core.SpaceOrdinary,
				Dir:        target.Dir,
				Name:       target.Name,
				Role:       role,
				MediaType:  mType,
				Source:     core.SourceManual,
				Confidence: 100,
				Manual:     true,
				Reason:     "admin-set-role",
				At:         time.Now().Unix(),
			})
			updated++
		}
		t.mu.Unlock()
		t.save()
	case "ignore", "unignore":
		ignored := req.Action == "ignore"
		t.mu.Lock()
		t.ensureIndexLocked()
		for _, target := range req.Targets {
			rec := t.index.Get(core.SpaceOrdinary, target.Dir, target.Name)
			if rec != nil && rec.Manual {
				continue
			}
			if rec == nil {
				rec = &repository.InstanceRecord{
					Space:     core.SpaceOrdinary,
					Dir:       target.Dir,
					Name:      target.Name,
					Role:      core.RoleWork,
					MediaType: core.TypeUnknown,
					None:      true,
					At:        time.Now().Unix(),
				}
			}
			if !ignored && rec.Ignored && !rec.Manual {
				t.index.Delete(core.SpaceOrdinary, target.Dir, target.Name, false)
				updated++
				continue
			}
			rec.Ignored = ignored
			rec.Source = core.SourceManual
			t.index.ForcePut(rec)
			if ignored {
				delete(t.byPath, core.InstanceKey(core.SpaceOrdinary, target.Dir, target.Name))
				if e := t.entries[Key(target.Name)]; e != nil && !e.Manual && e.Dir == target.Dir {
					delete(t.entries, Key(target.Name))
				}
			}
			updated++
		}
		t.mu.Unlock()
		t.save()
	case "retry":
		t.mu.Lock()
		t.ensureIndexLocked()
		for _, target := range req.Targets {
			if rec := t.index.Get(core.SpaceOrdinary, target.Dir, target.Name); rec != nil && rec.Manual {
				continue
			}
			delete(t.byPath, core.InstanceKey(core.SpaceOrdinary, target.Dir, target.Name))
			if e := t.entries[Key(target.Name)]; e != nil && !e.Manual && e.Dir == target.Dir {
				delete(t.entries, Key(target.Name))
			}
			t.index.Delete(core.SpaceOrdinary, target.Dir, target.Name, true)
			updated++
		}
		t.mu.Unlock()
		t.save()
		for _, target := range req.Targets {
			t.Lookup(target.Dir, []string{target.Name})
		}
	}
	if updated > 0 {
		t.mu.Lock()
		t.ensureIndexLocked()
		idx := t.index
		t.mu.Unlock()
		if err := idx.SaveNow(); err != nil {
			return updated, err
		}
	}
	return updated, nil
}
