package handles

import (
	"context"
	"fmt"
	"path"
	"sort"
	"strings"
	"time"

	_115 "github.com/OpenListTeam/OpenList/v4/drivers/115"
	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/offline_download/tool"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/organize"
	"github.com/OpenListTeam/tache"
)

func extractBTIHToken(rawURL string) string {
	low := strings.ToLower(rawURL)
	idx := strings.Index(low, "xt=urn:btih:")
	if idx < 0 {
		return ""
	}
	rest := low[idx+len("xt=urn:btih:"):]
	end := 0
	for end < len(rest) && end < 40 {
		c := rest[end]
		if (c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') {
			end++
			continue
		}
		break
	}
	if end < 32 {
		return ""
	}
	return rest[:end]
}

func fillCandidateKey(kind, rawURL string) string {
	switch kind {
	case "magnet":
		if h := extractBTIHToken(rawURL); h != "" {
			return "btih:" + h
		}
	case "115":
		if code, _, ok := parseShareLink(rawURL); ok {
			return "115:" + strings.ToLower(code)
		}
	}
	return ""
}

func fillCandidates(p ppeelist.Poster, j organize.FillJob, hits []ppeelist.ResourceHit, local []string, filter string) []ppeelist.ResourceHit {
	affinity := ppeelist.ReleaseAffinity(local)
	out := []ppeelist.ResourceHit{}
	seen := map[string]bool{}
	for _, h := range hits {
		if h.URL == "" || seen[h.URL] || !followFilterMatches(h.Title, filter) {
			continue
		}
		tok := fillCandidateKey(h.Kind, h.URL)
		if tok != "" && j.HasFailed(tok) {
			continue
		}
		switch h.Kind {
		case "magnet":
			if !strings.HasPrefix(strings.ToLower(h.URL), "magnet:?xt=urn:btih:") || !p.MatchesRelease(h.Title, j.Season, j.Episode) {
				continue
			}
		case "115":
			// A season share may contain many episodes. Inspect its actual files before admission.
			if _, _, ok := parseShareLink(h.URL); !ok {
				continue
			}
		default:
			continue
		}
		seen[h.URL] = true
		h.QualityScore = scoreFollowHit(h) + affinity(h.Title)
		if p.MatchesRelease(h.Title, j.Season, j.Episode) {
			h.QualityScore += 800
		}
		out = append(out, h)
	}
	sort.SliceStable(out, func(i, k int) bool {
		if out[i].Kind != out[k].Kind {
			return out[i].Kind == "115"
		}
		return out[i].QualityScore > out[k].QualityScore
	})
	return out
}

type fillSubmit func(ctx context.Context, stage string) error

func shareEpisode(snap *_115.ShareSnapshot, p ppeelist.Poster, j organize.FillJob, affinity func(string) int) []string {
	best := -1
	var chosen _115.ShareItem
	for _, f := range snap.Items {
		if f.ID == "" || f.IsDir || !organize.SafeTarget(f.Name) || !ppeelist.IsVideo(f.Name) || !p.MatchesRelease(f.Name, j.Season, j.Episode) {
			continue
		}
		score := affinity(f.Name) + scoreFollowHit(ppeelist.ResourceHit{Title: f.Name})
		if score > best {
			best = score
			chosen = f
		}
	}
	if chosen.ID == "" {
		return nil
	}
	ids := []string{chosen.ID}
	for _, f := range snap.Items {
		if !f.IsDir && f.ID != "" && organize.SafeTarget(f.Name) && fillSubtitle(chosen.Name, f.Name) {
			ids = append(ids, f.ID)
		}
	}
	return ids
}
func chooseFill(ctx context.Context, p ppeelist.Poster, j organize.FillJob, pan *_115.Pan115, local []string, filter string) (string, string, fillSubmit) {
	query := p.Title
	alt := p.Original
	suffix := fmt.Sprintf(" S%02dE%02d", j.Season, j.Episode)
	if j.Attempts%2 == 1 {
		query += suffix
		if alt != "" {
			alt += suffix
		}
	}
	res, err := resourceSites().SearchWithAlt(ctx, query, alt)
	if err != nil {
		return "unavailable", "", nil
	}
	cands := fillCandidates(p, j, res.Items, local, filter)
	// On the first attempt, if bare title yields zero eligible candidates, fall back once to SxxEyy.
	if len(cands) == 0 && j.Attempts%2 == 0 && ctx.Err() == nil {
		q2 := p.Title + suffix
		alt2 := ""
		if p.Original != "" {
			alt2 = p.Original + suffix
		}
		if res2, err2 := resourceSites().SearchWithAlt(ctx, q2, alt2); err2 == nil {
			res = res2
			cands = fillCandidates(p, j, res2.Items, local, filter)
		}
	}
	affinity := ppeelist.ReleaseAffinity(local)
	tried := 0
	for _, h := range cands {
		tok := fillCandidateKey(h.Kind, h.URL)
		if h.Kind == "magnet" {
			if tool.DownloadTaskManager == nil {
				continue
			}
			return "magnet", tok, func(ctx context.Context, stage string) error {
				_, err := tool.AddURL(ctx, &tool.AddURLArgs{URL: h.URL, DstDirPath: stage, Tool: "115 Cloud"})
				return err
			}
		}
		if tried >= 3 {
			continue
		}
		tried++
		code, pass, _ := parseShareLink(h.URL)
		snap, pass, err := shareSnapWithCaseFallback(ctx, pan, code, pass, "")
		if err != nil || snap == nil {
			continue
		}
		ids := shareEpisode(snap, p, j, affinity)
		if len(ids) == 0 {
			// Only one clearly identified season wrapper, never enumerate a whole share tree.
			child := ""
			for _, f := range snap.Items {
				if !f.IsDir || !organize.SafeTarget(f.Name) {
					continue
				}
				if len(snap.Items) == 1 || ppeelist.SeasonOf(f.Name) == j.Season {
					if child != "" {
						child = ""
						break
					}
					child = f.ID
				}
			}
			if child == "" {
				continue
			}
			snap, err = pan.ShareSnap(ctx, code, pass, child)
			if err != nil || snap == nil {
				continue
			}
			ids = shareEpisode(snap, p, j, affinity)
			if len(ids) == 0 {
				continue
			}
		}
		return "115", tok, func(ctx context.Context, stage string) error {
			storage, actual, err := op.GetStorageAndActualPath(stage)
			if err != nil || storage != pan {
				return errUncertain
			}
			_, _, err = receiveShare(ctx, pan, actual, stage, code, pass, ids, snap)
			return err
		}
	}
	if len(res.Items) == 0 {
		for _, status := range res.Sources {
			if status.Error != "" {
				return "unavailable", "", nil
			}
		}
		return "notfound", "", nil
	}
	return "mismatch", "", nil
}

func stageGoneOrEmpty(ctx context.Context, stage string) bool {
	if stage == "" {
		return true
	}
	obj, err := optionalOrganizeObj(ctx, stage)
	if err != nil {
		return false
	}
	if obj == nil {
		return true
	}
	return removeEmptyOrganizeDir(ctx, stage) == nil
}

func failedStageDownload(stage string) string {
	if tool.DownloadTaskManager == nil || stage == "" {
		return ""
	}
	target := path.Clean(stage)
	hasActive := false
	failedTok := ""
	for _, t := range tool.DownloadTaskManager.GetAll() {
		if path.Clean(t.DstDirPath) != target {
			continue
		}
		s := t.GetState()
		if s == tache.StateFailed || s == tache.StateCanceled {
			if tok := fillCandidateKey("magnet", t.Url); tok != "" {
				failedTok = tok
			} else if failedTok == "" {
				failedTok = "failed"
			}
		} else if s != tache.StateSucceeded {
			hasActive = true
		}
	}
	if hasActive {
		return ""
	}
	return failedTok
}

func reconcileReviewFill(ctx context.Context, p ppeelist.Poster, j organize.FillJob) error {
	if !acquisitionMu.TryLock() {
		return nil
	}
	defer acquisitionMu.Unlock()
	if !fillActive(j.ID) {
		return nil
	}
	root := path.Join(p.Dir, p.Name)
	if !fillSafe(root) || busyUnder(downloadingInto(), root) {
		return nil
	}
	release, ok := acquireOrganize([]string{root}, "", false)
	if !ok {
		return nil
	}
	defer release()
	deferLater := func() error {
		j.Next = time.Now().Add(30 * time.Minute).Unix()
		return saveFill(j)
	}
	l, err := locateFill(ctx, p, j)
	if err != nil {
		return deferLater()
	}
	validStage := j.Stage == "" || (path.Dir(j.Stage) == root && strings.HasPrefix(path.Base(j.Stage), ".ppeelist-fill-") && !isPrivateOrLockedRealPath(j.Stage))
	if validStage && organizeStore().FillAllowed(root, l.dir) {
		if l.have && stageGoneOrEmpty(ctx, j.Stage) {
			return verifyFill(j)
		}
		if !l.have && j.Stage != "" {
			if file, size, subs, sErr := stagedVideo(ctx, p, j); sErr == nil && file != "" && size > 0 {
				j.State = organize.Downloading
				j.Started = time.Now().Unix()
				j.File = file
				j.Size = size
				j.Sidecars = subs
				j.Next = time.Now().Add(time.Minute).Unix()
				return saveFill(j)
			}
		}
	}
	return deferLater()
}

func processFill(ctx context.Context, p ppeelist.Poster, j organize.FillJob, start bool) error {
	if !acquisitionMu.TryLock() {
		return nil
	}
	defer acquisitionMu.Unlock()
	if !fillActive(j.ID) {
		return nil
	}
	root := path.Join(p.Dir, p.Name)
	if !fillSafe(root) || busyUnder(downloadingInto(), root) {
		if start {
			return retryFill(j, "busy")
		}
		return nil
	}
	release, ok := acquireOrganize([]string{root}, "", false)
	if !ok {
		return nil
	}
	defer release()
	if !start {
		if j.State != organize.Organizing && (path.Dir(j.Stage) != root || !strings.HasPrefix(path.Base(j.Stage), ".ppeelist-fill-") || isPrivateOrLockedRealPath(j.Stage)) {
			return reviewFill(j)
		}
		l, err := locateFill(ctx, p, j)
		if err != nil {
			return laterFill(j)
		}
		return finishFill(ctx, p, j, l)
	}
	filter := ""
	for _, it := range follows().snapshot() {
		if it.TMDb == p.ID && (it.Season == 0 || it.Season == j.Season) {
			if time.Now().Unix()-it.Requested[fmt.Sprintf("S%02dE%02d", j.Season, j.Episode)] < 3*86400 {
				return retryFill(j, "requested")
			}
			filter = it.Filter
		}
	}
	l, err := locateFill(ctx, p, j)
	if err != nil {
		return retryFill(j, "layout")
	}
	dates := posters().InventoryDates(j.ID, j.Season, l.highest)
	if organize.CheckAir(map[int]string{j.Episode: dates[j.Episode]}, nil, time.Now()).Aired != 1 {
		return nil
	}
	if l.have {
		return verifyFill(j)
	}
	if !organizeStore().FillAllowed(root, l.dir) {
		return retryFill(j, "protected")
	}
	storage, _, err := op.GetStorageAndActualPath(root)
	pan, ok := storage.(*_115.Pan115)
	if err != nil || !ok {
		return retryFill(j, "storage")
	}
	j.Reason = ""
	j.State = organize.Searching
	j.Next = time.Now().Add(10 * time.Minute).Unix()
	if err := saveFill(j); err != nil {
		return err
	}
	search, cancel := context.WithTimeout(ctx, 35*time.Second)
	defer cancel()
	source, candidate, submit := chooseFill(search, p, j, pan, l.local, filter)
	if submit == nil || ctx.Err() != nil {
		j.Source = ""
		j.Candidate = ""
		if submit != nil {
			source = "unavailable"
		}
		return retryFill(j, source)
	}
	if !fillActive(j.ID) || busyUnder(downloadingInto(), root) {
		return retryFill(j, "busy")
	}
	fresh, err := locateFill(ctx, p, j)
	if err != nil || fresh.dir != l.dir || !organizeStore().FillAllowed(root, l.dir) {
		return retryFill(j, "changed")
	}
	if fresh.have {
		return verifyFill(j)
	}
	j.Source = source
	j.Candidate = candidate
	j.Stage = path.Join(root, fmt.Sprintf(".ppeelist-fill-%d-%d-%d-%d", j.ID, j.Season, j.Episode, time.Now().UnixNano()))
	if isPrivateOrLockedRealPath(j.Stage) || organizeWritable(ctx, j.Stage) != nil || requireVacant(ctx, j.Stage) != nil {
		return retryFill(j, "stage")
	}
	if err := fs.MakeDir(ctx, j.Stage); err != nil {
		return retryFill(j, "stage")
	}
	files, err := fillList(ctx, j.Stage)
	if err != nil || len(files) > 0 {
		return retryFill(j, "stage")
	}
	_, err = completionLedger.update(func(c *organize.Completion) error {
		if !c.Admit(j, time.Now()) {
			return errFillPaused
		}
		return nil
	})
	if err != nil {
		_ = removeEmptyOrganizeDir(ctx, j.Stage)
		return err
	}
	// Unknown submission outcomes are reconciled in the stage. Do not also start a magnet.
	if err := submit(ctx, j.Stage); err != nil {
		if removeEmptyOrganizeDir(ctx, j.Stage) == nil {
			j.NoteFailed(candidate)
			return retryFill(j, "submit")
		}
	}
	return nil
}
