package handles

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/gin-gonic/gin"
)

func TestTgvioAdultStrmAuthAndSubProfileIsolation(t *testing.T) {
	gin.SetMode(gin.TestMode)
	prevDir := flags.DataDir
	flags.DataDir = t.TempDir()
	defer func() { flags.DataDir = prevDir }()

	r := gin.New()
	r.GET("/api/ppeelist/adult/strm/play", PpeelistAdultStrmPlay)
	r.GET("/api/ppeelist/adult/strm/sub", PpeelistAdultStrmSub)

	// 1. Wrong/empty token returns 404
	w1 := httptest.NewRecorder()
	req1, _ := http.NewRequest(http.MethodGet, "/api/ppeelist/adult/strm/play?key=x&token=bad", nil)
	r.ServeHTTP(w1, req1)
	if w1.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for invalid token, got %d", w1.Code)
	}

	// 2. Sub-profile header is strictly blocked with 404 even with token
	tok := adultStore().EnsureStrmToken()
	w2 := httptest.NewRecorder()
	req2, _ := http.NewRequest(http.MethodGet, "/api/ppeelist/adult/strm/play?key=x&token="+tok, nil)
	req2.Header.Set("X-Tgvio-Profile", "kids")
	r.ServeHTTP(w2, req2)
	if w2.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for sub-profile request, got %d", w2.Code)
	}
}
