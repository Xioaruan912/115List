package collection

import (
	"strings"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/classifier"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/core"
)

// KnownCollectionAliases maps curated shelf/collection names to known TMDB Collection IDs
// or canonical display titles so shelves like "漫威动画" are never mis-matched as single films.
var KnownCollectionAliases = map[string]int{
	"漫威动画": 747874,
}

// Detect reports whether folderName is a collection or category shelf directory.
func Detect(ctx core.ClassifyContext, folderName string) (isCollection bool, role core.NodeRole, aliasID int) {
	cls := classifier.Classify(ctx, core.EntryInput{Name: folderName, IsDir: true, IsDirKnown: true})
	if cls.Role != core.RoleCollectionDir && cls.Role != core.RoleCategoryDir {
		return false, cls.Role, 0
	}
	norm := strings.ToLower(strings.TrimSpace(folderName))
	if id, ok := KnownCollectionAliases[norm]; ok {
		return true, cls.Role, id
	}
	return true, cls.Role, 0
}
