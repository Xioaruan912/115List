package handles

import (
	"context"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRelayFilter(t *testing.T) {
	old := conf.SlicesMap[conf.VideoTypes]
	defer func() { conf.SlicesMap[conf.VideoTypes] = old }()
	conf.SlicesMap[conf.VideoTypes] = []string{"mp4"}
	req := httptest.NewRequest("POST", "/api/fs/get", nil)
	for _, test := range []struct {
		ua, driver, file string
		ok               bool
	}{
		{"", "115 Cloud", "a.mp4", true}, {"RodelPlayer/2", "115 Cloud", "a.mp4", true}, {"Mozilla/5", "115 Cloud", "a.mp4", false}, {"", "Local", "a.mp4", false}, {"", "115 Cloud", "a.txt", false}} {
		req.Header.Set("User-Agent", test.ua)
		if needs115Relay(test.driver, test.file, req) != test.ok {
			t.Fatal(test)
		}
	}
}
func TestRelayRange(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Cookie") != "origin=ok" || r.UserAgent() != "bound" || r.Header.Get("Range") != "bytes=3-5" || r.Header.Get("Authorization") != "" {
			t.Error("wrong upstream headers")
		}
		w.Header().Set("Content-Range", "bytes 3-5/10")
		w.Header().Set("Set-Cookie", "origin=private")
		w.WriteHeader(206)
		w.Write([]byte("345"))
	}))
	defer upstream.Close()
	for _, method := range []string{"GET", "HEAD"} {
		r := httptest.NewRequest(method, "/relay", nil)
		r.Header.Set("Authorization", "private")
		r.Header.Set("Cookie", "user=private")
		r.Header.Set("Range", "bytes=3-5")
		w := httptest.NewRecorder()
		calls := 0
		serveRelay(w, r, func(ctx context.Context, retry bool) (*http.Response, error) {
			calls++
			if !retry {
				return &http.Response{StatusCode: 403, Body: http.NoBody}, nil
			}
			return fetchRelay(ctx, r, &model.Link{URL: upstream.URL, Header: http.Header{"Cookie": {"origin=ok"}, "User-Agent": {"bound"}}}, "fallback")
		})
		if calls != 2 || w.Code != 206 || w.Header().Get("Set-Cookie") != "" || w.Header().Get("Content-Range") != "bytes 3-5/10" || (method == "GET" && w.Body.String() != "345") || (method == "HEAD" && w.Body.Len() > 0) {
			t.Fatal(w)
		}
	}
}
