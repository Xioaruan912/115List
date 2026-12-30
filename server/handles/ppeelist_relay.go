package handles

import (
	"context"
	"crypto/rand"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/pkg/utils"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	"github.com/hashicorp/golang-lru/v2/expirable"
)

// Rodel's OpenList connector queries metadata without a UA, then hands the
// URL alone to MPV. Keep the signed download headers on this server.
func needs115Relay(provider, name string, r *http.Request) bool {
	if provider != "115 Cloud" || utils.GetFileType(name) != conf.VIDEO || r.Header.Get("Origin") != "" {
		return false
	}
	ua := strings.ToLower(strings.TrimSpace(r.UserAgent()))
	return ua == "" || strings.Contains(ua, "rodelplayer") || strings.Contains(ua, "rodel player")
}

type relayEntry struct {
	path, id string
	size     int64
	renewed  atomic.Int64
}

var relays = expirable.NewLRU[string, *relayEntry](4096, nil, 6*time.Hour)

func issueRelay(path string, obj model.Obj) string {
	id := rand.Text()
	relays.Add(id, &relayEntry{path: path, id: obj.GetID(), size: obj.GetSize()})
	return id
}

var relayClient = func() *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.ResponseHeaderTimeout = 20 * time.Second
	transport.DisableCompression = true
	return &http.Client{Transport: transport, CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if len(via) > 4 || req.URL.Scheme != "https" {
			return http.ErrUseLastResponse
		}
		if req.URL.Host != via[0].URL.Host {
			req.Header.Del("Cookie")
		}
		return nil
	}}
}()

var relayBytes, relayRequests, relayFailures, relayRetries atomic.Uint64

func PpeelistRelayHealth(c *gin.Context) {
	common.SuccessResp(c, gin.H{"bytes": relayBytes.Load(), "requests": relayRequests.Load(), "failures": relayFailures.Load(), "retries": relayRetries.Load()})
}
func PpeelistRelay(c *gin.Context) {
	c.Header("Cache-Control", "private, no-store")
	id := c.Param("id")
	e, ok := relays.Get(id)
	if !ok {
		c.Status(http.StatusGone)
		return
	}
	st, err := fs.GetStorage(e.path, &fs.GetStoragesArgs{})
	if err != nil || st.Config().Name != "115 Cloud" {
		c.Status(http.StatusGone)
		return
	}
	observeAdminRelayForExternal(c, e.path, e.size, "小幻影视")
	serveRelay(c.Writer, c.Request, func(ctx context.Context, retry bool) (*http.Response, error) {
		if retry {
			e.renewed.Store(time.Now().Unix() / 60)
		}
		bucket := "rodel"
		if epoch := e.renewed.Load(); epoch != 0 {
			bucket += "/" + strconv.FormatInt(epoch, 10)
		}
		const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
		link, obj, err := fs.Link(ctx, e.path, model.LinkArgs{IP: c.ClientIP(), Type: bucket, Header: http.Header{"User-Agent": {ua}}})
		if err != nil {
			return nil, err
		}
		defer link.Close()
		if obj.GetSize() != e.size || obj.GetID() != e.id {
			return nil, http.ErrMissingFile
		}
		return fetchRelay(ctx, c.Request, link, ua)
	}, func(n int64) {
		observeAdminRelayBytesForExternal(c, e.path, n)
	})
}

func fetchRelay(ctx context.Context, in *http.Request, link *model.Link, ua string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, in.Method, link.URL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", ua)
	for _, name := range []string{"User-Agent", "Cookie", "Referer"} {
		if val := link.Header.Get(name); val != "" {
			req.Header.Set(name, val)
		}
	}
	for _, name := range []string{"Range", "If-Range"} {
		if val := in.Header.Get(name); val != "" {
			req.Header.Set(name, val)
		}
	}
	return relayClient.Do(req)
}

type thresholdReader struct {
	r         io.Reader
	total     int64
	fired     bool
	threshold int64
	onReach   func(int64)
}

func (tr *thresholdReader) Read(p []byte) (int, error) {
	n, err := tr.r.Read(p)
	if n > 0 {
		tr.total += int64(n)
		if !tr.fired && tr.total >= tr.threshold && tr.onReach != nil {
			tr.fired = true
			tr.onReach(tr.total)
		}
	}
	return n, err
}

func serveRelay(w http.ResponseWriter, r *http.Request, open func(context.Context, bool) (*http.Response, error), onThreshold ...func(int64)) {
	relayRequests.Add(1)
	res, err := open(r.Context(), false)
	if err == nil && (res.StatusCode == 403 || res.StatusCode == 401 || res.StatusCode == 410) && r.Context().Err() == nil {
		res.Body.Close()
		relayRetries.Add(1)
		res, err = open(r.Context(), true)
	}
	if err != nil {
		if r.Context().Err() == nil {
			relayFailures.Add(1)
		}
		w.WriteHeader(http.StatusBadGateway)
		return
	}
	defer res.Body.Close()
	if res.StatusCode != 200 && res.StatusCode != 206 && res.StatusCode != 416 {
		if res.StatusCode >= 400 {
			relayFailures.Add(1)
			w.WriteHeader(res.StatusCode)
		} else {
			if r.Context().Err() == nil {
				relayFailures.Add(1)
			}
			w.WriteHeader(http.StatusBadGateway)
		}
		return
	}
	for _, key := range []string{"Content-Length", "Content-Range", "Content-Type", "Accept-Ranges", "ETag", "Last-Modified"} {
		if v := res.Header.Get(key); v != "" {
			w.Header().Set(key, v)
		}
	}
	w.WriteHeader(res.StatusCode)
	if r.Method != http.MethodHead && res.StatusCode != 416 {
		var src io.Reader = res.Body
		var cb func(int64)
		var tr *thresholdReader
		if len(onThreshold) > 0 && onThreshold[0] != nil {
			cb = onThreshold[0]
			tr = &thresholdReader{r: res.Body, threshold: 16 << 20, onReach: cb}
			src = tr
		}
		n, err := io.Copy(w, src)
		relayBytes.Add(uint64(n))
		if cb != nil && tr != nil && !tr.fired && n >= 16<<20 {
			tr.fired = true
			cb(n)
		}
		if err != nil && r.Context().Err() == nil {
			relayFailures.Add(1)
		}
	}
}
