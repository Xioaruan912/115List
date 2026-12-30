package handles

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/gin-gonic/gin"
)

func TestPpeelistVideoSegmentsPrivacyAndManualMark(t *testing.T) {
	gin.SetMode(gin.TestMode)
	origData := flags.DataDir
	flags.DataDir = t.TempDir()
	defer func() { flags.DataDir = origData }()

	user := &model.User{ID: 77, Username: "seguser", BasePath: "/", Role: model.GENERAL}

	// 1. Private/locked path blocked from marking.
	markBody, _ := json.Marshal(map[string]any{
		"path":     "/@private/secret.mkv",
		"kind":     "intro",
		"start":    10,
		"end":      100,
		"duration": 1800,
	})
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	req := httptest.NewRequest(http.MethodPost, "/api/ppeelist/video/segments/mark", bytes.NewReader(markBody))
	req.Header.Set("Content-Type", "application/json")
	req = req.WithContext(context.WithValue(req.Context(), conf.UserKey, user))
	c.Request = req
	PpeelistVideoSegmentsMark(c)
	var privResp struct {
		Code int `json:"code"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &privResp)
	if privResp.Code != 403 {
		t.Fatalf("expected 403 on private manual mark, got %d (%s)", privResp.Code, w.Body.String())
	}

	// 2. Ordinary episodic path saves manual mark scoped to user profile.
	epPath := "/115/影视库/示例剧 (2024)/S01E01.mkv"
	okBody, _ := json.Marshal(map[string]any{
		"path":     epPath,
		"kind":     "intro",
		"start":    95,
		"end":      185,
		"duration": 2700,
	})
	w2 := httptest.NewRecorder()
	c2, _ := gin.CreateTestContext(w2)
	req2 := httptest.NewRequest(http.MethodPost, "/api/ppeelist/video/segments/mark", bytes.NewReader(okBody))
	req2.Header.Set("Content-Type", "application/json")
	req2 = req2.WithContext(context.WithValue(req2.Context(), conf.UserKey, user))
	c2.Request = req2
	PpeelistVideoSegmentsMark(c2)
	var okResp struct {
		Code int                    `json:"code"`
		Data ppeelist.MediaSegments `json:"data"`
	}
	if err := json.Unmarshal(w2.Body.Bytes(), &okResp); err != nil {
		t.Fatalf("decode resp: %v", err)
	}
	if okResp.Code != 200 || okResp.Data.Intro == nil || okResp.Data.Intro.Start != 95 || okResp.Data.Intro.End != 185 || okResp.Data.Intro.Source != "manual" {
		t.Fatalf("unexpected manual mark response: %+v", okResp)
	}

	// 3. Non-video sidecar and bonus/SP paths return episodic: false.
	for _, skipPath := range []string{
		"/115/影视库/黑色五叶草 (2017)/黑色五叶草 第一季 (2017)/黑色五叶草 - S01E01.tc.ass",
		"/115/影视库/黑色五叶草 (2017)/黑色五叶草 第一季 (2017)/特典/SP/[DBD-Raws][黑色五叶草][SP][07].mkv",
	} {
		qBody, _ := json.Marshal(map[string]any{"path": skipPath})
		wq := httptest.NewRecorder()
		cq, _ := gin.CreateTestContext(wq)
		reqQ := httptest.NewRequest(http.MethodPost, "/api/ppeelist/video/segments", bytes.NewReader(qBody))
		reqQ.Header.Set("Content-Type", "application/json")
		reqQ = reqQ.WithContext(context.WithValue(reqQ.Context(), conf.UserKey, user))
		cq.Request = reqQ
		PpeelistVideoSegments(cq)
		var qResp struct {
			Code int                    `json:"code"`
			Data ppeelist.MediaSegments `json:"data"`
		}
		if err := json.Unmarshal(wq.Body.Bytes(), &qResp); err != nil {
			t.Fatalf("decode resp: %v", err)
		}
		if qResp.Code != 200 || qResp.Data.Episodic {
			t.Fatalf("expected non-episodic for %q, got %+v", skipPath, qResp)
		}
	}
}
