package artwork

// SelectBackdrop returns the preferred backdrop or empty string.
func SelectBackdrop(c Candidates) string {
	if c.SeriesBackdrop != "" {
		return c.SeriesBackdrop
	}
	return c.ShowBackdrop
}
