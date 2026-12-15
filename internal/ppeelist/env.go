package ppeelist

import "os"

// Env reads the first defined environment variable from names (supporting
// PPEELIST_*, OPENLIST_*, and legacy TGVIO_* fallbacks).
func Env(names ...string) string {
	for _, name := range names {
		if name == "" {
			continue
		}
		if v, ok := os.LookupEnv(name); ok {
			return v
		}
	}
	return ""
}
