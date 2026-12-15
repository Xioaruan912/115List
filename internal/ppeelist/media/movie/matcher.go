package movie

import (
	"context"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/providers/tmdb"
)

// Match searches for a movie using parsed metadata.
func Match(ctx context.Context, p tmdb.Provider, parsed ParsedMovie) (*tmdb.SearchResult, error) {
	if p == nil {
		return nil, nil
	}
	if parsed.TMDBID > 0 {
		return p.Details(ctx, "movie", parsed.TMDBID)
	}
	if parsed.Query == "" {
		return nil, nil
	}
	hits, err := p.Search(ctx, "movie", parsed.Query, parsed.Year)
	if err != nil || len(hits) == 0 {
		return nil, err
	}
	return &hits[0], nil
}
