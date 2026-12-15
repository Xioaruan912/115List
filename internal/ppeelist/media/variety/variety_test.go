package variety

import "testing"

func TestVarietyIssueParsing(t *testing.T) {
	p := ParseIssue("Running.Man.20240512.1080p.mp4")
	if p.IssueDate != "2024-05-12" || DisplayLabel(p) != "2024-05-12" {
		t.Fatalf("unexpected date parse: %+v", p)
	}
	p2 := ParseIssue("歌手2024 第3期 加更版.mkv")
	if p2.IssueNum != 3 || p2.PartLabel != "加更版" {
		t.Fatalf("unexpected issue parse: %+v", p2)
	}
}
