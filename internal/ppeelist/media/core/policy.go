package core

// ActionPolicy defines what downstream subsystems are allowed to do for a classified node.
type ActionPolicy struct {
	AllowWorkPosterLookup bool
	EnterLibrary          bool
	FetchEpisodeStill     bool
	AllowAutoOrganize     bool
	ReportUnmatchedWork   bool
}

// PolicyFor returns the canonical operational policy for a classified role and confidence (0..100).
func PolicyFor(role NodeRole, confidence int) ActionPolicy {
	switch role {
	case RoleWork:
		return ActionPolicy{
			AllowWorkPosterLookup: true,
			EnterLibrary:          true,
			AllowAutoOrganize:     confidence >= 60,
			ReportUnmatchedWork:   true,
		}
	case RoleSeason:
		return ActionPolicy{
			AllowWorkPosterLookup: true,
			EnterLibrary:          true,
			AllowAutoOrganize:     confidence >= 60,
			ReportUnmatchedWork:   false, // season folders report as season conflict, not standalone work
		}
	case RoleVersion:
		return ActionPolicy{
			AllowWorkPosterLookup: true,
			EnterLibrary:          false,
			AllowAutoOrganize:     confidence >= 60,
			ReportUnmatchedWork:   false,
		}
	case RoleEpisode, RoleSpecial, RoleIssue:
		return ActionPolicy{
			AllowWorkPosterLookup: false,
			EnterLibrary:          false,
			FetchEpisodeStill:     true,
			AllowAutoOrganize:     confidence >= 55,
			ReportUnmatchedWork:   false,
		}
	case RoleCollectionDir, RoleCategoryDir:
		return ActionPolicy{
			AllowWorkPosterLookup: false, // handled by collection/mosaic resolver, never single-movie search
			EnterLibrary:          false,
			AllowAutoOrganize:     false,
			ReportUnmatchedWork:   false,
		}
	case RoleAuxDir, RoleAuxFile:
		return ActionPolicy{
			AllowWorkPosterLookup: false,
			EnterLibrary:          false,
			FetchEpisodeStill:     false,
			AllowAutoOrganize:     false,
			ReportUnmatchedWork:   false,
		}
	default:
		return ActionPolicy{
			AllowWorkPosterLookup: true,
			EnterLibrary:          false,
			AllowAutoOrganize:     false, // low confidence / unknown must not auto-rename or move
			ReportUnmatchedWork:   true,
		}
	}
}
