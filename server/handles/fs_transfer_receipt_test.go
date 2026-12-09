package handles

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/task"
	"github.com/gin-gonic/gin"
)

func decodeMoveCopyReceipt(t *testing.T, status int, body []byte) *moveCopyReceipt {
	t.Helper()
	var res struct {
		Code int
		Data struct {
			Receipt *moveCopyReceipt
		}
	}
	if err := json.Unmarshal(body, &res); err != nil {
		t.Fatal(err)
	}
	if status != http.StatusOK || res.Code != 200 || res.Data.Receipt == nil || res.Data.Receipt.Version != 1 {
		t.Fatalf("expected version 1 success envelope; got status %d, %s", status, body)
	}
	return res.Data.Receipt
}

func TestMoveCopyReceiptDispatch(t *testing.T) {
	gin.SetMode(gin.TestMode)
	names := []string{"正常.txt", "conflict", "queued", "no-id", "uncertain", "later-conflict", "later"}
	paths := []string{"/src/正常.txt", "", "/src/queued", "/src/no-id", "/src/uncertain", "", "/src/later"}
	var calls []string
	req := MoveCopyReq{Names: names, ReceiptVersion: 1}
	receipt := newMoveCopyReceipt(req)
	receipt.skipConflict(1)
	receipt.skipConflict(5)
	queuedTask := &fs.FileTransferTask{}
	queuedTask.SetID("fixture-1")
	handler := func(c *gin.Context) {
		runMoveCopy(c, "move", paths, "/dst", receipt, func(_ context.Context, path, dst string, skipHook ...bool) (task.TaskExtensionInfo, error) {
			calls = append(calls, path)
			switch path {
			case "/src/queued":
				return queuedTask, nil
			case "/src/no-id":
				return &fs.FileTransferTask{}, nil
			case "/src/uncertain":
				return nil, errors.New("synthetic remote error with hidden path")
			default:
				return nil, nil
			}
		})
	}
	w := invokeHandler(t, nil, nil, handler)
	res := decodeMoveCopyReceipt(t, w.Code, w.Body.Bytes())
	want := []moveCopyReceiptItem{
		{Name: "正常.txt", Status: "completed"},
		{Name: "conflict", Status: "skipped_conflict"},
		{Name: "queued", Status: "queued", TaskID: "fixture-1"},
		{Name: "no-id", Status: "uncertain"},
		{Name: "uncertain", Status: "uncertain"},
		{Name: "later-conflict", Status: "unattempted"},
		{Name: "later", Status: "unattempted"},
	}
	if !slices.Equal(res.Items, want) || !slices.Equal(calls, []string{"/src/正常.txt", "/src/queued", "/src/no-id", "/src/uncertain"}) {
		t.Fatalf("items = %+v, calls = %v; want %+v and stop at uncertain item", res.Items, calls, want)
	}
	if body := w.Body.String(); strings.Contains(body, "hidden path") || strings.Contains(body, "/src/") {
		t.Fatalf("internal details leaked: %s", body)
	}
}

func TestMoveCopyReceiptLegacyQueuedEnvelope(t *testing.T) {
	queuedTask := &fs.FileTransferTask{}
	queuedTask.SetID("fixture-legacy")
	for _, action := range []string{"move", "copy"} {
		w := invokeHandler(t, nil, nil, func(c *gin.Context) {
			runMoveCopy(c, action, []string{"/src/queued"}, "/dst", nil, func(_ context.Context, _, _ string, _ ...bool) (task.TaskExtensionInfo, error) {
				return queuedTask, nil
			})
		})
		var res struct {
			Code int
			Data struct {
				Message string
				Tasks   []TaskInfo
			}
		}
		if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil {
			t.Fatal(err)
		}
		if w.Code != http.StatusOK || res.Code != 200 || strings.Contains(w.Body.String(), `"receipt"`) ||
			res.Data.Message != "Successfully created 1 "+action+" task(s)" ||
			len(res.Data.Tasks) != 1 || res.Data.Tasks[0].ID != "fixture-legacy" {
			t.Fatalf("legacy %s queued response changed: %d %s", action, w.Code, w.Body.String())
		}
	}
}

func TestFsMoveCopyReceiptActualHandlers(t *testing.T) {
	gin.SetMode(gin.TestMode)
	root := t.TempDir()
	for _, dir := range []string{"team/a/source", "team/a/destination"} {
		if err := os.MkdirAll(filepath.Join(root, dir), 0700); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range []string{"source/正常.txt", "source/conflict.txt", "source/later.txt", "destination/conflict.txt"} {
		if err := os.WriteFile(filepath.Join(root, "team/a", name), []byte("fixture"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	user := setupBackslashTraversalTest(t, root, 1<<3|1<<5|1<<6)
	req := MoveCopyReq{SrcDir: "/source", DstDir: "/destination", Names: []string{"conflict.txt"}, SkipExisting: true, ReceiptVersion: 1}
	forbidden := *user
	forbidden.Permission = 0
	for _, handler := range []gin.HandlerFunc{FsMove, FsCopy} {
		denied := invokeHandler(t, &forbidden, req, handler)
		if denied.Code != http.StatusOK || !strings.Contains(denied.Body.String(), `"code":403`) ||
			strings.Contains(denied.Body.String(), `"receipt"`) {
			t.Fatalf("permission response changed: %d %s", denied.Code, denied.Body.String())
		}
		got := invokeHandler(t, user, req, handler)
		res := decodeMoveCopyReceipt(t, got.Code, got.Body.Bytes())
		if !slices.Equal(res.Items, []moveCopyReceiptItem{{Name: "conflict.txt", Status: "skipped_conflict"}}) {
			t.Fatalf("all-skipped receipt %+v", res.Items)
		}
	}
	req.Names = []string{"正常.txt", "missing.txt", "later.txt"}
	w := invokeHandler(t, user, req, FsMove)
	res := decodeMoveCopyReceipt(t, w.Code, w.Body.Bytes())
	want := []moveCopyReceiptItem{
		{Name: "正常.txt", Status: "completed"},
		{Name: "missing.txt", Status: "uncertain"},
		{Name: "later.txt", Status: "unattempted"},
	}
	if !slices.Equal(res.Items, want) {
		t.Fatalf("receipt %+v; want %+v", res.Items, want)
	}
	for _, file := range []string{"destination/正常.txt", "source/later.txt"} {
		if _, err := os.Stat(filepath.Join(root, "team/a", file)); err != nil {
			t.Fatalf("unexpected mutation: %s: %v", file, err)
		}
	}
	req.Names = []string{"later.txt", "conflict.txt"}
	req.SkipExisting = false
	w = invokeHandler(t, user, req, FsMove)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"code":403`) || strings.Contains(w.Body.String(), `"receipt"`) {
		t.Fatalf("preflight should remain a 403 envelope: %d %s", w.Code, w.Body.String())
	}
	if _, err := os.Stat(filepath.Join(root, "team/a/source/later.txt")); err != nil {
		t.Fatalf("preflight mutated a previous item: %v", err)
	}
	req.ReceiptVersion = 0
	req.Names = []string{"conflict.txt"}
	req.SkipExisting = true
	w = invokeHandler(t, user, req, FsCopy)
	if got := strings.TrimSpace(w.Body.String()); got != `{"code":200,"message":"success","data":{"message":"Copy operations completed immediately"}}` {
		t.Fatalf("legacy all-skipped copy changed shape: %s", got)
	}
	req.Names = []string{"missing.txt"}
	w = invokeHandler(t, user, req, FsMove)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"code":500`) || strings.Contains(w.Body.String(), `"receipt"`) {
		t.Fatalf("legacy execution error changed: %d %s", w.Code, w.Body.String())
	}
}
