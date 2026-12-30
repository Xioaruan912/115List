package handles

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	_115 "github.com/OpenListTeam/OpenList/v4/drivers/115"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/offline_download/tool"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/organize"
	"github.com/OpenListTeam/tache"
	"github.com/gin-gonic/gin"
)

func TestFillAdminAndDurability(t *testing.T) {
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest("GET", "/api/admin/tgvio/completion", nil)
	PpeelistCompletion(c)
	if !strings.Contains(w.Body.String(), "403") {
		t.Fatal(w.Body.String())
	}
	file := filepath.Join(t.TempDir(), "completion.json")
	s := fillStore{file: file}
	limit := 0
	if _, err := s.update(fillPatch{Limit: &limit}.apply); err == nil {
		t.Fatal("limit accepted")
	}
	var wg sync.WaitGroup
	for i := 1; i <= 12; i++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			enabled := false
			if _, err := s.update(fillPatch{ID: id, Enabled: &enabled}.apply); err != nil {
				t.Error(err)
			}
		}(i)
	}
	wg.Wait()
	restart := fillStore{file: file}
	snapshot, err := restart.update(nil)
	if err != nil || len(snapshot.Paused) != 12 {
		t.Fatal(snapshot, err)
	}
	if err := os.WriteFile(file, []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := restart.update(nil); err == nil {
		t.Fatal("corrupt queue must stop admission")
	}
}
func TestFillPackSelection(t *testing.T) {
	p := ppeelist.Poster{ID: 9, Kind: "tv", Title: "River"}
	j := organize.FillJob{EpisodeKey: organize.EpisodeKey{ID: 9, Season: 2, Episode: 5}}
	snap := &_115.ShareSnapshot{Items: []_115.ShareItem{
		{ID: "a", Name: "River.S02E05.2160p.mkv"}, {ID: "b", Name: "River.S02E05.1080p.mkv"},
		{ID: "c", Name: "River.S02E05.1080p.chs.srt"}, {ID: "d", Name: "River.S02E06.1080p.mkv"},
		{ID: "e", Name: "River.Blood.S02E05.1080p.mkv"}, {ID: "f", Name: "River.S02E05.1080p.exe"},
	}}
	ids := shareEpisode(snap, p, j, ppeelist.ReleaseAffinity([]string{"River.S02E04.1080p.mkv"}))
	if strings.Join(ids, ",") != "b,c" {
		t.Fatal(ids)
	}
}
func TestFillCandidates(t *testing.T) {
	p := ppeelist.Poster{Kind: "tv", ID: 42, Title: "River"}
	j := organize.FillJob{EpisodeKey: organize.EpisodeKey{ID: 42, Season: 1, Episode: 3}}
	hits := []ppeelist.ResourceHit{
		{Kind: "magnet", URL: "magnet:?xt=urn:btih:abc", Title: "River.S01E03.2160p-GRP"},
		{Kind: "magnet", URL: "magnet:?xt=urn:btih:def", Title: "River.S01E03.1080p.CHS-GRP"},
		{Kind: "magnet", URL: "magnet:?xt=urn:btih:zzz", Title: "River.Blood.S01E03"},
		{Kind: "115", URL: "https://115.com/s/abcdefghijk#AbCd", Title: "River season 1"},
	}
	got := fillCandidates(p, j, hits, []string{"River.S01E01.1080p.CHS-GRP.mkv"}, "")
	if len(got) != 3 || got[0].Kind != "115" || got[1].URL != hits[1].URL {
		t.Fatal(got)
	}
	if len(fillCandidates(p, j, hits, nil, "CHS")) != 1 {
		t.Fatal("follow filter ignored")
	}
}

type calendarTransport struct{}

func (calendarTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.URL.Host != "api.themoviedb.org" {
		return nil, fmt.Errorf("unexpected test host")
	}
	body := `{"id":42,"name":"River","original_name":"River","first_air_date":"2020-01-01","seasons":[{"season_number":1,"episode_count":1,"air_date":"2020-01-01"},{"season_number":2,"episode_count":2,"air_date":"2021-01-01"}],"results":[]}`
	return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body)), Header: http.Header{}, Request: r}, nil
}
func TestFillLanding(t *testing.T) {
	// Isolate process-wide memo singletons, hooks and local driver registration.
	if os.Getenv("PPEELIST_FILL_FIXTURE") != "1" {
		cmd := exec.Command(os.Args[0], "-test.run=^TestFillLanding$", "-test.v")
		cmd.Env = append(os.Environ(), "PPEELIST_FILL_FIXTURE=1", "HTTPS_PROXY=http://127.0.0.1:1")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("%v %s", err, out)
		}
		return
	}
	http.DefaultTransport = calendarTransport{}
	// The isolated process owns these globals for its lifetime. Listing hooks can finish after the last assertion.
	flags.DataDir = t.TempDir()
	op.Cache = op.NewCacheManager()
	disk := t.TempDir()
	base := filepath.Join(disk, "team", "a")
	user := setupBackslashTraversalTest(t, disk, 1<<3|1<<4|1<<5|1<<7)
	ctx := context.WithValue(context.Background(), conf.UserKey, user)
	dir := ppeelist.DataDir(flags.DataDir)
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC().Format(time.RFC3339)
	memo := fmt.Sprintf(`{"seasons2":{"42":{"at":"%[1]s","v":[{"season":1,"episodes":1,"year":2020},{"season":2,"episodes":2,"year":2021}]}},"episodes":{"42/1/zh-CN":{"at":"%[1]s","v":[{"episode_number":1,"air_date":"2020-01-01"}]},"42/2/zh-CN":{"at":"%[1]s","v":[{"episode_number":1,"air_date":"2021-01-01"},{"episode_number":2,"air_date":"2999-01-01"}]}}}`, now)
	// A yearly broadcast order exists alongside a continuous local S01 archive.
	var fixture map[string]map[string]any
	if err := json.Unmarshal([]byte(memo), &fixture); err != nil {
		t.Fatal(err)
	}
	table := []ppeelist.SeasonInfo{{Season: 1, Episodes: 2}, {Season: 2, Episodes: 3}}
	fixture["seasons2"]["701"] = map[string]any{"at": now, "v": table}
	fixture["order"] = map[string]any{"701/zh-CN": map[string]any{"at": now, "v": map[string]any{"applies": true, "seasons": table, "episodes": map[string]any{"1": []any{map[string]any{"episode_number": 1, "air_date": "2020-01-01"}, map[string]any{"episode_number": 2, "air_date": "2020-01-02"}}, "2": []any{map[string]any{"episode_number": 1, "air_date": "2021-01-01"}}}}}}
	var continuous []any
	for i := 1; i <= 5; i++ {
		continuous = append(continuous, map[string]any{"episode_number": i, "air_date": "2021-01-01"})
	}
	fixture["episodes"]["701/1/zh-CN"] = map[string]any{"at": now, "v": continuous}
	encoded, err := json.Marshal(fixture)
	if err != nil {
		t.Fatal(err)
	}
	writeUndoFile(t, filepath.Join(dir, "tmdb-cache.json"), string(encoded))
	if err := posters().SetToken("unused-isolated-test-token"); err != nil {
		t.Fatal(err)
	}
	if err := posters().SetConfig(ppeelist.PosterConfig{Enabled: true, Language: "zh-CN", Paths: []string{"/team/a"}}); err != nil {
		t.Fatal(err)
	}
	audit := newLibraryAudit()
	yearly := ppeelist.Poster{ID: 701, Kind: "tv", Title: "Yearly"}
	audit.observe(yearly, "/team/a/Yearly", []ppeelist.NameEntry{{Name: "Season 1", Dir: true}})
	audit.include(yearly, "/team/a/Yearly/Season 1", 1, map[int]bool{1: true, 2: true, 3: true, 4: true})
	lost, _, _ := audit.results(posters().CachedAirDates, time.Now())
	if len(lost) != 1 || lost[0].Season != 1 || len(lost[0].Missing) != 1 || lost[0].Missing[0] != 5 {
		t.Fatal("invented missing years", lost)
	}
	if len(posters().InventoryDates(701, 1, 4)) != 5 || len(posters().InventoryDates(701, 1, 2)) != 2 {
		t.Fatal("wrong task order")
	}
	audit.include(yearly, "/team/a/Yearly/Season 2", 2, map[int]bool{1: true})
	if lost, _, _ := audit.results(posters().CachedAirDates, time.Now()); len(lost) > 0 {
		t.Fatal("mixed numbering should not be admitted", lost)
	}
	p := ppeelist.Poster{Dir: "/team/a", Name: "River (2020)", Title: "River", Year: 2020, Kind: "tv", ID: 42}
	root := p.Dir + "/" + p.Name
	posters().Set(p.Name, p.Dir, &p)
	s1 := p.SeasonDirectory(1)
	if err := os.MkdirAll(filepath.Join(base, p.Name, s1), 0700); err != nil {
		t.Fatal(err)
	}
	writeUndoFile(t, filepath.Join(base, p.Name, s1, "River.S01E01.mkv"), "old")
	for _, d := range []string{root, root + "/" + s1} {
		if _, err := fillList(ctx, d); err != nil {
			t.Fatal(err)
		}
	}
	cat := fillLibrary()
	gaps := cat.missing()
	if len(gaps) != 1 || gaps[0].Episode != 1 || gaps[0].Season != 2 {
		t.Fatalf("gaps %v shows %v counts %v dates %v", gaps, len(cat.shows), ppeelist.CachedEpisodeCounts(42), posters().CachedAirDates(42, 2))
	}
	j := organize.FillJob{EpisodeKey: gaps[0], Stage: root + "/.ppeelist-fill-test", Started: time.Now().Unix(), State: organize.Downloading, Source: "magnet"}
	l, err := locateFill(ctx, p, j)
	if err != nil || !l.create || l.have {
		t.Fatal("destination", l, err)
	}
	stage := filepath.Join(base, p.Name, ".ppeelist-fill-test", "release")
	if err := os.MkdirAll(stage, 0700); err != nil {
		t.Fatal(err)
	}
	file := "River.S02E01.1080p.mkv"
	writeUndoFile(t, filepath.Join(stage, file), "new episode")
	writeUndoFile(t, filepath.Join(stage, "River.S02E01.1080p.chs.srt"), "subtitle")
	if err := saveFill(j); err != nil {
		t.Fatal(err)
	}
	for _, state := range []string{organize.Downloading, organize.Organizing} {
		if err := finishFill(ctx, p, j, l); err != nil {
			t.Fatal(err)
		}
		c, err := completionLedger.update(nil)
		if err != nil {
			t.Fatal(err)
		}
		j = c.Jobs[j.Key()]
		if j.State != state {
			t.Fatalf("expected %s got %+v", state, j)
		}
	}
	if data, err := os.ReadFile(filepath.Join(base, p.Name, p.SeasonDirectory(2), file)); err != nil || string(data) != "new episode" {
		t.Fatal(err)
	}
	l, err = locateFill(ctx, p, j)
	if err != nil || !l.have || l.create {
		t.Fatal(l, err)
	}
	if err := finishFill(ctx, p, j, l); err != nil {
		t.Fatal(err)
	}
	c, _ := completionLedger.update(nil)
	if c.Jobs[j.Key()].State == organize.Verified {
		t.Fatal("premature success")
	}
	done, final, why, err := autoOrganize(ctx, l.dir)
	if err != nil || !done {
		t.Fatalf("organizer: %t %s %v", done, why.need, err)
	}
	l, err = locateFill(ctx, p, j)
	if err != nil || !l.have || final != l.dir {
		t.Fatal("post-rename audit failed", final, l, err)
	}
	if err := organizeStore().CompleteAuto(final); err != nil {
		t.Fatal(err)
	}
	if err := finishFill(ctx, p, j, l); err != nil {
		t.Fatal(err)
	}
	if gaps := fillLibrary().missing(); len(gaps) != 0 {
		t.Fatal("stale gaps after placement", gaps)
	}
	if files, err := os.ReadDir(filepath.Join(base, p.Name, filepath.Base(l.dir))); err != nil || len(files) != 2 {
		t.Fatal("missing video or subtitle", err, files)
	}
	c, _ = completionLedger.update(nil)
	if c.Jobs[j.Key()].State != organize.Verified {
		t.Fatal(c)
	}
	data, _ := json.Marshal(fillRules(cat, c))
	if strings.Contains(string(data), root) {
		t.Fatal("internal path leak")
	}

	// Self-heal Review Case A: already landed and stage gone -> verified.
	if _, err := resourceSites().Save(ppeelist.ResourceConfig{Enabled: true}); err != nil {
		t.Fatal(err)
	}
	jReviewA := organize.FillJob{
		EpisodeKey: organize.EpisodeKey{ID: 42, Season: 2, Episode: 1},
		State:      organize.Review,
		Stage:      root + "/.ppeelist-fill-gone",
		Started:    time.Now().Add(-48 * time.Hour).Unix(),
	}
	if err := saveFill(jReviewA); err != nil {
		t.Fatal(err)
	}
	if err := reconcileReviewFill(ctx, p, jReviewA); err != nil {
		t.Fatal(err)
	}
	c, _ = completionLedger.update(nil)
	if c.Jobs[jReviewA.Key()].State != organize.Verified {
		t.Fatalf("expected stageless landed review job to verify, got %+v", c.Jobs[jReviewA.Key()])
	}

	// LocateFill allows an unnumbered sibling dir when the target season dir already exists,
	// while still rejecting missing target season dir (l.create == true).
	if err := os.MkdirAll(filepath.Join(base, p.Name, "S********"), 0700); err != nil {
		t.Fatal(err)
	}
	if l2, err := locateFill(ctx, p, organize.FillJob{EpisodeKey: organize.EpisodeKey{ID: 42, Season: 2, Episode: 1}}); err != nil || l2.create {
		t.Fatalf("expected existing season dir to bypass unnumbered sibling, got %+v %v", l2, err)
	}
	if _, err := locateFill(ctx, p, organize.FillJob{EpisodeKey: organize.EpisodeKey{ID: 42, Season: 3, Episode: 1}}); err == nil {
		t.Fatal("expected unnumbered sibling to block creating a new season dir")
	}

	// Self-heal Review Case B: late-finished staged video (>24h) transitions Review -> Downloading.
	lateStage := root + "/.ppeelist-fill-late"
	lateDir := filepath.Join(base, p.Name, ".ppeelist-fill-late", "release")
	if err := os.MkdirAll(lateDir, 0700); err != nil {
		t.Fatal(err)
	}
	writeUndoFile(t, filepath.Join(lateDir, "River.S02E02.1080p.mkv"), "late video payload")
	jReviewB := organize.FillJob{
		EpisodeKey: organize.EpisodeKey{ID: 42, Season: 2, Episode: 2},
		State:      organize.Review,
		Stage:      lateStage,
		Started:    time.Now().Add(-36 * time.Hour).Unix(),
	}
	if err := saveFill(jReviewB); err != nil {
		t.Fatal(err)
	}
	if err := reconcileReviewFill(ctx, p, jReviewB); err != nil {
		t.Fatal(err)
	}
	c, _ = completionLedger.update(nil)
	gotB := c.Jobs[jReviewB.Key()]
	if gotB.State != organize.Downloading || gotB.Size <= 0 || gotB.File == "" {
		t.Fatalf("expected late staged video to resume downloading, got %+v", gotB)
	}

	// Failed offline download fast-fails Downloading job, records opaque btih token, and filters it on retry.
	oldMgr := tool.DownloadTaskManager
	tool.DownloadTaskManager = tache.NewManager[*tool.DownloadTask](tache.WithWorks(0))
	defer func() { tool.DownloadTaskManager = oldMgr }()
	deadHash := "009ad2f9145e9f706dfe7981aa151f87d3bd38ef"
	deadStage := root + "/.ppeelist-fill-dead"
	if err := os.MkdirAll(filepath.Join(base, p.Name, ".ppeelist-fill-dead"), 0700); err != nil {
		t.Fatal(err)
	}
	deadTask := &tool.DownloadTask{
		Url:        "magnet:?xt=urn:btih:" + deadHash + "&dn=River.S02E02",
		DstDirPath: deadStage,
	}
	deadTask.SetState(tache.StateFailed)
	tool.DownloadTaskManager.Add(deadTask)
	jDead := organize.FillJob{
		EpisodeKey: organize.EpisodeKey{ID: 42, Season: 2, Episode: 2},
		State:      organize.Downloading,
		Source:     "magnet",
		Candidate:  "btih:" + deadHash,
		Stage:      deadStage,
		Started:    time.Now().Add(-2 * time.Minute).Unix(),
	}
	if err := saveFill(jDead); err != nil {
		t.Fatal(err)
	}
	lDead, err := locateFill(ctx, p, jDead)
	if err != nil {
		t.Fatal(err)
	}
	if err := finishFill(ctx, p, jDead, lDead); err != nil {
		t.Fatal(err)
	}
	c, _ = completionLedger.update(nil)
	gotDead := c.Jobs[jDead.Key()]
	if gotDead.State != organize.Waiting || gotDead.Reason != "empty" || !gotDead.HasFailed("btih:"+deadHash) {
		t.Fatalf("expected dead download fast-fail and blacklist, got %+v", gotDead)
	}
	if got := fillCandidates(p, gotDead, []ppeelist.ResourceHit{
		{Kind: "magnet", URL: "magnet:?xt=urn:btih:" + deadHash, Title: "River.S02E02.1080p"},
		{Kind: "magnet", URL: "magnet:?xt=urn:btih:1111111111111111111111111111111111111111", Title: "River.S02E02.1080p"},
	}, nil, ""); len(got) != 1 || !strings.Contains(got[0].URL, "111111") {
		t.Fatalf("expected failed candidate filtered out, got %+v", got)
	}

	// Regression: empty stage directory aged >3h with err==nil must not panic inside isNotFound(nil).
	emptyHash := "2222222222222222222222222222222222222222"
	emptyStage := root + "/.ppeelist-fill-empty-stale"
	if err := os.MkdirAll(filepath.Join(base, p.Name, ".ppeelist-fill-empty-stale"), 0700); err != nil {
		t.Fatal(err)
	}
	jEmpty := organize.FillJob{
		EpisodeKey: organize.EpisodeKey{ID: 42, Season: 2, Episode: 3},
		State:      organize.Downloading,
		Source:     "magnet",
		Candidate:  "btih:" + emptyHash,
		Stage:      emptyStage,
		Started:    time.Now().Add(-4 * time.Hour).Unix(),
	}
	if err := saveFill(jEmpty); err != nil {
		t.Fatal(err)
	}
	lEmpty, err := locateFill(ctx, p, jEmpty)
	if err != nil {
		t.Fatal(err)
	}
	if err := finishFill(ctx, p, jEmpty, lEmpty); err != nil {
		t.Fatal(err)
	}
	c, _ = completionLedger.update(nil)
	gotEmpty := c.Jobs[jEmpty.Key()]
	if gotEmpty.State != organize.Waiting || gotEmpty.Reason != "empty" || !gotEmpty.HasFailed("btih:"+emptyHash) {
		t.Fatalf("expected stale empty stage to retry cleanly without panic, got %+v", gotEmpty)
	}
	if _, err := os.Stat(filepath.Join(base, p.Name, ".ppeelist-fill-empty-stale")); !os.IsNotExist(err) {
		t.Fatalf("expected stale empty stage directory removed, stat err=%v", err)
	}
}
