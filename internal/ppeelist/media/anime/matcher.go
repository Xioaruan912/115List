package anime

import (
	"context"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/providers/tmdb"
)

// Match resolves an anime film or series on TMDB.
func Match(ctx context.Context, p tmdb.Provider, parsed ParsedAnime, year int) (*tmdb.SearchResult, error) {
	if p == nil || parsed.Query == "" {
		return nil, nil
	}
	kind := "tv"
	if parsed.IsFilm {
		kind = "movie"
	}
	hits, err := p.Search(ctx, kind, parsed.Query, year)
	if err != nil || len(hits) == 0 {
		return nil, err
	}
	return &hits[0], nil
}
