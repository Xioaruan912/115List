package organize

import "time"

// A conflict requires a new decision. Network errors can recover on their own.
func RetryDelay(reason string, attempt int) time.Duration {
	switch reason {
	case "network":
		return min(15*time.Minute, time.Minute<<min(max(attempt-1, 0), 4))
	case "limit":
		return min(time.Hour, 5*time.Minute<<min(max(attempt-1, 0), 4))
	default:
		return 30 * time.Minute
	}
}

// AuditCache belongs to the single discovery loop. Re-evaluate unchanged
// listings periodically because manual metadata can change independently.
type audit struct {
	revision uint64
	at       time.Time
}
type AuditCache map[string]audit

func (c AuditCache) Due(path string, revision uint64, now time.Time) bool {
	if revision == 0 {
		return false
	}
	if old, ok := c[path]; ok && old.revision == revision && now.Sub(old.at) < 6*time.Hour {
		return false
	}
	if len(c) >= 20000 {
		clear(c)
	}
	c[path] = audit{revision, now}
	return true
}
