package handles

import (
	"testing"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/organize"
)

func TestIntegrityIssueEnrichment(t *testing.T) {
	p := &ppeelist.Poster{Kind: "tv", ID: 14, Title: "样片", Cat: "variety"}
	old := "样片.S01E09.第9集.2160p.WEB-DL.H265.AAC.mkv"
	target := "样片 - S01E09 - 第6期上：归来.mkv"
	inv := func(name, newName string, size int64) organize.Inventory {
		var i organize.Inventory
		inventoryFolder(&i, &ppeelist.RenamePlan{Subject: p, Items: []ppeelist.RenameItem{{Kind: "video", Old: name, New: newName, Season: 1, Episode: 9}}}, []ppeelist.RenameEntry{{Name: name, Size: size}})
		return i
	}
	before := inv(old, target, 123)
	if !inv(target, "", 123).Preserves(before) {
		t.Fatalf("false mismatch %q -> %q", ppeelist.OrganizeIssueLabel(old), ppeelist.OrganizeIssueLabel(target))
	}
	if inv(target, "", 122).Preserves(before) || inv("样片 - S01E09 - 第6期下：归来.mkv", "", 123).Preserves(before) {
		t.Fatal("changed size or part allowed")
	}
}

func TestIntegrityJournalProof(t *testing.T) {
	p := ppeelist.Poster{Kind: "tv", ID: 14, Title: "样片", Cat: "variety"}
	n := autoNote{Path: "/lib/样片/样片 第一季 (2026)", Report: &organize.Report{Videos: 2, Episodes: 2, Changes: 2, Bytes: 300}}
	ops := []journalOp{
		{Op: "rename", Dir: n.Path, Old: "样片 - S01E08 - 第5期下：朋友.mkv", New: "样片 - S01E08 - 第5期下：再会.mkv"},
		{Op: "rename", Dir: n.Path, Old: "样片.S01E09.第9集.2160p.WEB-DL.H265.AAC.mkv", New: "样片 - S01E09 - 第6期上：重逢.mkv"},
	}
	files := []ppeelist.NameEntry{{Name: ops[0].New, Size: 100}, {Name: ops[1].New, Size: 200}}
	if !verifiedIssueRenames(p, n, ops, files) {
		t.Fatal("valid journal rejected")
	}
	if verifiedIssueRenames(p, n, ops, files[:1]) {
		t.Fatal("missing video")
	}
	files[1].Size++
	if verifiedIssueRenames(p, n, ops, files) {
		t.Fatal("size change")
	}
	files[1].Size--
	for _, old := range []string{"样片 - S01E08 - 第5期上：朋友.mkv", "样片.S02E08.mkv", "别剧.S01E08.mkv", "样片.S01E07.mkv", "样片.S01E08E09.mkv"} {
		ops[0].Old = old
		if verifiedIssueRenames(p, n, ops, files) {
			t.Fatal(old)
		}
	}
}
