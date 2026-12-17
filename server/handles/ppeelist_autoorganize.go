package handles

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	stdpath "path"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/offline_download/tool"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/OpenListTeam/tache"
	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
)

// TGVIO: folders 找资源 made are organized by the server once their downloads
// are done — the same plan 整理 shows, applied without asking, but only when
// nothing in it needs a person: every video named, no season to pick, no
// version to confirm. Anything else stays in 整理模式.

var (
	autoOrganizeOnce sync.Once
	autoTried        = map[string]time.Time{} // folder -> last look that left it to a person (or failed)
	autoLanding      = map[string]time.Time{} // folder -> last look that found no video yet
	autoLandingSince = map[string]time.Time{} // folder -> first look that found no video
	autoMissingSince = map[string]time.Time{} // folder -> first look that got object not found
	autoKick         = make(chan struct{}, 1)
	// autoActive: what the organizer is doing with each folder now, for the
	// page to say ("downloading", "waiting", "organizing"); guarded by autoMu.
	autoActive = map[string]string{}

	autoMu     sync.Mutex
	autoRecent []autoNote // newest first, what the organizer did (since the server started)
)

// autoNote is one folder the organizer looked at: organized, or left to a person and why.
type autoNote struct {
	Path string    `json:"path"` // real path, afterwards
	At   time.Time `json:"at"`
	Done bool      `json:"done"`
	Why  string    `json:"why,omitempty"` // "person": something needs a person; "error": it failed; "giveup": the download never finished
	// Batch: the journal's run, to put it back (rename/undo).
	Batch string `json:"batch,omitempty"`
	// Need: why a person has to look ("no-match", "pick-season", "no-episode",
	// "version", "several", "unknown"); Folder: where, when below Path.
	Need   string `json:"need,omitempty"`
	Folder string `json:"folder,omitempty"`
}

func noteAuto(n autoNote) {
	autoMu.Lock()
	defer autoMu.Unlock()
	for i, old := range autoRecent {
		if old.Path == n.Path {
			autoRecent = append(autoRecent[:i], autoRecent[i+1:]...)
			break
		}
	}
	autoRecent = append([]autoNote{n}, autoRecent...)
	if len(autoRecent) > 20 {
		autoRecent = autoRecent[:20]
	}
	if raw, err := json.Marshal(autoRecent); err == nil {
		_ = os.WriteFile(autoRecentFile(), raw, 0o600)
	}
}

func autoRecentFile() string { return ppeelist.DataDir(flags.DataDir, "organize-recent.json") }

// forgetNotes: a folder that was renamed takes the notes about its old paths
// with it — they describe folders that are no longer there, beside the note of
// what it is now.
func forgetNotes(dir string) {
	autoMu.Lock()
	defer autoMu.Unlock()
	kept := autoRecent[:0]
	for _, n := range autoRecent {
		if n.Path == dir || strings.HasPrefix(n.Path, dir+"/") {
			continue
		}
		kept = append(kept, n)
	}
	if len(kept) == len(autoRecent) {
		return
	}
	autoRecent = kept
	if raw, err := json.Marshal(autoRecent); err == nil {
		_ = os.WriteFile(autoRecentFile(), raw, 0o600)
	}
}

var (
	notesPrunedAt time.Time           // guarded by autoMu; the rounds touch it on their own goroutine
	noteGoneAt    = map[string]bool{} // guarded by autoMu: paths the last prune found gone
)

// pruneGoneNotes: a note about a folder that was deleted describes nothing
// either. Every ten minutes the drive is asked, and a note goes only when two
// looks in a row say the folder is gone: one busy or stale listing must not
// empty the panel.
func pruneGoneNotes(ctx context.Context) {
	autoMu.Lock()
	if time.Since(notesPrunedAt) < 10*time.Minute {
		autoMu.Unlock()
		return
	}
	notesPrunedAt = time.Now()
	notes := append([]autoNote(nil), autoRecent...)
	before := make(map[string]bool, len(noteGoneAt))
	for path := range noteGoneAt {
		before[path] = true
	}
	autoMu.Unlock()
	gone, missing := map[string]bool{}, map[string]bool{}
	for _, n := range notes {
		_, err := fs.Get(ctx, n.Path, &fs.GetArgs{NoLog: true})
		switch {
		case err == nil:
			// there: no strike
		case isNotFound(err):
			missing[n.Path] = true
			if before[n.Path] {
				gone[n.Path] = true
			}
		}
	}
	autoMu.Lock()
	noteGoneAt = missing
	if len(gone) == 0 {
		autoMu.Unlock()
		return
	}
	kept := autoRecent[:0]
	for _, n := range autoRecent {
		if !gone[n.Path] {
			kept = append(kept, n)
		}
	}
	autoRecent = kept
	raw, err := json.Marshal(autoRecent)
	autoMu.Unlock()
	log.Infof("tgvio auto organize: %d notes forgotten (their folders are gone)", len(gone))
	if err == nil {
		_ = os.WriteFile(autoRecentFile(), raw, 0o600)
	}
}

func isNotFound(err error) bool {
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "not found") || strings.Contains(msg, "does not exist")
}

// A download is organized as soon as it has landed: the organizer looks every
// 15 seconds (at once when 找资源 marks a folder), waits while the download
// runs, and looks again every 30 seconds until its videos are there.
const (
	autoOrganizeEvery = 15 * time.Second
	autoOrganizeRetry = 30 * time.Minute // left to a person, or failed
	autoLandingRetry  = 30 * time.Second // nothing landed yet
)

// forgetAutoTries: a folder marked again is looked at afresh. The rounds touch
// these maps on their own goroutine only, so this hands the change to it.
func forgetAutoTries(dir string) {
	autoMu.Lock()
	autoForget = append(autoForget, dir)
	autoMu.Unlock()
}

var autoForget []string // guarded by autoMu; applied at the start of a round

// KickAutoOrganize starts a round now (a folder was just marked).
func KickAutoOrganize() {
	select {
	case autoKick <- struct{}{}:
	default:
	}
}

func setActive(dir, state string) {
	autoMu.Lock()
	defer autoMu.Unlock()
	if state == "" {
		delete(autoActive, dir)
	} else {
		autoActive[dir] = state
	}
}

// StartPpeelistAutoOrganize starts the background organizer (once).
func StartPpeelistAutoOrganize() {
	autoOrganizeOnce.Do(func() {
		followPaths()
		if raw, err := os.ReadFile(autoRecentFile()); err == nil {
			_ = json.Unmarshal(raw, &autoRecent)
		}
		go func() {
			time.Sleep(8 * time.Second)
			tick := time.NewTicker(autoOrganizeEvery)
			for {
				autoRefreshTraktToken()
				autoSyncTrakt()
				autoScanAdultInitial()
				autoOrganizeRound()
				select {
				case <-tick.C:
				case <-autoKick:
				}
			}
		}()
	})
}

func autoOrganizeRound() {
	defer func() {
		if r := recover(); r != nil {
			log.Errorf("tgvio auto organize: %v", r)
		}
	}()
	if resourceSites().Config().ManualOrganize || !posters().Enabled() {
		return
	}
	admin, err := op.GetAdmin()
	if err != nil {
		return
	}
	ctx := context.WithValue(context.Background(), conf.UserKey, admin)
	pruneGoneNotes(ctx)
	scanLibraryRoots(ctx)
	autoMu.Lock()
	for _, dir := range autoForget {
		delete(autoTried, dir)
		delete(autoLanding, dir)
		delete(autoLandingSince, dir)
		delete(autoMissingSince, dir)
	}
	autoForget = nil
	autoMu.Unlock()
	pending := organizeStore().Pending(0)
	busy := downloadingInto()
	sort.Strings(pending)
	// Folders no longer waiting drop out of what the page is told.
	waiting := map[string]bool{}
	for _, dir := range pending {
		waiting[dir] = true
	}
	autoMu.Lock()
	for dir := range autoActive {
		if !waiting[dir] {
			delete(autoActive, dir)
		}
	}
	autoMu.Unlock()
	for _, dir := range pending {
		if at, ok := autoTried[dir]; ok && time.Since(at) < autoOrganizeRetry {
			setActive(dir, "")
			continue
		}
		if !posters().InLibrary(dir) {
			continue
		}
		if busyUnder(busy, dir) {
			setActive(dir, "downloading")
			continue
		}
		// Nothing landed for two hours (a download that failed): look only now and then, the drive's listing is not free.
		retry := autoLandingRetry
		if since, ok := autoLandingSince[dir]; ok && time.Since(since) > 2*time.Hour {
			retry = autoOrganizeRetry
		}
		if at, ok := autoLanding[dir]; ok && time.Since(at) < retry {
			continue
		}
		setActive(dir, "organizing")
		done, final, why, err := autoOrganize(ctx, dir)
		if why.need == "missing" {
			setActive(dir, "")
			first, ok := autoMissingSince[dir]
			if !ok {
				autoMissingSince[dir] = time.Now()
			} else if time.Since(first) > 5*time.Minute {
				_ = organizeStore().Mark(dir, false)
				delete(autoMissingSince, dir)
				delete(autoLanding, dir)
				delete(autoLandingSince, dir)
				delete(autoTried, dir)
				log.Infof("tgvio auto organize: dropped missing folder %s", dir)
			}
			continue
		}
		delete(autoMissingSince, dir)
		if why.need == "verify" {
			// A move may have changed the queue key. Retry the actual destination,
			// and back off instead of continuously rearranging a non-converging tree.
			if final != dir {
				_ = organizeStore().Mark(final, true)
			}
			autoTried[final] = time.Now()
			noteAuto(autoNote{Path: final, At: time.Now(), Why: "person", Need: "confirm", Batch: why.batch})
			setActive(dir, "")
			continue
		}
		if why.need == "busy" {
			setActive(dir, "")
			continue
		}
		if err != nil {
			if strings.Contains(err.Error(), "exists") {
				// Two folders want the same name: merging them is a person's call.
				noteAuto(autoNote{Path: final, At: time.Now(), Why: "person", Need: "exists"})
				autoTried[dir] = time.Now()
				delete(autoLanding, dir)
				delete(autoLandingSince, dir)
				setActive(dir, "")
				continue
			}
			log.Warnf("tgvio auto organize %s: %v", dir, err)
			noteAuto(autoNote{Path: final, At: time.Now(), Why: "error"})
			autoTried[dir] = time.Now()
			setActive(dir, "")
			continue
		}
		if !done {
			if final == "" {
				noteAuto(autoNote{Path: dir, At: time.Now(), Why: "person", Need: why.need, Folder: why.folder})
				autoTried[dir] = time.Now()
				setActive(dir, "")
			} else {
				autoLanding[dir] = time.Now() // not landed yet: soon again
				if _, ok := autoLandingSince[dir]; !ok {
					autoLandingSince[dir] = time.Now()
				}
				// A download that has not landed within the window is given up:
				// 115's cloud download can hang for good and the folder would
				// wait forever.
				if giveUpDue(autoLandingSince[dir], time.Now()) {
					cancelDownloadsUnder(dir)
					noteAuto(autoNote{Path: dir, At: time.Now(), Why: "giveup"})
					_ = organizeStore().Mark(dir, false) // out of the queue: discarded, the files stay
					delete(autoLanding, dir)
					delete(autoLandingSince, dir)
					delete(autoTried, dir)
					setActive(dir, "")
					log.Warnf("tgvio auto organize: %s gave up after %s", dir, autoGiveUp)
					continue
				}
				setActive(dir, "waiting")
			}
			continue
		}
		setActive(dir, "")
		delete(autoLanding, dir)
		delete(autoLandingSince, dir)
		noteAuto(autoNote{Path: final, At: time.Now(), Done: true, Batch: why.batch})
		delete(autoTried, dir)
		_ = organizeStore().Mark(dir, false)
		if final != dir {
			_ = organizeStore().Mark(final, false)
			forgetNotes(dir)
		}
		log.Infof("tgvio auto organize: %s -> %s", dir, final)
		effectiveFinal := mergeIntoSeries(ctx, dir, final)
		afterAutoOrganizeSuccess(ctx, effectiveFinal)
	}
	autoGroupCollections(ctx)
	autoCheckFollows(ctx)
	autoCheckWatchlistRadar(ctx)
	autoCheck115HealthAlert(ctx)
}

// mergeIntoSeries: a season organized into (or beside others in) its series'
// folder may leave that folder half a tree (loose episodes of one season
// beside another season's folder, a one-season series with its season twice).
// The series' folder is organized right after, so seasons merge with no one
// waiting. Only a series' own folder, or one this run just made.
func mergeIntoSeries(ctx context.Context, dir, final string) string {
	parent := stdpath.Dir(final)
	made := stdpath.Dir(dir) != parent // put into its series' folder just now
	if !made && !posters().IsSeriesFolder(parent) || isLibraryRoot(parent) || !posters().InLibrary(parent) {
		return final
	}
	setActive(parent, "organizing")
	defer setActive(parent, "")
	done, merged, why, err := autoOrganize(ctx, parent)
	if err != nil {
		log.Warnf("tgvio auto organize (series) %s: %v", parent, err)
		return final
	}
	if !done && why.need == "verify" && merged != "" {
		_ = organizeStore().Mark(merged, true)
		autoTried[merged] = time.Now()
		noteAuto(autoNote{Path: merged, At: time.Now(), Why: "person", Need: "confirm", Batch: why.batch})
	}
	if done {
		noteAuto(autoNote{Path: merged, At: time.Now(), Done: true, Batch: why.batch})
		log.Infof("tgvio auto organize: series %s -> %s", parent, merged)
		if merged != "" {
			return merged
		}
	}
	return final
}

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
		if !strings.HasPrefix(p, prefix) {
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
			seasonMatch = p
			break
		}
		if st == 0 && stdpath.Dir(p) == root && seriesMatch == "" {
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
				if kids, err := fs.List(ctx, seriesMatch, &fs.ListArgs{}); err == nil {
					for _, k := range kids {
						if k.IsDir() && stdpath.Join(seriesMatch, k.GetName()) != exclude && posters().AcceptSeasonChild(parent, k.GetName(), season) {
							return stdpath.Join(seriesMatch, k.GetName())
						}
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
		if !posters().CanAutoOrganize(stdpath.Join(root, obj.GetName())) {
			continue
		}
		if season, ep := ppeelist.ParseEpisode(obj.GetName()); ep > 0 {
			if p := posters().EpisodeSeries(root, obj.GetName()); p != nil {
				if dst := findExistingSeasonTarget(ctx, root, p.ID, season, ""); dst != "" {
					if existing, err := optionalOrganizeObj(ctx, stdpath.Join(dst, obj.GetName())); err == nil && existing == nil {
						if err := moveRetrying(ctx, stdpath.Join(root, obj.GetName()), dst); err == nil {
							posters().Moved(root, dst, obj.GetName())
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
			if found, _ := fs.Get(ctx, folder, &fs.GetArgs{NoLog: true}); found == nil {
				break
			}
			folder = stdpath.Join(root, fmt.Sprintf("%s (%d)", name, n))
		}
		if err := fs.MakeDir(ctx, folder); err != nil {
			continue
		}
		if err := moveRetrying(ctx, stdpath.Join(root, obj.GetName()), folder); err != nil {
			_ = fs.Remove(ctx, folder)
			continue
		}
		if posters().InLibrary(folder) {
			posters().Moved(root, folder, obj.GetName())
		}
		made = append(made, folder)
		log.Infof("tgvio auto organize: loose video %s into %s", obj.GetName(), folder)
	}
	return made
}

var lastRootScan time.Time

// scanLibraryRoots: folders put straight into a library folder (by hand, by
// upload, by another tool) wait to be organized like downloads 找资源 made,
// once they have been there a while. Each library folder is read afresh
// every ten minutes; what was there before the first look is left alone.
func scanLibraryRoots(ctx context.Context) {
	if time.Since(lastRootScan) < 10*time.Minute {
		return
	}
	lastRootScan = time.Now()
	for _, root := range posters().Config().Paths {
		if root == "/" || !posters().InLibrary(root) {
			continue // the whole drive: no folder of its own to watch
		}
		objs, err := fs.List(ctx, root, &fs.ListArgs{Refresh: true})
		if err != nil {
			continue
		}
		var names []string
		all := make([]string, 0, len(objs))
		for _, obj := range objs {
			all = append(all, obj.GetName())
			if obj.IsDir() && !ppeelist.SkipDir(obj.GetName()) {
				names = append(names, obj.GetName())
			}
		}
		// A title deleted in the 115 app leaves a record behind: the listing is
		// the truth, so what is not in it is forgotten.
		posters().ForgetMissing(root, all)
		for _, folder := range holdLooseVideos(ctx, root, objs) {
			_ = organizeStore().Mark(folder, true)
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
			if n.Done && n.Batch != "" {
				completed[n.Path] = true
			}
		}
		_, done, _ := organizeStore().Children(root)
		for _, name := range done {
			dir := stdpath.Join(root, name)
			if !completed[dir] || !slices.Contains(names, name) || busyUnder(busy, dir) || isPrivateOrLockedRealPath(dir) || !posters().CanAutoOrganize(dir) {
				continue
			}
			if posters().NeedsSeasonRepair(dir, func(p string) []ppeelist.NameEntry {
				if isPrivateOrLockedRealPath(p) {
					return nil
				}
				return ppeelist.Names(flags.DataDir).Entries(p)
			}) {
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
			if busyUnder(busy, pPath) {
				continue
			}
			if p := posters().EpisodeSeries(root, name); p != nil && findExistingSeasonTarget(ctx, root, p.ID, season, pPath) != "" {
				_ = organizeStore().Mark(pPath, true)
			}
		}
	}

}

// autoGiveUp: how long a folder waits for its download before the organizer
// gives up on it. 115's cloud download sometimes never finishes, and nothing
// else would ever clear the queue. PPEELIST_AUTO_ORGANIZE_GIVE_UP_MINUTES
// changes it (0 waits forever).
var autoGiveUp = func() time.Duration {
	raw := strings.TrimSpace(ppeelist.Env("AUTO_ORGANIZE_GIVE_UP_MINUTES"))
	if raw == "" {
		return 10 * time.Minute
	}
	if n, err := strconv.Atoi(raw); err == nil {
		return time.Duration(n) * time.Minute
	}
	return 10 * time.Minute
}()

// transientList: a listing that ran into a folder moved a moment ago (115
// answers "object not found") or a dropped connection.
func transientList(err error) bool {
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "not found") || strings.Contains(msg, "does not exist") ||
		strings.Contains(msg, "deadline exceeded") || strings.Contains(msg, "timeout") ||
		strings.Contains(msg, "connection")
}

// giveUpDue: has a folder waited past the window? 0 waits forever.
func giveUpDue(since, now time.Time) bool {
	return autoGiveUp > 0 && now.Sub(since) > autoGiveUp
}

// cancelDownloadsUnder stops the offline downloads (and transfers) still working
// on a folder the organizer has given up on.
func cancelDownloadsUnder(dir string) {
	finished := func(s tache.State) bool {
		return s == tache.StateSucceeded || s == tache.StateCanceled || s == tache.StateFailed
	}
	if tool.DownloadTaskManager != nil {
		for _, t := range tool.DownloadTaskManager.GetAll() {
			if !finished(t.GetState()) && busyUnder([]string{t.DstDirPath}, dir) {
				tool.DownloadTaskManager.Cancel(t.GetID())
			}
		}
	}
	if tool.TransferTaskManager != nil {
		for _, t := range tool.TransferTaskManager.GetAll() {
			if !finished(t.GetState()) && busyUnder([]string{stdpath.Join(t.DstStorageMp, t.DstActualPath)}, dir) {
				tool.TransferTaskManager.Cancel(t.GetID())
			}
		}
	}
}

// downloadingInto lists the folders offline downloads are still working on.
func downloadingInto() []string {
	finished := func(s tache.State) bool {
		return s == tache.StateSucceeded || s == tache.StateCanceled || s == tache.StateFailed
	}
	var out []string
	if tool.DownloadTaskManager != nil {
		for _, t := range tool.DownloadTaskManager.GetAll() {
			if !finished(t.GetState()) {
				out = append(out, t.DstDirPath)
			}
		}
	}
	if tool.TransferTaskManager != nil {
		for _, t := range tool.TransferTaskManager.GetAll() {
			if !finished(t.GetState()) {
				out = append(out, stdpath.Join(t.DstStorageMp, t.DstActualPath))
			}
		}
	}
	return out
}

func busyUnder(busy []string, dir string) bool {
	for _, p := range busy {
		p = stdpath.Clean("/" + p)
		if p == dir || strings.HasPrefix(p, dir+"/") || strings.HasPrefix(dir, p+"/") {
			return true
		}
	}
	return false
}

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
type autoWhy struct{ need, folder, batch string }

func autoOrganize(ctx context.Context, root string) (done bool, final string, why autoWhy, err error) {
	if !posters().CanAutoOrganize(root) {
		return false, root, autoWhy{need: "confirm"}, nil
	}
	release, ok := acquireOrganize([]string{root, stdpath.Dir(root)}, "", false)
	if !ok {
		return false, root, autoWhy{need: "busy"}, nil
	}
	defer release()
	return settleOrganize(root, func(dir string) (bool, string, autoWhy, bool, error) { return autoOrganizePass(ctx, dir) })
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

func autoOrganizePass(ctx context.Context, root string) (done bool, final string, why autoWhy, restructured bool, err error) {
	tree, err := renameTreeOf(ctx, root, true)
	if err != nil {
		if isNotFound(err) {
			return false, root, autoWhy{need: "missing"}, false, nil
		}
		if transientList(err) {
			return false, root, autoWhy{need: "busy"}, false, nil
		}
		return false, root, why, false, err
	}
	store := posters()
	folders := make([]*autoFolder, 0, len(tree))
	videos := 0
	for _, f := range tree {
		objs, err := fs.List(ctx, f.Path, &fs.ListArgs{})
		if err != nil {
			// A changed tree cannot be marked complete from a partial plan.
			if strings.Contains(err.Error(), "not found") || strings.Contains(err.Error(), "does not exist") {
				return false, root, autoWhy{need: "busy"}, false, nil
			}
			return false, root, why, false, err
		}
		entries := make([]ppeelist.RenameEntry, 0, len(objs))
		for _, obj := range objs {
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
			// A video without a name (no episode number, a conflict) or a movie version to confirm: a person decides.
			// TV multi-version episodes already have distinct versioned filenames when New != "".
			isTVVersion := plan.Subject != nil && plan.Subject.Kind == "tv" && item.Reason == "version"
			if item.New == "" && item.Reason != "same" && !isTVVersion {
				return false, "", autoWhy{need: firstOf(item.Reason, "unknown"), folder: strings.TrimPrefix(f.Path, root)}, false, nil
			}
			if item.Reason == "version" && !(isTVVersion && item.New != "") {
				return false, "", autoWhy{need: "version", folder: strings.TrimPrefix(f.Path, root)}, false, nil
			}
		}
		folders = append(folders, &autoFolder{path: f.Path, depth: f.Depth, plan: plan})
	}
	if videos == 0 {
		return false, root, why, false, nil // not landed yet
	}
	unwrapped := map[string]bool{}
	for _, f := range folders {
		for _, item := range f.plan.Items {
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
	batch := "auto-" + strconv.FormatInt(time.Now().UnixNano(), 36)
	why.batch = batch
	var admin uint
	if u, ok := ctx.Value(conf.UserKey).(*model.User); ok {
		admin = u.ID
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
					record(batch, admin, nil, 1)
				}
			case item.Action == "up":
				child := resolveChild(f.path, item.Old)
				if err = moveUp(ctx, f.path, child); err == nil {
					didUp = true
					restructured = true
					record(batch, admin, &journalOp{Op: "up", Dir: f.path, Old: child}, 0)
				}
			case item.Action == "unwrap":
				child := resolveChild(f.path, item.Old)
				var moved []string
				moved, err = unwrapFolder(ctx, f.path, child)
				if len(moved) > 0 {
					restructured = true
					record(batch, admin, &journalOp{Op: "unwrap", Dir: f.path, Old: child, Moved: moved}, 0)
				}
			case item.Action == "spill":
				continue // a person decides
			case item.Reason == "version" && (f.plan.Subject == nil || f.plan.Subject.Kind != "tv" || item.New == ""):
				continue // movie version conflict waits for a person; TV multi-version with distinct New name is placed
			case item.Kind != "folder" && item.New != "":
				if err = placeFile(ctx, f.path, item.Old, item.New, item.Into); err == nil {
					if item.Into != "" {
						restructured = true
					}
					record(batch, admin, placedOp(f.path, item.Old, item.New, item.Into), 0)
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
			// A folder of an episode ("[ANi] … - 171 ….mp4/") would take the
			// title's own name, which its parent already has: instead of failing
			// every round, its contents move up beside the others.
			target := stdpath.Join(stdpath.Dir(f.path), item.New)
			// Only a folder below the one being organized: for the organized
			// folder itself ("黑色五叶草" -> "黑色五叶草 (2017)") a target that
			// exists is a duplicate series folder, a person's merge, never an
			// episode wrapper to open up.
			if f.depth > 0 && target != f.path {
				if obj, _ := fs.Get(ctx, target, &fs.GetArgs{NoLog: true}); obj != nil {
					if f.plan.Subject != nil && f.plan.Subject.Kind == "tv" && f.plan.Season > 0 && obj.IsDir() {
						if merr := mergeDirIntoExisting(ctx, f.path, target); merr != nil {
							return false, final, why, restructured, merr
						} else {
							restructured = true
							pause()
							continue
						}
					}
					if moved, uerr := unwrapFolder(ctx, stdpath.Dir(f.path), item.Old); uerr == nil {
						if len(moved) > 0 {
							restructured = true
							record(batch, admin, &journalOp{Op: "unwrap", Dir: stdpath.Dir(f.path), Old: item.Old, Moved: moved}, 0)
						}
						continue
					}
				}
			}
			var subject *ppeelist.RenameInherit
			if f.plan.SeriesFirst > 0 {
				subject = &ppeelist.RenameInherit{Kind: "movie", ID: f.plan.SeriesFirst}
			} else if s := f.plan.Subject; s != nil {
				subject = &ppeelist.RenameInherit{Kind: s.Kind, ID: s.ID, Season: f.plan.Season}
			}
			moved, err := renameFolderTo(ctx, f.path, item.New, subject)
			if err != nil {
				// A stray TV episode folder sitting at a library root (e.g.
				// "[Group] Show S02E07 ...") wants the series name that already
				// exists: safely merge its contents into the matching season folder
				// (content-verified dedup, differing versions preserved).
				if f.depth == 0 && strings.Contains(err.Error(), "exists") &&
					isLibraryRoot(stdpath.Dir(f.path)) && f.plan.Subject != nil && f.plan.Subject.Kind == "tv" && f.plan.Season > 0 {
					if seasonDir := findExistingSeasonTarget(ctx, stdpath.Dir(f.path), f.plan.Subject.ID, f.plan.Season, f.path); seasonDir != "" {
						if merr := mergeDirIntoExisting(ctx, f.path, seasonDir); merr == nil {
							final = seasonDir
							restructured = true
							_ = organizeStore().Mark(seasonDir, true)
							log.Infof("tgvio auto organize: absorbed stray episode folder %s -> %s", f.path, seasonDir)
							pause()
							continue
						}
					}
				}
				return false, final, why, restructured, err
			}
			if parentDir := stdpath.Dir(f.path); moved != "" && stdpath.Base(moved) != stdpath.Base(f.path) {
				if renamedChild[parentDir] == nil {
					renamedChild[parentDir] = map[string]string{}
				}
				renamedChild[parentDir][stdpath.Base(f.path)] = stdpath.Base(moved)
			}
			record(batch, admin, &journalOp{Op: "folder", Dir: stdpath.Dir(f.path), Old: stdpath.Base(f.path), New: item.New}, 0)
			if f.depth == 0 {
				final = moved
			}
			pause()
		}
	}
	return true, final, why, restructured, nil
}

func firstOf(values ...string) string {
	for _, v := range values {
		if v != "" {
			return v
		}
	}
	return ""
}

// PpeelistOrganizeRecent: GET /api/tgvio/organize/recent — what the organizer did lately, in the folders this user sees.
func PpeelistOrganizeRecent(c *gin.Context) {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	autoMu.Lock()
	notes := append([]autoNote(nil), autoRecent...)
	autoMu.Unlock()
	out := []autoNote{}
	for _, n := range notes {
		if isPrivateOrLockedRealPath(n.Path) {
			continue
		}
		if shown, ok := user.ShowPath(n.Path); ok {
			n.Path = shown
			if !canUndoBatch(user.ID, n.Batch) {
				n.Batch = ""
			}
			out = append(out, n)
		}
	}
	autoMu.Lock()
	active := make([]gin.H, 0, len(autoActive))
	for dir, state := range autoActive {
		if isPrivateOrLockedRealPath(dir) {
			continue
		}
		if shown, ok := user.ShowPath(dir); ok {
			active = append(active, gin.H{"path": shown, "state": state})
		}
	}
	autoMu.Unlock()
	removed := []gin.H{}
	for _, f := range recentSwept(50) {
		if isPrivateOrLockedRealPath(f.Path) {
			continue
		}
		if shown, ok := user.ShowPath(f.Path); ok {
			removed = append(removed, gin.H{"path": shown, "size": f.Size, "at": f.At})
		}
	}
	common.SuccessResp(c, gin.H{"items": out, "active": active, "removed": removed})
}
