package ppeelist

import (
	"context"
	"testing"
)

func TestIndividuallySelectedRowsDoNotDependOnOtherRowsMoving(t *testing.T) {
	plan := &RenamePlan{Items: []RenameItem{{Old: "first.mkv", New: "next.mkv", Kind: "video"}, {Old: "next.mkv", New: "final.mkv", Kind: "video"}}}
	markConflicts(plan, []RenameEntry{{Name: "first.mkv"}, {Name: "next.mkv"}})
	if plan.Items[0].New != "" || plan.Items[0].Reason != "conflict" || plan.Items[1].New != "final.mkv" {
		t.Fatalf("selecting first row alone must be safe: %+v", plan.Items)
	}
}

func TestSelectedEpisodeUsesItsOwnSeriesEvenInAnotherFilmsFolder(t *testing.T) {
	folder := "Film (2020)"
	episode := "My Show.S02E03.mkv"
	tm := planTMDB(t, []tmdbItem{film(1001, "Film", "2020-01-01", 0, "")}, map[string]int{folder: 1001})
	tm.entries[Key(episode)] = &Poster{Kind: "tv", ID: 1002, Title: "My Show", Name: episode, Dir: "/lib/" + folder, Manual: true}
	plan, err := tm.PlanFiles(context.Background(), "/lib/"+folder, []RenameEntry{{Name: episode}, {Name: "My Show.S02E03.zh.srt"}}, []string{episode}, 0)
	if err != nil {
		t.Fatal(err)
	}
	if v := find(plan, episode); v.New != "My Show - S02E03.mkv" || v.Into != "" {
		t.Fatalf("selected episode used wrong identity: %+v", v)
	}
	if v := find(plan, "My Show.S02E03.zh.srt"); v.New != "My Show - S02E03.zh.srt" {
		t.Fatalf("subtitle mismatch: %+v", v)
	}
}
