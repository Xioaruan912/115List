package handles

import (
	"encoding/json"
	"testing"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
)

func TestToPosterOutIncludesGenres(t *testing.T) {
	out := toPosterOut(&ppeelist.Poster{
		Kind:   "movie",
		ID:     42,
		Title:  "星际穿越",
		Cat:    "movie",
		Genres: []string{"科幻", "剧情"},
	})
	if out == nil || len(out.Genres) != 2 || out.Genres[0] != "科幻" || out.Genres[1] != "剧情" {
		t.Fatalf("unexpected posterOut genres: %#v", out)
	}
	raw, err := json.Marshal(libraryItem{posterOut: out, Path: "/影视库/星际穿越 (2014)", At: 1720000000})
	if err != nil {
		t.Fatal(err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatal(err)
	}
	genres, ok := decoded["genres"].([]any)
	if !ok || len(genres) != 2 || genres[0] != "科幻" || genres[1] != "剧情" {
		t.Fatalf("expected serialized genres in libraryItem, got %#v", decoded["genres"])
	}
}

func TestLibraryPageNoTruncationOrTieLoss(t *testing.T) {
	keys := make([]libraryOrder, 5003)
	for i := range keys {
		keys[i] = libraryOrder{at: 1720000000000, kind: "movie", id: i + 1}
	}
	start, end, next := libraryPageBounds(len(keys), func(i int) libraryOrder { return keys[i] }, nil)
	if start != 0 || end != 5000 || next == "" {
		t.Fatalf("first page: %d %d %q", start, end, next)
	}
	cursor, ok := parseLibraryCursor(next)
	if !ok {
		t.Fatalf("invalid generated cursor: %s", next)
	}
	start, end, next = libraryPageBounds(len(keys), func(i int) libraryOrder { return keys[i] }, cursor)
	if start != 5000 || end != 5003 || next != "" {
		t.Fatalf("tail: %d %d %q", start, end, next)
	}
	if key, ok := parseLibraryCursor("bad"); ok || key != nil {
		t.Fatal("accepted malformed cursor")
	}
}

func TestLibraryPageStartsAfterIdentityEvenIfCursorTitleDisappeared(t *testing.T) {
	keys := []libraryOrder{
		{at: 200, kind: "movie", id: 7},
		{at: 100, kind: "movie", id: 1},
		{at: 100, kind: "movie", id: 3},
		{at: 100, kind: "tv", id: 1},
		{at: 90, kind: "movie", id: 1},
	}
	for i := 1; i < len(keys); i++ {
		if keys[i-1].compare(keys[i]) >= 0 {
			t.Fatal("unexpected title order")
		}
	}
	start, end, next := libraryPageBounds(len(keys), func(i int) libraryOrder { return keys[i] }, &libraryOrder{100, "movie", 2})
	if start != 2 || end != 5 || next != "" {
		t.Fatalf("%d %d %s", start, end, next)
	}
	if start, end, next := libraryPageBounds(0, nil, nil); start != 0 || end != 0 || next != "" {
		t.Fatal("empty catalogue")
	}
}
