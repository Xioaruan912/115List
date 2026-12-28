package handles

import (
	"context"
	"fmt"
	stdpath "path"
	"strconv"
	"strings"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/organize"
	log "github.com/sirupsen/logrus"
)

// findExistingSeasonTarget locates an existing TV season (or series) folder
// under root for (tvID, season) using the in-memory poster library, avoiding
// extra drive scans. exclude prevents matching the folder currently being moved.
func findExistingSeasonTarget(ctx context.Context, root string, tvID, season int, exclude string) string {
	if tvID <= 0 {
		return ""
	}
	root = stdpath.Clean(root)
	exclude = stdpath.Clean(exclude)
	prefix := root + "/"
	var seasonMatch, seriesMatch string
	var parent ppeelist.Poster
	for _, entry := range posters().Library() {
		if entry.None || entry.Kind != "tv" || entry.ID != tvID || entry.Dir == "" || entry.Name == "" || ppeelist.IsVideo(entry.Name) {
			continue
		}
		p := stdpath.Join(entry.Dir, entry.Name)
		if !strings.HasPrefix(p, prefix) || isPrivateOrLockedRealPath(p) {
			continue
		}
		if exclude != "" && (p == exclude || strings.HasPrefix(p, exclude+"/")) {
			continue
		}
		st := entry.Season
		if st == 0 {
			st = ppeelist.SeasonOf(entry.Name)
		}
		if season > 0 && st == season {
			if seasonMatch != "" && seasonMatch != p {
				return ""
			}
			seasonMatch = p
			continue
		}
		if st == 0 && stdpath.Dir(p) == root {
			if seriesMatch != "" && seriesMatch != p {
				return ""
			}
			seriesMatch = p
			parent = entry
		}
	}
	if seasonMatch != "" {
		if obj, err := fs.Get(ctx, seasonMatch, &fs.GetArgs{NoLog: true}); err == nil && obj != nil && obj.IsDir() {
			return seasonMatch
		}
	}
	if seriesMatch != "" {
		if obj, err := fs.Get(ctx, seriesMatch, &fs.GetArgs{NoLog: true}); err == nil && obj != nil && obj.IsDir() {
			if season > 0 {
				if kids, err := fs.List(ctx, seriesMatch, &fs.ListArgs{}); err != nil {
					return ""
				} else {
					match := ""
					for _, k := range kids {
						if k.IsDir() && stdpath.Join(seriesMatch, k.GetName()) != exclude && posters().AcceptSeasonChild(parent, k.GetName(), season) {
							if match != "" {
								return ""
							}
							match = stdpath.Join(seriesMatch, k.GetName())
						}
					}
					if match != "" {
						return match
					}
				}
			}
			return seriesMatch
		}
	}
	return ""
}

// holdLooseVideos gives a video lying bare in a library root a folder of its
// own (影视库/Other.Mommy…/), so it is a title like the rest and the organizer
// can name it. If a stray TV episode matches an existing series/season folder
// under root, move it straight into that season folder instead of creating a
// coverless orphan folder at the root. A file written a moment ago waits.
func holdLooseVideos(ctx context.Context, root string, objs []model.Obj) []string {
	var made []string
	for _, obj := range objs {
		if obj.IsDir() || !ppeelist.IsVideo(obj.GetName()) || strings.HasPrefix(obj.GetName(), ".") {
			continue
		}
		if at := obj.ModTime(); !at.IsZero() && time.Since(at) < 30*time.Minute {
			continue
		}
		if organizeStore().WasRestored(stdpath.Join(root, obj.GetName()), obj.GetSize()) || isPrivateOrLockedRealPath(stdpath.Join(root, obj.GetName())) || !posters().CanAutoOrganize(stdpath.Join(root, obj.GetName())) {
			continue
		}
		if season, ep := ppeelist.ParseEpisode(obj.GetName()); ep > 0 {
			if p := posters().EpisodeSeries(root, obj.GetName()); p != nil {
				if dst := findExistingSeasonTarget(ctx, root, p.ID, season, ""); dst != "" {
					if existing, err := optionalOrganizeObj(ctx, stdpath.Join(dst, obj.GetName())); err == nil && existing == nil {
						if moveLooseBundle(ctx, root, dst, obj.GetName(), objs) == nil {
							made = append(made, dst)
							log.Infof("tgvio auto organize: stray episode %s into %s", obj.GetName(), dst)
							continue
						}
					}
				}
				// Never wrap a known episode as a new movie on a conflict.
				continue
			}
		}
		name := ppeelist.SafeName(ppeelist.VideoStem(obj.GetName()))
		if r := []rune(strings.TrimSpace(name)); len(r) > 100 {
			name = strings.TrimSpace(string(r[:100]))
		}
		if name == "" {
			continue
		}
		folder := stdpath.Join(root, name)
		for n := 2; n < 50; n++ {
			if found, err := optionalOrganizeObj(ctx, folder); err != nil {
				folder = ""
				break
			} else if found == nil {
				break
			}
			folder = stdpath.Join(root, fmt.Sprintf("%s (%d)", name, n))
		}
		if folder == "" || folder == root || stdpath.Dir(folder) != root || isPrivateOrLockedRealPath(folder) || requireVacant(ctx, folder) != nil {
			continue
		}
		if err := fs.MakeDir(ctx, folder); err != nil {
			continue
		}
		if err := moveLooseBundle(ctx, root, folder, obj.GetName(), objs); err != nil {
			_ = removeEmptyOrganizeDir(ctx, folder)
			continue
		}

		made = append(made, folder)
		log.Infof("tgvio auto organize: loose video %s into %s", obj.GetName(), folder)
	}
	return made
}

var lastRootScan time.Time
var historyCursor string
var audited = organize.AuditCache{}

// scanLibraryRoots: folders put straight into a library folder (by hand, by
// upload, by another tool) wait to be organized like downloads 找资源 made,
// once they have been there a while. Each library folder is read afresh
// every ten minutes; what was there before the first look is left alone.
func scanLibraryRoots(ctx context.Context) {
	if time.Since(lastRootScan) < 10*time.Minute {
		return
	}
	lastRootScan = time.Now()
	restoreWrapperIndexes(ctx)
	refreshOldListing(ctx)
	for _, root := range posters().Config().Paths {
		if root == "/" || !posters().InLibrary(root) || isPrivateOrLockedRealPath(root) {
			continue // the whole drive: no folder of its own to watch
		}
		objs, err := fs.List(ctx, root, &fs.ListArgs{Refresh: true})
		if err != nil {
			continue
		}
		present := map[string]bool{}
		var names []string
		var rootFiles []string
		all := make([]string, 0, len(objs))
		for _, obj := range objs {
			all = append(all, obj.GetName())
			if obj.IsDir() && !ppeelist.SkipDir(obj.GetName()) {
				names = append(names, obj.GetName())
				present[obj.GetName()] = true
			} else if !obj.IsDir() && ppeelist.IsVideo(obj.GetName()) && !strings.HasPrefix(obj.GetName(), ".") {
				rootFiles = append(rootFiles, obj.GetName())
			}
		}
		// A title deleted in the 115 app leaves a record behind: the listing is
		// the truth, so what is not in it is forgotten.
		posters().ForgetMissing(root, all)
		knownRoot := organizeStore().HasBaseline(root)
		baselineFiles := organizeStore().SyncRootFiles(root, rootFiles)
		if knownRoot {
			var freshObjs []model.Obj
			for _, obj := range objs {
				if !obj.IsDir() && baselineFiles[obj.GetName()] {
					continue
				}
				freshObjs = append(freshObjs, obj)
			}
			holdLooseVideos(ctx, root, freshObjs)
		}
		for _, p := range organizeStore().NewFolders(root, names) {
			if !busyUnder(downloadingInto(), p) {
				_ = organizeStore().Mark(p, true)
				log.Infof("tgvio auto organize: new folder %s", p)
			}
		}
		// Stray episode folders at root whose TV series/season already exists
		// (e.g. from interrupted downloads or manual drops) are queued for
		// absorption into their matching season folder.
		busy := downloadingInto()
		// Revisit only real, previously auto-organized series with positive evidence
		// of nesting. Never rescan the drive or requeue a manual completion.
		autoMu.Lock()
		recent := append([]autoNote(nil), autoRecent...)
		autoMu.Unlock()
		completed := map[string]bool{}
		for _, n := range recent {
			if n.Done && strings.HasPrefix(n.Batch, "auto-") {
				completed[n.Path] = true
			}
		}
		// Old releases retained just 20 UI notes. Recover provenance from
		// the durable operation journal without querying 115.
		journalMu.Lock()
		journalLoadLocked()
		for _, b := range journal {
			if !b.Undone && strings.HasPrefix(b.ID, "auto-") && strings.HasPrefix(b.Root, root+"/") {
				folder, _, _ := strings.Cut(strings.TrimPrefix(b.Root, root+"/"), "/")
				completed[stdpath.Join(root, folder)] = true
			}
		}
		journalMu.Unlock()
		_, done, _ := organizeStore().Children(root)
		for _, name := range done {
			dir := stdpath.Join(root, name)
			inspect, repair := organizeStore().AuditEligibility(dir, completed[dir])
			if !inspect || !present[name] || busyUnder(busy, dir) || isPrivateOrLockedRealPath(dir) || !posters().CanAutoOrganize(dir) {
				continue
			}
			if !audited.Due(dir, ppeelist.Names(flags.DataDir).SeasonRevision(dir), time.Now()) {
				continue
			}
			if posters().NeedsSeasonRepair(dir, func(p string) []ppeelist.NameEntry {
				if isPrivateOrLockedRealPath(p) {
					return nil
				}
				return ppeelist.Names(flags.DataDir).Entries(p)
			}) {
				if !repair {
					if repairExactSeason(ctx, dir) {
						continue
					}
					noteAuto(autoNote{Path: dir, At: time.Now(), Why: "person", Need: "confirm"})
					continue
				}
				if err := organizeStore().Mark(dir, true); err == nil {
					log.Infof("ppeelist auto organize: queued nested season repair %s", dir)
				}
			}
		}
		for _, name := range names {
			season, ep := ppeelist.ParseEpisode(name)
			if ep <= 0 {
				continue
			}
			pPath := stdpath.Join(root, name)
			if busyUnder(busy, pPath) || organizeStore().Tracked(pPath) || isPrivateOrLockedRealPath(pPath) {
				continue
			}
			if p := posters().EpisodeSeries(root, name); p != nil && findExistingSeasonTarget(ctx, root, p.ID, season, pPath) != "" {
				_ = organizeStore().Mark(pPath, true)
			}
		}
	}

}

// Move the video last. Failed companion moves can be rolled back without
// losing the root video that triggers discovery on the next pass.
func moveLooseBundle(ctx context.Context, root, dst, video string, objs []model.Obj) error {
	release, ok := acquireOrganize([]string{root, dst}, "", false)
	if !ok {
		return fmt.Errorf("busy")
	}
	defer release()
	if busyUnder(downloadingInto(), root) {
		return fmt.Errorf("busy")
	}
	names := []string{}
	sizes := map[string]int64{}
	stem := ppeelist.VideoStem(video)
	for _, o := range objs {
		name := o.GetName()
		if name == video {
			sizes[name] = o.GetSize()
		}
		if o.IsDir() || !ppeelist.IsCompanion(name) || !strings.HasPrefix(name, stem+".") {
			continue
		}
		for _, other := range objs {
			if other.IsDir() || !ppeelist.IsVideo(other.GetName()) || other.GetName() == video {
				continue
			}
			if strings.HasPrefix(name, ppeelist.VideoStem(other.GetName())+".") {
				return fmt.Errorf("ambiguous companion")
			}
		}
		sizes[name] = o.GetSize()
		names = append(names, name)
	}
	names = append(names, video)
	for _, name := range names {
		from, to := stdpath.Join(root, name), stdpath.Join(dst, name)
		if isPrivateOrLockedRealPath(from) || isPrivateOrLockedRealPath(to) {
			return fmt.Errorf("locked")
		}
		if err := organizeWritable(ctx, root, dst, from, to); err != nil {
			return err
		}
		if err := requireVacant(ctx, to); err != nil {
			return err
		}
	}
	for i, name := range names {
		if err := moveRetrying(ctx, stdpath.Join(root, name), dst); err != nil {
			for _, prev := range names[:i] {
				if requireVacant(ctx, stdpath.Join(root, prev)) == nil && moveRetrying(ctx, stdpath.Join(dst, prev), root) == nil {
					posters().Moved(dst, root, prev)
				}
			}
			noteAuto(autoNote{Path: dst, At: time.Now(), Why: "person", Need: "integrity"})
			return err
		}
		posters().Moved(root, dst, name)
	}
	u := ctx.Value(conf.UserKey).(*model.User)
	batch := organizeStore().BundleBatch(dst)
	if !canUndoBatch(u.ID, batch) {
		batch = "auto-" + strconv.FormatInt(time.Now().UnixNano(), 36)
	}
	if !record(batch, u.ID, &journalOp{Op: "bundle", Dir: dst, Into: root, Moved: names, Sizes: sizes}, 0) {
		batch = ""
	}
	if err := organizeStore().QueueBundle(dst, batch); err != nil {
		return err
	}
	notifyOrganized()
	return nil
}

// One bounded, rotating refresh per root-scan round. Never recursively list
// descendants. Only known, completed TV folders can be selected.
func refreshOldListing(ctx context.Context) {
	idx := ppeelist.Names(flags.DataDir)
	busy := downloadingInto()
	first, next := "", ""
	for _, p := range posters().Library() {
		if p.Kind != "tv" || p.Manual || p.None || p.ID <= 0 || p.Dir == "" || ppeelist.IsMediaFile(p.Name) {
			continue
		}
		d := stdpath.Join(p.Dir, p.Name)
		if !posters().InLibrary(d) || isLibraryRoot(d) || busyUnder(busy, d) || time.Since(idx.LastListing(d)) < 72*time.Hour {
			continue
		}
		if ok, _ := organizeStore().AuditEligibility(d, false); !ok || isPrivateOrLockedRealPath(d) {
			continue
		}
		if first == "" || d < first {
			first = d
		}
		if d > historyCursor && (next == "" || d < next) {
			next = d
		}
	}
	if next == "" {
		next = first
	}
	if next == "" {
		return
	}
	historyCursor = next
	if release, ok := acquireOrganize([]string{next}, "", false); ok {
		defer release()
		_, _ = fs.List(ctx, next, &fs.ListArgs{Refresh: true})
	}
}
