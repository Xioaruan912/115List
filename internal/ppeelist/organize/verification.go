// Package organize contains drive-independent scheduling and verification policy.
// The media layer supplies resolved identities. No filename matching belongs here.
package organize

import (
	"fmt"
	"sort"
	"strings"
)

type Report struct {
	Videos        int      `json:"videos"`
	Bytes         int64    `json:"bytes"`
	Episodes      int      `json:"episodes"`
	Copies        int      `json:"copies,omitempty"`
	Aired         int      `json:"aired,omitempty"`
	Missing       int      `json:"missing,omitempty"`
	MissingLabels []string `json:"missing_labels,omitempty"`
	Versions      int      `json:"versions"`
	Sidecars      int      `json:"sidecars"`
	Extras        int      `json:"extras"`
	Gaps          []string `json:"gaps,omitempty"`
	Changes       int      `json:"changes"`
	Verified      bool     `json:"verified"`
}

type Track struct {
	Kind                     string
	ID, Season, Episode, End int
	Part                     string
}
type fingerprint struct {
	Track
	Size int64
}
type Inventory struct {
	Report
	files   map[fingerprint]int
	tracks  map[Track]bool
	digests map[digestKey]bool
}

// Include multiplicity: two encodes of equal length must not collapse into one.
func (s *Inventory) Add(t Track, size int64) {
	if s.files == nil {
		s.files = make(map[fingerprint]int)
		s.tracks = make(map[Track]bool)
	}
	s.files[fingerprint{t, size}]++
	if t.Kind == "sidecar" {
		s.Sidecars++
		return
	}
	s.Videos++
	s.Bytes += size
	if t.Kind == "extra" {
		s.Extras++
		return
	}
	if t.ID > 0 && s.tracks[t] && (t.Kind == "movie" || t.Episode > 0) {
		s.Versions++
	}
	s.tracks[t] = true
}

func (s Inventory) Preserves(before Inventory) bool {
	for key, n := range before.files {
		if s.files[key] < n {
			return false
		}
	}
	return true
}

// Report observed gaps only. Do not call future or unaired episodes missing.
func (s Inventory) Summary() Report {
	r := s.Report
	groups := map[Track]map[int]bool{}
	seasons := map[int]map[int]bool{}
	for t := range s.tracks {
		if t.Episode <= 0 || t.Episode > 2000 || t.Season <= 0 || t.Kind != "tv" {
			continue
		}
		ep, end := t.Episode, t.End
		t.Episode, t.End, t.Part = 0, 0, ""
		if groups[t] == nil {
			groups[t] = map[int]bool{}
		}
		for i := ep; i <= min(max(ep, end), 2000); i++ {
			groups[t][i] = true
		}
		if seasons[t.ID] == nil {
			seasons[t.ID] = map[int]bool{}
		}
		seasons[t.ID][t.Season] = true
	}
	for _, ss := range seasons {
		low, high := 1000, 0
		for n := range ss {
			low, high = min(low, n), max(high, n)
		}
		for n := low + 1; n < high && n <= 200; n++ {
			if !ss[n] {
				r.Gaps = append(r.Gaps, fmt.Sprintf("S%02d", n))
			}
		}
	}
	for t, numbers := range groups {
		eps := make([]int, 0, len(numbers))
		for n := range numbers {
			eps = append(eps, n)
		}
		r.Episodes += len(eps)
		sort.Ints(eps)
		last := 0
		for _, ep := range eps {
			if ep > last+1 {
				text := fmt.Sprintf("S%02dE%02d", t.Season, last+1)
				if ep > last+2 {
					text += fmt.Sprintf("–%02d", ep-1)
				}
				r.Gaps = append(r.Gaps, text)
			}
			last = ep
		}
	}
	sort.Strings(r.Gaps)
	if len(r.Gaps) > 20 {
		r.Gaps = r.Gaps[:20]
	}
	return r
}

func SafeTarget(name string) bool {
	return name != "" && name != "." && name != ".." && !strings.ContainsAny(name, "/\\\x00")
}

type digestKey struct {
	fingerprint
	hash string
}

// Count byte-identical files independently of additional editions. A digest
// is supplied by storage, never computed by downloading a video.
func (s *Inventory) AddVideo(t Track, size int64, hash string) {
	prev := s.Versions
	s.Add(t, size)
	if t.ID <= 0 || size <= 0 || hash == "" {
		return
	}
	if s.digests == nil {
		s.digests = map[digestKey]bool{}
	}
	key := digestKey{fingerprint{t, size}, hash}
	if s.digests[key] {
		s.Copies++
		s.Versions = prev
	}
	s.digests[key] = true
}
