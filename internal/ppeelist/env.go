package ppeelist

import (
	"math"
	"os"
	"strconv"
)

// envNames accepts the setting suffix only. Keep nonstandard aliases after
// their canonical spelling, but before names from an older generation.
func envNames(suffix string) []string {
	names := []string{"PPEELIST_" + suffix, "OPENLIST_" + suffix}
	if suffix == "DANMAKU_LOCAL_URL" {
		names = append(names, "OPENLIST_TGVIO_DANMAKU_LOCAL_URL")
	}
	return append(names, "TGVIO_"+suffix)
}

// Env returns the first defined setting, including a deliberately empty value.
func Env(suffix string) string {
	for _, key := range envNames(suffix) {
		if value, ok := os.LookupEnv(key); ok {
			return value
		}
	}
	return ""
}

// PositiveFloatEnv preserves the 115 rate limiter's fallback to the next
// valid setting when a higher priority value is empty or invalid.
func PositiveFloatEnv(suffix string, fallback float64) float64 {
	for _, key := range envNames(suffix) {
		if v, err := strconv.ParseFloat(os.Getenv(key), 64); err == nil && v > 0 && !math.IsInf(v, 0) {
			return v
		}
	}
	return fallback
}
