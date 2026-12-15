package movie

import (
	"fmt"
	"path/filepath"
	"strings"
)

// OrganizeTarget computes the canonical folder and filename for a movie file.
func OrganizeTarget(title string, year int, origName string, parsed ParsedMovie) (folderName, fileName string) {
	cleanTitle := strings.TrimSpace(title)
	if cleanTitle == "" {
		cleanTitle = parsed.Query
	}
	if year > 0 {
		folderName = fmt.Sprintf("%s (%d)", cleanTitle, year)
	} else {
		folderName = cleanTitle
	}
	ext := filepath.Ext(origName)
	base := folderName
	if parsed.DiscPart > 0 {
		base = fmt.Sprintf("%s - CD%d", folderName, parsed.DiscPart)
	}
	if suffix := FormatEditionSuffix(parsed.VersionTags); suffix != "" && parsed.DiscPart == 0 && len(parsed.VersionTags) > 0 {
		base = fmt.Sprintf("%s %s", folderName, suffix)
	}
	return folderName, base + ext
}
