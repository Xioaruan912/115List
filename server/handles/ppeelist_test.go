package handles

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

// A clean request must name entries: an empty list would empty the whole bin.
func TestRecycleCleanRefusesMissingOrEmptyIDs(t *testing.T) {
	gin.SetMode(gin.TestMode)
	for _, body := range []string{`{}`, `{"ids":[]}`, `{"ids":[""]}`, `not json`} {
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Request = httptest.NewRequest(http.MethodPost, "/api/admin/ppeelist/recycle/clean", strings.NewReader(body))
		c.Request.Header.Set("Content-Type", "application/json")
		PpeelistRecycleClean(c)
		if !strings.Contains(w.Body.String(), `"code":400`) {
			t.Errorf("body %s: want a 400, got %s", body, w.Body.String())
		}
	}
}

func TestRecycleListRejectsAnOversizedPage(t *testing.T) {
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodGet, "/api/admin/ppeelist/recycle?limit=5000", nil)
	PpeelistRecycleList(c)
	if !strings.Contains(w.Body.String(), `"code":400`) {
		t.Errorf("want a 400, got %s", w.Body.String())
	}
}

func TestTgvioStatsProvidesLegacyBreakerFlag(t *testing.T) {
	for _, open := range []bool{true, false} {
		state := map[string]any{"115_breaker": map[string]any{"open": open}}
		result := withLegacyBreakerFlag(state)
		if got, ok := result["circuit_open"].(bool); !ok || got != open {
			t.Fatalf("open=%v: legacy flag = %#v", open, result["circuit_open"])
		}
		if got := result["115_breaker"].(map[string]any)["open"]; got != open {
			t.Fatalf("nested state changed: %#v", got)
		}
	}
	if _, ok := withLegacyBreakerFlag(map[string]any{"115_breaker": map[string]any{"open": "unknown"}})["circuit_open"]; ok {
		t.Fatal("unknown state must not be published as closed")
	}
}
