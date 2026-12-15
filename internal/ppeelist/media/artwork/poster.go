package artwork

// Candidates holds available artwork URLs/paths for an entity.
type Candidates struct {
	ManualPoster     string
	MoviePoster      string
	SeriesPoster     string
	SeasonPoster     string
	CollectionPoster string
	LocalCover       string
	EpisodeStill     string
	IssueStill       string
	VideoThumb       string
	SeriesBackdrop   string
	ShowBackdrop     string
	ChildPosters     []string
}

// Decision describes the chosen artwork source and whether mosaic/folder icon applies.
type Decision struct {
	Kind   string   // "poster", "still", "thumb", "backdrop", "mosaic", "folder_icon"
	URL    string
	Mosaic []string
}
