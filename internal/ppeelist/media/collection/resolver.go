package collection

import (
	"context"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/core"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/providers/tmdb"
)

// ResolvedCollection describes a collection/category shelf directory.
type ResolvedCollection struct {
	Role           core.NodeRole
	CollectionID   int
	DisplayName    string
	MemberPosters  []string
	UseChildMosaic bool
}

// Resolve builds collection metadata from known alias IDs or child posters without
// ever falling back to single-movie search.
func Resolve(ctx context.Context, p tmdb.Provider, ctxInfo core.ClassifyContext, folderName string, childPosters []string) *ResolvedCollection {
	ok, role, aliasID := Detect(ctxInfo, folderName)
	if !ok {
		return nil
	}
	out := &ResolvedCollection{
		Role:           role,
		CollectionID:   aliasID,
		DisplayName:    folderName,
		MemberPosters:  append([]string(nil), childPosters...),
		UseChildMosaic: len(childPosters) > 0,
	}
	if aliasID > 0 && p != nil {
		if name, _, err := p.Collection(ctx, aliasID); err == nil && name != "" {
			out.DisplayName = name
		}
	}
	return out
}
