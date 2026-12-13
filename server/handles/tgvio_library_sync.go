package handles

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"sort"
	"strconv"
	"sync"

	"github.com/OpenListTeam/OpenList/v4/internal/model"
)

// Only opaque content digests and title IDs survive a request. Every response,
// including an empty diff, is computed AFTER applying the current permissions,
// visible roots, private exclusions and profile filters. Never reuse card data.
type libraryDigest = [sha256.Size]byte

type libraryFingerprint struct {
	scope libraryDigest
	rows  map[string]libraryDigest
}

type libraryHistory struct {
	mu       sync.Mutex
	versions map[string]libraryFingerprint
	order    []string
	rows     int
}

var libraryVersions = &libraryHistory{versions: make(map[string]libraryFingerprint)}

const (
	maxLibraryHistoryRows     = 100_000
	maxLibraryHistoryVersions = 32
)

func libraryScopeDigest(user *model.User, profile string, onlyKids bool) libraryDigest {
	raw, _ := json.Marshal([]any{user.ID, user.Role, user.Permission, user.BasePath, profile, onlyKids})
	return sha256.Sum256(raw)
}

func (h *libraryHistory) lookup(revision string, scope libraryDigest) map[string]libraryDigest {
	h.mu.Lock()
	defer h.mu.Unlock()
	if cached, ok := h.versions[revision]; ok && cached.scope == scope {
		return cached.rows // immutable, even after eviction
	}
	return nil
}

func (h *libraryHistory) remember(revision string, snapshot libraryFingerprint) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if _, ok := h.versions[revision]; ok || len(snapshot.rows) > maxLibraryHistoryRows {
		return
	}
	for len(h.order) >= maxLibraryHistoryVersions || h.rows+len(snapshot.rows) > maxLibraryHistoryRows {
		old := h.order[0]
		h.order = h.order[1:]
		h.rows -= len(h.versions[old].rows)
		delete(h.versions, old)
	}
	h.rows += len(snapshot.rows)
	h.order = append(h.order, revision)
	h.versions[revision] = snapshot
}

type libraryPage struct {
	Items    []libraryItem `json:"items"`
	Blur     bool          `json:"blur"`
	Next     string        `json:"next_cursor"`
	Revision string        `json:"revision,omitempty"`
	Base     string        `json:"base,omitempty"`
	Removed  []string      `json:"removed,omitempty"`
	Total    int           `json:"total"`
}

// The hash covers exactly what the client sees, including metadata-only changes,
// moves, multiple places and cached media details. Reuse the encoding buffer so
// comparison needs neither a full JSON copy nor a second catalogue in memory.
func (h *libraryHistory) page(items []libraryItem, start, end int, next string, blur bool, scope libraryDigest, since string) libraryPage {
	full := libraryPage{Items: items[start:end], Blur: blur, Next: next, Total: len(items)}
	hash := sha256.New()
	hash.Write(scope[:])
	if blur {
		hash.Write([]byte{1})
	} else {
		hash.Write([]byte{0})
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	digests := make([]libraryDigest, len(items))
	for i := range items {
		buf.Reset()
		if err := enc.Encode(&items[i]); err != nil {
			return full
		}
		digests[i] = sha256.Sum256(buf.Bytes())
		hash.Write(digests[i][:])
	}
	full.Revision = hex.EncodeToString(hash.Sum(nil))
	if start != 0 {
		return full
	}
	diff := libraryPage{Items: []libraryItem{}, Base: since, Revision: full.Revision, Blur: blur, Total: len(items)}
	if since == full.Revision {
		return diff
	}
	if len(items) > maxLibraryHistoryRows {
		return full
	}
	prev := h.lookup(since, scope)
	rows := make(map[string]libraryDigest, len(items))
	for i, digest := range digests {
		key := items[i].Kind + "/" + strconv.Itoa(items[i].ID)
		rows[key] = digest
		if prev != nil && prev[key] != digest && len(diff.Items) < libraryLimit {
			diff.Items = append(diff.Items, items[i])
		}
	}
	h.remember(full.Revision, libraryFingerprint{scope, rows})
	if prev == nil || len(diff.Items) >= libraryLimit {
		return full
	}
	for key := range prev {
		if _, ok := rows[key]; !ok {
			diff.Removed = append(diff.Removed, key)
			if len(diff.Items)+len(diff.Removed) >= libraryLimit {
				return full
			}
		}
	}
	sort.Strings(diff.Removed)
	return diff
}
