package classifier

import "github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/core"

// Classification is the single authoritative output of media/classifier.
type Classification struct {
	Role           core.NodeRole
	MediaTypeHint  core.MediaType
	Season         int
	Episode        int
	IssueDate      string
	ExplicitTMDBID int
	ExplicitIMDbID string
	Confidence     int // 0..100
	Reason         string
}
