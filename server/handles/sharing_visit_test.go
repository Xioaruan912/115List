package handles

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/sharing"
	"github.com/gin-gonic/gin"
)

func setupVisitShare(t *testing.T, limit int, expiry *time.Time) (*model.User, string) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	root := t.TempDir()
	dir := filepath.Join(root, "team", "a", "demo")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	for _, file := range []string{"sample.txt", "sample.mp4"} {
		if err := os.WriteFile(filepath.Join(dir, file), []byte("synthetic bytes"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	user := setupBackslashTraversalTest(t, root, 65535)
	user.Username = "fixture-share-owner"
	if err := op.CreateUser(user); err != nil {
		t.Fatal(err)
	}
	return user, createVisitShare(t, user, limit, expiry)
}

func createVisitShare(t *testing.T, user *model.User, limit int, expiry *time.Time) string {
	t.Helper()
	s := &model.Sharing{
		SharingDB: &model.SharingDB{MaxAccessed: limit, Pwd: "demo&code", Expires: expiry},
		Files:     []string{"/team/a/demo"},
		Creator:   user,
	}
	sid, err := op.CreateSharing(s)
	if err != nil {
		t.Fatal(err)
	}
	return sid
}

func shareVisitRequest(user *model.User, method, path, ip string, raw []byte, cookies []*http.Cookie, handler gin.HandlerFunc) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, bytes.NewReader(raw))
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("X-Forwarded-Proto", "https")
	r.RemoteAddr = ip + ":1234"
	for _, cookie := range cookies {
		r.AddCookie(cookie)
	}
	r = r.WithContext(context.WithValue(r.Context(), conf.UserKey, user))
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = r
	handler(c)
	return w
}

func shareVisitEnvelope(t *testing.T, w *httptest.ResponseRecorder, code int, msg string) {
	t.Helper()
	var res struct {
		Code    int
		Message string
	}
	if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil {
		t.Fatalf("decode share response: %v (%s)", err, w.Body.String())
	}
	if w.Code != 200 || res.Code != code || (msg != "" && res.Message != msg) {
		t.Fatalf("want HTTP 200/code %d/%q; got HTTP %d: %s", code, msg, w.Code, w.Body.String())
	}
}

func TestLimitedShareContinuesForCookieHolderOnly(t *testing.T) {
	expiry := time.Now().Add(time.Hour)
	user, sid := setupVisitShare(t, 1, &expiry)
	oldURL := conf.URL
	conf.URL = &url.URL{Path: "/fixture"}
	t.Cleanup(func() { conf.URL = oldURL })
	get := func(pwd string) gin.HandlerFunc {
		return func(c *gin.Context) {
			SharingGet(c, &FsGetReq{Path: "/" + sid, Password: pwd})
		}
	}
	first := shareVisitRequest(user, http.MethodPost, "/fixture/api/fs/get", "192.0.2.1", nil, nil, get("demo&code"))
	shareVisitEnvelope(t, first, 200, "")
	cookies := first.Result().Cookies()
	if len(cookies) != 1 {
		t.Fatalf("limited visit needs one cookie, got %v", cookies)
	}
	cookie := cookies[0]
	if !cookie.HttpOnly || !cookie.Secure || cookie.SameSite != http.SameSiteLaxMode ||
		cookie.Path != "/fixture" || cookie.Domain != "" || cookie.MaxAge != 1800 ||
		len(cookie.Value) != 43 || strings.Contains(cookie.Value, "demo") {
		t.Fatalf("unexpected visit-cookie attributes: %+v", cookie)
	}
	jar, _ := cookiejar.New(nil)
	api, _ := url.Parse("https://fixture.invalid/fixture/api/fs/get")
	down, _ := url.Parse("https://fixture.invalid/fixture/sd/" + sid + "/sample.txt?pwd=demo%26code")
	outside, _ := url.Parse("https://fixture.invalid/other")
	jar.SetCookies(api, cookies)
	if len(jar.Cookies(down)) != 1 || len(jar.Cookies(outside)) != 0 {
		t.Fatal("cookie does not reach the scoped download path only")
	}

	cases := []struct {
		name, ip, pwd string
		cookies       []*http.Cookie
		wantCode      int
		wantMsg       string
	}{
		{"existing visitor", "192.0.2.1", "demo&code", jar.Cookies(api), 200, ""},
		{"new browser on same IP", "192.0.2.1", "demo&code", nil, 500, errs.ShareVisitLimit.Error()},
		{"new browser on different IP", "192.0.2.2", "demo&code", nil, 500, errs.ShareVisitLimit.Error()},
		{"copied cookie name not value", "192.0.2.1", "demo&code", []*http.Cookie{{Name: cookie.Name, Value: "wrong-fixture-token"}}, 500, errs.ShareVisitLimit.Error()},
		{"active visitor wrong code", "192.0.2.1", "bad", jar.Cookies(api), 403, errs.WrongShareCode.Error()},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			w := shareVisitRequest(user, http.MethodPost, "/fixture/api/fs/list", tc.ip, nil, tc.cookies, func(c *gin.Context) {
				req := &ListReq{Path: "/" + sid, Password: tc.pwd}
				req.Validate()
				SharingList(c, req)
			})
			shareVisitEnvelope(t, w, tc.wantCode, tc.wantMsg)
			if len(w.Result().Cookies()) != 0 {
				t.Fatal("continuing a visit must not refresh or manufacture a grant")
			}
			if tc.wantCode == 200 && !strings.Contains(w.Body.String(), "sample.txt") {
				t.Fatal("too little folder content")
			}
		})
	}

	download := func(c *gin.Context) {
		ctx := context.WithValue(c.Request.Context(), conf.SharingIDKey, sid)
		ctx = context.WithValue(ctx, conf.PathKey, "/sample.txt")
		c.Request = c.Request.WithContext(ctx)
		SharingDown(c)
	}
	w := shareVisitRequest(user, http.MethodGet, down.RequestURI(), "192.0.2.1", nil, jar.Cookies(down), download)
	if w.Code != 200 || w.Body.String() != "synthetic bytes" {
		t.Fatalf("download from the paid visit failed: %d %s", w.Code, w.Body.String())
	}
	w = shareVisitRequest(user, http.MethodGet, down.RequestURI(), "192.0.2.1", nil, nil, download)
	if w.Code != 500 || !strings.Contains(w.Body.String(), errs.ShareVisitLimit.Error()) || strings.Contains(w.Body.String(), "synthetic bytes") {
		t.Fatalf("download gave a fresh visitor file content: %d %s", w.Code, w.Body.String())
	}
	w = shareVisitRequest(user, http.MethodGet, down.EscapedPath()+"?pwd=bad", "192.0.2.1", nil, jar.Cookies(down), download)
	if w.Code != 403 || !strings.Contains(w.Body.String(), errs.WrongShareCode.Error()) {
		t.Fatalf("download accepted an incorrect code with a cookie: %d %s", w.Code, w.Body.String())
	}
	w = shareVisitRequest(user, http.MethodPost, "/fixture/api/ppeelist/video", "192.0.2.1",
		[]byte(`{"share":"`+sid+`","share_pwd":"demo&code","path":"/sample.mp4"}`), jar.Cookies(api), PpeelistVideo)
	shareVisitEnvelope(t, w, 200, "")
	s, err := op.GetSharingById(sid)
	if err != nil || s.Accessed != 1 {
		t.Fatalf("same visit was double counted: %+v %v", s, err)
	}
}

func TestLimitedShareRechecksRevocationAndPolicy(t *testing.T) {
	for _, tc := range []struct {
		name string
		edit func(*model.User, *model.Sharing) error
		code int
		msg  string
	}{
		{"disabled share", func(_ *model.User, s *model.Sharing) error { return op.SetSharingDisabled(s.ID, true) }, 500, "the share has expired or is no longer valid"},
		{"deleted share", func(_ *model.User, s *model.Sharing) error { return op.DeleteSharing(s.ID) }, 500, "the share does not exist"},
		{"expired share", func(_ *model.User, s *model.Sharing) error {
			now := time.Now().Add(-time.Hour)
			s.Expires = &now
			return op.UpdateSharing(s)
		}, 500, "the share has expired or is no longer valid"},
		{"changed code", func(_ *model.User, s *model.Sharing) error {
			s.Pwd = "other"
			return op.UpdateSharing(s)
		}, 403, errs.WrongShareCode.Error()},
		{"creator sharing permission removed", func(u *model.User, _ *model.Sharing) error {
			u.Permission = 0
			return op.UpdateUser(u)
		}, 500, "the share has expired or is no longer valid"},
		{"creator disabled", func(u *model.User, _ *model.Sharing) error {
			u.Disabled = true
			return op.UpdateUser(u)
		}, 500, "the share has expired or is no longer valid"},
		{"creator scope changed", func(u *model.User, _ *model.Sharing) error {
			u.BasePath = "/outside"
			return op.UpdateUser(u)
		}, 500, "the share has expired or is no longer valid"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			user, sid := setupVisitShare(t, 1, nil)
			h := func(c *gin.Context) { SharingGet(c, &FsGetReq{Path: "/" + sid, Password: "demo&code"}) }
			first := shareVisitRequest(user, http.MethodPost, "/api/fs/get", "192.0.2.1", nil, nil, h)
			shareVisitEnvelope(t, first, 200, "")
			s, err := op.GetSharingById(sid)
			if err != nil {
				t.Fatal(err)
			}
			if err := tc.edit(user, s); err != nil {
				t.Fatal(err)
			}
			w := shareVisitRequest(user, http.MethodPost, "/api/fs/get", "192.0.2.1", nil, first.Result().Cookies(), h)
			shareVisitEnvelope(t, w, tc.code, tc.msg)
		})
	}
}

func TestShareVisitLastSlotAndUnlimitedDedup(t *testing.T) {
	user, sid := setupVisitShare(t, 1, nil)
	visits := []*sharing.Visit{
		sharing.NewVisit(sid, "demo&code", "192.0.2.1", ""),
		sharing.NewVisit(sid, "demo&code", "192.0.2.1", ""),
	}
	var stale *model.Sharing
	for _, visit := range visits {
		s, err := visit.Check()
		if err != nil {
			t.Fatal(err)
		}
		stale = s
	}
	var wg sync.WaitGroup
	results := make(chan error, len(visits))
	for _, visit := range visits {
		wg.Add(1)
		go func() {
			defer wg.Done()
			token, err := visit.Claim(true)
			if err == nil && token == "" {
				t.Error("limited claim issued no token")
			}
			results <- err
		}()
	}
	wg.Wait()
	close(results)
	ok, denied := 0, 0
	for err := range results {
		switch err {
		case nil:
			ok++
		case errs.ShareVisitLimit:
			denied++
		default:
			t.Fatalf("unexpected claim error %v", err)
		}
	}
	if ok != 1 || denied != 1 {
		t.Fatalf("overbooked visits: %d allowed, %d denied", ok, denied)
	}
	s, err := op.GetSharingById(sid)
	if err != nil || s.Accessed != 1 {
		t.Fatalf("last slot wrong: %+v %v", s, err)
	}
	if consumed, err := op.IncrementSharingAccess(stale); err != nil || consumed {
		t.Fatalf("DB compare-and-increment admitted a stale preflight: %v %v", consumed, err)
	}

	unlimited := createVisitShare(t, user, 0, nil)
	for _, ip := range []string{"192.0.2.1", "192.0.2.1", "192.0.2.2"} {
		visit := sharing.NewVisit(unlimited, "demo&code", ip, "")
		if _, err := visit.Check(); err != nil {
			t.Fatal(err)
		}
		if token, err := visit.Claim(true); err != nil || token != "" {
			t.Fatalf("legacy unlimited share must not need a token: %q %v", token, err)
		}
	}
	s, err = op.GetSharingById(unlimited)
	if err != nil || s.Accessed != 2 {
		t.Fatalf("unlimited share lost IP dedup: %+v %v", s, err)
	}
}
