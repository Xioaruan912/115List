package ppeelist

import (
	"path/filepath"
	"testing"
	"time"
)

func TestIntegrityRecoveryGuard(t *testing.T) {
	now := time.Now()
	const dir = "/lib/sample"
	o := &Organize{path: filepath.Join(t.TempDir(), "o.json"), at: map[string]organizeEntry{}}
	for _, old := range []organizeEntry{{Failure: "integrity", Manual: true}, {Failure: "integrity", At: now.Add(time.Second)}, {Failure: "other"}, {Failure: "integrity", Done: true}} {
		o.at[dir] = old
		if o.ResolveIntegrity(dir, now) || o.at[dir] != old {
			t.Fatal(old)
		}
	}
	o.at[dir] = organizeEntry{At: now, Failure: "integrity"}
	if !o.ResolveIntegrity(dir, now) || !o.at[dir].Done || !o.at[dir].Auto || o.ResolveIntegrity(dir, now) {
		t.Fatal(o.at[dir])
	}
}
