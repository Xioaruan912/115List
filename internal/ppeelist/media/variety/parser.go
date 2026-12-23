package variety

import (
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/classifier"
)

var (
	issueNumRe  = regexp.MustCompile(`第\s*(\d{1,4})\s*期`)
	halfRe      = regexp.MustCompile(`(?:第\s*\d+\s*期\s*|[（(])([上下])(?:[）)]|$|[ ._:：-])`)
	partLabelRe = regexp.MustCompile(`(上期|下期|加更版?|先导片|纯享版?)`)
)

// ParsedIssue holds parsed variety show date/issue/part metadata.
type ParsedIssue struct {
	ShowQuery string
	IssueDate string // YYYY-MM-DD
	IssueNum  int
	PartLabel string
	Season    int
}

// ParseIssue extracts date, period number, and special part label (上期/下期/加更) from a variety episode.
func ParseIssue(name string) ParsedIssue {
	var out ParsedIssue
	noExt := classifier.MediaExtRe.ReplaceAllString(strings.TrimSpace(name), "")
	out.Season = classifier.ExtractSeason(noExt)

	if m := classifier.VarietyDateRe.FindStringSubmatch(noExt); m != nil {
		if date, err := time.Parse("2006-01-02", m[1]+"-"+m[2]+"-"+m[3]); err == nil {
			out.IssueDate = date.Format("2006-01-02")
		}
	}
	if m := issueNumRe.FindStringSubmatch(noExt); m != nil {
		out.IssueNum, _ = strconv.Atoi(m[1])
	}
	if m := partLabelRe.FindStringSubmatch(noExt); m != nil {
		out.PartLabel = m[1]
	} else if m := halfRe.FindStringSubmatch(noExt); m != nil {
		out.PartLabel = m[1] + "期"
	}
	cut := classifier.VarietyDateRe.ReplaceAllString(noExt, " ")
	cut = issueNumRe.ReplaceAllString(cut, " ")
	cut = partLabelRe.ReplaceAllString(cut, " ")
	cut = strings.NewReplacer(".", " ", "_", " ", "-", " ").Replace(cut)
	out.ShowQuery = strings.TrimSpace(cut)
	return out
}
