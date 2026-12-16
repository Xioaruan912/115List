package ppeelist_test

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

const mediaPkgPrefix = "github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/"
const serverPkgPrefix = "github.com/OpenListTeam/OpenList/v4/server"

func renameImportAllowed(file, mediaSubpkg string) bool {
	switch filepath.Base(file) {
	case "rename_movie.go":
		switch mediaSubpkg {
		case "series", "variety", "anime", "documentary":
			return false
		}
	case "rename_series.go":
		if mediaSubpkg == "movie" {
			return false
		}
	}
	return true
}

func TestLibraryAndRenameBoundaries(t *testing.T) {
	fset := token.NewFileSet()

	checkRename := func(file, requiredSubpkg string) {
		parsed, err := parser.ParseFile(fset, file, nil, parser.ImportsOnly)
		if err != nil {
			t.Fatalf("parse %s: %v", file, err)
		}
		hasRequired := false
		for _, spec := range parsed.Imports {
			path, err := strconv.Unquote(spec.Path.Value)
			if err != nil {
				t.Fatalf("unquote %s: %v", file, err)
			}
			if sub, ok := strings.CutPrefix(path, mediaPkgPrefix); ok {
				top, _, _ := strings.Cut(sub, "/")
				if top == requiredSubpkg {
					hasRequired = true
				}
				if !renameImportAllowed(file, top) {
					t.Errorf("%s -> %s: cross-type rename dependency forbidden", file, sub)
				}
			}
		}
		if !hasRequired {
			t.Errorf("%s must import %s%s", file, mediaPkgPrefix, requiredSubpkg)
		}
	}

	checkRename("rename_movie.go", "movie")
	checkRename("rename_series.go", "series")

	err := filepath.WalkDir("media", func(name string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
			return nil
		}
		parsed, err := parser.ParseFile(fset, name, nil, 0)
		if err != nil {
			return err
		}
		for _, spec := range parsed.Imports {
			path, err := strconv.Unquote(spec.Path.Value)
			if err != nil {
				return err
			}
			if path == serverPkgPrefix || strings.HasPrefix(path, serverPkgPrefix+"/") {
				t.Errorf("%s -> %s: media package must not import server layer", name, path)
			}
		}
		ast.Inspect(parsed, func(n ast.Node) bool {
			switch node := n.(type) {
			case *ast.Ident:
				if node.Name == "adultStore" || node.Name == "AdultStore" {
					t.Errorf("%s references %s: private adult store must stay isolated from media/", name, node.Name)
				}
			case *ast.BasicLit:
				if node.Kind == token.STRING {
					if val, err := strconv.Unquote(node.Value); err == nil && strings.Contains(val, "/@private") {
						t.Errorf("%s contains %q: private path must stay isolated from media/", name, val)
					}
				}
			}
			return true
		})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestRenameBoundaryRuleHelper(t *testing.T) {
	for _, tc := range [][2]string{
		{"rename_movie.go", "series"},
		{"rename_movie.go", "variety"},
		{"rename_series.go", "movie"},
	} {
		if renameImportAllowed(tc[0], tc[1]) {
			t.Errorf("expected forbidden rename import: %s -> %s", tc[0], tc[1])
		}
	}
	for _, tc := range [][2]string{
		{"rename_movie.go", "movie"},
		{"rename_series.go", "series"},
		{"rename_series.go", "variety"},
		{"rename_series.go", "documentary"},
	} {
		if !renameImportAllowed(tc[0], tc[1]) {
			t.Errorf("expected legitimate rename import: %s -> %s", tc[0], tc[1])
		}
	}
}
