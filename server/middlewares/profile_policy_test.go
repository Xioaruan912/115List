package middlewares

import "testing"

func TestFamilyViewingPolicy(t *testing.T) {
	for _, route := range []string{"/api/fs/list", "/api/fs/dirs", "/api/tgvio/video", "/api/tgvio/progress", "/api/tgvio/watchlist", "/api/tgvio/profiles/unlock"} {
		if !memberRouteAllowed(route, false) {
			t.Errorf("read-only view should support %s", route)
		}
	}
	for _, route := range []string{"/api/fs/mkdir", "/api/fs/put", "/api/fs/rename"} {
		if memberRouteAllowed(route, false) || !memberRouteAllowed(route, true) {
			t.Errorf("write permission required for %s", route)
		}
	}
	for _, route := range []string{"/api/me/update", "/api/auth/2fa/verify", "/api/authn/getcredentials", "/api/tgvio/organize", "/api/fs/staged/list"} {
		if memberRouteAllowed(route, true) {
			t.Errorf("account-wide operation %s must stay on primary", route)
		}
	}
}

func TestInboxRequiresPrimaryProfileProof(t *testing.T) {
	const route = "/api/admin/tgvio/inbox"
	if !familyProofRoute(route) || isProfileExemptPath(route) || memberRouteAllowed(route, true) {
		t.Fatal("the admin inbox must require primary-profile proof")
	}
}
