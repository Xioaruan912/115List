package media_test

import (
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

const prefix = "github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/"

var kinds = map[string]bool{
	"movie": true, "series": true, "variety": true,
	"anime": true, "documentary": true, "collection": true,
}

// A strategy may use common capabilities. Only the service layer orchestrates
// multiple strategies. Shared packages must never depend on a specific kind.
func allowed(from, to string) bool {
	return from == to || from == "service" || (!kinds[to] && to != "service")
}

func TestMediaArchitecture(t *testing.T) {
	seen := make(map[string]bool)
	err := filepath.WalkDir(".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
			return nil
		}
		from, _, _ := strings.Cut(filepath.ToSlash(name), "/")
		seen[from] = true
		file, err := parser.ParseFile(token.NewFileSet(), name, nil, parser.ImportsOnly)
		if err != nil {
			return err
		}
		for _, spec := range file.Imports {
			path, err := strconv.Unquote(spec.Path.Value)
			if err != nil {
				return err
			}
			if sub, ok := strings.CutPrefix(path, prefix); ok {
				if to, _, _ := strings.Cut(sub, "/"); !allowed(from, to) {
					t.Errorf("%s -> %s: move shared logic to a common package or compose in service", name, sub)
				}
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for kind := range kinds {
		if !seen[kind] {
			t.Errorf("missing media strategy %s", kind)
		}
	}
}

func TestMediaDependencyRules(t *testing.T) {
	for _, pair := range [][2]string{{"movie", "series"}, {"series", "movie"}, {"classifier", "variety"}, {"anime", "service"}} {
		if allowed(pair[0], pair[1]) {
			t.Errorf("cross-boundary dependency allowed: %v", pair)
		}
	}
	if !allowed("service", "collection") || !allowed("documentary", "classifier") {
		t.Fatal("legitimate reuse blocked")
	}
}
