package webdav

import (
	"fmt"
	"net/http"
	"testing"

	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/pkg/errors"
)

func TestPutErrorStatus(t *testing.T) {
	for _, tc := range []struct {
		err  error
		want int
	}{
		{errors.WithStack(fmt.Errorf("init: %w", errs.UploadResultUnknown)), http.StatusBadGateway},
		{errors.WithStack(errs.ObjectNotFound), http.StatusNotFound},
		{errs.UploadNotSupported, http.StatusMethodNotAllowed},
		{errors.New("unexpected error"), http.StatusMethodNotAllowed},
	} {
		if got := putErrorStatus(tc.err); got != tc.want {
			t.Errorf("%v: got %d, want %d", tc.err, got, tc.want)
		}
	}
}
