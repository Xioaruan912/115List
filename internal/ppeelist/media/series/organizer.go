package series

import (
	"fmt"
	"path/filepath"
	"strings"
)

// FormatEpisodeFile formats a standardized episode filename: "剧名 - S01E03 - 集名.mkv".
func FormatEpisodeFile(seriesTitle string, season, episode int, epTitle, origName string) string {
	ext := filepath.Ext(origName)
	if season < 0 {
		season = 1
	}
	code := fmt.Sprintf("S%02dE%02d", season, episode)
	cleanTitle := strings.TrimSpace(seriesTitle)
	cleanEp := strings.TrimSpace(epTitle)
	if cleanEp != "" {
		return fmt.Sprintf("%s - %s - %s%s", cleanTitle, code, cleanEp, ext)
	}
	return fmt.Sprintf("%s - %s%s", cleanTitle, code, ext)
}
