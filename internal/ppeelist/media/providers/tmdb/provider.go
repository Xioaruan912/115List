package tmdb

import (
	"context"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/core"
)

// SearchResult represents a normalized provider search hit.
type SearchResult struct {
	Kind           string
	ID             int
	Title          string
	Original       string
	Year           int
	Poster         string
	Backdrop       string
	Overview       string
	Rating         float64
	CollectionID   int
	CollectionName string
}

// Provider defines the rate-limited TMDB query contract consumed by media domain modules.
type Provider interface {
	Search(ctx context.Context, kind, query string, year int) ([]SearchResult, error)
	Details(ctx context.Context, kind string, id int) (*SearchResult, error)
	Collection(ctx context.Context, id int) (name string, partIDs []int, err error)
}

// MetadataKey builds the shared provider cache key for a work, season, or episode.
func MetadataKey(kind string, id, season, episode int, lang string) string {
	return core.ProviderMetaKey("tmdb", kind, id, season, episode, lang)
}
