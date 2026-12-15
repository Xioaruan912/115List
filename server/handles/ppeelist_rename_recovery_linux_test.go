//go:build linux

package handles

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
)

func prepareRecoveryRun(t *testing.T) (*model.User, string, *recoveryPreview) {
	t.Helper()
	ctx, dir := undoTestFolder(t)
	if err := posters().SetToken("unused-isolated-test-token"); err != nil {
		t.Fatal(err)
	}
	user := ctx.Value(conf.UserKey).(*model.User)
	user.ID = 11
	writeUndoFile(t, filepath.Join(dir, "old.mkv"), "synthetic media")
	pl := &ppeelist.RenamePlan{Items: []ppeelist.RenameItem{{Old: "old.mkv", New: "new.mkv", Into: "into", Kind: "video"}}}
	objs, err := fs.List(ctx, "/team/a", &fs.ListArgs{Refresh: true})
	if err != nil {
		t.Fatal(err)
	}
	preview := makeRecoveryPreview(ctx, user, "/team/a", objs, pl)
	if preview == nil || len(preview.Rows) != 1 {
		t.Fatal("eligible file missing from preview")
	}
	return user, dir, preview
}

func TestRecoveryApplyThenRestoreThroughHandlers(t *testing.T) {
	user, dir, p := prepareRecoveryRun(t)
	result := invokeHandler(t, user, map[string]any{"id": p.ID, "only": []string{"old.mkv"}}, PpeelistRenameRecoveryApply)
	var output struct {
		Code int             `json:"code"`
		Data recoveryRunView `json:"data"`
	}
	if err := json.Unmarshal(result.Body.Bytes(), &output); err != nil || output.Code != 200 || len(output.Data.Rows) != 1 || output.Data.Rows[0].State != "done" {
		t.Fatalf("%s %v", result.Body, err)
	}
	if bytes, err := os.ReadFile(filepath.Join(dir, "into", "new.mkv")); err != nil || string(bytes) != "synthetic media" {
		t.Fatalf("move not visible: %q %v", bytes, err)
	}
	result = invokeHandler(t, user, map[string]any{"id": p.ID, "action": "restore"}, PpeelistRenameRecoveryContinue)
	if err := json.Unmarshal(result.Body.Bytes(), &output); err != nil || output.Code != 200 || output.Data.Rows[0].State != "restored" {
		t.Fatalf("%s %v", result.Body, err)
	}
	if bytes, err := os.ReadFile(filepath.Join(dir, "old.mkv")); err != nil || string(bytes) != "synthetic media" {
		t.Fatalf("restore not visible: %q %v", bytes, err)
	}
	if _, err := os.Stat(filepath.Join(dir, "into")); err != nil {
		t.Fatal("pre-existing wrapper must remain")
	}
}

func TestRecoveryReconcilesObservedRenameAfterRestart(t *testing.T) {
	user, dir, p := prepareRecoveryRun(t)
	runs, err := readRecoveryRuns()
	if err != nil {
		t.Fatal(err)
	}
	run := runs[p.ID]
	run.Started = true
	run.Rows[0].Pending = true
	run.Rows[0].IntentTo = 1
	posters().Set("old.mkv", "/team/a", &ppeelist.Poster{Kind: "movie", Title: "fixture", ID: 42})
	if err := saveRecoveryRun(run, false); err != nil {
		t.Fatal(err)
	}
	// The storage write committed just before the simulated process exited.
	// Reopen using only the persisted intent and independently observed inode.
	if err := os.Rename(filepath.Join(dir, "old.mkv"), filepath.Join(dir, "new.mkv")); err != nil {
		t.Fatal(err)
	}
	result := invokeHandler(t, user, map[string]any{"id": p.ID, "action": "resume"}, PpeelistRenameRecoveryContinue)
	var output struct {
		Code int             `json:"code"`
		Data recoveryRunView `json:"data"`
	}
	if err := json.Unmarshal(result.Body.Bytes(), &output); err != nil || output.Code != 200 || len(output.Data.Rows) != 1 || output.Data.Rows[0].State != "done" {
		t.Fatalf("%s %v", result.Body, err)
	}
	if _, err := os.Stat(filepath.Join(dir, "into", "new.mkv")); err != nil {
		t.Fatal(err)
	}
	if ids, _ := posters().Lookup("/team/a/into", []string{"new.mkv"}); ids["new.mkv"] == nil || ids["new.mkv"].ID != 42 {
		t.Fatal("poster did not follow reconciled rename and move")
	}
}
