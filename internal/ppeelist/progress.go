package ppeelist

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"
)

// Where each user left off in each video, kept on the server so a film started
// on the phone resumes on the laptop. Clients merge entry by entry: the newer
// one wins, and a finished video stays as a "done" entry (so another device
// learns it is finished instead of resuming it). One JSON file in
// <data>/tgvio/progress.json, written a moment after the last change.

// WatchEntry is one video's position, by the path the user sees.
type WatchEntry struct {
	Time     float64 `json:"time"`
	Duration float64 `json:"duration"`
	At       int64   `json:"at"` // milliseconds since the epoch
	Done     bool    `json:"done,omitempty"`
	Via      string  `json:"via,omitempty"`    // e.g. "SenPlayer", "VidHub", "Emby", "WebDAV"
	Approx   bool    `json:"approx,omitempty"` // true when inferred passively from /dav or /d/ 302
}

const watchPerUser = 2000

type WatchStore struct {
	path     string
	profPath string
	mu       sync.Mutex
	users    map[uint]map[string]WatchEntry
	profiles map[uint]map[string]map[string]WatchEntry // user -> profileID -> path -> entry
	saveAt   *time.Timer
}

var (
	watchOnce     sync.Once
	watchInstance *WatchStore
)

// Watching returns the process-wide progress store rooted in the data directory.
func Watching(dataDir string) *WatchStore {
	watchOnce.Do(func() {
		s := &WatchStore{
			path:     DataDir(dataDir, "progress.json"),
			profPath: DataDir(dataDir, "progress_profiles.json"),
			users:    map[uint]map[string]WatchEntry{},
			profiles: map[uint]map[string]map[string]WatchEntry{},
		}
		if raw, err := os.ReadFile(s.path); err == nil {
			_ = json.Unmarshal(raw, &s.users)
		}
		if raw, err := os.ReadFile(s.profPath); err == nil {
			_ = json.Unmarshal(raw, &s.profiles)
		}
		watchInstance = s
	})
	return watchInstance
}

func (s *WatchStore) bucketLocked(user uint, profileID string, create bool) map[string]WatchEntry {
	if profileID == "" {
		m := s.users[user]
		if m == nil && create {
			m = map[string]WatchEntry{}
			s.users[user] = m
		}
		return m
	}
	if s.profiles == nil {
		if !create {
			return nil
		}
		s.profiles = map[uint]map[string]map[string]WatchEntry{}
	}
	byProf := s.profiles[user]
	if byProf == nil {
		if !create {
			return nil
		}
		byProf = map[string]map[string]WatchEntry{}
		s.profiles[user] = byProf
	}
	m := byProf[profileID]
	if m == nil && create {
		m = map[string]WatchEntry{}
		byProf[profileID] = m
	}
	return m
}

// All returns a copy of a user's primary-profile entries.
func (s *WatchStore) All(user uint) map[string]WatchEntry {
	return s.AllForProfile(user, "")
}

// AllForProfile returns a copy of a profile's entries (profileID "" means primary).
func (s *WatchStore) AllForProfile(user uint, profileID string) map[string]WatchEntry {
	s.mu.Lock()
	defer s.mu.Unlock()
	src := s.bucketLocked(user, profileID, false)
	out := make(map[string]WatchEntry, len(src))
	for path, entry := range src {
		out[path] = entry
	}
	return out
}

// Merge takes a client's entries for the primary profile.
func (s *WatchStore) Merge(user uint, items map[string]WatchEntry) map[string]WatchEntry {
	return s.MergeForProfile(user, "", items)
}

// MergeForProfile merges entries for a specific profile (newer wins).
func (s *WatchStore) MergeForProfile(user uint, profileID string, items map[string]WatchEntry) map[string]WatchEntry {
	merged, _ := s.MergeForProfileAccepted(user, profileID, items)
	return merged
}

// MergeForProfileAccepted also reports updates admitted under the same lock as
// the merge. Retried or stale client updates must not repeat external side effects.
func (s *WatchStore) MergeForProfileAccepted(user uint, profileID string, items map[string]WatchEntry) (map[string]WatchEntry, map[string]WatchEntry) {
	now := time.Now().UnixMilli()
	s.mu.Lock()
	mine := s.bucketLocked(user, profileID, true)
	accepted := make(map[string]WatchEntry)
	for path, entry := range items {
		if path == "" || len(path) > 2048 || entry.Duration <= 0 || entry.Time < 0 {
			continue
		}
		if entry.At > now {
			entry.At = now
		}
		if cur, ok := mine[path]; ok {
			if entry.Approx && !entry.Done {
				if entry.At <= cur.At {
					continue
				}
				if cur.Done {
					// Passive reopen of an already watched item refreshes activity without unmarking done.
					updated := cur
					updated.At = entry.At
					mine[path] = updated
					accepted[path] = updated
					continue
				}
				if !cur.Approx && cur.Time >= 15 {
					// Never let a passive /dav or /d/ hit regress an exact Web/Emby/Trakt pause timestamp.
					updated := cur
					updated.At = entry.At
					if entry.Via != "" {
						updated.Via = entry.Via
					}
					mine[path] = updated
					accepted[path] = updated
					continue
				}
				if cur.Approx && entry.Time < cur.Time {
					entry.Time = cur.Time
				}
				if entry.Duration < cur.Duration {
					entry.Duration = cur.Duration
				}
			} else if cur.At >= entry.At {
				// Allow an exact update arriving in the same second to upgrade a passive approx mark.
				if !(cur.Approx && !entry.Approx && entry.At >= cur.At-1000) {
					continue
				}
			}
		}
		mine[path] = entry
		accepted[path] = entry
	}
	changed := len(accepted) != 0
	if len(mine) > watchPerUser {
		paths := make([]string, 0, len(mine))
		for path := range mine {
			paths = append(paths, path)
		}
		sort.Slice(paths, func(i, j int) bool { return mine[paths[i]].At < mine[paths[j]].At })
		for _, path := range paths[:len(mine)-watchPerUser] {
			delete(mine, path)
			delete(accepted, path)
		}
	}
	out := make(map[string]WatchEntry, len(mine))
	for path, entry := range mine {
		out[path] = entry
	}
	s.mu.Unlock()
	if changed {
		s.save()
	}
	return out, accepted
}

// ForceSetForProfile writes an explicit state transition (for example, Emby
// "mark unwatched") even when an older entry was marked Done.
func (s *WatchStore) ForceSetForProfile(user uint, profileID, path string, entry WatchEntry) (WatchEntry, bool) {
	if path == "" || len(path) > 2048 || entry.Duration <= 0 || entry.Time < 0 {
		return WatchEntry{}, false
	}
	now := time.Now().UnixMilli()
	if entry.At <= 0 || entry.At > now {
		entry.At = now
	}
	s.mu.Lock()
	mine := s.bucketLocked(user, profileID, true)
	mine[path] = entry
	s.mu.Unlock()
	s.save()
	return entry, true
}

// DeletePaths removes entries for the given shown paths from the primary profile.
func (s *WatchStore) DeletePaths(user uint, paths []string) int {
	return s.DeletePathsForProfile(user, "", paths)
}

// DeletePathsForProfile removes entries for the given shown paths from a profile.
func (s *WatchStore) DeletePathsForProfile(user uint, profileID string, paths []string) int {
	if len(paths) == 0 {
		return 0
	}
	s.mu.Lock()
	mine := s.bucketLocked(user, profileID, false)
	removed := 0
	if mine != nil {
		for _, p := range paths {
			if _, ok := mine[p]; ok {
				delete(mine, p)
				removed++
			}
		}
	}
	s.mu.Unlock()
	if removed > 0 {
		s.save()
	}
	return removed
}

// ClearProfile deletes all stored progress entries for a sub-profile.
func (s *WatchStore) ClearProfile(user uint, profileID string) {
	if profileID == "" {
		return
	}
	s.mu.Lock()
	changed := false
	if s.profiles != nil && s.profiles[user] != nil {
		if _, ok := s.profiles[user][profileID]; ok {
			delete(s.profiles[user], profileID)
			changed = true
		}
	}
	s.mu.Unlock()
	if changed {
		s.save()
	}
}

func (s *WatchStore) save() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.saveAt != nil {
		s.saveAt.Stop()
	}
	s.saveAt = time.AfterFunc(2*time.Second, func() {
		s.mu.Lock()
		raw, err := json.Marshal(s.users)
		var profRaw []byte
		var profErr error
		if s.profPath != "" && len(s.profiles) > 0 {
			profRaw, profErr = json.Marshal(s.profiles)
		}
		s.mu.Unlock()
		if err == nil {
			_ = os.MkdirAll(filepath.Dir(s.path), 0o700)
			tmp := s.path + ".tmp"
			if os.WriteFile(tmp, raw, 0o600) == nil {
				_ = os.Rename(tmp, s.path)
			}
		}
		if s.profPath != "" && profErr == nil && profRaw != nil {
			_ = os.MkdirAll(filepath.Dir(s.profPath), 0o700)
			tmp := s.profPath + ".tmp"
			if os.WriteFile(tmp, profRaw, 0o600) == nil {
				_ = os.Rename(tmp, s.profPath)
			}
		}
	})
}
