package handles

import (
	"context"
	"maps"
	"path"
	"strconv"
	"strings"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/organize"
)

// A legacy completion never grants permission to re-plan a whole show.
// The only allowed operation is unwrapping an independently verified season.
func repairExactSeason(ctx context.Context, root string) bool {
	u, ok := ctx.Value(conf.UserKey).(*model.User)
	if !ok || !u.IsAdmin() || busyUnder(downloadingInto(), root) {
		return false
	}
	release, ok := acquireOrganize([]string{root}, "", false)
	if !ok {
		return false
	}
	defer release()
	idx := ppeelist.Names(flags.DataDir)
	top := idx.Entries(root)
	name := ""
	for _, e := range top {
		if !e.Dir || !organize.SafeTarget(e.Name) {
			continue
		}
		outer := path.Join(root, e.Name)
		inner := path.Join(outer, e.Name)
		if isPrivateOrLockedRealPath(outer) || isPrivateOrLockedRealPath(inner) {
			continue
		}
		if posters().ExactSeasonWrapper(root, e.Name, top, idx.Entries(outer), idx.Entries(inner)) != nil {
			if name != "" {
				return false
			}
			name = e.Name
		}
	}
	if name == "" {
		return false
	}
	dir := path.Join(root, name)
	inner := path.Join(dir, name)
	if !organizeStore().SettledTree(root, dir, inner) {
		return false
	}
	read := func(p string) []ppeelist.NameEntry {
		objs, err := fs.List(ctx, p, &fs.ListArgs{Refresh: true})
		if err != nil {
			return nil
		}
		var out []ppeelist.NameEntry
		for _, obj := range objs {
			out = append(out, ppeelist.NameEntry{Name: obj.GetName(), Dir: obj.IsDir(), Size: obj.GetSize()})
		}
		return out
	}
	liveTop, outer, files := read(root), read(dir), read(inner)
	plan := posters().ExactSeasonWrapper(root, name, liveTop, outer, files)
	if plan == nil {
		return false
	}
	sizes := map[string]int64{}
	var entries []ppeelist.RenameEntry
	for _, e := range files {
		if !organize.SafeTarget(e.Name) || isPrivateOrLockedRealPath(path.Join(inner, e.Name)) || isPrivateOrLockedRealPath(path.Join(dir, e.Name)) {
			return false
		}
		sizes[e.Name] = e.Size
		entries = append(entries, ppeelist.RenameEntry{Name: e.Name, Size: e.Size})
	}
	if len(sizes) != len(files) {
		return false
	}
	var inv organize.Inventory
	inventoryFolder(&inv, plan, entries)
	report := inv.WithLocalAirDates(posters().InventoryDates, time.Now())
	batch := "wrapper-" + strconv.FormatInt(time.Now().UnixNano(), 36)
	setActive(root, "organizing")
	defer setActive(root, "")
	moved, err := unwrapChecked(ctx, dir, name, func(objects []model.Obj) bool {
		if len(objects) != len(sizes) || busyUnder(downloadingInto(), root) || !organizeStore().SettledTree(root, dir, inner) {
			return false
		}
		for _, o := range objects {
			if o.IsDir() || sizes[o.GetName()] <= 0 || sizes[o.GetName()] != o.GetSize() {
				return false
			}
		}
		return true
	})
	if len(moved) == 0 {
		return false
	}
	if !record(batch, u.ID, &journalOp{Op: "unwrap", Dir: dir, Old: name, Moved: moved}, 0) {
		batch = ""
	}
	report.Changes = 1
	setActive(root, "verifying")
	actual := map[string]int64{}
	result := read(dir)
	for _, e := range result {
		if !e.Dir {
			actual[e.Name] = e.Size
		}
	}
	report.Verified = err == nil && len(moved) == len(files) && len(result) == len(files) && maps.Equal(actual, sizes)
	note := autoNote{Path: root, At: time.Now(), Report: &report, Batch: batch, Done: report.Verified}
	if !report.Verified {
		note.Why = "person"
		note.Need = "integrity"
	} else {
		idx.Record(dir, result)
		posters().Renamed(dir, name, name, root)
		posters().RestoreSeasonIdentity(ctx, root, name, result)
	}
	noteAuto(note)
	notifyOrganized()
	return true
}

// Replay only metadata from a verified, non-undone wrapper operation. Never
// replay storage operations. A changed passive listing invalidates the proof.
func restoreWrapperIndexes(ctx context.Context) {
	autoMu.Lock()
	notes := map[string]autoNote{}
	for _, n := range autoRecent {
		if n.Done && n.Report != nil && n.Report.Verified && strings.HasPrefix(n.Batch, "wrapper-") {
			notes[n.Batch] = n
		}
	}
	autoMu.Unlock()
	if len(notes) == 0 {
		return
	}
	journalMu.Lock()
	journalLoadLocked()
	candidates := map[string]journalOp{}
	for _, b := range journal {
		if _, ok := notes[b.ID]; ok && !b.Undone && len(b.Ops) == 1 && b.Ops[0].Op == "unwrap" {
			candidates[b.ID] = b.Ops[0]
		}
	}
	journalMu.Unlock()
	for id, op := range candidates {
		n := notes[id]
		if path.Dir(op.Dir) != n.Path || path.Base(op.Dir) != op.Old || !posters().InLibrary(n.Path) || isPrivateOrLockedRealPath(op.Dir) || !organizeStore().SettledTree(n.Path, op.Dir) {
			continue
		}
		release, ok := acquireOrganize([]string{n.Path}, "", false)
		if !ok {
			continue
		}
		files := ppeelist.Names(flags.DataDir).Entries(op.Dir)
		if matchesWrapperReport(files, op.Moved, n.Report) && posters().RestoreSeasonIdentity(ctx, n.Path, op.Old, files) {
			notifyOrganized()
		}
		release()
	}
}

func matchesWrapperReport(files []ppeelist.NameEntry, moved []string, r *organize.Report) bool {
	if len(files) == 0 || len(files) != len(moved) || len(files) != r.Videos {
		return false
	}
	names := map[string]bool{}
	for _, name := range moved {
		names[name] = true
	}
	var size int64
	for _, e := range files {
		if e.Dir || e.Size <= 0 || !names[e.Name] {
			return false
		}
		delete(names, e.Name)
		size += e.Size
	}
	return size == r.Bytes && len(names) == 0
}
