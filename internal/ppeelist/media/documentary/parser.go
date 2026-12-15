package documentary

import (
	"context"
	"strings"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/classifier"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/providers/tmdb"
)

// ParsedDocumentary represents either a single documentary film or a docuseries.
type ParsedDocumentary struct {
	Query    string
	IsSeries bool
	Season   int
}

// Parse classifies a documentary name into single film vs episodic series.
func Parse(name string) ParsedDocumentary {
	season := classifier.ExtractSeason(name)
	isEp := classifier.SingleEpisodeRe.MatchString(name)
	return ParsedDocumentary{
		Query:    strings.TrimSpace(classifier.MediaExtRe.ReplaceAllString(name, "")),
		IsSeries: season > 0 || isEp,
		Season:   season,
	}
}

// Match searches TMDB as tv (for docuseries) or movie (for feature documentary).
func Match(ctx context.Context, p tmdb.Provider, parsed ParsedDocumentary, year int) (*tmdb.SearchResult, error) {
	if p == nil || parsed.Query == "" {
		return nil, nil
	}
	kind := "movie"
	if parsed.IsSeries {
		kind = "tv"
	}
	hits, err := p.Search(ctx, kind, parsed.Query, year)
	if err != nil || len(hits) == 0 {
		return nil, err
	}
	return &hits[0], nil
}
