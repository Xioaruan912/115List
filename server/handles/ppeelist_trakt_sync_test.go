package handles

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/db"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/gin-gonic/gin"
)

type traktFixtureTransport func(*http.Request) (*http.Response, error)

func (f traktFixtureTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func installTraktFixture(t *testing.T, f traktFixtureTransport) *traktStore {
	t.Helper()
	old := http.DefaultClient
	http.DefaultClient = &http.Client{Transport: f}
	s := trakt()
	s.mu.Lock()
	before, oldPath := s.cfg, s.path
	s.cfg = traktConfig{ClientID: "fixture", AccessToken: "fixture", LastActivity: "old"}
	s.path = filepath.Join(t.TempDir(), "trakt.json")
	s.mu.Unlock()
	t.Cleanup(func() {
		http.DefaultClient = old
		s.mu.Lock()
		s.cfg, s.path = before, oldPath
		s.mu.Unlock()
	})
	return s
}

func traktFixtureResponse(body string, page, count int) (*http.Response, error) {
	h := make(http.Header)
	if page > 0 {
		h.Set("X-Pagination-Page", fmt.Sprint(page))
		h.Set("X-Pagination-Page-Count", fmt.Sprint(count))
	}
	return &http.Response{StatusCode: http.StatusOK, Header: h, Body: io.NopCloser(strings.NewReader(body))}, nil
}

func TestTraktPushOnlyMissingWatchedMarks(t *testing.T) {
	posts := 0
	installTraktFixture(t, func(r *http.Request) (*http.Response, error) {
		q := r.URL.Query()
		switch r.Method + " " + r.URL.Path {
		case "GET /sync/watched/movies":
			if q.Get("limit") == "" {
				t.Fatal("must explicitly request pagination")
			}
			switch q.Get("page") {
			case "1":
				return traktFixtureResponse(`[{"movie":{"ids":{"tmdb":99}}}]`, 1, 2)
			case "2":
				return traktFixtureResponse(`[{"movie":{"ids":{"tmdb":1}}}]`, 2, 2)
			}
		case "GET /sync/watched/shows":
			if q.Get("extended") != "progress" {
				t.Fatal("season/episode progress is not included by default")
			}
			return traktFixtureResponse(`[{"show":{"ids":{"tmdb":8}},"seasons":[{"number":1,"episodes":[{"number":1}]}]}]`, 1, 1)
		case "POST /sync/history":
			posts++
			var body struct {
				Movies []struct {
					IDs       map[string]int
					WatchedAt string `json:"watched_at"`
				}
				Shows []struct {
					IDs     map[string]int
					Seasons []struct {
						Number   int
						Episodes []struct {
							Number    int
							WatchedAt string `json:"watched_at"`
						}
					}
				}
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Fatal(err)
			}
			if len(body.Movies) != 1 || body.Movies[0].IDs["tmdb"] != 2 || body.Movies[0].WatchedAt != "2024-01-01T00:00:00Z" {
				t.Fatalf("unexpected movies: %+v", body.Movies)
			}
			if len(body.Shows) != 1 || body.Shows[0].IDs["tmdb"] != 8 || len(body.Shows[0].Seasons) != 1 || body.Shows[0].Seasons[0].Number != 1 || len(body.Shows[0].Seasons[0].Episodes) != 1 || body.Shows[0].Seasons[0].Episodes[0].Number != 2 || body.Shows[0].Seasons[0].Episodes[0].WatchedAt == "" {
				t.Fatalf("unexpected shows: %+v", body.Shows)
			}
			return traktFixtureResponse(`{"added":{"movies":1,"episodes":1},"not_found":{"movies":[],"shows":[],"episodes":[]}}`, 0, 0)
		}
		t.Fatalf("unexpected fixture call: %s %s", r.Method, r.URL)
		return nil, nil
	})
	at := int64(1704067200000)
	out, err := pushTraktHistory(context.Background(), map[traktWatchKey]int64{
		{movie: 1}: at, {movie: 2}: at, {show: 8, season: 1, episode: 1}: at, {show: 8, season: 1, episode: 2}: at,
	})
	if err != nil || posts != 1 || out.Movies != 1 || out.Episodes != 1 || out.Shows != 1 {
		t.Fatalf("posts=%d result=%+v err=%v", posts, out, err)
	}
	out, err = pushTraktHistory(context.Background(), map[traktWatchKey]int64{{movie: 1}: at, {show: 8, season: 1, episode: 1}: at})
	if err != nil || posts != 1 || out != (traktSyncOut{}) {
		t.Fatalf("already watched: posts=%d result=%+v err=%v", posts, out, err)
	}
}

func TestTraktPushRefusesIncompleteWatchedHistory(t *testing.T) {
	installTraktFixture(t, func(r *http.Request) (*http.Response, error) {
		if r.Method != "GET" {
			t.Fatal("must not post on incomplete preflight")
		}
		if r.URL.Query().Get("page") == "2" {
			return nil, errors.New("fixture failure")
		}
		return traktFixtureResponse(`[{"movie":{"ids":{"tmdb":99}}}]`, 1, 2)
	})
	if _, err := pushTraktHistory(context.Background(), map[traktWatchKey]int64{{movie: 1}: 1}); err == nil {
		t.Fatal("incomplete history reported success")
	}
}

func TestTraktPlaybackFailureKeepsWatermarkForRetry(t *testing.T) {
	playbackCalls := 0
	s := installTraktFixture(t, func(r *http.Request) (*http.Response, error) {
		switch r.URL.Path {
		case "/sync/last_activities":
			return traktFixtureResponse(`{"movies":{"paused_at":"changed"}}`, 0, 0)
		case "/sync/watched/movies", "/sync/watched/shows":
			return traktFixtureResponse("[]", 1, 0)
		case "/sync/playback":
			playbackCalls++
			if playbackCalls == 1 {
				return nil, errors.New("fixture playback unavailable")
			}
			return traktFixtureResponse("[]", 0, 0)
		default:
			t.Fatalf("unexpected path %s", r.URL.Path)
			return nil, nil
		}
	})
	// Exercise the settings page's manual-sync handler, then the background retry.
	r := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(r)
	c.Request = httptest.NewRequest(http.MethodPost, "/api/admin/ppeelist/trakt/sync", strings.NewReader(`{"direction":"pull"}`))
	c.Request.Header.Set("Content-Type", "application/json")
	PpeelistTraktSync(c)
	var response struct{ Code int }
	if err := json.Unmarshal(r.Body.Bytes(), &response); err != nil || response.Code != 502 || s.cfg.LastActivity != "old" || s.cfg.LastSyncAt != 0 {
		t.Fatalf("failure must not be saved as success: body=%s activity=%q", r.Body, s.cfg.LastActivity)
	}
	if _, err := runTraktAutoPull(context.Background(), false); err != nil || playbackCalls != 2 || s.cfg.LastActivity == "old" || s.cfg.LastSyncAt == 0 {
		t.Fatalf("same activity must be retried: err=%v calls=%d activity=%q", err, playbackCalls, s.cfg.LastActivity)
	}
}

func TestTraktPushRejectsPartialAcknowledgment(t *testing.T) {
	posts := 0
	installTraktFixture(t, func(r *http.Request) (*http.Response, error) {
		if r.Method == http.MethodGet {
			return traktFixtureResponse("[]", 1, 0)
		}
		posts++
		return traktFixtureResponse(`{"added":{"movies":0,"episodes":0},"not_found":{"movies":[{"ids":{"tmdb":1}}]}}`, 0, 0)
	})
	out, err := pushTraktHistory(context.Background(), map[traktWatchKey]int64{{movie: 1}: 1})
	if err == nil || posts != 1 || out.Movies != 0 {
		t.Fatalf("a partially applied batch must not be reported as complete: %+v err=%v", out, err)
	}
}

func TestTraktPushRefusesMissingEpisodeDetail(t *testing.T) {
	installTraktFixture(t, func(r *http.Request) (*http.Response, error) {
		if r.Method != http.MethodGet {
			t.Fatal("no POST unless episode state is known")
		}
		return traktFixtureResponse(`[{"show":{"ids":{"tmdb":8}}}]`, 1, 1)
	})
	if _, err := pushTraktHistory(context.Background(), map[traktWatchKey]int64{{show: 8, season: 1, episode: 1}: 1}); err == nil {
		t.Fatal("absence of season data cannot be interpreted as unseen")
	}
}

func TestFormatTraktPullSummaryReportsTotalsAndDelta(t *testing.T) {
	got := formatTraktPullSummary(traktSyncOut{
		Marked:          2,
		InProgress:      1,
		TotalMovies:     5,
		TotalEpisodes:   12,
		TotalInProgress: 3,
	})
	want := "本库已对齐：电影 5 部、剧集 12 集、进行中 3 个（本次新增 3 个）"
	if got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
	empty := formatTraktPullSummary(traktSyncOut{})
	if empty != "已同步 0 个已看、0 个进行中（本库暂无匹配记录）" {
		t.Fatalf("unexpected empty summary: %q", empty)
	}
}

func TestTraktScrobbleLifecyclePauseAndStatelessDone(t *testing.T) {
	var calls []string
	installTraktFixture(t, func(r *http.Request) (*http.Response, error) {
		calls = append(calls, r.Method+" "+r.URL.Path)
		switch r.Method + " " + r.URL.Path {
		case "POST /scrobble/start", "POST /scrobble/pause", "POST /scrobble/stop":
			return traktFixtureResponse(`{}`, 0, 0)
		case "GET /sync/watched/movies":
			return traktFixtureResponse(`[]`, 1, 0)
		case "POST /sync/history":
			return traktFixtureResponse(`{"added":{"movies":1,"episodes":0}}`, 0, 0)
		default:
			t.Fatalf("unexpected call %s %s", r.Method, r.URL.Path)
			return nil, nil
		}
	})

	parentDir := "/115/影视库"
	folderName := "TraktFixtureFilm (2024)"
	dir := parentDir + "/" + folderName
	file := dir + "/TraktFixtureFilm (2024).mkv"
	p := posters()
	p.Set(folderName, parentDir, &ppeelist.Poster{Kind: "movie", ID: 777001, Title: "TraktFixtureFilm"})
	traktWatchMu.Lock()
	delete(traktStarted, file)
	traktWatchMu.Unlock()
	t.Cleanup(func() {
		traktWatchMu.Lock()
		delete(traktStarted, file)
		traktWatchMu.Unlock()
		p.Forget(dir)
	})

	now := time.Now().UnixMilli()
	// 1. Start playback at 10%.
	scrobbleProgress(context.Background(), file, ppeelist.WatchEntry{Time: 600, Duration: 6000, At: now})
	// 2. Progress delta >= 3% triggers throttled pause.
	scrobbleProgress(context.Background(), file, ppeelist.WatchEntry{Time: 900, Duration: 6000, At: now + 1000})
	// 3. Finish triggers stop and clears active session.
	scrobbleProgress(context.Background(), file, ppeelist.WatchEntry{Time: 5500, Duration: 6000, At: now + 2000, Done: true})
	// 4. Stateless done without prior start calls /sync/history.
	scrobbleProgress(context.Background(), file, ppeelist.WatchEntry{Time: 6000, Duration: 6000, At: now + 3000, Done: true})

	want := []string{
		"POST /scrobble/start",
		"POST /scrobble/pause",
		"POST /scrobble/stop",
		"GET /sync/watched/movies",
		"POST /sync/history",
	}
	if strings.Join(calls, ",") != strings.Join(want, ",") {
		t.Fatalf("got calls %v, want %v", calls, want)
	}
}

func TestTraktScrobbleSkipsSubOnePercentPause(t *testing.T) {
	var calls []string
	installTraktFixture(t, func(r *http.Request) (*http.Response, error) {
		calls = append(calls, r.Method+" "+r.URL.Path)
		if r.URL.Path == "/scrobble/pause" {
			var payload struct {
				Progress float64 `json:"progress"`
			}
			if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
				t.Fatal(err)
			}
			if payload.Progress < 1.0 {
				return &http.Response{
					StatusCode: http.StatusUnprocessableEntity,
					Header:     make(http.Header),
					Body:       io.NopCloser(strings.NewReader(`{"error":"progress_too_low"}`)),
				}, nil
			}
		}
		return traktFixtureResponse(`{}`, 0, 0)
	})

	parentDir := "/115/影视库"
	folderName := "Avengers (2012)"
	dir := parentDir + "/" + folderName
	file := dir + "/Avengers (2012).mkv"
	p := posters()
	p.Set(folderName, parentDir, &ppeelist.Poster{Kind: "movie", ID: 24428, Title: "复仇者联盟"})
	traktWatchMu.Lock()
	delete(traktStarted, file)
	traktWatchMu.Unlock()
	t.Cleanup(func() {
		traktWatchMu.Lock()
		delete(traktStarted, file)
		traktWatchMu.Unlock()
		p.Forget(dir)
	})

	now := time.Now().UnixMilli()
	// Start at 20s / 8575s (0.23% < 1%): /scrobble/start is allowed.
	scrobbleProgress(context.Background(), file, ppeelist.WatchEntry{Time: 20, Duration: 8575, At: now})
	// Force lastPauseAt stale so a pause would fire if not gated by >= 1%.
	traktWatchMu.Lock()
	sess := traktStarted[file]
	sess.lastPauseAt -= 60
	traktStarted[file] = sess
	traktWatchMu.Unlock()
	// Pause at 45s / 8575s (0.52% < 1%): must NOT call /scrobble/pause.
	scrobbleProgress(context.Background(), file, ppeelist.WatchEntry{Time: 45, Duration: 8575, At: now + 1000})
	// Pause at 350s / 8575s (4.08% >= 1%): must call /scrobble/pause cleanly.
	scrobbleProgress(context.Background(), file, ppeelist.WatchEntry{Time: 350, Duration: 8575, At: now + 2000})
	// Rewind to 5s (< 15s and < 1%): clears local session without firing < 1% /scrobble/pause.
	scrobbleProgress(context.Background(), file, ppeelist.WatchEntry{Time: 5, Duration: 8575, At: now + 3000})

	want := []string{"POST /scrobble/start", "POST /scrobble/pause"}
	if strings.Join(calls, ",") != strings.Join(want, ",") {
		t.Fatalf("got calls %v, want %v", calls, want)
	}
}

func TestTraktDisconnectWhileRefreshing(t *testing.T) {
	started, release := make(chan struct{}), make(chan struct{})
	s := installTraktFixture(t, func(r *http.Request) (*http.Response, error) {
		close(started)
		<-release
		return traktFixtureResponse(`{"access_token":"test-new","refresh_token":"test-new-rt","expires_in":86400}`, 0, 0)
	})
	s.cfg.ExpiresAt = time.Now().Unix() + 30
	s.cfg.RefreshToken = "test-old"
	complete := make(chan error, 1)
	go func() { _, err := traktTokenNow(context.Background()); complete <- err }()
	<-started
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest("POST", "/disconnect", nil)
	PpeelistTraktDisconnect(c)
	t.Logf("disconnect HTTP=%d disconnected=%v", w.Code, s.cfg.AccessToken == "")
	close(release)
	e := <-complete
	var saved traktConfig
	data, _ := os.ReadFile(s.path)
	json.Unmarshal(data, &saved)
	if e == nil || (s.cfg.AccessToken != "" || saved.AccessToken != "") {
		t.Errorf("late refresh reconnected inMemory=%v persisted=%v", s.cfg.AccessToken != "", saved.AccessToken != "")
	}
}
func TestTraktUnwritableStore(t *testing.T) {
	s := installTraktFixture(t, nil)
	s.path = t.TempDir()
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest("POST", "/set", strings.NewReader(`{"auto_sync":false}`))
	PpeelistTraktSet(c)
	var res struct{ Code int }
	json.Unmarshal(w.Body.Bytes(), &res)
	if res.Code == 200 {
		t.Errorf("save on unwritable target reports code=%d changedInMemory=%v", res.Code, !s.cfg.autoSyncOn())
	}
}

func TestTraktDisconnectInvalidatesPendingAuthorization(t *testing.T) {
	s := installTraktFixture(t, func(*http.Request) (*http.Response, error) { t.Fatal("stale authorization exchanged"); return nil, nil })
	pending := traktPending{Epoch: s.cfg.Epoch}
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	PpeelistTraktDisconnect(c)
	if err := finishTraktAuth(context.Background(), pending, "fixture"); err == nil {
		t.Fatal("accepted stale authorization")
	}
}

func TestTraktPullSkipsAndPurgesSpecialsSubfolders(t *testing.T) {
	if os.Getenv("PPEELIST_TRAKT_SPECIALS_FIXTURE") != "1" {
		cmd := exec.Command(os.Args[0], "-test.run=^TestTraktPullSkipsAndPurgesSpecialsSubfolders$", "-test.v")
		cmd.Env = append(os.Environ(), "PPEELIST_TRAKT_SPECIALS_FIXTURE=1")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("%v %s", err, out)
		}
		return
	}
	flags.DataDir = t.TempDir()
	op.Cache = op.NewCacheManager()
	disk := t.TempDir()
	_ = setupBackslashTraversalTest(t, disk, 0)
	admin := &model.User{ID: 1, Username: "admin", BasePath: "/", Role: model.ADMIN}
	if err := db.CreateUser(admin); err != nil {
		// In case ID 1 already exists, retrieve it.
		if got, gErr := op.GetAdmin(); gErr != nil || got == nil {
			t.Fatalf("create admin: %v (get: %v)", err, gErr)
		} else {
			admin = got
		}
	}
	showRoot := "/115/影视库/黑色五叶草 (2017)"
	s1Dir := showRoot + "/黑色五叶草 第一季 (2017)"
	spDir := s1Dir + "/特典/SP"
	if err := os.MkdirAll(filepath.Join(disk, spDir), 0o700); err != nil {
		t.Fatal(err)
	}
	ep7Name := "黑色五叶草 - S01E07 - 另一名新团员.mkv"
	ep6Name := "黑色五叶草 - S01E06 - 黑色暴牛.mkv"
	sp7Name := "[DBD-Raws][黑色五叶草][SP][07][1080P][BDRip][HEVC-10bit][FLAC].mkv"
	sp6Name := "[DBD-Raws][黑色五叶草][SP][06][1080P][BDRip][HEVC-10bit][FLAC].mkv"
	for _, rel := range []string{
		s1Dir + "/" + ep7Name,
		s1Dir + "/" + ep6Name,
		spDir + "/" + sp7Name,
		spDir + "/" + sp6Name,
	} {
		if err := os.WriteFile(filepath.Join(disk, rel), []byte("stub"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	p := posters()
	p.Set("黑色五叶草 (2017)", "/115/影视库", &ppeelist.Poster{Kind: "tv", ID: 73223, Title: "黑色五叶草"})
	p.Set("黑色五叶草 第一季 (2017)", showRoot, &ppeelist.Poster{Kind: "tv", ID: 73223, Season: 1, Title: "黑色五叶草"})

	// traktIdentity and externalSeriesIdentity must ignore bonus/SP files.
	if m, sh, s, ep := traktIdentity(context.Background(), spDir+"/"+sp7Name); m != 0 || sh != 0 || s != 0 || ep != 0 {
		t.Fatalf("expected SP file ignored by traktIdentity, got (%d,%d,%d,%d)", m, sh, s, ep)
	}
	if key, s, ep := externalSeriesIdentity(spDir + "/" + sp7Name); key != "" || s != 0 || ep != 0 {
		t.Fatalf("expected SP file ignored by externalSeriesIdentity, got (%q,%d,%d)", key, s, ep)
	}

	// Seed synthetic Trakt SP pollution plus legitimate episode progress.
	ws := watching()
	ws.Merge(admin.ID, map[string]ppeelist.WatchEntry{
		s1Dir + "/" + ep7Name: {Time: 534, Duration: 1432, At: 1798631330070},
		spDir + "/" + sp7Name: {Time: 387.1512, Duration: 2400, At: 1798625165000},
		spDir + "/" + sp6Name: {Time: 1, Duration: 1, At: 1798604880000, Done: true},
	})

	installTraktFixture(t, func(r *http.Request) (*http.Response, error) {
		switch r.URL.Path {
		case "/sync/watched/movies":
			return traktFixtureResponse("[]", 1, 0)
		case "/sync/watched/shows":
			return traktFixtureResponse(`[{"last_watched_at":"2026-12-30T04:28:00.000Z","show":{"ids":{"tmdb":73223}},"seasons":[{"number":1,"episodes":[{"number":6,"last_watched_at":"2026-12-30T04:28:00.000Z"}]}]}]`, 1, 1)
		case "/sync/playback":
			return traktFixtureResponse(`[{"progress":16.1313,"paused_at":"2026-12-30T10:06:05.000Z","type":"episode","show":{"ids":{"tmdb":73223}},"episode":{"season":1,"number":7}}]`, 0, 0)
		default:
			t.Fatalf("unexpected path %s", r.URL.Path)
			return nil, nil
		}
	})

	if _, err := traktPull(context.Background()); err != nil {
		t.Fatalf("traktPull: %v", err)
	}
	got := ws.All(admin.ID)
	if _, leaked := got[spDir+"/"+sp7Name]; leaked {
		t.Fatalf("expected synthetic SP07 purged and not re-added, got %+v", got[spDir+"/"+sp7Name])
	}
	if _, leaked := got[spDir+"/"+sp6Name]; leaked {
		t.Fatalf("expected synthetic SP06 purged and not re-added, got %+v", got[spDir+"/"+sp6Name])
	}
	if ep7, ok := got[s1Dir+"/"+ep7Name]; !ok || ep7.Time != 534 || ep7.Duration != 1432 {
		t.Fatalf("expected real S01E07 progress preserved, got %+v", ep7)
	}
	if ep6, ok := got[s1Dir+"/"+ep6Name]; !ok || !ep6.Done {
		t.Fatalf("expected real S01E06 marked done, got %+v", ep6)
	}
}
