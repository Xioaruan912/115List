package ppeelist

import (
	"compress/gzip"
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// A name index for search on drives where OpenList's own index is off (115:
// indexing means crawling the drive, which its WAF punishes). It learns from
// the listings OpenList makes anyway, through the objects-update hook: every
// folder someone has opened is searchable afterwards, nothing is crawled. A
// folder listed again replaces what was known of it, and subfolders that are
// gone take their own entries with them. Kept in <data>/tgvio/names.json.gz.

// NameEntry is one object of a listed folder.
type NameEntry struct {
	Name string `json:"n"`
	Dir  bool   `json:"d,omitempty"`
	Size int64  `json:"s,omitempty"`
	fold string // Fold(Name), filled when recorded or loaded
}

type nameDir struct {
	revision uint64
	At       int64       `json:"at"`
	Entries  []NameEntry `json:"e"`
}

// NameHit is a search result: the folder (real path) and the object in it.
type NameHit struct {
	Parent string
	NameEntry
	score int
}

const nameLimit = 400_000 // objects kept across all folders

type NameIndex struct {
	path     string
	mu       sync.RWMutex
	dirs     map[string]*nameDir
	total    int
	revision uint64
	saveAt   *time.Timer
}

var (
	namesOnce     sync.Once
	namesInstance *NameIndex
)

// IsInternalName reports whether a folder or file name is an internal cache,
// thumbnail, staging, or hidden dot entry that should not enter search or posters.
func IsInternalName(name string) bool {
	s := strings.TrimSpace(name)
	if s == "" || s == "." || s == ".." {
		return false
	}
	return strings.HasPrefix(s, ".") || strings.EqualFold(s, "_thumbnails")
}

// HasInternalSegment reports whether any path segment of dir is an internal folder/file.
func HasInternalSegment(dir string) bool {
	for _, seg := range strings.Split(strings.Trim(dir, "/"), "/") {
		if seg != "" && IsInternalName(seg) {
			return true
		}
	}
	return false
}

// Names returns the process-wide name index rooted in the data directory.
func Names(dataDir string) *NameIndex {
	namesOnce.Do(func() {
		n := &NameIndex{path: DataDir(dataDir, "names.json.gz"), dirs: map[string]*nameDir{}}
		if f, err := os.Open(n.path); err == nil {
			if zr, err := gzip.NewReader(f); err == nil {
				_ = json.NewDecoder(zr).Decode(&n.dirs)
				zr.Close()
			}
			f.Close()
		}
		dirty := false
		for dir, d := range n.dirs {
			if HasInternalSegment(dir) {
				delete(n.dirs, dir)
				dirty = true
				continue
			}
			kept := d.Entries[:0]
			for _, e := range d.Entries {
				if IsInternalName(e.Name) {
					dirty = true
					continue
				}
				e.fold = Fold(e.Name)
				kept = append(kept, e)
			}
			d.Entries = kept
			n.total += len(d.Entries)
		}
		namesInstance = n
		if dirty {
			n.save()
		}
	})
	return namesInstance
}

// Folders reports how many folders the index knows.
func (n *NameIndex) Folders() int {
	n.mu.RLock()
	defer n.mu.RUnlock()
	return len(n.dirs)
}

// Record replaces what is known of a folder with a fresh listing.
func (n *NameIndex) Record(parent string, entries []NameEntry) {
	parent = cleanDir(parent)
	if HasInternalSegment(parent) {
		return
	}
	clean := make([]NameEntry, 0, len(entries))
	for _, e := range entries {
		if IsInternalName(e.Name) {
			continue
		}
		e.fold = Fold(e.Name)
		clean = append(clean, e)
	}
	entries = clean
	n.mu.Lock()
	present := map[string]bool{}
	for _, e := range entries {
		if e.Dir {
			present[e.Name] = true
		}
	}
	if old := n.dirs[parent]; old != nil {
		n.total -= len(old.Entries)
		for _, e := range old.Entries {
			if e.Dir && !present[e.Name] {
				n.dropTreeLocked(joinDir(parent, e.Name))
			}
		}
	}
	n.revision++
	n.dirs[parent] = &nameDir{revision: n.revision, At: time.Now().Unix(), Entries: entries}
	n.total += len(entries)
	if n.total > nameLimit {
		n.trimLocked()
	}
	n.mu.Unlock()
	n.save()
}

// Prune removes indexed directories that match internal/dot rules or the caller's drop predicate,
// and drops internal entries inside surviving directories.
func (n *NameIndex) Prune(drop func(dir string) bool) int {
	n.mu.Lock()
	removed := 0
	total := 0
	dirty := false
	for dir, d := range n.dirs {
		if HasInternalSegment(dir) || (drop != nil && drop(dir)) {
			delete(n.dirs, dir)
			removed++
			dirty = true
			continue
		}
		kept := d.Entries[:0]
		for _, e := range d.Entries {
			if IsInternalName(e.Name) {
				dirty = true
				continue
			}
			kept = append(kept, e)
		}
		d.Entries = kept
		total += len(d.Entries)
	}
	n.total = total
	n.mu.Unlock()
	if dirty {
		n.save()
	}
	return removed
}

// Walk invokes fn on every recorded directory and its cached entries under read lock.
func (n *NameIndex) Walk(fn func(dir string, entries []NameEntry)) {
	n.mu.RLock()
	defer n.mu.RUnlock()
	for dir, d := range n.dirs {
		fn(dir, d.Entries)
	}
}

// Entries returns a copy of the cached entries recorded for dir without hitting the drive.
func (n *NameIndex) Entries(dir string) []NameEntry {
	n.mu.RLock()
	defer n.mu.RUnlock()
	d := n.dirs[cleanDir(dir)]
	if d == nil || len(d.Entries) == 0 {
		return nil
	}
	out := make([]NameEntry, len(d.Entries))
	copy(out, d.Entries)
	return out
}

func (n *NameIndex) dropTreeLocked(dir string) {
	if d := n.dirs[dir]; d != nil {
		n.total -= len(d.Entries)
		delete(n.dirs, dir)
		for _, e := range d.Entries {
			if e.Dir {
				n.dropTreeLocked(joinDir(dir, e.Name))
			}
		}
	}
}

// trimLocked forgets the folders listed longest ago until the index fits again.
func (n *NameIndex) trimLocked() {
	keys := make([]string, 0, len(n.dirs))
	for key := range n.dirs {
		keys = append(keys, key)
	}
	sort.Slice(keys, func(i, j int) bool { return n.dirs[keys[i]].At < n.dirs[keys[j]].At })
	for _, key := range keys {
		if n.total <= nameLimit*9/10 {
			break
		}
		n.total -= len(n.dirs[key].Entries)
		delete(n.dirs, key)
	}
}

// Fold makes names comparable: lower case, separators as spaces.
func Fold(s string) string {
	s = strings.ToLower(s)
	return strings.Map(func(r rune) rune {
		switch r {
		case '.', '_', '-', '[', ']', '(', ')', '【', '】', '（', '）', '·', '　':
			return ' '
		}
		return r
	}, s)
}

// Search finds objects whose names contain every word of the query, best
// first: whole-name and prefix matches, folders, then shorter names. allow
// filters folders (real paths) the asker may open.
func (n *NameIndex) Search(query string, limit int, allow func(dir string) bool) []NameHit {
	words := strings.Fields(Fold(query))
	if len(words) == 0 {
		return nil
	}
	n.mu.RLock()
	var hits []NameHit
	for parent, d := range n.dirs {
		var allowed *bool
		for _, e := range d.Entries {
			folded := e.fold
			score := 0
			for _, w := range words {
				i := strings.Index(folded, w)
				if i < 0 {
					score = -1
					break
				}
				if i == 0 {
					score += 3
				}
			}
			if score < 0 {
				continue
			}
			if allowed == nil {
				ok := allow(parent)
				allowed = &ok
			}
			if !*allowed {
				break
			}
			if folded == strings.Join(words, " ") {
				score += 6
			}
			if e.Dir {
				score += 2
			}
			hits = append(hits, NameHit{Parent: parent, NameEntry: e, score: score*1000 - len([]rune(e.Name))})
		}
	}
	n.mu.RUnlock()
	sort.Slice(hits, func(i, j int) bool { return hits[i].score > hits[j].score })
	if len(hits) > limit {
		hits = hits[:limit]
	}
	return hits
}

func cleanDir(dir string) string {
	if dir == "" {
		return "/"
	}
	if len(dir) > 1 {
		dir = strings.TrimRight(dir, "/")
	}
	return dir
}

func joinDir(dir, name string) string {
	if dir == "/" {
		return "/" + name
	}
	return dir + "/" + name
}

// save writes the index at most every 30 s. Listings arrive every few seconds
// while a WebDAV client walks the drive, so a debounce would never fire: a
// write already planned covers the changes after it.
func (n *NameIndex) save() {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.saveAt != nil {
		return
	}
	n.saveAt = time.AfterFunc(30*time.Second, func() {
		n.mu.Lock()
		n.saveAt = nil
		n.mu.Unlock()
		_ = os.MkdirAll(filepath.Dir(n.path), 0o700)
		tmp := n.path + ".tmp"
		f, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
		if err != nil {
			return
		}
		zw := gzip.NewWriter(f)
		n.mu.RLock()
		err = json.NewEncoder(zw).Encode(n.dirs)
		n.mu.RUnlock()
		if zw.Close() != nil || f.Close() != nil || err != nil {
			os.Remove(tmp)
			return
		}
		_ = os.Rename(tmp, n.path)
	})
}

// SeasonRevision reads only passive listings. A new process starts with an
// empty audit cache, so a loaded listing needs no persistent generation.
func (n *NameIndex) SeasonRevision(dir string) uint64 {
	n.mu.RLock()
	defer n.mu.RUnlock()
	d := n.dirs[cleanDir(dir)]
	if d == nil {
		return 0
	}
	rev := d.revision + 1
	for _, e := range d.Entries {
		if e.Dir {
			if child := n.dirs[joinDir(dir, e.Name)]; child != nil {
				rev = max(rev, child.revision+1)
			}
		}
	}
	return rev
}

// LastListing only inspects passive metadata; it never reads the drive.
func (n *NameIndex) LastListing(dir string) time.Time {
	n.mu.RLock()
	defer n.mu.RUnlock()
	if d := n.dirs[cleanDir(dir)]; d != nil {
		return time.Unix(d.At, 0)
	}
	return time.Time{}
}
