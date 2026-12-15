package artwork

import "github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/core"

// Resolve decides the highest-priority artwork for any (mediaType, role) combination.
func Resolve(mediaType core.MediaType, role core.NodeRole, c Candidates) Decision {
	switch role {
	case core.RoleAuxDir, core.RoleAuxFile:
		return Decision{Kind: "folder_icon"}
	case core.RoleEpisode, core.RoleSpecial:
		return ResolveEpisode(c)
	case core.RoleIssue:
		return ResolveVarietyIssue(c)
	case core.RoleCollectionDir, core.RoleCategoryDir:
		if c.ManualPoster != "" {
			return Decision{Kind: "poster", URL: c.ManualPoster}
		}
		if c.CollectionPoster != "" {
			return Decision{Kind: "poster", URL: c.CollectionPoster}
		}
		if len(c.ChildPosters) > 0 {
			limit := len(c.ChildPosters)
			if limit > 4 {
				limit = 4
			}
			return Decision{Kind: "mosaic", Mosaic: append([]string(nil), c.ChildPosters[:limit]...)}
		}
		return Decision{Kind: "folder_icon"}
	case core.RoleSeason:
		if c.ManualPoster != "" {
			return Decision{Kind: "poster", URL: c.ManualPoster}
		}
		if c.SeasonPoster != "" {
			return Decision{Kind: "poster", URL: c.SeasonPoster}
		}
		if c.SeriesPoster != "" {
			return Decision{Kind: "poster", URL: c.SeriesPoster}
		}
		return Decision{Kind: "folder_icon"}
	}

	if mediaType == core.TypeMovie {
		if c.ManualPoster != "" {
			return Decision{Kind: "poster", URL: c.ManualPoster}
		}
		if c.MoviePoster != "" {
			return Decision{Kind: "poster", URL: c.MoviePoster}
		}
		if c.LocalCover != "" {
			return Decision{Kind: "poster", URL: c.LocalCover}
		}
		return Decision{Kind: "folder_icon"}
	}

	if c.ManualPoster != "" {
		return Decision{Kind: "poster", URL: c.ManualPoster}
	}
	if c.SeriesPoster != "" {
		return Decision{Kind: "poster", URL: c.SeriesPoster}
	}
	return Decision{Kind: "folder_icon"}
}
