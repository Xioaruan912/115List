package handles

import (
	"cmp"
	"fmt"
	"sort"
	"strconv"
	"strings"
)

// Bound each response, not the user's entire catalogue. Kind and TMDB ID
// disambiguate even thousands of titles imported at the same timestamp.
const libraryLimit = 5000

type libraryOrder struct {
	at   int64
	kind string
	id   int
}

func (a libraryOrder) compare(b libraryOrder) int {
	if c := cmp.Compare(b.at, a.at); c != 0 {
		return c
	}
	if c := cmp.Compare(a.kind, b.kind); c != 0 {
		return c
	}
	return cmp.Compare(a.id, b.id)
}

func parseLibraryCursor(s string) (*libraryOrder, bool) {
	if s == "" {
		return nil, true
	}
	p := strings.SplitN(s, ".", 3)
	if len(p) != 3 || (p[1] != "movie" && p[1] != "tv") {
		return nil, false
	}
	at, err := strconv.ParseInt(p[0], 10, 64)
	id, errID := strconv.Atoi(p[2])
	if err != nil || errID != nil || id <= 0 {
		return nil, false
	}
	return &libraryOrder{at, p[1], id}, true
}

func libraryPageBounds(n int, key func(int) libraryOrder, cursor *libraryOrder) (start, end int, next string) {
	if cursor != nil {
		start = sort.Search(n, func(i int) bool { return key(i).compare(*cursor) > 0 })
	}
	end = min(start+libraryLimit, n)
	if end < n {
		k := key(end - 1)
		next = fmt.Sprintf("%d.%s.%d", k.at, k.kind, k.id)
	}
	return
}
