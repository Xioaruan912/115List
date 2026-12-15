package variety

import (
	"context"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/providers/tmdb"
)

// Match resolves a variety show on TMDB TV.
func Match(ctx context.Context, p tmdb.Provider, showTitle string, year int) (*tmdb.SearchResult, error) {
	if p == nil || showTitle == "" {
		return nil, nil
	}
	hits, err := p.Search(ctx, "tv", showTitle, year)
	if err != nil || len(hits) == 0 {
		return nil, err
	}
	return &hits[0], nil
}
