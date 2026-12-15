package handles

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	stdpath "path"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/driver"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
)

// Renaming and moving are separate writes. Record the next step before issuing
// it. This first version is limited to files on Linux Local mounts with
// atomic no-replace; a storage with unverified conflict semantics is ineligible.
const recoveryPlanTTL = 30 * time.Minute
const recoveryMaxPlans = 128
const recoveryMaxRows = 12

var recoveryStoreMu sync.Mutex

type recoveryIdentity struct {
	ID       string `json:"id"`
	Kind     string `json:"kind"`
	Size     int64  `json:"size,omitempty"`
	Modified int64  `json:"modified,omitempty"`
}

type recoveryRow struct {
	Old        string           `json:"old"`
	New        string           `json:"new"`
	Into       string           `json:"into,omitempty"`
	Identity   recoveryIdentity `json:"identity"`
	TargetDir  recoveryIdentity `json:"target_dir"`
	State      string           `json:"state"`
	Issue      string           `json:"issue,omitempty"`
	IntentFrom int              `json:"intent_from,omitempty"`
	IntentTo   int              `json:"intent_to,omitempty"`
	Position   int              `json:"position,omitempty"`
	Pending    bool             `json:"pending,omitempty"`
}

type recoveryRun struct {
	ID        string           `json:"id"`
	User      uint             `json:"user"`
	Dir       string           `json:"dir"`
	Storage   string           `json:"storage"`
	SourceDir recoveryIdentity `json:"source_dir"`
	Created   time.Time        `json:"created"`
	Updated   time.Time        `json:"updated"`
	Started   bool             `json:"started"`
	Rows      []recoveryRow    `json:"rows"`
}

func recoveryFile() string { return ppeelist.DataDir(flags.DataDir, "rename-recovery.json") }

func readRecoveryRuns() (map[string]*recoveryRun, error) {
	raw, err := os.ReadFile(recoveryFile())
	if os.IsNotExist(err) {
		return map[string]*recoveryRun{}, nil
	}
	if err != nil {
		return nil, err
	}
	var runs map[string]*recoveryRun
	if err := json.Unmarshal(raw, &runs); err != nil {
		return nil, err
	}
	if runs == nil {
		return nil, fmt.Errorf("invalid recovery data")
	}
	return runs, nil
}

func writeRecoveryRuns(runs map[string]*recoveryRun) error {
	raw, err := json.Marshal(runs)
	if err != nil {
		return err
	}
	target := recoveryFile()
	if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(target), ".rename-recovery-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err = tmp.Write(raw); err == nil {
		err = tmp.Sync()
	}
	closeErr := tmp.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if err := os.Rename(tmp.Name(), target); err != nil {
		return err
	}
	// Make the intent durable before proceeding to storage, including when
	// a restart happens immediately after replacing the ledger.
	d, err := os.Open(filepath.Dir(target))
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}

func saveRecoveryRun(run *recoveryRun, create bool) error {
	recoveryStoreMu.Lock()
	defer recoveryStoreMu.Unlock()
	runs, err := readRecoveryRuns()
	if err != nil {
		return err
	}
	now := time.Now()
	for id, old := range runs {
		if old == nil {
			return fmt.Errorf("invalid recovery record")
		}
		if !old.Started && now.Sub(old.Created) > recoveryPlanTTL {
			delete(runs, id)
		}
	}
	if create {
		var drafts []*recoveryRun
		for _, old := range runs {
			if old.User == run.User && !old.Started {
				drafts = append(drafts, old)
			}
		}
		sort.Slice(drafts, func(i, j int) bool { return drafts[i].Created.After(drafts[j].Created) })
		if len(drafts) >= 12 {
			for _, draft := range drafts[11:] {
				delete(runs, draft.ID)
			}
		}
		// Don't evict unresolved runs. Completed runs retain restore history for
		// 30 days; restored runs are no longer needed.
		for id, old := range runs {
			if old.Started && recoverySettled(old.Rows) && now.Sub(old.Updated) > 30*24*time.Hour {
				delete(runs, id)
			}
		}
		if len(runs) >= recoveryMaxPlans {
			return fmt.Errorf("recovery history is full")
		}
	}
	run.Updated = now
	runs[run.ID] = run
	return writeRecoveryRuns(runs)
}

func recoverySettled(rows []recoveryRow) bool {
	for _, r := range rows {
		if r.Pending || (r.State != "done" && r.State != "restored") {
			return false
		}
	}
	return true
}

func recoveryStorageAt(path string) (driver.Driver, string, string, error) {
	s, actual, err := op.GetStorageAndActualPath(path)
	if err != nil {
		return nil, "", "", err
	}
	if s == nil || s.Config().Name != "Local" {
		return nil, "", "", fmt.Errorf("unsupported recovery storage")
	}
	if _, ok := s.(interface{ SupportsAtomicRecoveryRename() }); !ok {
		return nil, "", "", fmt.Errorf("atomic no-replace rename unavailable")
	}
	cfg := s.GetStorage()
	h := sha256.Sum256([]byte(fmt.Sprintf("%d\x00%s\x00%s\x00%s", cfg.ID, cfg.MountPath, cfg.Driver, cfg.Addition)))
	return s, actual, hex.EncodeToString(h[:]), nil
}

// Local drivers expose no stable object ID. On platforms that expose device
// and inode, pair these with metadata for files. Never use filename or size
// alone; a platform without those identifiers is ineligible.
func identifyRecoveryObject(obj model.Obj) (recoveryIdentity, bool) {
	if obj == nil || model.ObjHasMask(obj, model.Temp) {
		return recoveryIdentity{}, false
	}

	info, err := os.Lstat(obj.GetPath())
	if err != nil || (!info.IsDir() && !info.Mode().IsRegular()) {
		return recoveryIdentity{}, false
	}
	stat := reflect.Indirect(reflect.ValueOf(info.Sys()))
	if !stat.IsValid() || stat.Kind() != reflect.Struct {
		return recoveryIdentity{}, false
	}
	dev, ino := stat.FieldByName("Dev"), stat.FieldByName("Ino")
	if !dev.IsValid() || !ino.IsValid() || (!dev.CanInt() && !dev.CanUint()) || !ino.CanUint() || ino.Uint() == 0 {
		return recoveryIdentity{}, false
	}
	key := recoveryIdentity{ID: fmt.Sprintf("%v:%d", dev.Interface(), ino.Uint()), Kind: "dir"}
	if !info.IsDir() {
		key.Kind, key.Size, key.Modified = "file", info.Size(), info.ModTime().UnixNano()
	}
	return key, true
}

func recoveryDir(ctx context.Context, path, expected string) (driver.Driver, string, recoveryIdentity, error) {
	s, actual, key, err := recoveryStorageAt(path)
	if err != nil || key != expected {
		return nil, "", recoveryIdentity{}, fmt.Errorf("storage changed or destination crosses mounts")
	}
	g, ok := s.(driver.Getter)
	if !ok {
		return nil, "", recoveryIdentity{}, fmt.Errorf("could not inspect folder")
	}
	obj, err := g.Get(ctx, actual)
	if err != nil {
		return nil, "", recoveryIdentity{}, err
	}
	id, ok := identifyRecoveryObject(obj)
	if !ok || id.Kind != "dir" {
		return nil, "", recoveryIdentity{}, fmt.Errorf("could not verify folder identity")
	}
	return s, actual, id, nil
}

func recoveryRowPaths(dir string, r recoveryRow) []string {
	base := stdpath.Join(dir, r.Old)
	if r.Into == "" {
		return []string{base, stdpath.Join(dir, r.New)}
	}
	final := stdpath.Join(dir, r.Into, r.New)
	if r.Old == r.New {
		return []string{base, final}
	}
	return []string{base, stdpath.Join(dir, r.New), final}
}

func recoveryEligibleNames(item ppeelist.RenameItem) bool {
	if item.New == "" || item.Action != "" || (item.Kind != "video" && item.Kind != "subtitle" && item.Kind != "extra") {
		return false
	}
	if checkRelativePath(item.Old) != nil || checkRelativePath(item.New) != nil || (item.Into != "" && checkRelativePath(item.Into) != nil) {
		return false
	}
	if item.Old == item.New {
		return item.Into != ""
	}
	return !strings.EqualFold(item.Old, item.New)
}

type recoveryPreview struct {
	ID   string   `json:"id"`
	Rows []string `json:"rows"`
}

func makeRecoveryPreview(ctx context.Context, user *model.User, dir string, objs []model.Obj, plan *ppeelist.RenamePlan) *recoveryPreview {
	_, _, key, err := recoveryStorageAt(dir)
	if err != nil {
		return nil
	}
	_, _, src, err := recoveryDir(ctx, dir, key)
	if err != nil {
		return nil
	}
	byName := map[string]model.Obj{}
	for _, o := range objs {
		byName[o.GetName()] = o
	}
	var nonce [16]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return nil
	}
	id := hex.EncodeToString(nonce[:])
	run := &recoveryRun{ID: id, User: user.ID, Dir: dir, Storage: key, SourceDir: src, Created: time.Now()}
	preview := &recoveryPreview{ID: id, Rows: []string{}}
	pathClaimed := map[string]bool{}
	for _, item := range plan.Items {
		if len(run.Rows) >= recoveryMaxRows {
			break
		}
		if !recoveryEligibleNames(item) || (item.Into != "" && !user.CanMove()) {
			continue
		}
		if obj := byName[item.Old]; obj == nil || obj.IsDir() {
			continue
		}
		row := recoveryRow{Old: item.Old, New: item.New, Into: item.Into, State: "ready"}
		oldID, ok := identifyRecoveryObject(byName[item.Old])
		if !ok || oldID.Kind != "file" {
			continue
		}
		row.Identity = oldID
		paths := recoveryRowPaths(dir, row)
		collision := false
		for _, p := range paths {
			if pathClaimed[strings.ToLower(p)] {
				collision = true
				break
			}
		}
		if collision || organizeWritable(ctx, paths...) != nil {
			continue
		}
		for _, p := range paths {
			if _, _, actualKey, e := recoveryStorageAt(p); e != nil || actualKey != key {
				collision = true
				break
			}
		}
		if collision {
			continue
		}
		if item.Into != "" {
			// Keeping directory creation out avoids guessing who owns a folder
			// after a restart; this MVP moves into pre-existing folders only.
			target := stdpath.Join(dir, item.Into)
			if organizeWritable(ctx, target) != nil {
				continue
			}
			_, _, row.TargetDir, err = recoveryDir(ctx, target, key)
			if err != nil {
				continue
			}
		}
		for _, p := range paths {
			pathClaimed[strings.ToLower(p)] = true
		}
		run.Rows = append(run.Rows, row)
		preview.Rows = append(preview.Rows, item.Old)
	}
	if len(run.Rows) == 0 || saveRecoveryRun(run, true) != nil {
		return nil
	}
	return preview
}

type recoveryRunView struct {
	ID      string            `json:"id"`
	Path    string            `json:"path"`
	Updated time.Time         `json:"updated"`
	Rows    []recoveryRowView `json:"rows"`
}
type recoveryRowView struct {
	Old   string `json:"old"`
	New   string `json:"new"`
	Into  string `json:"into,omitempty"`
	State string `json:"state"`
	Issue string `json:"issue,omitempty"`
}

func recoveryView(run *recoveryRun, shown string) recoveryRunView {
	out := recoveryRunView{ID: run.ID, Path: shown, Updated: run.Updated, Rows: make([]recoveryRowView, 0, len(run.Rows))}
	for _, r := range run.Rows {
		state := r.State
		if r.Pending {
			state = "uncertain"
		}
		out.Rows = append(out.Rows, recoveryRowView{r.Old, r.New, r.Into, state, r.Issue})
	}
	return out
}

func recoveryUser(c *gin.Context) (*model.User, bool) {
	user, _ := c.Request.Context().Value(conf.UserKey).(*model.User)
	if user == nil || user.IsGuest() || !user.CanRename() || isSubProfileRequest(c) {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return nil, false
	}
	return user, true
}

func PpeelistRenameRecoveryList(c *gin.Context) {
	user, ok := recoveryUser(c)
	if !ok {
		return
	}
	recoveryStoreMu.Lock()
	runs, err := readRecoveryRuns()
	recoveryStoreMu.Unlock()
	if err != nil {
		common.ErrorStrResp(c, "整理记录暂时不可读", 503)
		return
	}
	out := []recoveryRunView{}
	for _, run := range runs {
		if run == nil || run.User != user.ID || !run.Started || !posters().InLibrary(run.Dir) {
			continue
		}
		shown, ok := user.ShowPath(run.Dir)
		if !ok || organizeWritable(c.Request.Context(), run.Dir) != nil {
			continue
		}
		visible := true
		for _, row := range run.Rows {
			if organizeWritable(c.Request.Context(), recoveryRowPaths(run.Dir, row)...) != nil {
				visible = false
				break
			}
		}
		if visible {
			out = append(out, recoveryView(run, shown))
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Updated.After(out[j].Updated) })
	common.SuccessResp(c, gin.H{"items": out})
}

type recoveryRequest struct {
	ID       string   `json:"id"`
	Only     []string `json:"only"`
	Action   string   `json:"action"`
	Password string   `json:"password"`
}

func PpeelistRenameRecoveryApply(c *gin.Context)    { runRecoveryRequest(c, true) }
func PpeelistRenameRecoveryContinue(c *gin.Context) { runRecoveryRequest(c, false) }

func runRecoveryRequest(c *gin.Context, start bool) {
	user, ok := recoveryUser(c)
	if !ok {
		return
	}
	var req recoveryRequest
	if err := c.ShouldBindJSON(&req); err != nil || len(req.ID) != 32 || len(req.Only) > recoveryMaxRows || (start && (len(req.Only) == 0 || req.Action != "")) || (!start && (len(req.Only) != 0 || (req.Action != "resume" && req.Action != "restore"))) {
		common.ErrorStrResp(c, "无效的整理任务请求", 400)
		return
	}
	recoveryStoreMu.Lock()
	runs, err := readRecoveryRuns()
	recoveryStoreMu.Unlock()
	if err != nil {
		common.ErrorStrResp(c, "整理记录暂时不可读", 503)
		return
	}
	run := runs[req.ID]
	if run == nil || run.User != user.ID || !user.Sees(run.Dir) || !posters().InLibrary(run.Dir) {
		common.ErrorStrResp(c, "找不到整理任务", 404)
		return
	}
	shown, _ := user.ShowPath(run.Dir)
	ctx := context.WithValue(context.WithoutCancel(c.Request.Context()), organizePasswordKey{}, req.Password)
	if err := organizeWritable(ctx, run.Dir); err != nil {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return
	}
	release, ok := acquireOrganize([]string{run.Dir}, "", false)
	if !ok {
		common.ErrorStrResp(c, "该目录有整理任务进行中", 409)
		return
	}
	defer release()
	// Reload under the directory lock; another request may have finished
	// between the initial ID lookup and our lock acquisition.
	recoveryStoreMu.Lock()
	runs, err = readRecoveryRuns()
	recoveryStoreMu.Unlock()
	if err != nil {
		common.ErrorStrResp(c, "整理记录暂时不可读", 503)
		return
	}
	run = runs[req.ID]
	if run == nil || (start && (run.Started || time.Since(run.Created) > recoveryPlanTTL)) || (!start && !run.Started) {
		common.ErrorStrResp(c, "计划已使用或过期，请查看整理任务或重新预览", 409)
		return
	}
	if start {
		picked := map[string]bool{}
		for _, name := range req.Only {
			picked[name] = true
		}
		selected := []recoveryRow{}
		for _, row := range run.Rows {
			if picked[row.Old] {
				selected = append(selected, row)
				delete(picked, row.Old)
			}
		}
		if len(picked) != 0 || len(selected) == 0 {
			common.ErrorStrResp(c, "所选项目不在可恢复计划内", 400)
			return
		}
		run.Rows, run.Started = selected, true
	}
	for _, row := range run.Rows {
		if (row.Into != "" && !user.CanMove()) || organizeWritable(ctx, recoveryRowPaths(run.Dir, row)...) != nil {
			common.ErrorResp(c, errs.PermissionDenied, 403)
			return
		}
	}
	if err := saveRecoveryRun(run, false); err != nil {
		common.ErrorStrResp(c, "无法保存整理任务，未继续操作", 503)
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	for i := range run.Rows {
		if err := executeRecoveryRow(ctx, run, i, req.Action == "restore", start); err != nil {
			common.ErrorStrResp(c, "无法保存整理进度，未继续操作；请在整理任务中复核", 503)
			return
		}
		// A backend waiting to reconcile a write must not also queue subsequent writes.
		if run.Rows[i].Pending {
			break
		}
	}
	common.SuccessResp(c, recoveryView(run, shown))
}

// Inspect local directory contents, including objects hidden by a listing policy.
func recoveryFiles(ctx context.Context, s driver.Driver, actual string) ([]model.Obj, error) {

	g, ok := s.(driver.Getter)
	if !ok {
		return nil, fmt.Errorf("cannot inspect local folder")
	}
	obj, err := g.Get(ctx, actual)
	if err != nil {
		return nil, err
	}
	items, err := os.ReadDir(obj.GetPath())
	if err != nil {
		return nil, err
	}
	out := make([]model.Obj, 0, len(items))
	for _, i := range items {
		out = append(out, &model.Object{Name: i.Name(), Path: filepath.Join(obj.GetPath(), i.Name()), IsFolder: i.IsDir()})
	}
	return out, nil
}

func locateRecoveryRow(ctx context.Context, run *recoveryRun, row recoveryRow) (int, error) {
	paths := recoveryRowPaths(run.Dir, row)
	dirs := map[string][]model.Obj{}
	pos := -1
	for i, p := range paths {
		dir := stdpath.Dir(p)
		_, _, key, err := recoveryStorageAt(p)
		if err != nil || key != run.Storage {
			return -1, fmt.Errorf("storage changed")
		}
		if _, ok := dirs[dir]; !ok {
			var expected recoveryIdentity
			if dir == run.Dir {
				expected = run.SourceDir
			} else {
				expected = row.TargetDir
			}
			ds, dp, current, err := recoveryDir(ctx, dir, run.Storage)
			if err != nil || expected != current {
				return -1, fmt.Errorf("folder identity changed")
			}
			dirs[dir], err = recoveryFiles(ctx, ds, dp)
			if err != nil {
				return -1, err
			}
		}
		for _, obj := range dirs[dir] {
			if !strings.EqualFold(obj.GetName(), stdpath.Base(p)) {
				continue
			}
			if obj.GetName() != stdpath.Base(p) || pos >= 0 {
				return -1, fmt.Errorf("ambiguous file location")
			}
			proven, ok := identifyRecoveryObject(obj)
			if !ok || proven != row.Identity {
				return -1, fmt.Errorf("file identity changed or target is occupied")
			}
			// Same storage was checked for each exact path, including nested mounts.
			pos = i
		}
	}
	if pos < 0 {
		return -1, fmt.Errorf("file not found at an expected location")
	}
	return pos, nil
}

func recoveryWrite(ctx context.Context, run *recoveryRun, from, to string) error {
	if err := organizeWritable(ctx, from, to, stdpath.Dir(from), stdpath.Dir(to)); err != nil {
		return err
	}
	s, src, key, err := recoveryStorageAt(from)
	if err != nil || key != run.Storage {
		return fmt.Errorf("source storage changed")
	}
	_, _, key, err = recoveryStorageAt(to)
	if err != nil || key != run.Storage {
		return fmt.Errorf("destination storage changed")
	}
	ctx = context.WithValue(ctx, conf.RecoveryNoReplaceKey, struct{}{})
	ctx = context.WithValue(ctx, conf.SkipHookKey, struct{}{})
	if stdpath.Dir(from) == stdpath.Dir(to) {
		return op.Rename(ctx, s, src, stdpath.Base(to))
	}
	if stdpath.Base(from) != stdpath.Base(to) {
		return fmt.Errorf("invalid move step")
	}
	_, dst, key, err := recoveryStorageAt(stdpath.Dir(to))
	if err != nil || key != run.Storage {
		return fmt.Errorf("destination folder storage changed")
	}
	// op.Move, not fs.Move: never fall back to queued copy-and-delete.
	return op.Move(ctx, s, src, dst)
}

// Metadata hooks are idempotent and may not have run before an interruption.
func repairRecoveryMetadata(from, to string) {
	if stdpath.Dir(from) == stdpath.Dir(to) {
		posters().Renamed(stdpath.Dir(from), stdpath.Base(from), stdpath.Base(to), stdpath.Dir(from))
	} else {
		posters().Moved(stdpath.Dir(from), stdpath.Dir(to), stdpath.Base(to))
	}
	ppeelist.PathMoved(from, to)
}

// A synchronous Local error can be reconciled against the same inode. If its
// location is ambiguous, keep the pending intent and require another check.
func executeRecoveryRow(ctx context.Context, run *recoveryRun, index int, restore, start bool) error {
	row := &run.Rows[index]
	if row.State == "restored" || (!restore && row.State == "done") {
		return nil
	}
	paths := recoveryRowPaths(run.Dir, *row)
	goal := len(paths) - 1
	if restore {
		goal = 0
	}
	mark := func(state, issue string) error {
		row.State, row.Issue = state, issue
		return saveRecoveryRun(run, false)
	}
	stepState := func(p int) string {
		if p == 0 && restore {
			return "restored"
		}
		if p == len(paths)-1 {
			return "done"
		}
		if p == 0 {
			return "ready"
		}
		return "intermediate"
	}
	pos, err := locateRecoveryRow(ctx, run, *row)
	if err != nil {
		return mark("blocked", "无法确认文件位置或目标名称已占用，没有继续写入")
	}
	if row.Pending {
		s, _, _, e := recoveryStorageAt(paths[pos])
		switch {
		case pos == row.IntentTo && row.IntentFrom >= 0 && row.IntentFrom < len(paths):
			repairRecoveryMetadata(paths[row.IntentFrom], paths[pos])
			row.Pending = false
		case pos == row.IntentFrom && e == nil && s.Config().Name == "Local":
			row.Pending = false
		default:
			return mark("blocked", "上一次写入的结果还不能确认；未重试，请稍后复核")
		}
	} else if pos != row.Position || (start && pos != 0) {
		return mark("blocked", "文件位置在本任务之外变更，没有继续写入")
	}
	row.Position = pos
	if err := mark(stepState(pos), ""); err != nil {
		return err
	}
	for pos != goal {
		next := pos + 1
		if restore {
			next = pos - 1
		}
		row.Pending, row.IntentFrom, row.IntentTo = true, pos, next
		if err := saveRecoveryRun(run, false); err != nil {
			return err
		}
		writeErr := recoveryWrite(ctx, run, paths[pos], paths[next])
		observed, checkErr := locateRecoveryRow(ctx, run, *row)
		if checkErr != nil || observed != next {
			s, _, _, e := recoveryStorageAt(paths[pos])
			if checkErr == nil && observed == pos && writeErr != nil && e == nil && s.Config().Name == "Local" {
				row.Pending = false
				return mark(stepState(pos), "此步未写入，可以稍后继续或恢复")
			}
			return mark("blocked", "存储未确认结果；没有重试，不会覆盖目标文件")
		}
		repairRecoveryMetadata(paths[pos], paths[observed])
		row.Pending, row.Position = false, observed
		pos = observed
		if err := mark(stepState(pos), ""); err != nil {
			return err
		}
	}
	return nil
}
