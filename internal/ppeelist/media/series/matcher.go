package series

import (
	"context"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/providers/tmdb"
)

// Match resolves a TV series work via explicit TMDB ID or provider search.
func Match(ctx context.Context, p tmdb.Provider, parsed ParsedSeries) (*tmdb.SearchResult, error) {
	if p == nil {
		return nil, nil
	}
	if parsed.TMDBID > 0 {
		return p.Details(ctx, "tv", parsed.TMDBID)
	}
	if parsed.Query == "" {
		return nil, nil
	}
	hits, err := p.Search(ctx, "tv", parsed.Query, parsed.Year)
	if err != nil || len(hits) == 0 {
		return nil, err
	}
	return &hits[0], nil
}
