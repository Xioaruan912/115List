package repository

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/core"
)

// Index manages path-scoped InstanceRecords in <data>/ppeelist/media_index.json.
type Index struct {
	writeMu sync.Mutex
	path    string
	mu      sync.RWMutex
	records map[string]*InstanceRecord
	saveAt  *time.Timer
}

// OpenIndex loads or initializes media_index.json inside dir.
func OpenIndex(dir string) (*Index, bool) {
	idx := &Index{
		path:    filepath.Join(dir, "media_index.json"),
		records: map[string]*InstanceRecord{},
	}
	raw, err := os.ReadFile(idx.path)
	if err != nil {
		if !os.IsNotExist(err) {
			idx.path = ""
		}
		return idx, false
	}
	if json.Unmarshal(raw, &idx.records) != nil || idx.records == nil {
		// Do not mark a truncated index as migrated or overwrite the only
		// remaining copy of path-specific choices during recovery.
		idx.records = map[string]*InstanceRecord{}
		if os.Rename(idx.path, idx.path+".invalid-"+time.Now().UTC().Format("20060102T150405.000000000")) != nil {
			idx.path = "" // fail closed on persistence if the backup cannot be made
		}
		return idx, false
	}
	for key, r := range idx.records {
		if r == nil {
			delete(idx.records, key)
		}
	}
	return idx, true
}

// Get returns a copy of the record at (space, dir, name).
func (idx *Index) Get(space core.MediaSpace, dir, name string) *InstanceRecord {
	key := core.InstanceKey(space, dir, name)
	idx.mu.RLock()
	defer idx.mu.RUnlock()
	r := idx.records[key]
	if r == nil {
		return nil
	}
	cp := *r
	return &cp
}

// Blocked is checked at read, enqueue and commit time. An in-flight lookup
// cannot revoke a review decision, even if the legacy snapshot is stale.
func (idx *Index) Blocked(space core.MediaSpace, dir, name string) bool {
	idx.mu.RLock()
	defer idx.mu.RUnlock()
	r := idx.records[core.InstanceKey(space, dir, name)]
	return r != nil && (r.Ignored || r.Manual && r.ID == 0 && (r.Role == core.RoleCollectionDir || r.Role == core.RoleCategoryDir || r.Role == core.RoleAuxDir))
}

// Put stores rec if its Source rank >= any existing record at the same path key
// (unless rec.Source == SourceManual, which always wins).
func (idx *Index) Put(rec *InstanceRecord) bool {
	if rec == nil || rec.Name == "" {
		return false
	}
	if rec.Space == "" {
		rec.Space = core.SpaceOrdinary
	}
	rec.Dir = core.CleanRealPath(rec.Dir)
	rec.Key = core.InstanceKey(rec.Space, rec.Dir, rec.Name)
	if rec.Manual {
		rec.Source = core.SourceManual
	} else if rec.Source == "" {
		rec.Source = core.SourceAuto
	}
	idx.mu.Lock()
	defer idx.mu.Unlock()
	if cur := idx.records[rec.Key]; cur != nil && (cur.Manual || cur.Ignored) && !rec.Manual {
		return false
	}
	cp := *rec
	idx.records[rec.Key] = &cp
	return true
}

// ForcePut overwrites the record at rec.Key regardless of existing manual status.
// Used only by explicit user resolution or migration.
func (idx *Index) ForcePut(rec *InstanceRecord) {
	if rec == nil || rec.Name == "" {
		return
	}
	if rec.Space == "" {
		rec.Space = core.SpaceOrdinary
	}
	rec.Dir = core.CleanRealPath(rec.Dir)
	rec.Key = core.InstanceKey(rec.Space, rec.Dir, rec.Name)
	cp := *rec
	idx.mu.Lock()
	idx.records[rec.Key] = &cp
	idx.mu.Unlock()
}

// Delete removes the record at (space, dir, name). If keepManual is true, manual records stay.
func (idx *Index) Delete(space core.MediaSpace, dir, name string, keepManual bool) bool {
	key := core.InstanceKey(space, dir, name)
	idx.mu.Lock()
	defer idx.mu.Unlock()
	cur := idx.records[key]
	if cur == nil || (keepManual && (cur.Manual || cur.Ignored)) {
		return false
	}
	delete(idx.records, key)
	return true
}

// Rename moves a single record from (oldDir, oldName) to (newDir, newName).
func (idx *Index) Rename(space core.MediaSpace, oldDir, oldName, newDir, newName string) bool {
	oldKey := core.InstanceKey(space, oldDir, oldName)
	idx.mu.Lock()
	defer idx.mu.Unlock()
	cur := idx.records[oldKey]
	if cur == nil {
		return false
	}
	delete(idx.records, oldKey)
	moved := *cur
	moved.Dir = core.CleanRealPath(newDir)
	moved.Name = newName
	moved.Key = core.InstanceKey(space, moved.Dir, moved.Name)
	idx.records[moved.Key] = &moved
	return true
}

// RenameDir updates Dir and Key for every record inside oldPath or its descendants.
func (idx *Index) RenameDir(space core.MediaSpace, oldPath, newPath string) bool {
	oldClean := core.CleanRealPath(oldPath)
	newClean := core.CleanRealPath(newPath)
	prefix := oldClean + "/"
	idx.mu.Lock()
	defer idx.mu.Unlock()
	changed := false
	movedList := make([]*InstanceRecord, 0)
	for k, r := range idx.records {
		if r.Space != space {
			continue
		}
		if r.Dir == oldClean || strings.HasPrefix(r.Dir, prefix) {
			delete(idx.records, k)
			cp := *r
			cp.Dir = newClean + strings.TrimPrefix(r.Dir, oldClean)
			cp.Key = core.InstanceKey(space, cp.Dir, cp.Name)
			movedList = append(movedList, &cp)
			changed = true
		}
	}
	for _, r := range movedList {
		idx.records[r.Key] = r
	}
	return changed
}

// ForgetUnder removes the record at path itself and all descendant records.
func (idx *Index) ForgetUnder(space core.MediaSpace, path string) bool {
	clean := core.CleanRealPath(path)
	if clean == "/" {
		return false
	}
	parent, base := filepath.Dir(clean), filepath.Base(clean)
	if strings.Contains(clean, "/") {
		i := strings.LastIndex(clean, "/")
		if i == 0 {
			parent = "/"
		} else {
			parent = clean[:i]
		}
		base = clean[i+1:]
	}
	selfKey := core.InstanceKey(space, parent, base)
	prefix := clean + "/"
	idx.mu.Lock()
	defer idx.mu.Unlock()
	changed := false
	if _, ok := idx.records[selfKey]; ok {
		delete(idx.records, selfKey)
		changed = true
	}
	for k, r := range idx.records {
		if r.Space != space {
			continue
		}
		if r.Dir == clean || strings.HasPrefix(r.Dir, prefix) {
			delete(idx.records, k)
			changed = true
		}
	}
	return changed
}

// ForgetMissing removes non-manual records in dir whose names are absent from presentNames.
// Only called on full directory listings or explicit cleanup — never on partial lookups.
func (idx *Index) ForgetMissing(space core.MediaSpace, dir string, presentNames []string) bool {
	cleanDir := core.CleanRealPath(dir)
	present := make(map[string]bool, len(presentNames))
	for _, n := range presentNames {
		present[core.NormalizeKey(n)] = true
	}
	idx.mu.Lock()
	defer idx.mu.Unlock()
	changed := false
	for k, r := range idx.records {
		if r.Space == space && r.Dir == cleanDir && !r.Manual && !r.Ignored && !present[core.NormalizeKey(r.Name)] {
			delete(idx.records, k)
			changed = true
		}
	}
	return changed
}

// All returns a snapshot copy of all records.
func (idx *Index) All() []*InstanceRecord {
	idx.mu.RLock()
	defer idx.mu.RUnlock()
	out := make([]*InstanceRecord, 0, len(idx.records))
	for _, r := range idx.records {
		cp := *r
		out = append(out, &cp)
	}
	return out
}

// Save debounces persistence of media_index.json.
func (idx *Index) Save() {
	idx.mu.Lock()
	defer idx.mu.Unlock()
	if idx.saveAt != nil {
		idx.saveAt.Stop()
	}
	idx.saveAt = time.AfterFunc(1500*time.Millisecond, func() {
		_ = idx.SaveNow()
	})
}

// SaveNow writes media_index.json atomically right away.
func (idx *Index) SaveNow() error {
	if idx.path == "" {
		return os.ErrPermission
	}
	idx.writeMu.Lock()
	defer idx.writeMu.Unlock()
	idx.mu.RLock()
	raw, err := json.Marshal(idx.records)
	idx.mu.RUnlock()
	if err != nil {
		return err
	}
	_ = os.MkdirAll(filepath.Dir(idx.path), 0o700)
	tmp := idx.path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, idx.path)
}
