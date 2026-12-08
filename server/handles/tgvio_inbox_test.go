package handles

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/offline_download/tool"
	"github.com/OpenListTeam/OpenList/v4/internal/task"
	"github.com/OpenListTeam/OpenList/v4/internal/tgvio"
	"github.com/OpenListTeam/tache"
	"github.com/gin-gonic/gin"
)

func TestTgvioInboxReturnsIndependentSourcesWithoutRawDetails(t *testing.T) {
	now := time.Now()
	oldDir, oldDownload := flags.DataDir, tool.DownloadTaskManager
	flags.DataDir = t.TempDir()
	tool.DownloadTaskManager = tache.NewManager[*tool.DownloadTask](tache.WithWorks(0))
	staged.Lock()
	oldLoaded, oldReadFailed, oldByID := staged.loaded, staged.readFailed, staged.byID
	staged.loaded, staged.readFailed = true, false
	staged.byID = map[string]*stagedSession{
		"owned": {ID: "owned", UserID: 41, Path: "/inbox-fixture/uploaded", Updated: now.Add(-time.Hour)},
		"other": {ID: "other", UserID: 42, Path: "/inbox-fixture/other", Updated: now.Add(-time.Hour)},
		"fresh": {ID: "fresh", UserID: 41, Path: "/inbox-fixture/fresh", Updated: now},
	}
	staged.Unlock()
	t.Cleanup(func() {
		flags.DataDir, tool.DownloadTaskManager = oldDir, oldDownload
		staged.Lock()
		staged.loaded, staged.readFailed, staged.byID = oldLoaded, oldReadFailed, oldByID
		staged.Unlock()
	})
	if err := os.MkdirAll(filepath.Join(flags.DataDir, "tgvio"), 0700); err != nil {
		t.Fatal(err)
	}
	write := func(name, raw string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(flags.DataDir, "tgvio", name), []byte(raw), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("organize-recent.json", `[{"path":"/inbox-fixture/secret-folder","why":"person","need":"secret diagnostic"},{"path":"/outside-fixture/other","why":"error"}]`)
	write("follows.json", "{malformed saved record")
	owner := &model.User{ID: 41, Role: model.ADMIN, BasePath: "/inbox-fixture"}
	other := &model.User{ID: 42, Role: model.ADMIN, BasePath: "/inbox-fixture"}
	addTask := func(id string, creator *model.User) {
		t.Helper()
		tk := &tool.DownloadTask{
			TaskExtension: task.TaskExtension{Creator: creator},
			Url:           "https://private.invalid/secret-link", DstDirPath: "/inbox-fixture/private-target",
		}
		tk.SetID(id)
		tk.SetState(tache.StateFailed)
		tool.DownloadTaskManager.Add(tk)
	}
	addTask("offline-owned-id", owner)
	addTask("offline-other-id", other)

	r := gin.New()
	const url = "/api/admin/tgvio/inbox"
	r.GET(url, TgvioInbox)
	request := func(user *model.User, profile *tgvio.Profile) (inboxSnapshot, int, string) {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, url, nil)
		ctx := context.WithValue(req.Context(), conf.UserKey, user)
		if profile != nil {
			ctx = context.WithValue(ctx, conf.ProfileKey, profile)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req.WithContext(ctx))
		var body struct {
			Code int
			Data inboxSnapshot
		}
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if body.Code == 200 && w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("inbox response must not be cached")
		}
		return body.Data, body.Code, w.Body.String()
	}
	out, code, raw := request(owner, nil)
	if code != 200 || len(out.Sources) != 4 || out.CheckedAt.IsZero() {
		t.Fatalf("unexpected inbox response: %s", raw)
	}
	src := map[string]inboxSource{}
	for _, s := range out.Sources {
		src[s.Kind] = s
	}
	if src["organizer"].Counts["review"] != 1 || len(src["organizer"].Counts) != 1 || src["subscriptions"].Status != "error" ||
		src["offline"].Counts["failed"] != 1 || src["uploads"].Counts["resumable"] != 1 {
		t.Fatalf("sources are not independent/filtered: %s", raw)
	}
	for _, secret := range []string{"secret", "/inbox-fixture", "private.invalid", "private-target", "owned-id", "malformed"} {
		if strings.Contains(raw, secret) {
			t.Fatal("unexpected raw source data in inbox response")
		}
	}

	write("follows.json", "[]")
	out, code, _ = request(owner, nil)
	if code != 200 || out.Sources[1].Status != "ok" || len(out.Sources[1].Counts) != 0 {
		t.Fatalf("known empty should not be unknown: %+v", out.Sources)
	}
	if err := os.Remove(filepath.Join(flags.DataDir, "tgvio", "follows.json")); err != nil {
		t.Fatal(err)
	}
	out, code, _ = request(owner, nil)
	if code != 200 || out.Sources[1].Status != "unavailable" {
		t.Fatalf("no snapshot should not be represented as healthy: %+v", out.Sources)
	}

	if _, code, _ := request(owner, &tgvio.Profile{ID: "member"}); code != 403 {
		t.Fatalf("active member profile got code %d", code)
	}
	if _, code, _ := request(&model.User{ID: 41, Role: model.GENERAL}, nil); code != 403 {
		t.Fatalf("non-admin got code %d", code)
	}
}
