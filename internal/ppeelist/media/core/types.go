package core

// MediaSpace isolates ordinary library records from private or share scopes.
type MediaSpace string

const (
	SpaceOrdinary     MediaSpace = "ordinary"
	SpacePrivateLong  MediaSpace = "private_long"
	SpacePrivateShort MediaSpace = "private_short"
	SpaceShare        MediaSpace = "share"
)

// MediaType identifies the top-level media domain of a work.
type MediaType string

const (
	TypeMovie       MediaType = "movie"
	TypeSeries      MediaType = "series"
	TypeVariety     MediaType = "variety"
	TypeAnime       MediaType = "anime"
	TypeDocumentary MediaType = "documentary"
	TypeCollection  MediaType = "collection"
	TypeUnknown     MediaType = "unknown"
)

// NodeRole classifies what an entry represents in the content hierarchy.
type NodeRole string

const (
	RoleWork          NodeRole = "work"
	RoleVersion       NodeRole = "version"
	RoleSeason        NodeRole = "season"
	RoleEpisode       NodeRole = "episode"
	RoleSpecial       NodeRole = "special"
	RoleIssue         NodeRole = "issue"
	RoleCollectionDir NodeRole = "collection_dir"
	RoleCategoryDir   NodeRole = "category_dir"
	RoleAuxDir        NodeRole = "aux_dir"
	RoleAuxFile       NodeRole = "aux_file"
	RoleUnknown       NodeRole = "unknown"
)

// MatchSource records how a recognition decision was produced.
// Higher rank always protects against overwrite by lower rank.
type MatchSource string

const (
	SourceManual            MatchSource = "manual"
	SourceExplicitTag       MatchSource = "explicit_tag"
	SourceInheritedVerified MatchSource = "inherited_verified"
	SourceAuto              MatchSource = "auto"
)

// Rank returns precedence order (higher wins).
func (s MatchSource) Rank() int {
	switch s {
	case SourceManual:
		return 400
	case SourceExplicitTag:
		return 300
	case SourceInheritedVerified:
		return 200
	case SourceAuto:
		return 100
	default:
		return 0
	}
}

// EntryInput carries structural metadata of one file or directory without
// forcing extra storage listings.
type EntryInput struct {
	Name       string `json:"name"`
	IsDir      bool   `json:"is_dir"`
	IsDirKnown bool   `json:"is_dir_known,omitempty"`
	Size       int64  `json:"size,omitempty"`
}

// WorkType preserves the provider format (movie/tv) independently of genre.
func WorkType(kind, category string, fallback MediaType) MediaType {
	switch category {
	case "anime":
		return TypeAnime
	case "documentary":
		return TypeDocumentary
	case "variety":
		if kind == "tv" {
			return TypeVariety
		}
	}
	switch kind {
	case "movie":
		return TypeMovie
	case "tv":
		return TypeSeries
	}
	return fallback
}
