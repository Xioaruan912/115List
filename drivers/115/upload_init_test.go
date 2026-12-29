package _115

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/stream"
	"github.com/OpenListTeam/OpenList/v4/pkg/utils"
	driver115 "github.com/SheltonZhu/115driver/pkg/driver"
)

func TestUploadInitStatus(t *testing.T) {
	for _, tc := range []struct {
		payload     string
		unknown, ok bool
	}{
		{`{"status":2}`, false, true},
		{`{"status":1}`, false, true},
		{`{"status":7,"statuscode":701,"sign_key":"test","sign_check":"0-1"}`, false, true},
		{`{"status":0}`, true, false},
		{`{"state":false,"errno":99,"error":"private-marker"}`, false, false},
		{`{"status":9}`, true, false},
		{`{}`, true, false},
		{`{"status":false,"statusmsg":"private-marker"}`, false, false},
		{`{"statuscode":402,"statusmsg":"private-marker"}`, false, false},
		{`{"status":7,"statuscode":701}`, false, false},
	} {
		_, err := parseUploadInit([]byte(tc.payload))
		if (err == nil) != tc.ok || errors.Is(err, errs.UploadResultUnknown) != tc.unknown || (err != nil && strings.Contains(err.Error(), "private-marker")) {
			t.Errorf("payload=%s error=%v", tc.payload, err)
		}
	}
}

func TestVerifyUploadReceipt(t *testing.T) {
	hash := strings.Repeat("a", 40)
	target := driver115.FileInfo{FileID: "17", CategoryID: "4", Name: "sample.bin", Size: 7, Sha1: strings.ToUpper(hash)}
	page := func(items ...driver115.FileInfo) *driver115.FileListResp {
		return &driver115.FileListResp{BasicResp: driver115.BasicResp{State: true}, CategoryID: "4", Count: len(items), Files: items}
	}
	for _, tc := range []struct {
		name   string
		change func(*driver115.FileListResp)
		ok     bool
	}{
		{"exact", func(*driver115.FileListResp) {}, true},
		{"wrong folder", func(p *driver115.FileListResp) { p.CategoryID = "5" }, false},
		{"wrong parent", func(p *driver115.FileListResp) { p.Files[0].CategoryID = "5" }, false},
		{"partial", func(p *driver115.FileListResp) { p.Count++ }, false},
		{"duplicate", func(p *driver115.FileListResp) { p.Files = append(p.Files, target); p.Count++ }, false},
		{"same size different hash", func(p *driver115.FileListResp) { p.Files[0].Sha1 = strings.Repeat("B", 40) }, false},
		{"wrong size", func(p *driver115.FileListResp) { p.Files[0].Size++ }, false},
		{"wrong name", func(p *driver115.FileListResp) { p.Files[0].Name = "other.bin" }, false},
		{"folder", func(p *driver115.FileListResp) { p.Files[0].FileID = "" }, false},
		{"rejected", func(p *driver115.FileListResp) { p.State = false }, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := page(target)
			tc.change(p)
			found := verifiedUpload(p, "4", "sample.bin", 7, hash)
			if (found != nil) != tc.ok || (found != nil && found.GetID() != "17") {
				t.Fatalf("match=%v", found)
			}
		})
	}
	if verifiedUpload(page(target), "4", "sample.bin", 7, "") != nil {
		t.Fatal("missing hash")
	}
}

func TestCancelledUploadDoesNotReadBack(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := (&Pan115{}).verifyUpload(ctx, "4", "sample.bin", 7, strings.Repeat("A", 40), errs.UploadResultUnknown)
	if !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}

type uploadTransport func(*http.Request) (*http.Response, error)

func (f uploadTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// Exercise Put and the actual SDK via an isolated transport. A lost receipt
// must never cause a second POST, including when listing is eventually consistent.
func TestPutUnknownInitResponse(t *testing.T) {
	const data = "fixture"
	hash, err := utils.HashReader(utils.SHA1, strings.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name          string
		status, reads int
		ok            bool
	}{
		{"landed", 200, 1, true},
		{"delayed visibility", 200, 2, true},
		{"not found", 200, 2, false},
		{"denied", 403, 0, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			writes, reads := 0, 0
			tr := uploadTransport(func(r *http.Request) (*http.Response, error) {
				status := 200
				body := ""
				switch r.Method {
				case "POST":
					writes++
					status = tc.status
					body = strings.Repeat("x", 156)
				case "GET":
					reads++
					if r.URL.Query().Get("cid") != "4" {
						t.Fatal("wrong directory")
					}
					body = `{"state":true,"cid":"4","count":0,"data":[]}`
					if tc.ok && reads == tc.reads {
						body = fmt.Sprintf(`{"state":true,"cid":"4","count":1,"data":[{"cid":"4","fid":"17","n":"sample.bin","s":7,"sha":"%s","pc":"test"}]}`, hash)
					}
				default:
					t.Fatal(r.Method)
				}
				return &http.Response{Request: r, Header: http.Header{"Content-Type": {"application/json"}}, StatusCode: status, Body: io.NopCloser(strings.NewReader(body))}, nil
			})
			client := driver115.New(driver115.WithClient(&http.Client{Transport: tr}))
			client.UserID, client.Userkey = 1, "fixture"
			client.UploadMetaInfo = &driver115.UploadMetaInfo{SizeLimit: 1024}
			d := &Pan115{client: client}
			file, err := os.CreateTemp(t.TempDir(), "upload")
			if err != nil {
				t.Fatal(err)
			}
			defer file.Close()
			if _, err = file.WriteString(data); err != nil {
				t.Fatal(err)
			}
			if _, err = file.Seek(0, 0); err != nil {
				t.Fatal(err)
			}
			input := &stream.FileStream{Reader: file, Obj: &model.Object{Name: "sample.bin", Size: int64(len(data))}}
			obj, err := d.Put(context.Background(), &model.Object{ID: "4", IsFolder: true}, input, func(float64) {})
			if writes != 1 || reads != tc.reads || (err == nil) != tc.ok || (tc.ok && (obj == nil || obj.GetID() != "17")) || (!tc.ok && tc.status == 200 && !errors.Is(err, errs.UploadResultUnknown)) {
				t.Fatalf("writes=%d reads=%d error=%v", writes, reads, err)
			}
		})
	}
}
