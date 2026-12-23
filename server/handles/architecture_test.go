package handles_test

import (
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

const mediaBoundaryPrefix = "github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media"

func TestServerAndDriverMediaBoundaries(t *testing.T) {
	fset := token.NewFileSet()
	for _, root := range []string{"..", filepath.Join("..", "..", "drivers")} {
		err := filepath.WalkDir(root, func(name string, entry fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if entry.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
				return nil
			}
			parsed, err := parser.ParseFile(fset, name, nil, parser.ImportsOnly)
			if err != nil {
				return err
			}
			for _, spec := range parsed.Imports {
				path, err := strconv.Unquote(spec.Path.Value)
				if err != nil {
					return err
				}
				if path == mediaBoundaryPrefix || strings.HasPrefix(path, mediaBoundaryPrefix+"/") {
					t.Errorf("%s -> %s: server/drivers must route through internal/ppeelist service facade", name, path)
				}
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}

	for _, file := range []string{
		"ppeelist_library.go",
		"ppeelist_poster.go",
		"ppeelist_series.go",
		"ppeelist_autoorganize.go",
		"ppeelist_completion.go", "ppeelist_completion_layout.go", "ppeelist_completion_source.go", "ppeelist_completion_api.go",
		"ppeelist_airing.go", "ppeelist_organize_repair.go", "ppeelist_integrity.go",
		"ppeelist_organize_discovery.go", "ppeelist_organize_execution.go", "ppeelist_organize_verification.go", "ppeelist_organize_planning.go", "ppeelist_organize_api.go", "ppeelist_organize_history.go",
	} {
		parsed, err := parser.ParseFile(fset, file, nil, parser.ImportsOnly)
		if err != nil {
			t.Fatalf("parse %s: %v", file, err)
		}
		for _, spec := range parsed.Imports {
			path, err := strconv.Unquote(spec.Path.Value)
			if err != nil {
				t.Fatalf("unquote %s: %v", file, err)
			}
			if path == "regexp" {
				t.Errorf("%s imports regexp: keep media classification and filename regexes inside internal/ppeelist/media/", file)
			}
		}
	}
}
