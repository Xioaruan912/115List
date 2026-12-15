package handles

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/gin-gonic/gin"
)

func TestTgvioDanmakuMatchSendAndPrivacyIsolation(t *testing.T) {
	gin.SetMode(gin.TestMode)
	prevData := flags.DataDir
	flags.DataDir = t.TempDir()
	defer func() { flags.DataDir = prevData }()

	var upstreamCalls atomic.Int32
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstreamCalls.Add(1)
		switch r.URL.Path {
		case "/api/v2/search/episodes":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"animes": []map[string]any{{
					"animeTitle": "测试番剧",
					"episodes":   []map[string]any{{"episodeId": 501, "episodeTitle": "第1集"}},
				}},
			})
		case "/api/v2/comment/501":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"comments": []map[string]any{{"p": "10.0,1,16777215", "m": "测试弹幕"}},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()

	t.Setenv("PPEELIST_DANDAN_BASE", ts.URL)
	store := ppeelist.NewDanmakuStore(t.TempDir(), ts.Client())
	appID := "test-app"
	appSecret := "test-secret"
	bilOff := false
	if _, err := store.UpdateConfig(ppeelist.DanmakuPatch{DandanAppID: &appID, DandanAppSecret: &appSecret, BilibiliEnabled: &bilOff}); err != nil {
		t.Fatal(err)
	}
	danmakuStoreOverride = store
	defer func() { danmakuStoreOverride = nil }()

	user := &model.User{ID: 1, Username: "admin", BasePath: "/", Role: model.ADMIN, Permission: 65535}
	call := func(fn gin.HandlerFunc, body any) *httptest.ResponseRecorder {
		raw, _ := json.Marshal(body)
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		req := httptest.NewRequest(http.MethodPost, "/", bytes.NewReader(raw))
		req.Header.Set("Content-Type", "application/json")
		req = req.WithContext(context.WithValue(req.Context(), conf.UserKey, user))
		c.Request = req
		fn(c)
		return w
	}

	// 1. Private/locked path (with password) must NEVER call upstream danmaku provider.
	wPriv := call(PpeelistDanmakuMatch, map[string]any{"path": "/影视库/私密/video.mp4", "password": "secret"})
	if wPriv.Code != 200 || upstreamCalls.Load() != 0 {
		t.Fatalf("expected 200 with 0 upstream calls on locked path, got code=%d calls=%d body=%s", wPriv.Code, upstreamCalls.Load(), wPriv.Body.String())
	}

	// 2. Normal path matches upstream + accepts room comment send.
	wMatch := call(PpeelistDanmakuMatch, map[string]any{"path": "/影视库/测试番剧/S01E01.mkv"})
	if wMatch.Code != 200 || upstreamCalls.Load() == 0 {
		t.Fatalf("expected match upstream call, got code=%d calls=%d body=%s", wMatch.Code, upstreamCalls.Load(), wMatch.Body.String())
	}
	wSend := call(PpeelistDanmakuSend, map[string]any{"path": "/影视库/测试番剧/S01E01.mkv", "t": 22.5, "m": 1, "c": 0xFFFFFF, "text": "家庭吐槽"})
	if wSend.Code != 200 {
		t.Fatalf("expected send 200, got %d body=%s", wSend.Code, wSend.Body.String())
	}
	if got := store.LoadRoom("/影视库/测试番剧/S01E01.mkv"); len(got) != 1 || got[0].Text != "家庭吐槽" {
		t.Fatalf("expected room comment persisted, got %+v", got)
	}
}
