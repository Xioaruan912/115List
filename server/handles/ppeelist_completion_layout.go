package handles

import (
	"context"
	"errors"
	"maps"
	"path"
	"sort"
	"strings"
	"time"

	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/organize"
)

var errUncertain = errors.New("ambiguous completion destination")

type fillLayout struct {
	highest      int
	dir          string
	create, have bool
	local        []string
}

func fillList(ctx context.Context, dir string) ([]ppeelist.NameEntry, error) {
	if isPrivateOrLockedRealPath(dir) || organizeWritable(ctx, dir) != nil {
		return nil, errUncertain
	}
	// Use a single complete physical listing. Virtual mounts must never mask a failed read.
	if len(op.GetStorageVirtualFilesByPath(dir)) > 0 {
		return nil, errUncertain
	}
	storage, actual, err := op.GetStorageAndActualPath(dir)
	if err != nil || storage == nil || actual == "/" {
		return nil, errUncertain
	}
	objs, err := op.List(ctx, storage, actual, model.ListArgs{ReqPath: dir, Refresh: true, SkipHook: true})
	if err != nil {
		return nil, err
	}
	entries := make([]ppeelist.NameEntry, 0, len(objs))
	for _, o := range objs {
		if !organize.SafeTarget(o.GetName()) {
			return nil, errUncertain
		}
		entries = append(entries, ppeelist.NameEntry{Name: o.GetName(), Dir: o.IsDir(), Size: o.GetSize()})
	}
	if !ppeelist.HasInternalSegment(dir) {
		names().Record(dir, entries)
	}
	return entries, nil
}

// Revalidate the exact show and season under the organizer lock before admission and placement.
func locateFill(ctx context.Context, p ppeelist.Poster, j organize.FillJob) (fillLayout, error) {
	root := path.Join(p.Dir, p.Name)
	var l fillLayout
	if !fillSafe(root) || !posters().CanAutoOrganize(root) {
		return l, errUncertain
	}
	actual := posters().CachedPosterForPath(root)
	if actual == nil || actual.ID != j.ID || actual.Kind != "tv" || path.Join(actual.Dir, actual.Name) != root {
		return l, errUncertain
	}
	entries, err := fillList(ctx, root)
	if err != nil {
		return l, err
	}
	structured := false
	hasUnknownDir := false
	var flat []ppeelist.NameEntry
	for _, e := range entries {
		if !e.Dir {
			if ppeelist.IsVideo(e.Name) || ppeelist.IsCompanion(e.Name) {
				flat = append(flat, e)
			}
			continue
		}
		if ppeelist.IsInternalName(e.Name) || ppeelist.SkipDir(e.Name) || ppeelist.IsSpecialsFolder(e.Name) {
			continue
		}
		s := ppeelist.SeasonOf(e.Name)
		if s <= 0 {
			hasUnknownDir = true
			continue
		}
		if !posters().AcceptSeasonChild(p, e.Name, s) {
			return l, errUncertain
		}
		structured = true
		if s == j.Season {
			if l.dir != "" {
				return l, errUncertain
			}
			l.dir = path.Join(root, e.Name)
		}
	}
	if hasUnknownDir && (!structured || l.dir == "" || p.Season > 0) {
		return l, errUncertain
	}
	if p.Season > 0 && (structured || p.Season != j.Season) {
		return l, errUncertain
	}
	if !structured && len(flat) == 0 {
		return l, errUncertain
	}
	if !structured {
		l.dir = root
	} else if l.dir == "" {
		name := p.SeasonDirectory(j.Season)
		if !organize.SafeTarget(name) || !posters().AcceptSeasonChild(p, name, j.Season) {
			return l, errUncertain
		}
		l.dir = path.Join(root, name)
		l.create = true
	}
	if !fillSafe(l.dir) || organizeWritable(ctx, l.dir) != nil {
		return l, errUncertain
	}
	counts := ppeelist.CachedEpisodeCounts(j.ID)
	inspect := func(files []ppeelist.NameEntry, season int) bool {
		for _, e := range files {
			if e.Dir {
				if ppeelist.IsInternalName(e.Name) || ppeelist.SkipDir(e.Name) || ppeelist.IsSpecialsFolder(e.Name) {
					continue
				}
				return false
			}
			if ppeelist.IsCompanion(e.Name) {
				l.local = append(l.local, e.Name)
				continue
			}
			if !ppeelist.IsVideo(e.Name) || ppeelist.IsExplicitSpecialEpisode(e.Name) || ppeelist.IsSeriesBonus(e.Name) {
				continue
			}
			if !ppeelist.AuditEpisodes(e.Name, season, counts, func(s, n int) {
				if s == j.Season {
					l.highest = max(l.highest, n)
				}
				if s == j.Season && n == j.Episode {
					l.have = true
				}
			}) {
				return false
			}
			l.local = append(l.local, e.Name)
		}
		return true
	}
	if !inspect(flat, max(1, p.Season)) {
		return l, errUncertain
	}
	if structured && !l.create {
		files, err := fillList(ctx, l.dir)
		if err != nil {
			return l, err
		}
		if !inspect(files, j.Season) {
			return l, errUncertain
		}
	}
	if len(l.local) == 0 {
		for _, e := range entries {
			if e.Dir && ppeelist.SeasonOf(e.Name) > 0 && fillSafe(path.Join(root, e.Name)) {
				for _, x := range names().Entries(path.Join(root, e.Name)) {
					if !x.Dir {
						l.local = append(l.local, x.Name)
					}
				}
				if len(l.local) > 0 {
					break
				}
			}
		}
	}
	return l, nil
}

func reviewFill(j organize.FillJob) error { j.State = organize.Review; j.Next = 0; return saveFill(j) }
func laterFill(j organize.FillJob) error {
	if time.Now().Unix()-j.Started > 24*3600 {
		return reviewFill(j)
	}
	j.Next = time.Now().Add(5 * time.Minute).Unix()
	return saveFill(j)
}
func verifyFill(j organize.FillJob) error {
	j.Reason = ""
	j.State = organize.Verified
	j.Sidecars = nil
	j.Stage = ""
	j.File = ""
	j.Target = ""
	j.Next = 0
	j.Started = time.Now().Unix()
	if err := saveFill(j); err != nil {
		return err
	}
	notifyOrganized()
	return nil
}

// Verify a single release, allowing one torrent wrapper. Extra payloads stay isolated.
func stagedVideo(ctx context.Context, p ppeelist.Poster, j organize.FillJob) (string, int64, map[string]int64, error) {
	files, err := fillList(ctx, j.Stage)
	if err != nil {
		return "", 0, nil, err
	}
	base := ""
	if len(files) == 1 && files[0].Dir {
		base = files[0].Name
		files, err = fillList(ctx, path.Join(j.Stage, base))
		if err != nil {
			return "", 0, nil, err
		}
	}
	var name string
	var size int64
	for _, f := range files {
		if f.Dir || !ppeelist.IsVideo(f.Name) {
			continue
		}
		if name != "" || !p.MatchesRelease(f.Name, j.Season, j.Episode) {
			return "", 0, nil, errUncertain
		}
		name = path.Join(base, f.Name)
		size = f.Size
	}
	if name == "" && len(files) > 0 {
		return "", 0, nil, errUncertain
	}
	sizes := map[string]int64{}
	for _, f := range files {
		if !f.Dir && fillSubtitle(path.Base(name), f.Name) {
			if f.Size <= 0 {
				return "", 0, nil, errUncertain
			}
			sizes[f.Name] = f.Size
		}
	}
	return name, size, sizes, nil
}

func fillSubtitle(video, name string) bool {
	if !strings.HasPrefix(name, ppeelist.VideoStem(video)+".") {
		return false
	}
	switch strings.ToLower(path.Ext(name)) {
	case ".ass", ".ssa", ".srt", ".vtt", ".sup", ".sub", ".idx":
		return true
	}
	return false
}

func finishFill(ctx context.Context, p ppeelist.Poster, j organize.FillJob, l fillLayout) error {
	if j.State == organize.Organizing {
		queuedAt := time.Unix(0, j.Queued)
		if _, ok := organizeStore().CompletionAfter(l.dir, queuedAt); ok && l.have {
			return verifyFill(j)
		}
		root := path.Join(p.Dir, p.Name)
		if j.Target == root && path.Dir(l.dir) == root {
			if _, ok := organizeStore().CompletionAfter(root, queuedAt); ok && l.have {
				return verifyFill(j)
			}
		}
		return laterFill(j)
	}
	if !organizeStore().FillAllowed(path.Join(p.Dir, p.Name), l.dir) {
		return laterFill(j)
	}
	if j.State == organize.Downloading {
		if l.have {
			if stageGoneOrEmpty(ctx, j.Stage) {
				return verifyFill(j)
			}
			return reviewFill(j)
		}
		file, size, subs, err := stagedVideo(ctx, p, j)
		if errors.Is(err, errUncertain) {
			return reviewFill(j)
		}
		if err != nil || size <= 0 {
			if deadTok := failedStageDownload(j.Stage); deadTok != "" && stageGoneOrEmpty(ctx, j.Stage) {
				j.NoteFailed(firstOf(j.Candidate, deadTok))
				return retryFill(j, "empty")
			}
			if isNotFound(err) && !busyUnder(downloadingInto(), j.Stage) && time.Now().Unix()-j.Started > 15*60 {
				j.NoteFailed(j.Candidate)
				return retryFill(j, "empty")
			}
			if err == nil && time.Now().Unix()-j.Started > 3*3600 {
				if removeEmptyOrganizeDir(ctx, j.Stage) == nil {
					j.NoteFailed(j.Candidate)
					return retryFill(j, "empty")
				}
			}
			return laterFill(j)
		}
		// Two complete, stable observations separate a partial offline transfer from a landing.
		if file != j.File || size != j.Size || !maps.Equal(subs, j.Sidecars) {
			j.Sidecars = subs
			j.File = file
			j.Size = size
			return laterFill(j)
		}
		j.State = organize.Moving
		j.Target = l.dir
		if err := saveFill(j); err != nil {
			return err
		}
	}
	if j.Target != l.dir || checkRemoveName(j.File) != nil || j.Size <= 0 || !p.MatchesRelease(path.Base(j.File), j.Season, j.Episode) {
		return reviewFill(j)
	}
	src := path.Join(j.Stage, j.File)
	dst := path.Join(l.dir, path.Base(j.File))
	if !strings.HasPrefix(src, j.Stage+"/") || isPrivateOrLockedRealPath(src) || isPrivateOrLockedRealPath(dst) || organizeWritable(ctx, src, dst) != nil {
		return reviewFill(j)
	}
	if l.create {
		if requireVacant(ctx, l.dir) != nil || fs.MakeDir(ctx, l.dir) != nil {
			return laterFill(j)
		}
		if _, err := fillList(ctx, path.Dir(l.dir)); err != nil {
			return laterFill(j)
		}
	}
	// Preflight every source and destination before moving subtitles, then video.
	var move []string
	for name, size := range j.Sidecars {
		if !organize.SafeTarget(name) || size <= 0 || !fillSubtitle(path.Base(src), name) {
			return reviewFill(j)
		}
		move = append(move, name)
	}
	sort.Strings(move)
	move = append(move, path.Base(src))
	pending := []string{}
	for _, name := range move {
		a, b := path.Join(path.Dir(src), name), path.Join(l.dir, name)
		if isPrivateOrLockedRealPath(a) || isPrivateOrLockedRealPath(b) || organizeWritable(ctx, a, b) != nil {
			return reviewFill(j)
		}
		from, err := optionalOrganizeObj(ctx, a)
		if err != nil {
			return laterFill(j)
		}
		to, err := optionalOrganizeObj(ctx, b)
		if err != nil {
			return laterFill(j)
		}
		size := j.Sidecars[name]
		if name == path.Base(src) {
			size = j.Size
		}
		if from != nil {
			if l.have || to != nil || from.IsDir() || from.GetSize() != size {
				return reviewFill(j)
			}
			pending = append(pending, name)
		} else if to == nil || to.IsDir() || to.GetSize() != size {
			return reviewFill(j)
		}
	}
	for _, name := range pending {
		from := path.Join(path.Dir(src), name)
		if err := requireVacant(ctx, path.Join(l.dir, name)); err != nil {
			return reviewFill(j)
		}
		if err := moveRetrying(ctx, from, l.dir); err != nil {
			return laterFill(j)
		}
		posters().Moved(path.Dir(src), l.dir, name)
	}
	files, err := fillList(ctx, l.dir)
	if err != nil {
		return laterFill(j)
	}
	landed := false
	companions := 0
	for _, f := range files {
		if !f.Dir && f.Size > 0 && j.Sidecars[f.Name] == f.Size {
			companions++
		}
		if !f.Dir && f.Name == path.Base(dst) && f.Size == j.Size {
			landed = true
		}
	}
	if !landed || companions != len(j.Sidecars) {
		return laterFill(j)
	}
	if path.Dir(src) != j.Stage {
		_ = removeEmptyOrganizeDir(ctx, path.Dir(src))
	}
	_ = removeEmptyOrganizeDir(ctx, j.Stage)
	if l.dir != path.Join(p.Dir, p.Name) {
		posters().RestoreSeasonIdentity(ctx, path.Dir(l.dir), path.Base(l.dir), files)
	}
	j.Queued = time.Now().UnixNano()
	if err := organizeStore().Mark(l.dir, true); err != nil {
		return err
	}
	j.State = organize.Organizing
	j.Next = time.Now().Add(time.Minute).Unix()
	if err := saveFill(j); err != nil {
		return err
	}
	KickAutoOrganize()
	return nil
}
