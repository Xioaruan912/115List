package repository

import "github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/core"

// InstanceRecord stores path-scoped recognition state and full poster snapshot
// for a single file or directory so identical names in different folders survive
// restarts independently.
type InstanceRecord struct {
	Key            string           `json:"key"`
	Space          core.MediaSpace  `json:"space"`
	Dir            string           `json:"dir"`
	Name           string           `json:"name"`
	Role           core.NodeRole    `json:"role"`
	MediaType      core.MediaType   `json:"media_type"`
	Source         core.MatchSource `json:"source"`
	Confidence     int              `json:"confidence,omitempty"`
	Kind           string           `json:"kind,omitempty"`
	ID             int              `json:"id,omitempty"`
	Season         int              `json:"season,omitempty"`
	Title          string           `json:"title,omitempty"`
	Original       string           `json:"original,omitempty"`
	Year           int              `json:"year,omitempty"`
	Poster         string           `json:"poster,omitempty"`
	Backdrop       string           `json:"backdrop,omitempty"`
	Overview       string           `json:"overview,omitempty"`
	Rating         float64          `json:"rating,omitempty"`
	Rev            int              `json:"rev,omitempty"`
	Cat            string           `json:"cat,omitempty"`
	Genres         []string         `json:"genres,omitempty"`
	GenresKnown    bool             `json:"genres_known,omitempty"`
	Region         string           `json:"region,omitempty"`
	RegionKnown    bool             `json:"region_known,omitempty"`
	Studios        []string         `json:"studios,omitempty"`
	StudiosKnown   bool             `json:"studios_known,omitempty"`
	Collection     int              `json:"collection,omitempty"`
	CollectionName string           `json:"collection_name,omitempty"`
	Runtime        int              `json:"runtime,omitempty"`
	Certification  string           `json:"certification,omitempty"`
	People         []string         `json:"people,omitempty"`
	Aliases        []string         `json:"aliases,omitempty"`
	SeriesStatus   string           `json:"series_status,omitempty"`
	TotalSeasons   int              `json:"total_seasons,omitempty"`
	TotalEpisodes  int              `json:"total_episodes,omitempty"`
	None           bool             `json:"none,omitempty"`
	Ignored        bool             `json:"ignored,omitempty"`
	Manual         bool             `json:"manual,omitempty"`
	IssueKind      string           `json:"issue_kind,omitempty"`
	Reason         string           `json:"reason,omitempty"`
	At             int64            `json:"at"`
}
