package variety

import "fmt"

// DisplayLabel formats a human-friendly issue badge for variety UI & organization.
func DisplayLabel(issue ParsedIssue) string {
	switch {
	case issue.IssueDate != "" && issue.PartLabel != "":
		return fmt.Sprintf("%s · %s", issue.IssueDate, issue.PartLabel)
	case issue.IssueDate != "":
		return issue.IssueDate
	case issue.IssueNum > 0 && issue.PartLabel != "":
		return fmt.Sprintf("第 %d 期 · %s", issue.IssueNum, issue.PartLabel)
	case issue.IssueNum > 0:
		return fmt.Sprintf("第 %d 期", issue.IssueNum)
	case issue.PartLabel != "":
		return issue.PartLabel
	default:
		return ""
	}
}
