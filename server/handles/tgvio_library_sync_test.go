package handles

import (
	"strconv"
	"testing"

	"github.com/OpenListTeam/OpenList/v4/internal/model"
)

func newLibraryHistory() *libraryHistory {
	return &libraryHistory{versions: make(map[string]libraryFingerprint)}
}

func syncTitle(kind string, id int) libraryItem {
	return libraryItem{posterOut: &posterOut{Kind: kind, ID: id, Title: strconv.Itoa(id)}, Path: "/movies/" + strconv.Itoa(id), At: 123}
}

func TestLibrarySyncTracksVisibleChanges(t *testing.T) {
	h := newLibraryHistory()
	scope := libraryScopeDigest(&model.User{ID: 1, BasePath: "/a\n/b"}, "", false)
	items := []libraryItem{syncTitle("movie", 1), syncTitle("movie", 2), syncTitle("tv", 1)}
	first := h.page(items, 0, 3, "", false, scope, "")
	if first.Base != "" || first.Revision == "" || len(first.Items) != 3 {
		t.Fatalf("initial: %+v", first)
	}
	same := h.page(items, 0, 3, "", false, scope, first.Revision)
	if same.Base != first.Revision || same.Revision != same.Base || same.Items == nil || len(same.Items) != 0 || same.Total != 3 {
		t.Fatalf("unchanged: %+v", same)
	}
	blur := h.page(items, 0, 3, "", true, scope, first.Revision)
	if len(blur.Items) != 0 || blur.Revision == blur.Base || !blur.Blur {
		t.Fatalf("blur: %+v", blur)
	}
	next := []libraryItem{items[0], syncTitle("movie", 3), items[2]}
	next[2].EpisodeCounts = []int{12}
	diff := h.page(next, 0, 3, "", true, scope, first.Revision)
	if diff.Base != first.Revision || len(diff.Items) != 2 || diff.Items[0].ID != 3 || diff.Items[1].Kind != "tv" || len(diff.Removed) != 1 || diff.Removed[0] != "movie/2" {
		t.Fatalf("add/remove/update: %+v", diff)
	}
	next[0].Places = []string{"/movies/1", "/b/1"}
	moved := h.page(next, 0, 3, "", true, scope, diff.Revision)
	if len(moved.Items) != 1 || moved.Items[0].ID != 1 {
		t.Fatalf("places: %+v", moved)
	}
	clear := h.page([]libraryItem{}, 0, 0, "", false, scope, moved.Revision)
	if clear.Total != 0 || len(clear.Removed) != 3 {
		t.Fatalf("cleared: %+v", clear)
	}
}

func TestLibrarySyncIsolatesUsersRootsAndProfiles(t *testing.T) {
	h := newLibraryHistory()
	user := model.User{ID: 2, BasePath: "/media\n/kids"}
	initial := libraryScopeDigest(&user, "", false)
	first := h.page([]libraryItem{syncTitle("movie", 1)}, 0, 1, "", false, initial, "")
	for _, scope := range []libraryDigest{
		libraryScopeDigest(&model.User{ID: 3, BasePath: user.BasePath}, "", false),
		libraryScopeDigest(&model.User{ID: 2, BasePath: "/kids"}, "", false),
		libraryScopeDigest(&user, "profile", false),
		libraryScopeDigest(&user, "", true),
	} {
		page := h.page([]libraryItem{syncTitle("movie", 2)}, 0, 1, "", false, scope, first.Revision)
		if page.Base != "" || len(page.Removed) > 0 || len(page.Items) != 1 {
			t.Fatalf("cross-scope delta: %+v", page)
		}
	}
}

func TestLibrarySyncFallsBackToStablePages(t *testing.T) {
	h := newLibraryHistory()
	scope := libraryDigest{}
	base := h.page([]libraryItem{}, 0, 0, "", false, scope, "")
	items := make([]libraryItem, libraryLimit+1)
	for i := range items {
		items[i] = syncTitle("movie", i+1)
	}
	first := h.page(items, 0, libraryLimit, "cursor", false, scope, base.Revision)
	second := h.page(items, libraryLimit, len(items), "", false, scope, "")
	if first.Base != "" || first.Next != "cursor" || len(first.Items) != libraryLimit || first.Revision != second.Revision || len(second.Items) != 1 {
		t.Fatal("large diff must fall back to paging")
	}
	for i := range maxLibraryHistoryVersions {
		h.page([]libraryItem{syncTitle("tv", i+1)}, 0, 1, "", false, scope, "")
	}
	if len(h.order) > maxLibraryHistoryVersions || h.lookup(first.Revision, scope) != nil {
		t.Fatal("old version not evicted")
	}
	refetch := h.page([]libraryItem{syncTitle("movie", 1)}, 0, 1, "", false, scope, first.Revision)
	if refetch.Base != "" || len(refetch.Items) != 1 {
		t.Fatal("eviction requires complete page")
	}
}
