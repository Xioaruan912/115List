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
	"github.com/gin-gonic/gin"
)

func TestTgvioProfilesEndpointsAndOwnerPinGuard(t *testing.T) {
	gin.SetMode(gin.TestMode)
	flags.DataDir = t.TempDir()

	owner := &model.User{ID: 99, Username: "alice", Role: model.ADMIN, BasePath: "/"}

	// Set owner PIN via /profiles/owner
	body, _ := json.Marshal(map[string]any{
		"owner_name":     "妈妈",
		"owner_color":    "rose",
		"prompt_on_open": true,
		"new_pin":        "1357",
	})
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodPost, "/api/ppeelist/profiles/owner", bytes.NewReader(body))
	c.Request.Header.Set("Content-Type", "application/json")
	c.Request = c.Request.WithContext(context.WithValue(c.Request.Context(), conf.UserKey, owner))
	PpeelistProfilesOwner(c)
	if w.Code != http.StatusOK {
		t.Fatalf("owner update failed: %d %s", w.Code, w.Body.String())
	}
	var resp struct {
		Code int `json:"code"`
		Data struct {
			OwnerHasPin bool   `json:"owner_has_pin"`
			OwnerToken  string `json:"owner_token"`
		} `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil || resp.Code != 200 || !resp.Data.OwnerHasPin || resp.Data.OwnerToken == "" {
		t.Fatalf("unexpected owner response: %s", w.Body.String())
	}

	// Saving a child profile without owner token must fail with 423
	saveBody, _ := json.Marshal(map[string]any{
		"name":          "宝宝",
		"color":         "amber",
		"icon":          "smile",
		"kids":          true,
		"only_kids_cat": true,
		"paths":         []string{"/115/动画"},
	})
	w2 := httptest.NewRecorder()
	c2, _ := gin.CreateTestContext(w2)
	c2.Request = httptest.NewRequest(http.MethodPost, "/api/ppeelist/profiles/save", bytes.NewReader(saveBody))
	c2.Request.Header.Set("Content-Type", "application/json")
	c2.Request = c2.Request.WithContext(context.WithValue(c2.Request.Context(), conf.UserKey, owner))
	PpeelistProfilesSave(c2)
	var errResp struct {
		Code int `json:"code"`
	}
	_ = json.Unmarshal(w2.Body.Bytes(), &errResp)
	if errResp.Code != 423 {
		t.Fatalf("expected 423 without owner token, got %s", w2.Body.String())
	}

	// With owner token it succeeds
	w3 := httptest.NewRecorder()
	c3, _ := gin.CreateTestContext(w3)
	c3.Request = httptest.NewRequest(http.MethodPost, "/api/ppeelist/profiles/save", bytes.NewReader(saveBody))
	c3.Request.Header.Set("Content-Type", "application/json")
	c3.Request.Header.Set("X-Profile-Owner-Token", resp.Data.OwnerToken)
	c3.Request = c3.Request.WithContext(context.WithValue(c3.Request.Context(), conf.UserKey, owner))
	PpeelistProfilesSave(c3)
	var okResp struct {
		Code int `json:"code"`
		Data struct {
			SavedID string `json:"saved_id"`
		} `json:"data"`
	}
	_ = json.Unmarshal(w3.Body.Bytes(), &okResp)
	if okResp.Code != 200 || okResp.Data.SavedID == "" {
		t.Fatalf("expected 200 with owner token, got %s", w3.Body.String())
	}
}
