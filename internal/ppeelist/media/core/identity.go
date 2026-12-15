package core

import (
	"fmt"
	stdpath "path"
	"regexp"
	"strings"
)

var multiSpaces = regexp.MustCompile(`\s+`)

// NormalizeKey folds case and whitespace for a single filename/folder name.
func NormalizeKey(name string) string {
	return strings.ToLower(multiSpaces.ReplaceAllString(strings.TrimSpace(name), " "))
}

// CleanRealPath normalizes an absolute virtual/real path using POSIX slashes.
func CleanRealPath(p string) string {
	p = strings.TrimSpace(p)
	if p == "" {
		return "/"
	}
	cleaned := stdpath.Clean("/" + strings.TrimPrefix(p, "/"))
	if cleaned == "." {
		return "/"
	}
	return cleaned
}

// StorageMountOf extracts the top-level mount segment (e.g. "/115" -> "115").
func StorageMountOf(realPath string) string {
	cleaned := strings.Trim(CleanRealPath(realPath), "/")
	if cleaned == "" {
		return ""
	}
	if i := strings.IndexByte(cleaned, '/'); i >= 0 {
		return cleaned[:i]
	}
	return cleaned
}

// InstanceKey produces the unique path-scoped cache key for an entry in dir.
// Entries in different directories with the same name never collide.
func InstanceKey(space MediaSpace, dir, name string) string {
	if space == "" {
		space = SpaceOrdinary
	}
	cleanDir := CleanRealPath(dir)
	nk := NormalizeKey(name)
	if cleanDir == "/" {
		return fmt.Sprintf("%s:/%s", space, nk)
	}
	return fmt.Sprintf("%s:%s/%s", space, cleanDir, nk)
}

// ProviderMetaKey produces the cache key for provider-level metadata.
// Multiple paths may share provider metadata without sharing path ownership.
func ProviderMetaKey(provider, kind string, id, season, episode int, lang string) string {
	if provider == "" {
		provider = "tmdb"
	}
	if lang == "" {
		lang = "zh-CN"
	}
	return fmt.Sprintf("%s:%s:%d:s%d:e%d:%s", provider, kind, id, season, episode, lang)
}
