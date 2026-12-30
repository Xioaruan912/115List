package handles

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/gin-gonic/gin"
)

func TestEmbyNormalizePathAndRootDetection(t *testing.T) {
	gin.SetMode(gin.TestMode)

	cases := []struct {
		raw  string
		want string
	}{
		{"/emby/System/Info/Public", "/System/Info/Public"},
		{"/emby/emby/System/Info/Public/", "/System/Info/Public"},
		{"/EMBY/Users/AuthenticateByName", "/Users/AuthenticateByName"},
		{"/emby", "/"},
		{"/Users/1/Items", "/Users/1/Items"},
	}
	for _, tc := range cases {
		if got := normalizeEmbyPath(tc.raw); got != tc.want {
			t.Errorf("normalizeEmbyPath(%q) = %q, want %q", tc.raw, got, tc.want)
		}
	}

	checkRoot := func(method, target string, headers map[string]string, want bool) {
		req := httptest.NewRequest(method, target, nil)
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Request = req
		if got := IsRootEmbyRequest(c); got != want {
			t.Errorf("IsRootEmbyRequest(%s %s %v) = %v, want %v", method, target, headers, got, want)
		}
	}

	checkRoot("GET", "/System/Info/Public", nil, true)
	checkRoot("POST", "/Users/AuthenticateByName", nil, true)
	checkRoot("GET", "/Users/1/Views", map[string]string{"X-Emby-Token": "tok"}, true)
	checkRoot("GET", "/@library", nil, false)
	checkRoot("GET", "/115/影视库", map[string]string{"X-Emby-Authorization": "MediaBrowser Client=\"VidHub\""}, false)
}

func TestEmbyAuthHeaderAndTokenRotation(t *testing.T) {
	meta := parseEmbyAuthHeader(`MediaBrowser Client="VidHub", Device="iPad", DeviceId="abc-123", Version="1.7", Token="tok999"`)
	if meta.Client != "VidHub" || meta.Device != "iPad" || meta.DeviceID != "abc-123" || meta.Token != "tok999" {
		t.Fatalf("unexpected parsed auth meta: %+v", meta)
	}

	t.Setenv("DATA_DIR", t.TempDir())
	s := &embyTokenStore{path: t.TempDir() + "/emby_tokens.json", tokens: map[string]embyTokenRecord{}}
	u := &model.User{ID: 1, Username: "admin", Role: model.ADMIN}
	tok := s.issue(u, "SenPlayer", "Apple TV", "dev-1")
	rec, ok := s.verify(tok)
	if !ok || rec.UserID != 1 || rec.Client != "SenPlayer" {
		t.Fatalf("expected valid token, got rec=%+v ok=%v", rec, ok)
	}
	// Rotating library STRM secret must invalidate all issued Emby tokens.
	libraryStrm().rotate()
	if _, ok := s.verify(tok); ok {
		t.Fatalf("expected token to be revoked after libraryStrm rotate")
	}
}

func TestEmbyProgressLifecycleAndExactSync(t *testing.T) {
	gin.SetMode(gin.TestMode)
	user := &model.User{ID: 9991, Username: "embytest", Role: model.ADMIN}
	moviePath := "/115/影视库/黑客帝国 (1999)/黑客帝国 (1999).mkv"
	movieID := embyHashID("movie:603")
	msID := embyHashID("ms:" + moviePath)

	it := &embyItem{
		ID:           movieID,
		Type:         "Movie",
		Name:         "黑客帝国",
		SortName:     "黑客帝国",
		TMDBID:       603,
		Year:         1999,
		RunTimeTicks: 8160 * embyTicksPerSecond,
		MediaSources: []embyMediaSource{{
			ID:        msID,
			ItemID:    movieID,
			RealPath:  moviePath,
			ShownPath: moviePath,
			Name:      "黑客帝国 (1999).mkv",
			Container: "mkv",
		}},
	}
	cat := &embyCatalog{
		byID:       map[string]*embyItem{movieID: it},
		bySourceID: map[string]embyMediaSource{msID: it.MediaSources[0]},
		movies:     []*embyItem{it},
	}
	client := embyClientMeta{Client: "SenPlayer", Device: "iPhone", DeviceID: "emby-test-dev"}

	// Clear any prior entry for test isolation.
	watching().DeletePaths(user.ID, []string{moviePath})
	defer watching().DeletePaths(user.ID, []string{moviePath})

	// 1. Report exact progress at 872 seconds via /Sessions/Playing/Progress.
	body, _ := json.Marshal(map[string]any{
		"ItemId":        movieID,
		"MediaSourceId": msID,
		"PositionTicks": int64(872) * embyTicksPerSecond,
	})
	r := gin.New()
	r.POST("/emby/Sessions/Playing/Progress", func(c *gin.Context) {
		handleEmbySessionReport(c, user, client, cat, false, true)
	})
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/emby/Sessions/Playing/Progress", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	r.ServeHTTP(w, req)

	if w.Code != http.StatusNoContent {
		t.Fatalf("expected 204, got %d", w.Code)
	}
	got := watching().All(user.ID)[moviePath]
	if got.Time != 872 || got.Approx || got.Via != "SenPlayer" || got.Done {
		t.Fatalf("unexpected progress entry after Emby report: %+v", got)
	}
	if !extWatch().IsSuppressed(user.ID, moviePath) {
		t.Fatalf("expected passive /dav tracking to be suppressed while Emby session is active")
	}

	// 2. Verify /Items/Resume surfaces the exact position in ticks.
	rw := httptest.NewRecorder()
	rc, _ := gin.CreateTestContext(rw)
	rc.Request = httptest.NewRequest(http.MethodGet, "/emby/Users/9991/Items/Resume", nil)
	handleEmbyResume(rc, cat, watching().All(user.ID), "https://example.com", "tok")
	var resumeResp struct {
		Items []struct {
			ID       string       `json:"Id"`
			UserData embyUserData `json:"UserData"`
		} `json:"Items"`
	}
	if err := json.Unmarshal(rw.Body.Bytes(), &resumeResp); err != nil {
		t.Fatalf("decode resume resp: %v", err)
	}
	if len(resumeResp.Items) != 1 || resumeResp.Items[0].UserData.PlaybackPositionTicks != int64(872)*embyTicksPerSecond {
		t.Fatalf("unexpected resume response: %+v", resumeResp)
	}

	// 3. Explicit mark played, then mark unwatched.
	pw := httptest.NewRecorder()
	pc, _ := gin.CreateTestContext(pw)
	pc.Request = httptest.NewRequest(http.MethodPost, "/emby/Users/9991/PlayedItems/"+movieID, nil)
	handleEmbyPlayedToggle(pc, user, client, cat, movieID, true)
	if !watching().All(user.ID)[moviePath].Done {
		t.Fatalf("expected Done=true after PlayedItems POST")
	}

	uw := httptest.NewRecorder()
	uc, _ := gin.CreateTestContext(uw)
	uc.Request = httptest.NewRequest(http.MethodDelete, "/emby/Users/9991/PlayedItems/"+movieID, nil)
	handleEmbyPlayedToggle(uc, user, client, cat, movieID, false)
	after := watching().All(user.ID)[moviePath]
	if after.Done || after.Time != 0 {
		t.Fatalf("expected Done=false and Time=0 after PlayedItems DELETE, got %+v", after)
	}

	// 4. Verify passive /dav approx update cannot overwrite exact 872s later.
	watching().DeletePaths(user.ID, []string{moviePath})
	baseAt := after.At - 2000
	watching().MergeForProfileAccepted(user.ID, "", map[string]ppeelist.WatchEntry{
		moviePath: {Time: 872, Duration: 8160, At: baseAt, Done: false, Via: "VidHub", Approx: false},
	})
	watching().MergeForProfileAccepted(user.ID, "", map[string]ppeelist.WatchEntry{
		moviePath: {Time: 60, Duration: 8160, At: baseAt + 1000, Done: false, Via: "WebDAV", Approx: true},
	})
	kept := watching().All(user.ID)[moviePath]
	if kept.Time != 872 || kept.Approx {
		t.Fatalf("passive update regressed exact Emby progress: %+v", kept)
	}
}

func TestEmbyChaptersOutput(t *testing.T) {
	seg := ppeelist.MediaSegments{
		Intro: &ppeelist.SegmentRange{Start: 126, End: 228, Source: "introdb"},
		Outro: &ppeelist.SegmentRange{Start: 1277, End: 1367, Source: "aniskip"},
	}
	ch := buildEmbyChapterDTOs(seg)
	if len(ch) != 3 {
		t.Fatalf("expected 3 Emby chapter markers, got %d (%+v)", len(ch), ch)
	}
	if ch[0]["MarkerType"] != "IntroStart" || ch[0]["StartPositionTicks"] != int64(126)*embyTicksPerSecond {
		t.Fatalf("unexpected IntroStart: %+v", ch[0])
	}
	if ch[1]["MarkerType"] != "IntroEnd" || ch[1]["StartPositionTicks"] != int64(228)*embyTicksPerSecond {
		t.Fatalf("unexpected IntroEnd: %+v", ch[1])
	}
	if ch[2]["MarkerType"] != "CreditsStart" || ch[2]["StartPositionTicks"] != int64(1277)*embyTicksPerSecond {
		t.Fatalf("unexpected CreditsStart: %+v", ch[2])
	}
}
