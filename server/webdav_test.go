package server

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/server/webdav"
)

func TestIsBenignWebDAVClientErr(t *testing.T) {
	mkcolReq := httptest.NewRequest(http.MethodPost, "/dav/115/clip/media", nil)
	mkcolReq.Method = "MKCOL"
	if !isBenignWebDAVClientErr(mkcolReq, webdav.ErrLocked) {
		t.Fatal("expected webdav.ErrLocked on MKCOL to be treated as benign client conflict")
	}
	propfindReq := httptest.NewRequest("PROPFIND", "/dav/115/missing", nil)
	if !isBenignWebDAVClientErr(propfindReq, os.ErrNotExist) {
		t.Fatal("expected os.ErrNotExist on PROPFIND to be benign")
	}
	if !isBenignWebDAVClientErr(propfindReq, errs.ObjectNotFound) {
		t.Fatal("expected errs.ObjectNotFound on PROPFIND to be benign")
	}
	putReq := httptest.NewRequest(http.MethodPut, "/dav/115/upload.bin", nil)
	if isBenignWebDAVClientErr(putReq, errors.New("storage io failure")) {
		t.Fatal("expected storage io failure on PUT to remain an error")
	}
}
