package handles

import (
	"context"
	stdpath "path"
	"sort"
	"time"

	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
)

func executeOrganize(ctx context.Context, root string, folders []*autoFolder, run *autoRunState) (done bool, final string, why autoWhy, restructured bool, err error) {
	lifted := map[string]bool{}
	for _, f := range folders {
		for _, item := range f.plan.Items {
			if item.Action == "up" {
				lifted[f.path] = true
				break
			}
		}
	}
	unwrapped := map[string]bool{}
	for _, f := range folders {
		for _, item := range f.plan.Items {
			if item.Action == "unwrap" && lifted[stdpath.Join(f.path, item.Old)] {
				continue
			}
			// Opened up, or moved up out of a season's folder: its own name is settled where it lands.
			if item.Action == "unwrap" || item.Action == "up" {
				unwrapped[stdpath.Join(f.path, item.Old)] = true
			}
		}
	}
	// Deepest first: renaming a folder moves everything below it.
	sort.SliceStable(folders, func(i, j int) bool { return folders[i].depth > folders[j].depth })
	final = root
	pause := func() { time.Sleep(250 * time.Millisecond) }
	batch := run.batch
	beforeChanges := run.report.Changes
	why.batch = batch
	var admin uint
	if u, ok := ctx.Value(conf.UserKey).(*model.User); ok {
		admin = u.ID
	}
	saveOp := func(op *journalOp, deleted int) {
		run.report.Changes++
		if !record(batch, admin, op, deleted) && op != nil {
			run.incomplete = true
		}
	}
	renamedChild := map[string]map[string]string{}
	resolveChild := func(dir, name string) string {
		if m := renamedChild[dir]; m != nil && m[name] != "" {
			return m[name]
		}
		return name
	}
	for _, f := range folders {
		rank := func(item ppeelist.RenameItem) int {
			switch item.Action {
			case "unwrap", "up":
				return 2
			case "delete":
				return 1
			}
			return 0
		}
		items := append([]ppeelist.RenameItem(nil), f.plan.Items...)
		sort.SliceStable(items, func(i, j int) bool { return rank(items[i]) < rank(items[j]) })
		didUp := false
		for _, item := range items {
			switch {
			case item.Action == "delete":
				if err = removeJunk(ctx, f.path, item.Old); err == nil {
					saveOp(nil, 1)
				}
			case item.Action == "up":
				child := resolveChild(f.path, item.Old)
				if err = moveUp(ctx, f.path, child); err == nil {
					didUp = true
					restructured = true
					saveOp(&journalOp{Op: "up", Dir: f.path, Old: child}, 0)
				}
			case item.Action == "unwrap":
				if lifted[stdpath.Join(f.path, item.Old)] {
					continue
				}
				child := resolveChild(f.path, item.Old)
				var moved []string
				moved, err = unwrapFolder(ctx, f.path, child)
				if len(moved) > 0 {
					restructured = true
					saveOp(&journalOp{Op: "unwrap", Dir: f.path, Old: child, Moved: moved}, 0)
				}
			case item.Action == "spill":
				continue // a person decides
			case item.Reason == "version" && !safeVersion(f.plan, item):
				continue // movie version conflict waits for a person; TV multi-version with distinct New name is placed
			case item.Kind != "folder" && item.New != "":
				if err = placeFile(ctx, f.path, item.Old, item.New, item.Into); err == nil {
					if item.Into != "" {
						restructured = true
					}
					saveOp(placedOp(f.path, item.Old, item.New, item.Into), 0)
				}
			default:
				continue
			}
			if err != nil {
				return false, final, why, restructured, err
			}
			pause()
		}
		if didUp && f.depth > 0 {
			_ = removeEmptyOrganizeDir(ctx, f.path)
		}
		if unwrapped[f.path] {
			continue // opened up by the folder above: its name goes with it
		}
		for _, item := range f.plan.Items {
			if item.Kind != "folder" || item.New == "" {
				continue
			}
			var subject *ppeelist.RenameInherit
			if f.plan.SeriesFirst > 0 {
				subject = &ppeelist.RenameInherit{Kind: "movie", ID: f.plan.SeriesFirst}
			} else if s := f.plan.Subject; s != nil {
				subject = &ppeelist.RenameInherit{Kind: s.Kind, ID: s.ID, Season: f.plan.Season}
			}
			moved, err := renameFolderTo(ctx, f.path, item.New, subject)
			if err != nil {
				return false, final, why, restructured, err
			}
			if parentDir := stdpath.Dir(f.path); moved != "" && stdpath.Base(moved) != stdpath.Base(f.path) {
				if renamedChild[parentDir] == nil {
					renamedChild[parentDir] = map[string]string{}
				}
				renamedChild[parentDir][stdpath.Base(f.path)] = stdpath.Base(moved)
			}
			saveOp(&journalOp{Op: "folder", Dir: stdpath.Dir(f.path), Old: stdpath.Base(f.path), New: item.New}, 0)
			if f.depth == 0 {
				final = moved
			}
			pause()
		}
	}
	return true, final, why, restructured || run.report.Changes != beforeChanges, nil
}
