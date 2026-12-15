package ppeelist

import (
	"slices"
	"testing"
)

func TestEpisodeCounts(t *testing.T) {
	seasons := []SeasonInfo{{Season: 1, Episodes: 12}, {Season: 2, Episodes: 6}, {Season: 0, Episodes: 2}}
	if got := episodeCounts(seasons); !slices.Equal(got, []int{12, 6}) {
		t.Fatalf("regular seasons: %v", got)
	}
	for _, invalid := range [][]SeasonInfo{nil, seasons[1:], seasons[2:], {{Season: 1}}, {{Season: 1, Episodes: 10}, {Season: 3, Episodes: 9}}} {
		if got := episodeCounts(invalid); got != nil {
			t.Fatalf("expected unknown count for %v, got %v", invalid, got)
		}
	}
}
