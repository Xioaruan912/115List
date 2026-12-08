//go:build !linux

package local

import "github.com/OpenListTeam/OpenList/v4/internal/errs"

func renameNoReplace(src, dst string) error { return errs.NotSupport }
