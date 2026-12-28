package ppeelist

import (
	"context"
	"encoding/json"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// What 整理模式 needs to know beyond names (real paths, data/tgvio/organize.json):
//
//   pending  a folder 找资源 made: named the TMDB way already, but what lands
//            in it keeps the release's names until 按 TMDB 整理命名 runs
//            (dropped after 90 days)
//   done     went through 按 TMDB 整理命名 without a failure, or was marked
//            organized by hand: a collection folder keeps its own name, an
//            empty or non-film folder needs nothing
//
// Kept on the server so every device agrees.

type organizeEntry struct {
	Bundle       string    `json:"bundle,omitempty"`
	RestoredSize int64     `json:"restored_size,omitempty"`
	Auto         bool      `json:"auto,omitempty"`
	Manual       bool      `json:"manual,omitempty"`
	Failure      string    `json:"failure,omitempty"`
	Attempts     int       `json:"attempts,omitempty"`
	RetryAt      time.Time `json:"retry_at,omitzero"`

	At   time.Time `json:"at"`
	Done bool      `json:"done,omitempty"`
}

type Organize struct {
	path string
	mu   sync.Mutex
	at   map[string]organizeEntry
	// seen: folders known in each library folder (real path -> first seen),
	// to tell a folder newly put in from one that was always there.
	// Kept in organize-seen.json; a library folder is listed once ("baseline")
	// before anything in it counts as new.
	seen     map[string]time.Time
	seenPath string
}

var (
	organizeOnce     sync.Once
	organizeInstance *Organize
)

const organizeTTL = 90 * 24 * time.Hour

func OrganizeStore(dataDir string) *Organize {
	organizeOnce.Do(func() {
		o := &Organize{path: DataDir(dataDir, "organize.json"), at: map[string]organizeEntry{},
			seenPath: DataDir(dataDir, "organize-seen.json"), seen: map[string]time.Time{}}
		if raw, err := os.ReadFile(o.path); err == nil {
			_ = json.Unmarshal(raw, &o.at)
		}
		if raw, err := os.ReadFile(o.seenPath); err == nil {
			_ = json.Unmarshal(raw, &o.seen)
		}
		organizeInstance = o
	})
	return organizeInstance
}

func organizeKey(p string) string { return path.Clean("/" + strings.TrimSpace(p)) }

// Mark sets a folder pending, or done (organized); done also settles what is pending below it.
func (o *Organize) Mark(p string, pending bool) error {
	p = organizeKey(p)
	o.mu.Lock()
	defer o.mu.Unlock()
	if !pending {
		for key, entry := range o.at {
			if strings.HasPrefix(key, p+"/") && !entry.Done {
				delete(o.at, key)
			}
		}
	}
	o.at[p] = organizeEntry{At: time.Now(), Done: !pending, Manual: !pending}
	return o.saveLocked()
}

// CompleteAuto settles only the observed folder. A concurrent child download
// must retain its own job. Explicit manual completion remains separate.
func (o *Organize) CompleteAuto(p string) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	p = organizeKey(p)
	old, ok := o.at[p]
	if old.Manual {
		return nil
	}
	o.at[p] = organizeEntry{At: time.Now(), Done: true, Auto: true}
	if err := o.saveLocked(); err != nil {
		if ok {
			o.at[p] = old
		} else {
			delete(o.at, p)
		}
		return err
	}
	return nil
}
func (o *Organize) CanRevisit(p string, legacy bool) bool {
	_, repair := o.AuditEligibility(p, legacy)
	return repair
}
func (o *Organize) Defer(p, reason string, delay func(string, int) time.Duration) (time.Time, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	p = organizeKey(p)
	e, ok := o.at[p]
	if !ok || e.Done {
		return time.Time{}, nil
	}
	e.Attempts++
	if delay == nil {
		e.Failure = reason
		e.RetryAt = time.Time{}
	} else {
		e.RetryAt = time.Now().Add(delay(reason, e.Attempts))
	}
	o.at[p] = e
	return e.RetryAt, o.saveLocked()
}

// Children are the folders directly in dir by state; self is dir's own state ("", "pending" or "done").
func (o *Organize) Children(dir string) (pending, done []string, self string) {
	dir = organizeKey(dir)
	o.mu.Lock()
	defer o.mu.Unlock()
	pending, done = []string{}, []string{}
	for key, entry := range o.at {
		if entry.RestoredSize > 0 || entry.Failure != "" || !entry.Done && time.Since(entry.At) > organizeTTL {
			continue
		}
		state := "pending"
		if entry.Done {
			state = "done"
		}
		switch {
		case key == dir:
			self = state
		case path.Dir(key) == dir && entry.Done:
			done = append(done, path.Base(key))
		case path.Dir(key) == dir:
			pending = append(pending, path.Base(key))
		}
	}
	return pending, done, self
}

// RenamedDir moves the marks of a folder and everything below it to its new path.
func (o *Organize) RenamedDir(oldPath, newPath string) {
	oldPath, newPath = organizeKey(oldPath), organizeKey(newPath)
	o.mu.Lock()
	defer o.mu.Unlock()
	changed := false
	for key, entry := range o.at {
		if key == oldPath || strings.HasPrefix(key, oldPath+"/") {
			delete(o.at, key)
			o.at[newPath+strings.TrimPrefix(key, oldPath)] = entry
			changed = true
		}
	}
	if changed {
		_ = o.saveLocked()
	}
	moved := false
	for key, at := range o.seen {
		if key == oldPath || strings.HasPrefix(key, oldPath+"/") {
			delete(o.seen, key)
			o.seen[newPath+strings.TrimPrefix(key, oldPath)] = at
			moved = true
		}
	}
	if moved {
		o.saveSeenLocked()
	}
}

func (o *Organize) saveSeenLocked() {
	if o.seenPath == "" {
		return
	}
	raw, _ := json.Marshal(o.seen)
	_ = os.MkdirAll(filepath.Dir(o.seenPath), 0o700)
	_ = os.WriteFile(o.seenPath, raw, 0o600)
}

// newFolderAge: how long a new folder is left alone (still uploading, still
// being filled) before it counts.
const newFolderAge = 10 * time.Minute

// NewFolders takes the folders now in a library folder and answers those put
// in at least newFolderAge ago that are neither waiting nor organized. The
// first look at a library folder only learns what is there.
func (o *Organize) NewFolders(root string, names []string) []string {
	root = organizeKey(root)
	o.mu.Lock()
	defer o.mu.Unlock()
	baseline := root + "/\x00baseline"
	_, known := o.seen[baseline]
	now := time.Now()
	removed := false
	changed := false
	present := map[string]bool{}
	var out []string
	for _, name := range names {
		p := path.Join(root, name)
		present[p] = true
		first, ok := o.seen[p]
		if !ok {
			first = now
			if !known {
				first = time.Time{} // there before: never new
			}
			o.seen[p], changed = first, true
		}
		if _, marked := o.at[p]; !first.IsZero() && !marked && now.Sub(first) >= newFolderAge {
			out = append(out, p)
		}
	}
	// Gone from it (deleted, moved away): forgotten, so a folder put back later is new again.
	for p := range o.seen {
		if path.Dir(p) == root && !present[p] && p != baseline {
			delete(o.seen, p)
			if item, ok := o.at[p]; ok && item.Done && item.Auto {
				delete(o.at, p)
				removed = true
			}
			changed = true
		}
	}
	if removed {
		_ = o.saveLocked()
	}
	if !known {
		o.seen[baseline], changed = now, true
	}
	if changed {
		o.saveSeenLocked()
	}
	return out
}

// Pending lists the folders waiting to be organized that were marked at least
// minAge ago (real paths).
func (o *Organize) Pending(minAge time.Duration) []string {
	o.mu.Lock()
	defer o.mu.Unlock()
	var out []string
	for key, entry := range o.at {
		if age := time.Since(entry.At); !entry.Done && entry.Failure == "" && !time.Now().Before(entry.RetryAt) && age >= minAge && age <= organizeTTL {
			out = append(out, key)
		}
	}
	return out
}

func (o *Organize) saveLocked() error {
	for key, entry := range o.at {
		if !entry.Done && time.Since(entry.At) > organizeTTL {
			delete(o.at, key)
		}
	}
	raw, _ := json.Marshal(o.at)
	if err := os.MkdirAll(filepath.Dir(o.path), 0o700); err != nil {
		return err
	}
	tmp := o.path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, o.path)
}

// Wants is what 按 TMDB 整理命名 would call each of these, worked out the way
// PlanRenameIn names a folder or a lone film, from the poster records (no
// drive listing): "" when TMDB knows nothing of it, "~" for a series' video
// (an episode, judged by its own name). Folders and files come separately.
func (t *TMDB) Wants(ctx context.Context, dir string, folders, files []string) map[string]string {
	out := make(map[string]string, len(folders)+len(files))
	found, _ := t.Lookup(dir, append(append([]string{}, folders...), files...))
	title := func(p *Poster) (string, int) {
		if p.Kind != "tv" {
			return SafeName(p.Title), p.Year
		}
		// A season's poster may carry the season in its title ("校外 第 1 季"): the series' own title.
		if base, err := t.cachedDetails(ctx, p.Kind, p.ID); err == nil {
			return SafeName(base.Title), base.Year
		}
		return SafeName(p.Title), p.Year
	}
	for _, name := range folders {
		p := found[name]
		if p == nil || p.None {
			out[name] = ""
			continue
		}
		name0, year := title(p)
		want := titleYear(name0, year)
		// A series' folder ("流浪地球", "招魂") is named for the series, not its first film.
		if _, y, _, _ := CleanName(name); p.Kind == "movie" && y == 0 && normalizeTitle(name) != "" &&
			strings.HasPrefix(normalizeTitle(name0), normalizeTitle(name)) {
			if d, err := t.cachedDetails(ctx, "movie", p.ID); err == nil && d.Collection > 0 {
				want = name
			}
		}
		if p.Kind == "tv" {
			season := SeasonOf(name)
			if season == 0 && !(t.isRoot(dir) && name == want) {
				season = p.Season
			}
			if season > 0 {
				for _, s := range t.cachedSeasons(ctx, p.ID) {
					if s.Season == season && s.Year > 0 {
						year = s.Year
					}
				}
				want = titleYear(name0+" 第"+cnNumeral(season)+"季", year)
			}
		}
		out[name] = want
	}
	for _, name := range files {
		p := found[name]
		switch {
		case p == nil || p.None:
			out[name] = ""
		case p.Kind == "tv":
			out[name] = "~"
		default:
			name0, year := title(p)
			out[name] = titleYear(name0, year) + extOf(name)
		}
	}
	return out
}

func (o *Organize) HasBaseline(root string) bool {
	root = organizeKey(root)
	o.mu.Lock()
	defer o.mu.Unlock()
	_, known := o.seen[root+"/\x00baseline"]
	return known
}

// SyncRootFiles tracks pre-existing loose files on the initial baseline scan
// and prunes entries for files that were removed from root so a later re-add
// counts as new. Returns the set of filenames marked as pre-existing baseline.
func (o *Organize) SyncRootFiles(root string, fileNames []string) map[string]bool {
	root = organizeKey(root)
	o.mu.Lock()
	defer o.mu.Unlock()
	_, known := o.seen[root+"/\x00baseline"]
	prefix := root + "/\x00file:"
	present := make(map[string]bool, len(fileNames))
	baselineFiles := map[string]bool{}
	changed := false
	for _, name := range fileNames {
		key := prefix + name
		present[key] = true
		first, ok := o.seen[key]
		if !ok && !known {
			o.seen[key] = time.Time{}
			baselineFiles[name] = true
			changed = true
		} else if ok && first.IsZero() {
			baselineFiles[name] = true
		}
	}
	for key := range o.seen {
		if strings.HasPrefix(key, prefix) && !present[key] {
			delete(o.seen, key)
			changed = true
		}
	}
	if changed {
		o.saveSeenLocked()
	}
	return baselineFiles
}

func (o *Organize) ForgetPending(p string) {
	o.mu.Lock()
	defer o.mu.Unlock()
	p = organizeKey(p)
	if e, ok := o.at[p]; ok && !e.Done {
		delete(o.at, p)
		_ = o.saveLocked()
	}
}

// ForgetPath removes organizer marks and seen baseline records for a deleted path and its descendants.
func (o *Organize) ForgetPath(p string) {
	p = organizeKey(p)
	o.mu.Lock()
	defer o.mu.Unlock()
	changed := false
	for key := range o.at {
		if key == p || strings.HasPrefix(key, p+"/") {
			delete(o.at, key)
			changed = true
		}
	}
	if changed {
		_ = o.saveLocked()
	}
	seenChanged := false
	for key := range o.seen {
		if key == p || strings.HasPrefix(key, p+"/") {
			delete(o.seen, key)
			seenChanged = true
		}
	}
	if seenChanged {
		o.saveSeenLocked()
	}
}

// ClearFailureForRetry clears an automatic failure after a manual poster fix so
// auto-organize re-evaluates the folder immediately. Manual protections stay intact.
func (o *Organize) ClearFailureForRetry(p string) bool {
	p = organizeKey(p)
	o.mu.Lock()
	defer o.mu.Unlock()
	e, ok := o.at[p]
	if !ok || e.Done || e.Manual || e.Failure == "" {
		return false
	}
	e.Failure = ""
	e.Attempts = 0
	e.RetryAt = time.Time{}
	e.At = time.Now().Add(-newFolderAge)
	o.at[p] = e
	return o.saveLocked() == nil
}

func (o *Organize) Tracked(p string) bool {
	o.mu.Lock()
	defer o.mu.Unlock()
	_, ok := o.at[organizeKey(p)]
	return ok
}

func (o *Organize) IsManual(p string) bool {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.at[organizeKey(p)].Manual
}

func (o *Organize) EntryAt(p string) time.Time {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.at[organizeKey(p)].At
}

// AuditEligibility distinguishes legacy completion from explicit manual decisions.
// Missing provenance permits a passive consistency check, never a drive write.
func (o *Organize) AuditEligibility(p string, legacy bool) (inspect, repair bool) {
	o.mu.Lock()
	defer o.mu.Unlock()
	e := o.at[organizeKey(p)]
	inspect = e.Done && !e.Manual
	return inspect, inspect && (e.Auto || legacy)
}

// CompletionAfter is scoped to one exact path. A parent's success cannot
// retire an unresolved child, and a requeue invalidates the old completion.
func (o *Organize) CompletionAfter(dir string, at time.Time) (time.Time, bool) {
	o.mu.Lock()
	defer o.mu.Unlock()
	e := o.at[organizeKey(dir)]
	return e.At, e.Done && e.At.After(at)
}

// Only previously settled, non-manual paths can participate in this repair.
func (o *Organize) SettledTree(root string, paths ...string) bool {
	o.mu.Lock()
	defer o.mu.Unlock()
	for _, p := range append(paths, root) {
		if e := o.at[p]; !e.Done || e.Manual {
			return false
		}
	}
	for p, e := range o.at {
		if strings.HasPrefix(p, root+"/") && (!e.Done || e.Manual) {
			return false
		}
	}
	return true
}

// ProtectRestored records an explicit undo without settling child downloads.
func (o *Organize) ProtectRestored(p string) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	p = organizeKey(p)
	if e := o.at[p]; e.Done {
		e.Manual = true
		o.at[p] = e
		return o.saveLocked()
	}
	return nil
}

// Preserve the journal for loose files across the scan-to-plan handoff.
func (o *Organize) BundleBatch(dir string) string {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.at[organizeKey(dir)].Bundle
}
func (o *Organize) QueueBundle(dir, batch string) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.at[organizeKey(dir)] = organizeEntry{At: time.Now(), Bundle: batch}
	return o.saveLocked()
}
func (o *Organize) RememberRestoredFile(file string, size int64) error {
	if size <= 0 {
		return nil
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	o.at[organizeKey(file)] = organizeEntry{At: time.Now(), Done: true, Manual: true, RestoredSize: size}
	return o.saveLocked()
}
func (o *Organize) WasRestored(file string, size int64) bool {
	o.mu.Lock()
	defer o.mu.Unlock()
	e := o.at[organizeKey(file)]
	return e.RestoredSize > 0 && e.RestoredSize == size
}

// FillAllowed never overwrites a manual decision or a pending organizer batch.
func (o *Organize) FillAllowed(dirs ...string) bool {
	o.mu.Lock()
	defer o.mu.Unlock()
	for _, dir := range dirs {
		if e, ok := o.at[organizeKey(dir)]; ok && (!e.Done || e.Manual || e.Failure != "") {
			return false
		}
	}
	return true
}

// ResolveIntegrity settles only the exact failed generation inspected by the worker.
func (o *Organize) ResolveIntegrity(dir string, at time.Time) bool {
	o.mu.Lock()
	defer o.mu.Unlock()
	key := organizeKey(dir)
	old, ok := o.at[key]
	if !ok || old.Done || old.Manual || old.Failure != "integrity" || old.At.After(at) {
		return false
	}
	o.at[key] = organizeEntry{Done: true, Auto: true, At: time.Now()}
	if o.saveLocked() != nil {
		o.at[key] = old
		return false
	}
	return true
}
