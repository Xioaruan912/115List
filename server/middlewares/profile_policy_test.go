package middlewares

import "testing"

func TestFamilyViewingPolicy(t *testing.T) {
	for _, route := range []string{
		"/api/fs/list", "/api/fs/dirs", "/api/ppeelist/video",
		"/api/ppeelist/video/cloud-subs", "/api/ppeelist/video/streams",
		"/api/ppeelist/video/storyboard", "/api/ppeelist/video/segments",
		"/api/ppeelist/video/segments/mark",
		"/api/ppeelist/progress", "/api/ppeelist/watchlist", "/api/ppeelist/profiles/unlock",
	} {
		if !memberRouteAllowed(route, false) {
			t.Errorf("read-only view should support %s", route)
		}
	}
	if !familyProofRoute("/api/ppeelist/video/segments/mark") {
		t.Fatal("/api/ppeelist/video/segments/mark must require profile proof")
	}
	for _, route := range []string{"/api/fs/mkdir", "/api/fs/put", "/api/fs/rename"} {
		if memberRouteAllowed(route, false) || !memberRouteAllowed(route, true) {
			t.Errorf("write permission required for %s", route)
		}
	}
	for _, route := range []string{"/api/me/update", "/api/auth/2fa/verify", "/api/authn/getcredentials", "/api/ppeelist/organize", "/api/fs/staged/list"} {
		if memberRouteAllowed(route, true) {
			t.Errorf("account-wide operation %s must stay on primary", route)
		}
	}
}

func TestInboxRequiresPrimaryProfileProof(t *testing.T) {
	for _, route := range []string{
		"/api/admin/ppeelist/inbox", "/api/admin/tgvio/inbox",
		"/api/ppeelist/115/share/peek", "/api/ppeelist/115/share/save",
		"/api/ppeelist/follow", "/api/ppeelist/resources",
		"/api/ppeelist/organize", "/api/ppeelist/posters/set", "/api/ppeelist/rename",
	} {
		if !familyProofRoute(route) || isProfileExemptPath(route) || memberRouteAllowed(route, true) {
			t.Fatalf("account-wide route must require primary-profile proof: %s", route)
		}
	}
}

func TestLegacyTgvioRoutesMatchPpeelistPolicy(t *testing.T) {
	if !memberRouteAllowed("/api/tgvio/video", false) {
		t.Fatal("legacy /api/tgvio/video should be allowed for members")
	}
	if memberRouteAllowed("/api/tgvio/organize", true) {
		t.Fatal("legacy /api/tgvio/organize must stay on primary")
	}
}
