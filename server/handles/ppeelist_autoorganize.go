package handles

import (
	"context"
	"encoding/json"
	"os"
	stdpath "path"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/offline_download/tool"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/organize"
	"github.com/OpenListTeam/tache"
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
	Report  *organize.Report `json:"report,omitempty"`
	RetryAt time.Time        `json:"retry_at,omitzero"`
	Path    string           `json:"path"` // real path, afterwards
	At      time.Time        `json:"at"`
	Done    bool             `json:"done"`
	Why     string           `json:"why,omitempty"` // "person": something needs a person; "error": it failed; "giveup": the download never finished
	// Batch: the journal's run, to put it back (rename/undo).
	Batch string `json:"batch,omitempty"`
	// Need: why a person has to look ("no-match", "pick-season", "no-episode",
	// "version", "several", "unknown"); Folder: where, when below Path.
	Need   string `json:"need,omitempty"`
	Folder string `json:"folder,omitempty"`
}

func isNotFound(err error) bool {
	if err == nil {
		return false
	}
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
		go warmLibraryCalendars()
		go completionWorker()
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
				case <-tool.Completions():
					// Let the task manager publish the terminal state first.
					time.Sleep(250 * time.Millisecond)
					clear(autoLanding)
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
	reconcileAutoNotes()
	if resourceSites().Config().ManualOrganize || !posters().Enabled() {
		return
	}
	admin, err := op.GetAdmin()
	if err != nil {
		return
	}
	ctx := context.WithValue(context.Background(), conf.UserKey, admin)
	recoverIntegrityNote(ctx, admin.ID)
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
		if isLibraryRoot(dir) || !posters().InLibrary(dir) || isPrivateOrLockedRealPath(dir) {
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
				_, _ = organizeStore().Defer(dir, "missing", nil)
				noteAuto(autoNote{Path: dir, At: time.Now(), Why: "missing", Need: "missing"})
				delete(autoMissingSince, dir)
				delete(autoLanding, dir)
				delete(autoLandingSince, dir)
				delete(autoTried, dir)
				log.Infof("tgvio auto organize: dropped missing folder %s", dir)
			}
			continue
		}
		delete(autoMissingSince, dir)
		if why.need == "verify" || why.need == "integrity" {
			// A move may have changed the queue key. Retry the actual destination,
			// and back off instead of continuously rearranging a non-converging tree.
			if final != dir {
				_ = organizeStore().Mark(final, true)
			}
			autoTried[final] = time.Now()
			_, _ = organizeStore().Defer(final, why.need, nil)
			noteAuto(autoNote{Path: final, At: time.Now(), Why: "person", Need: why.need, Batch: why.batch, Report: why.report})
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
				if final == "" {
					final = dir
				}
				_, _ = organizeStore().Defer(final, "exists", nil)
				noteAuto(autoNote{Path: final, At: time.Now(), Why: "person", Need: "exists", Batch: why.batch, Report: why.report})
				autoTried[dir] = time.Now()
				delete(autoLanding, dir)
				delete(autoLandingSince, dir)
				setActive(dir, "")
				continue
			}
			log.Warnf("tgvio auto organize %s: %v", dir, err)
			if strings.Contains(err.Error(), "incomplete organize listing: protected or too deep") || strings.Contains(err.Error(), "folder limit") {
				_, _ = organizeStore().Defer(dir, "verify", nil)
				noteAuto(autoNote{Path: dir, At: time.Now(), Why: "person", Need: "verify", Batch: why.batch})
				continue
			}
			reason := "error"
			if transientList(err) {
				reason = "network"
			}
			if strings.Contains(err.Error(), "429") || strings.Contains(err.Error(), "限流") {
				reason = "limit"
			}
			if final == "" {
				final = dir
			}
			retryAt, _ := organizeStore().Defer(final, reason, organize.RetryDelay)
			noteAuto(autoNote{Path: final, At: time.Now(), Why: "error", Need: reason, RetryAt: retryAt, Batch: why.batch})
			setActive(dir, "")
			continue
		}
		if !done {
			if why.need != "" || final == "" {
				if final == "" {
					final = dir
				}
				_, _ = organizeStore().Defer(final, why.need, nil)
				noteAuto(autoNote{Path: final, At: time.Now(), Why: "person", Need: why.need, Folder: why.folder, Batch: why.batch, Report: why.report})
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
					if busyUnder(downloadingInto(), dir) {
						setActive(dir, "downloading")
						continue
					}
					noteAuto(autoNote{Path: dir, At: time.Now(), Why: "giveup"})
					_, _ = organizeStore().Defer(dir, "giveup", nil)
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
		if err := organizeStore().CompleteAuto(final); err != nil {
			noteAuto(autoNote{Path: final, At: time.Now(), Why: "error", Need: "save", Batch: why.batch})
			continue
		}
		noteAuto(autoNote{Path: final, At: time.Now(), Done: true, Batch: why.batch, Report: why.report})
		delete(autoTried, dir)
		if final != dir {
			organizeStore().ForgetPending(dir)
			forgetNotes(dir)
		}
		log.Infof("tgvio auto organize: %s -> %s", dir, final)
		effectiveFinal := mergeIntoSeries(ctx, dir, final)
		afterAutoOrganizeSuccess(ctx, effectiveFinal)
		notifyOrganized()
		select {
		case completionWake <- struct{}{}:
		default:
		}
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
	if !made && (!posters().IsSeriesFolder(parent) || organizeStore().IsManual(parent)) || isLibraryRoot(parent) || !posters().InLibrary(parent) {
		return final
	}
	setActive(parent, "organizing")
	defer setActive(parent, "")
	done, merged, why, err := autoOrganize(ctx, parent)
	if err != nil {
		log.Warnf("tgvio auto organize (series) %s: %v", parent, err)
		return final
	}
	if !done && why.need != "" && why.need != "busy" {
		if merged == "" {
			merged = parent
		}
		autoTried[merged] = time.Now()
		_, _ = organizeStore().Defer(merged, why.need, nil)
		noteAuto(autoNote{Path: merged, At: time.Now(), Why: "person", Need: why.need, Folder: why.folder, Batch: why.batch, Report: why.report})
	}
	if done {
		if merged == "" {
			merged = parent
		}
		_ = organizeStore().CompleteAuto(merged)
		delete(autoTried, parent)
		if merged != parent {
			organizeStore().ForgetPending(parent)
			forgetNotes(parent)
		}
		noteAuto(autoNote{Path: merged, At: time.Now(), Done: true, Batch: why.batch, Report: why.report})
		log.Infof("tgvio auto organize: series %s -> %s", parent, merged)
		return merged
	}
	return final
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
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "not found") || strings.Contains(msg, "does not exist") ||
		strings.Contains(msg, "deadline exceeded") || strings.Contains(msg, "timeout") ||
		strings.Contains(msg, "connection")
}

// giveUpDue: has a folder waited past the window? 0 waits forever.
func giveUpDue(since, now time.Time) bool {
	return autoGiveUp > 0 && now.Sub(since) > autoGiveUp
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

func firstOf(values ...string) string {
	for _, v := range values {
		if v != "" {
			return v
		}
	}
	return ""
}
