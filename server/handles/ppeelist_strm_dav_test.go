package handles

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/gin-gonic/gin"
)

func TestIsStrmVirtualDAVPath(t *testing.T) {
	if !IsStrmVirtualDAVPath("/@strm") || !IsStrmVirtualDAVPath("/@strm/") || !IsStrmVirtualDAVPath("/@strm/电影/a.strm") {
		t.Fatal("expected @strm paths to match")
	}
	if IsStrmVirtualDAVPath("/115/Movies") || IsStrmVirtualDAVPath("/@strm_other") {
		t.Fatal("unexpected match for non-@strm path")
	}
}

func TestStrmDavTreeHandlers(t *testing.T) {
	gin.SetMode(gin.TestMode)
	now := time.Now()
	root := newDirNode("", now)
	movies := newDirNode("电影", now)
	film := newDirNode("沙丘 (2021)", now)
	strmBytes := []byte("https://example.com/api/ppeelist/library/strm/play?p=1\n")
	nfoBytes := []byte("<movie><title>沙丘</title></movie>")
	addChildNode(root, movies)
	addChildNode(movies, film)
	addChildNode(film, &strmDavNode{name: "沙丘 (2021).strm", modTime: now, data: strmBytes, size: int64(len(strmBytes))})
	addChildNode(film, &strmDavNode{name: "movie.nfo", modTime: now, data: nfoBytes, size: int64(len(nfoBytes))})
	sortTree(root)

	fsys := &strmDavFS{root: root}
	if _, err := fsys.Stat(context.Background(), "/电影/沙丘 (2021)/沙丘 (2021).strm"); err != nil {
		t.Fatalf("stat failed: %v", err)
	}
	if err := fsys.Mkdir(context.Background(), "/电影/test", 0o755); err == nil {
		t.Fatal("expected Mkdir to be forbidden")
	}

	// Verify read-only method rejection & OPTIONS/PROPFIND/GET via ServeStrmWebDAV.
	strmDavCacheMu.Lock()
	strmDavCache = map[string]strmDavCacheEntry{}
	strmDavCacheMu.Unlock()

	adminUser := &model.User{ID: 1, Role: model.ADMIN, BasePath: "/", Permission: 0xffff}
	for _, method := range []string{http.MethodPut, http.MethodDelete, "MKCOL", "MOVE"} {
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		req := httptest.NewRequest(method, "/dav/@strm/电影/test", nil)
		req = req.WithContext(context.WithValue(req.Context(), conf.UserKey, adminUser))
		c.Request = req
		ServeStrmWebDAV(c)
		if w.Code != http.StatusForbidden {
			t.Fatalf("%s expected 403, got %d", method, w.Code)
		}
	}

	// Pre-seed cache for user 1 matching current posters() stats so ServeStrmWebDAV does not touch DB in unit test.
	st := posters().Stats()
	cacheKey := fmt.Sprintf("1|http://example.com|%d|%d|%d", st.Matched, st.Manual, len(posters().Library()))
	strmDavCacheMu.Lock()
	strmDavCache[cacheKey] = strmDavCacheEntry{at: time.Now(), fsys: fsys}
	strmDavCacheMu.Unlock()

	wOpt := httptest.NewRecorder()
	cOpt, _ := gin.CreateTestContext(wOpt)
	reqOpt := httptest.NewRequest(http.MethodOptions, "/dav/@strm", nil)
	reqOpt.Host = "example.com"
	reqOpt = reqOpt.WithContext(context.WithValue(reqOpt.Context(), conf.UserKey, adminUser))
	cOpt.Request = reqOpt
	ServeStrmWebDAV(cOpt)
	if wOpt.Code != http.StatusOK || wOpt.Header().Get("DAV") == "" {
		t.Fatalf("OPTIONS expected 200 with DAV header, got %d (%q)", wOpt.Code, wOpt.Header().Get("DAV"))
	}

	wProp := httptest.NewRecorder()
	cProp, _ := gin.CreateTestContext(wProp)
	reqProp := httptest.NewRequest("PROPFIND", "/dav/@strm/电影", nil)
	reqProp.Host = "example.com"
	reqProp.Header.Set("Depth", "1")
	reqProp = reqProp.WithContext(context.WithValue(reqProp.Context(), conf.UserKey, adminUser))
	cProp.Request = reqProp
	ServeStrmWebDAV(cProp)
	if wProp.Code != http.StatusMultiStatus || !strings.Contains(wProp.Body.String(), "2021") {
		t.Fatalf("PROPFIND expected 207 with 沙丘 (2021), got %d: %s", wProp.Code, wProp.Body.String())
	}

	wGet := httptest.NewRecorder()
	cGet, _ := gin.CreateTestContext(wGet)
	reqGet := httptest.NewRequest(http.MethodGet, "/dav/@strm/电影/沙丘%20(2021)/沙丘%20(2021).strm", nil)
	reqGet.Host = "example.com"
	reqGet = reqGet.WithContext(context.WithValue(reqGet.Context(), conf.UserKey, adminUser))
	cGet.Request = reqGet
	ServeStrmWebDAV(cGet)
	if wGet.Code != http.StatusOK || !strings.Contains(wGet.Body.String(), "/api/ppeelist/library/strm/play") {
		t.Fatalf("GET .strm expected 200, got %d: %s", wGet.Code, wGet.Body.String())
	}
}
