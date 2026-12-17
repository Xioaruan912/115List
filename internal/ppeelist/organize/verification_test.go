package organize

import (
	"go/parser"
	"go/token"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestIsolation(t *testing.T) {
	files, _ := filepath.Glob("*.go")
	for _, name := range files {
		if strings.HasSuffix(name, "_test.go") {
			continue
		}
		f, err := parser.ParseFile(token.NewFileSet(), name, nil, parser.ImportsOnly)
		if err != nil {
			t.Fatal(err)
		}
		for _, i := range f.Imports {
			switch i.Path.Value {
			case `"fmt"`, `"sort"`, `"strings"`, `"time"`:
			default:
				t.Errorf("keep pure policy independent: %s: %s", name, i.Path.Value)
			}
		}
	}
}
func TestPreserveInventory(t *testing.T) {
	var before, after Inventory
	ep := Track{Kind: "tv", ID: 4, Season: 1, Episode: 1, End: 2}
	before.Add(ep, 20)
	before.Add(ep, 20)
	after.Add(ep, 20)
	if after.Preserves(before) {
		t.Fatal("lost version")
	}
	after.Add(ep, 19)
	if after.Preserves(before) {
		t.Fatal("size changed")
	}
	other := ep
	other.ID++
	after.Add(other, 20)
	if after.Preserves(before) {
		t.Fatal("different series")
	}
	after.Add(ep, 20)
	if !after.Preserves(before) {
		t.Fatal("additions allowed")
	}
	ep.Episode = 4
	ep.End = 0
	before.Add(ep, 33)
	ep.Season = 3
	ep.Episode = 1
	before.Add(ep, 8)
	before.Add(Track{Kind: "extra"}, 5)
	before.Add(Track{Kind: "sidecar"}, 3)
	r := before.Summary()
	if r.Versions != 1 || r.Videos != 5 || r.Episodes != 4 || r.Bytes != 86 || r.Extras != 1 || r.Sidecars != 1 || !slices.Equal(r.Gaps, []string{"S01E03", "S02"}) {
		t.Fatalf("%+v", r)
	}
}
func TestAuditAndBackoff(t *testing.T) {
	c := AuditCache{}
	now := time.Now()
	if c.Due("a", 0, now) || !c.Due("a", 1, now) || c.Due("a", 1, now) || !c.Due("a", 2, now) || !c.Due("a", 2, now.Add(7*time.Hour)) {
		t.Fatal(c)
	}
	if RetryDelay("limit", 100) != time.Hour || RetryDelay("network", 100) != 15*time.Minute || RetryDelay("network", 2) != 2*time.Minute {
		t.Fatal("backoff")
	}
	for _, n := range []string{".", "..", "/x", "../x", "a\\b", ""} {
		if SafeTarget(n) {
			t.Fatal(n)
		}
	}
}
