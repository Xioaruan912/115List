package model

import (
	"fmt"
	stdpath "path"
	"strings"

	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/pkg/utils"
)

// TGVIO: a user may have several root folders, one per line of BasePath.
//
// With one root nothing changes. With several, the user's "/" is a virtual
// folder holding one entry per root, named after the root's last segment, and
// "/<name>/rest" is "<root>/rest". JoinPath is where every request path turns
// into a real path, so permissions, uploads and previews follow on their own.

// ErrVirtualRoot is JoinPath's answer for "/" of a user with several roots:
// there is no real path behind it; callers that list it build it from Roots.
var ErrVirtualRoot = errs.PermissionDenied

// CleanBasePath normalises one root per line, without duplicates.
func CleanBasePath(raw string) string {
	var roots []string
	seen := map[string]bool{}
	for _, line := range strings.Split(raw, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		root := utils.FixAndCleanPath(line)
		if !seen[root] {
			seen[root] = true
			roots = append(roots, root)
		}
	}
	if len(roots) == 0 {
		return "/"
	}
	for _, root := range roots {
		if root == "/" {
			return "/" // the whole drive includes every other root
		}
	}
	return strings.Join(roots, "\n")
}

// ValidateBasePath rejects roots that would share the same virtual entry.
// Validate after cleaning so duplicate paths and a whole-drive root stay valid.
func ValidateBasePath(raw string) error {
	seen := map[string]string{}
	for _, root := range strings.Split(CleanBasePath(raw), "\n") {
		name := RootName(root)
		if previous, ok := seen[name]; ok {
			return fmt.Errorf("根目录名称重复：%s（%s 和 %s），请选择末级文件夹名称不同的根目录", name, previous, root)
		}
		seen[name] = root
	}
	return nil
}

// Roots lists the user's root folders (real paths).
func (u *User) Roots() []string {
	return strings.Split(CleanBasePath(u.BasePath), "\n")
}

// MultiRoot reports whether "/" is a virtual folder of several roots.
func (u *User) MultiRoot() bool { return len(u.Roots()) > 1 }

// RootName is the entry a root shows as in the virtual "/".
func RootName(root string) string {
	if root == "/" {
		return "/"
	}
	return stdpath.Base(root)
}

func (u *User) joinMulti(reqPath string) (string, error) {
	if err := ValidateBasePath(u.BasePath); err != nil {
		return "", errs.PermissionDenied
	}
	isRelative := strings.Contains(reqPath, "..")
	clean := utils.FixAndCleanPath(reqPath)
	if isRelative && !strings.Contains(clean, "..") {
		return "", errs.RelativePath
	}
	if clean == "/" {
		return "", ErrVirtualRoot
	}
	first, rest, _ := strings.Cut(strings.TrimPrefix(clean, "/"), "/")
	for _, root := range u.Roots() {
		if RootName(root) == first {
			return stdpath.Join(root, "/"+rest), nil
		}
	}
	return "", errs.PermissionDenied
}

// ShowPath turns a real path into the path this user sees, if they see it.
func (u *User) ShowPath(real string) (string, bool) {
	if err := ValidateBasePath(u.BasePath); err != nil {
		return "", false
	}
	real = utils.FixAndCleanPath(real)
	roots := u.Roots()
	for _, root := range roots {
		if !utils.IsSubPath(root, real) {
			continue
		}
		rest := strings.TrimPrefix(real, root)
		if root == "/" {
			rest = real
		}
		if len(roots) == 1 {
			return utils.FixAndCleanPath(rest), true
		}
		return utils.FixAndCleanPath("/" + RootName(root) + "/" + rest), true
	}
	return "", false
}

// Sees reports whether a real path is inside one of the user's roots.
func (u *User) Sees(real string) bool {
	_, ok := u.ShowPath(real)
	return ok
}

// ProfileBasePath intersects saved member folders with the current account grant.
// An empty assignment explicitly inherits the account; a nonempty assignment
// that no longer intersects it fails closed (CleanBasePath("") would mean "/").
func (u *User) ProfileBasePath(assigned []string) (string, error) {
	if err := ValidateBasePath(u.BasePath); err != nil {
		return "", err
	}
	if len(assigned) == 0 {
		return CleanBasePath(u.BasePath), nil
	}
	var roots []string
	for _, profileRoot := range assigned {
		if !strings.HasPrefix(profileRoot, "/") || strings.ContainsAny(profileRoot, "\r\n") || utils.FixAndCleanPath(profileRoot) != profileRoot {
			return "", errs.PermissionDenied
		}
		for _, accountRoot := range u.Roots() {
			switch {
			case utils.IsSubPath(accountRoot, profileRoot):
				roots = append(roots, profileRoot)
			case utils.IsSubPath(profileRoot, accountRoot):
				roots = append(roots, accountRoot)
			}
		}
	}
	if len(roots) == 0 {
		return "", errs.PermissionDenied
	}
	base := CleanBasePath(strings.Join(roots, "\n"))
	if err := ValidateBasePath(base); err != nil {
		return "", err
	}
	return base, nil
}
