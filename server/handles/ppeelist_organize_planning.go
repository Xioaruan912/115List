package handles

import (
	"context"
	stdpath "path"
	"strconv"
	"strings"
	"time"

	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/organize"
)

type autoFolder struct {
	path  string
	depth int
	plan  *ppeelist.RenamePlan
}

// autoOrganize plans the folder and everything below it and applies the plan
// when nothing needs a person. done is false (and nothing is changed) when the
// download has not landed yet, or a person has to look (final is "" then);
// final is the folder's path afterwards.
// autoWhy: what a person has to look at, and in which folder (as the user sees it below root).
type autoWhy struct {
	need, folder, batch string
	report              *organize.Report
}

func autoOrganize(ctx context.Context, root string) (done bool, final string, why autoWhy, err error) {
	if isPrivateOrLockedRealPath(root) || !posters().CanAutoOrganize(root) {
		return false, "", autoWhy{need: "confirm"}, nil
	}
	release, ok := acquireOrganize([]string{root, stdpath.Dir(root)}, "", false)
	if !ok {
		return false, root, autoWhy{need: "busy"}, nil
	}
	defer release()
	run := &autoRunState{origin: root, batch: "auto-" + strconv.FormatInt(time.Now().UnixNano(), 36)}
	if u, ok := ctx.Value(conf.UserKey).(*model.User); ok {
		if b := organizeStore().BundleBatch(root); b != "" && canUndoBatch(u.ID, b) {
			run.batch = b
			run.report.Changes = 1
		}
	}
	defer setActive(root, "")
	done, final, why, err = settleOrganize(root, func(dir string) (bool, string, autoWhy, bool, error) {
		setActive(root, "identifying")
		if run.before != nil {
			setActive(root, "verifying")
		}
		done, final, w, changed, err := autoOrganizePass(ctx, dir, run)
		if final == "" && dir != root {
			final = dir
		}
		w.batch = run.batch
		if done && !changed && err == nil {
			run.report.Verified = true
		}
		w.report = &run.report
		return done, final, w, changed, err
	})
	why.report = &run.report
	if run.incomplete || run.report.Changes == 0 {
		why.batch = ""
	}
	if done || run.report.Changes > 0 {
		notifyOrganized()
	}
	return
}

func settleOrganize(cur string, passOnce func(string) (bool, string, autoWhy, bool, error)) (bool, string, autoWhy, error) {
	var lastBatch string
	for pass := 0; pass < 4; pass++ {
		done, next, w, restructured, err := passOnce(cur)
		if w.batch != "" {
			lastBatch = w.batch
		}
		if err != nil || !done {
			if lastBatch != "" && w.batch == "" {
				w.batch = lastBatch
			}
			return done, next, w, err
		}
		if next != "" {
			cur = next
		}
		if !restructured {
			return true, cur, w, nil
		}
	}
	// A fourth structural change still needs verification. Leave it pending.
	return false, cur, autoWhy{need: "verify", batch: lastBatch}, nil
}

type autoRunState struct {
	origin     string
	batch      string
	incomplete bool
	before     *organize.Inventory
	report     organize.Report
}

func autoOrganizePass(ctx context.Context, root string, run *autoRunState) (done bool, final string, why autoWhy, restructured bool, err error) {
	tree, err := renameTreeOf(ctx, root, true)
	if err != nil {
		if isNotFound(err) {
			return false, root, autoWhy{need: "missing"}, false, nil
		}

		return false, root, why, false, err
	}
	store := posters()
	folders := make([]*autoFolder, 0, len(tree))
	videos := 0
	var inventory organize.Inventory
	for _, f := range tree {
		objs, err := fs.List(ctx, f.Path, &fs.ListArgs{})
		if err != nil {
			// A changed tree cannot be marked complete from a partial plan.
			if strings.Contains(err.Error(), "not found") || strings.Contains(err.Error(), "does not exist") {
				return false, root, autoWhy{need: "busy"}, false, nil
			}
			return false, root, why, false, err
		}
		digests := map[string]string{}
		entries := make([]ppeelist.RenameEntry, 0, len(objs))
		for _, obj := range objs {
			if !obj.IsDir() && ppeelist.IsVideo(obj.GetName()) {
				digests[obj.GetName()] = organizeDigest(obj)
			}
			entries = append(entries, ppeelist.RenameEntry{Name: obj.GetName(), IsDir: obj.IsDir(), Size: obj.GetSize()})
		}
		// Named after the nearest folder above that found something (as 整理 does).
		var inherit *ppeelist.RenameInherit
		nearest := ""
		for _, above := range folders {
			if strings.HasPrefix(f.Path, above.path+"/") && above.plan.Subject != nil && len(above.path) > len(nearest) {
				nearest = above.path
				inherit = &ppeelist.RenameInherit{Kind: above.plan.Subject.Kind, ID: above.plan.Subject.ID, Season: above.plan.Season, Film: above.plan.Film}
			}
		}
		plan, err := store.PlanRenameIn(ctx, f.Path, entries, 0, inherit)
		if err != nil {
			return false, root, why, false, err
		}
		if f.nested {
			// A season container must have an explicit, same-series placement plan.
			if inherit == nil || inherit.Kind != "tv" || plan.Subject == nil || plan.Subject.Kind != "tv" || plan.Subject.ID != inherit.ID {
				return false, "", autoWhy{need: "confirm", folder: strings.TrimPrefix(f.Path, root)}, false, nil
			}
			actions := map[string]string{}
			for _, it := range plan.Items {
				if it.Action == "up" || it.Action == "unwrap" {
					actions[it.Old] = it.Action
				}
			}
			parent := *plan.Subject
			parent.Dir, parent.Name = stdpath.Dir(f.Path), stdpath.Base(f.Path)
			for _, e := range entries {
				if !e.IsDir || ppeelist.IsSpecialsFolder(e.Name) {
					continue
				}
				n := ppeelist.SeasonOf(e.Name)
				if actions[e.Name] == "" || !store.AcceptSeasonChild(parent, e.Name, n) || isPrivateOrLockedRealPath(stdpath.Join(f.Path, e.Name)) {
					return false, "", autoWhy{need: "confirm", folder: strings.TrimPrefix(f.Path, root)}, false, nil
				}
			}
		}
		if isPrivateOrLockedRealPath(f.Path) {
			return false, "", autoWhy{need: "locked"}, false, nil
		}
		if !validateDestinations(plan) {
			return false, "", autoWhy{need: "exists", folder: strings.TrimPrefix(f.Path, root)}, false, nil
		}
		inventoryWithHashes(&inventory, plan, entries, digests)
		if plan.Reason != "" || plan.Need != "" {
			return false, "", autoWhy{need: firstOf(plan.Need, plan.Reason), folder: strings.TrimPrefix(f.Path, root)}, false, nil // a person decides
		}
		for _, item := range plan.Items {
			if item.Action == "spill" {
				return false, "", autoWhy{need: "confirm", folder: strings.TrimPrefix(f.Path, root)}, false, nil
			}
			if item.Kind != "video" {
				continue
			}
			videos++
			// A video without a name (no episode number, a conflict) or an unconfirmed version: a person decides.
			// Version targets must be explicit and distinct.
			identifiedVersion := safeVersion(plan, item)
			if item.New == "" && item.Reason != "same" && !identifiedVersion {
				return false, "", autoWhy{need: firstOf(item.Reason, "unknown"), folder: strings.TrimPrefix(f.Path, root)}, false, nil
			}
			if item.Reason == "version" && !(identifiedVersion && item.New != "") {
				return false, "", autoWhy{need: "version", folder: strings.TrimPrefix(f.Path, root)}, false, nil
			}
		}
		folders = append(folders, &autoFolder{path: f.Path, depth: f.Depth, plan: plan})
	}
	if run.before != nil && !inventory.Preserves(*run.before) {
		return false, root, autoWhy{need: "integrity"}, false, nil
	}
	changes := run.report.Changes
	run.report = inventory.WithLocalAirDates(store.InventoryDates, time.Now())
	run.report.Changes = changes
	run.before = &inventory
	if videos == 0 {
		return false, root, why, false, nil // not landed yet
	}
	if busyUnder(downloadingInto(), root) {
		return false, root, autoWhy{need: "busy"}, false, nil
	}
	setActive(run.origin, "organizing")
	return executeOrganize(ctx, root, folders, run)
}
