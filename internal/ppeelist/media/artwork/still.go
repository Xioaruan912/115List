package artwork

// ResolveEpisode returns episode artwork: still -> video thumbnail -> series backdrop.
// Missing still never creates an unmatched work record.
func ResolveEpisode(c Candidates) Decision {
	if c.EpisodeStill != "" {
		return Decision{Kind: "still", URL: c.EpisodeStill}
	}
	if c.VideoThumb != "" {
		return Decision{Kind: "thumb", URL: c.VideoThumb}
	}
	if c.SeriesBackdrop != "" {
		return Decision{Kind: "backdrop", URL: c.SeriesBackdrop}
	}
	return Decision{Kind: "folder_icon"}
}

// ResolveVarietyIssue returns variety issue artwork: issue still -> video thumbnail -> show backdrop.
func ResolveVarietyIssue(c Candidates) Decision {
	if c.IssueStill != "" {
		return Decision{Kind: "still", URL: c.IssueStill}
	}
	if c.VideoThumb != "" {
		return Decision{Kind: "thumb", URL: c.VideoThumb}
	}
	if c.ShowBackdrop != "" {
		return Decision{Kind: "backdrop", URL: c.ShowBackdrop}
	}
	return Decision{Kind: "folder_icon"}
}
