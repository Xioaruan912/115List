package series

import (
	"fmt"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/classifier"
)

// SeasonNumber extracts the season number from a folder or file name using the canonical classifier.
func SeasonNumber(name string) int {
	return classifier.ExtractSeason(name)
}

// FormatSeasonFolder returns the canonical Chinese season folder name.
func FormatSeasonFolder(title string, season, year int) string {
	if season == 0 {
		return "Specials"
	}
	if year > 0 {
		return fmt.Sprintf("%s 第%d季 (%d)", title, season, year)
	}
	return fmt.Sprintf("%s 第%d季", title, season)
}
