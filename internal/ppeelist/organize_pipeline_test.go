package ppeelist

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/organize"
)

func TestAutomaticRecoveryAndManualOwnership(t *testing.T) {
	o := &Organize{path: t.TempDir() + "/queue", at: map[string]organizeEntry{}}
	for _, p := range []string{"/A", "/A/new", "/B", "/C", "/D"} {
		if err := o.Mark(p, true); err != nil {
			t.Fatal(err)
		}
	}
	_ = o.Mark("/B", false)
	_ = o.CompleteAuto("/A")
	_, _ = o.Defer("/C", "missing", nil)
	retry, _ := o.Defer("/D", "network", organize.RetryDelay)
	raw, err := os.ReadFile(o.path)
	if err != nil {
		t.Fatal(err)
	}
	restored := &Organize{}
	if err = json.Unmarshal(raw, &restored.at); err != nil {
		t.Fatal(err)
	}
	pending := restored.Pending(0)
	if len(pending) != 1 || pending[0] != "/A/new" || restored.CanRevisit("/B", true) || !restored.CanRevisit("/A", false) || restored.at["/C"].Done || restored.at["/C"].Failure != "missing" || !restored.at["/D"].RetryAt.Equal(retry) {
		t.Fatalf("%s", raw)
	}
}
func TestAutomaticSeriesBundle(t *testing.T) {
	tm := planTMDB(t, nil, nil)
	tm.http.Transport = rawTMDB{"tv/8": `{"id":8,"name":"某剧","first_air_date":"2020-01-01","seasons":[{"season_number":1,"episode_count":12}]}`}
	tm.entries[Key("某剧")] = &Poster{Kind: "tv", ID: 8, Title: "某剧", Year: 2020, Name: "某剧", Rev: cleanerRev}
	entries := []RenameEntry{}
	for _, name := range []string{"Show.S01E01-E02.mkv", "Show.S01E01-E02.zh.srt", "Show.S01E01-E02.ac3", "Album.aac", "Show.S00E03.mkv", "Show.OVA.02.mp4", "Show.SP01.mkv", "花絮.mkv"} {
		entries = append(entries, RenameEntry{Name: name, Size: 1 << 30})
	}
	p, err := tm.PlanRenameIn(context.Background(), "/lib/某剧", entries, 1, nil)
	if err != nil {
		t.Fatal(err)
	}
	count := 0
	for _, r := range p.Items {
		if strings.HasPrefix(r.Old, "Show.S01") {
			count++
			if !strings.Contains(r.New, "S01E01-E02") {
				t.Fatal(r)
			}
		} else if r.Kind != "folder" && (r.New != "" || r.Action != "") {
			t.Fatal(r)
		}
	}
	if count != 3 {
		t.Fatal(p.Items)
	}
	if s, e := placeEpisode(map[int]int{1: 28, 2: 12}, 2, 2, 29, true); s != 2 || e != 1 {
		t.Fatal(s, e)
	}
}
func TestAutomaticIssueParts(t *testing.T) {
	for input, want := range map[string]string{"综艺 第5期（上）.mkv": "第 5 期 · 上期", "节目 2026-12-15 加更.mkv": "2026-12-15 · 加更", "节目 2026-02-30.mp4": ""} {
		if got := OrganizeIssueLabel(input); got != want {
			t.Errorf("%s => %s", input, got)
		}
	}
}

func TestAutomaticLegacySafety(t *testing.T) {
	o := &Organize{at: map[string]organizeEntry{"/history": {Done: true}, "/manual": {Manual: true, Done: true}}}
	if inspect, repair := o.AuditEligibility("/history", false); !inspect || repair {
		t.Fatal("legacy must be read only")
	}
	if !o.CanRevisit("/history", true) || o.CanRevisit("/manual", true) {
		t.Fatal("ownership")
	}
	if s, e := placeEpisode(map[int]int{1: 12, 3: 12}, 3, 3, 13, true); s != 3 || e != 13 {
		t.Fatal("guessed absent season", s, e)
	}
}

func TestSupersededReview(t *testing.T) {
	o := &Organize{path: t.TempDir() + "/queue", at: map[string]organizeEntry{}}
	old := time.Now().Add(-time.Minute)
	for _, p := range []string{"/a", "/a/b", "/a/b/b"} {
		o.at[p] = organizeEntry{At: time.Now(), Done: true}
	}
	if _, ok := o.CompletionAfter("/a", old); !ok {
		t.Fatal("stale review")
	}
	if _, ok := o.CompletionAfter("/a", time.Now()); ok {
		t.Fatal("newer review hidden")
	}
	if !o.SettledTree("/a", "/a/b", "/a/b/b") {
		t.Fatal("old settled tree")
	}
	_ = o.Mark("/a/b", false)
	if o.SettledTree("/a", "/a/b", "/a/b/b") {
		t.Fatal("manual child")
	}
	_ = o.Mark("/a", true)
	if _, ok := o.CompletionAfter("/a", old); ok {
		t.Fatal("pending treated as done")
	}
}
