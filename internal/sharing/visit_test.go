package sharing

import (
	"crypto/sha256"
	"testing"
	"time"

	"github.com/OpenListTeam/go-cache"
)

func TestLimitedVisitGrantIsScopedAndDoesNotSlide(t *testing.T) {
	id := t.Name()
	policy := sha256.Sum256([]byte("fixture-policy"))
	now := time.Now()
	limitedVisits.Set(id, map[string]visitGrant{
		"fixture-active":  {policy, now.Add(VisitWindow)},
		"fixture-expired": {policy, now.Add(-time.Minute)},
	}, cache.WithEx[map[string]visitGrant](VisitWindow))
	t.Cleanup(func() { limitedVisits.Del(id) })
	for _, tc := range []struct {
		id, token string
		policy    [sha256.Size]byte
		want      bool
	}{
		{id, "fixture-active", policy, true},
		{id, "fixture-expired", policy, false},
		{id, "", policy, false},
		{"different-share", "fixture-active", policy, false},
		{id, "fixture-active", sha256.Sum256([]byte("updated-policy")), false},
	} {
		if got := NewVisit(tc.id, "", "", tc.token).stillGranted(tc.policy); got != tc.want {
			t.Errorf("grant match for %q/%q = %v, want %v", tc.id, tc.token, got, tc.want)
		}
	}
	if err := UpdateVisitPolicy(id, func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	if NewVisit(id, "", "", "fixture-active").stillGranted(policy) {
		t.Fatal("mutating a share did not revoke its visit grant")
	}
}
