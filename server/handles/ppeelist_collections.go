package handles

import (
	"context"
	"fmt"
	stdpath "path"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
)

// TGVIO: a film that belongs to a TMDB series joins the others of it. Films
// are downloads put straight into a library folder ("哥斯拉 (2014)" beside
// "哥斯拉2：怪兽之王 (2019)"); the library shows them as one series, like the
// collection folders it already has (钢铁侠, 指环王).

type collectionGroup struct {
	Collection int      `json:"collection"`
	Name       string   `json:"name"`
	Target     string   `json:"target"`
	Members    []string `json:"members"`
	Moved      bool     `json:"moved,omitempty"`
	Error      string   `json:"error,omitempty"`
}

// folderHoldsFilm: the folder has a video of its own, so it is a film's folder
// (not a series' folder of folders).
func folderHoldsFilm(ctx context.Context, dir string) (bool, error) {
	objs, err := fs.List(ctx, dir, &fs.ListArgs{})
	if err != nil {
		return false, err
	}
	for _, obj := range objs {
		if !obj.IsDir() && ppeelist.IsMediaFile(obj.GetName()) {
			return true, nil
		}
	}
	return false, nil
}

// groupCollectionsIn finds the films at a library root that share a TMDB
// collection, two or more, and (with apply) puts them into one folder named
// for the series, as 整理 names a folder of films. When allowMerge is false
// (unattended background grouping), conflicting movie folders already inside
// the target collection folder are skipped rather than merged automatically.
func groupCollectionsIn(ctx context.Context, root string, apply, allowMerge bool) ([]collectionGroup, error) {
	if root == "/" || !posters().InLibrary(root) {
		return nil, nil
	}
	objs, err := fs.List(ctx, root, &fs.ListArgs{Refresh: true})
	if err != nil {
		return nil, err
	}
	names := make([]string, 0, len(objs))
	for _, obj := range objs {
		if obj.IsDir() && !isPrivateOrLockedRealPath(stdpath.Join(root, obj.GetName())) {
			names = append(names, obj.GetName())
		}
	}
	if len(names) < 2 {
		return nil, nil
	}
	found, _ := posters().Lookup(root, names)
	type film struct {
		name, title string
		id          int
	}
	groups := map[int][]film{}
	collName := map[int]string{}
	for _, name := range names {
		p := found[name]
		if p == nil || p.None || p.Kind != "movie" {
			continue
		}
		id, cname := posters().FilmCollection(ctx, p.ID)
		if id == 0 {
			continue
		}
		groups[id] = append(groups[id], film{name, p.Title, p.ID})
		collName[id] = cname
	}
	out := []collectionGroup{}
	dirSet := make(map[string]bool, len(names))
	for _, n := range names {
		dirSet[n] = true
	}
	for id, films := range groups {
		single := make([]film, 0, len(films))
		ids := map[int]bool{}
		for _, f := range films {
			path := stdpath.Join(root, f.name)
			if isPrivateOrLockedRealPath(path) {
				continue
			}
			holds, err := folderHoldsFilm(ctx, path)
			if err != nil {
				return out, err
			}
			if holds {
				single = append(single, f)
				ids[f.id] = true
			}
		}
		if len(single) == 0 {
			continue
		}
		members := make([]string, 0, len(single))
		titles := make([]string, 0, len(single))
		for _, f := range single {
			members = append(members, f.name)
			titles = append(titles, f.title)
		}
		sort.Strings(members)
		sort.Strings(titles)
		g := collectionGroup{Collection: id, Name: collName[id], Target: ppeelist.CollectionFolderName(id, collName[id], titles), Members: members}
		if g.Target == "" {
			continue
		}
		targetPath := stdpath.Join(root, g.Target)
		if isPrivateOrLockedRealPath(targetPath) {
			continue
		}
		targetExists := dirSet[g.Target]
		if !targetExists && len(ids) < 2 {
			continue
		}
		if targetExists {
			filtered := members[:0]
			for _, m := range members {
				if m == g.Target {
					continue
				}
				if !allowMerge {
					if existing, err := optionalOrganizeObj(ctx, stdpath.Join(targetPath, m)); err != nil {
						return out, err
					} else if existing != nil {
						continue
					}
				}
				filtered = append(filtered, m)
			}
			members = filtered
			g.Members = members
		}
		if len(members) == 0 {
			continue
		}
		if obj, err := optionalOrganizeObj(ctx, targetPath); err != nil {
			return out, err
		} else if obj != nil && !obj.IsDir() {
			g.Error = "there is a file by that name"
			out = append(out, g)
			continue
		}
		if !apply {
			out = append(out, g)
			continue
		}
		paths := []string{targetPath}
		for _, m := range members {
			paths = append(paths, stdpath.Join(root, m))
		}
		release, ok := acquireOrganize(paths, "", false)
		if !ok {
			g.Error = "这个文件夹正在整理，等它做完再试"
			out = append(out, g)
			continue
		}
		err := func() error {
			defer release()
			if err := organizeWritable(ctx, root, targetPath); err != nil {
				return err
			}
			if obj, err := optionalOrganizeObj(ctx, targetPath); err != nil {
				return err
			} else if obj == nil {
				if err := fs.MakeDir(ctx, targetPath); err != nil {
					return err
				}
			}
			for _, m := range members {
				srcMember := stdpath.Join(root, m)
				dstMember := stdpath.Join(targetPath, m)
				if err := organizeWritable(ctx, srcMember, dstMember); err != nil {
					return err
				}
				if existing, err := optionalOrganizeObj(ctx, dstMember); err != nil {
					return err
				} else if existing != nil {
					if !allowMerge || !existing.IsDir() {
						return fmt.Errorf("file [%s] exists", dstMember)
					}
					if err := mergeDirIntoExisting(ctx, srcMember, dstMember); err != nil {
						return err
					}
					continue
				}
				if err := moveRetrying(ctx, srcMember, targetPath); err != nil {
					return err
				}
				posters().Moved(root, targetPath, m)
			}
			return nil
		}()
		if err != nil {
			g.Error = err.Error()
		} else {
			g.Moved = true
		}
		out = append(out, g)
	}
	sort.Slice(out, func(i, j int) bool { return len(out[i].Members) > len(out[j].Members) })
	return out, nil
}

// PpeelistCollectionsGroup: POST /api/admin/tgvio/collections/group {apply}
// (apply false shows what would go where).
func PpeelistCollectionsGroup(c *gin.Context) {
	user, _ := c.Request.Context().Value(conf.UserKey).(*model.User)
	if !canConsolidateLibrary(user) {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return
	}
	var req struct {
		Apply bool `json:"apply"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	groups := []collectionGroup{}
	for _, root := range posters().Config().Paths {
		found, err := groupCollectionsIn(c.Request.Context(), root, req.Apply, true)
		if err != nil {
			common.ErrorResp(c, err, 500)
			return
		}
		groups = append(groups, found...)
	}
	common.SuccessResp(c, gin.H{"apply": req.Apply, "groups": groups})
}

// lastCollectionScan: first look half an hour after a restart (a person may
// want to see what the sweep would do first), then every half hour.
var lastCollectionScan = time.Now()

var unorganizedWrapperRe = regexp.MustCompile(`(?i)(?:^[\[【]|\.(?:mkv|mp4|avi|mov|ts)$|web[- ]?dl|webrip|bluray|1080p|2160p|\bS\d{1,2}E\d{1,3}\b)`)
var explicitYearSuffixRe = regexp.MustCompile(`\(\d{4}\)\s*$`)

type ConsolidateAction struct {
	Kind   string `json:"kind"` // "organize" | "merge" | "collection"
	Path   string `json:"path"`
	Name   string `json:"name"`
	Target string `json:"target"`
	Done   bool   `json:"done,omitempty"`
	Error  string `json:"error,omitempty"`
}

// Consolidation inspects every configured root and may perform multiple kinds
// of writes. A folder-scoped account must use the scoped organize endpoints.
func canConsolidateLibrary(user *model.User) bool {
	return user != nil && user.IsAdmin() && user.Sees("/") && user.CanRename() && user.CanMove() && user.CanRemove()
}

// PpeelistLibraryConsolidate: POST /api/tgvio/library/consolidate {apply}
// Finds and optionally consolidates messy root release wrappers, duplicate bare
// series folders alongside "(YYYY)" folders, and loose collection movie folders.
func PpeelistLibraryConsolidate(c *gin.Context) {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	if !canConsolidateLibrary(user) {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return
	}
	var req struct {
		Apply bool `json:"apply"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	ctx := context.WithoutCancel(c.Request.Context())
	actions := []ConsolidateAction{}
	incomplete := false

	for _, root := range posters().Config().Paths {
		if root == "/" || !posters().InLibrary(root) || isPrivateOrLockedRealPath(root) {
			continue
		}
		objs, err := fs.List(ctx, root, &fs.ListArgs{Refresh: req.Apply})
		if err != nil {
			incomplete = true
			continue
		}
		var dirNames []string
		for _, o := range objs {
			if o.IsDir() && !ppeelist.SkipDir(o.GetName()) && !isPrivateOrLockedRealPath(stdpath.Join(root, o.GetName())) {
				dirNames = append(dirNames, o.GetName())
			}
		}
		found, pending := posters().Lookup(root, dirNames)
		if pending > 0 {
			incomplete = true
			if req.Apply {
				continue
			}
		}

		// 1. Bare TV series folders sitting beside their canonical "Title (YYYY)" folder
		yearedTV := map[int]string{}
		for _, n := range dirNames {
			if p := found[n]; p != nil && !p.None && p.Kind == "tv" && ppeelist.SeasonOf(n) == 0 && explicitYearSuffixRe.MatchString(n) {
				yearedTV[p.ID] = n
			}
		}
		mergedBare := map[string]bool{}
		for _, n := range dirNames {
			p := found[n]
			if p == nil || p.None || p.Kind != "tv" {
				continue
			}
			canon := yearedTV[p.ID]
			if canon == "" || canon == n || (explicitYearSuffixRe.MatchString(n) && ppeelist.SeasonOf(n) == 0) {
				continue
			}
			srcPath := stdpath.Join(root, n)
			dstPath := stdpath.Join(root, canon)
			shownSrc, _ := user.ShowPath(srcPath)
			shownDst, _ := user.ShowPath(dstPath)
			act := ConsolidateAction{Kind: "merge", Path: shownSrc, Name: n, Target: shownDst}
			if req.Apply {
				release, ok := acquireOrganize([]string{srcPath, dstPath}, "", false)
				if !ok {
					act.Error = "正在整理中，请稍后再试"
				} else {
					err := mergeDirIntoExisting(ctx, srcPath, dstPath)
					release()
					if err != nil {
						act.Error = err.Error()
					} else {
						act.Done = true
						mergedBare[n] = true
						forgetNotes(srcPath)
						_ = organizeStore().Mark(srcPath, false)
						// The preview approved a merge, not a second organize run on its target.
					}
				}
			}
			actions = append(actions, act)
		}

		// 2. Unorganized release / episode wrappers at root (e.g. "[Feibanyama] Black Clover S02E07...")
		for _, n := range dirNames {
			if mergedBare[n] || !unorganizedWrapperRe.MatchString(n) {
				continue
			}
			full := stdpath.Join(root, n)
			shown, _ := user.ShowPath(full)
			act := ConsolidateAction{Kind: "organize", Path: shown, Name: n, Target: "自动整理归类"}
			if req.Apply {
				done, final, why, err := autoOrganize(ctx, full)
				if err != nil {
					act.Error = err.Error()
				} else if !done {
					if why.need != "" {
						act.Error = why.need
					} else {
						act.Error = "需手动确认"
					}
				} else {
					act.Done = true
					if shownFinal, ok := user.ShowPath(final); ok {
						act.Target = shownFinal
					}
					forgetNotes(full)
					_ = organizeStore().Mark(full, false)
					_ = organizeStore().Mark(final, false)
					// Other series folders are separate preview actions.
				}
			}
			actions = append(actions, act)
		}

		// 3. Loose collection movies at root -> existing or new collection folder
		groups, groupErr := groupCollectionsIn(ctx, root, req.Apply, true)
		if groupErr != nil {
			incomplete = true
		}
		for _, g := range groups {
			dstShown, _ := user.ShowPath(stdpath.Join(root, g.Target))
			for _, m := range g.Members {
				srcShown, _ := user.ShowPath(stdpath.Join(root, m))
				actions = append(actions, ConsolidateAction{
					Kind:   "collection",
					Path:   srcShown,
					Name:   m,
					Target: dstShown,
					Done:   g.Moved,
					Error:  g.Error,
				})
			}
		}
	}

	common.SuccessResp(c, gin.H{"apply": req.Apply, "actions": actions, "incomplete": incomplete})
}

// autoGroupCollections: a film that lands beside others of its series joins
// them by itself. Only when the organizer is idle, so no folder moves under a
// round that is working on it.
func autoGroupCollections(ctx context.Context) {
	if resourceSites().Config().ManualOrganize || !posters().Config().Enabled || !posters().Enabled() || time.Since(lastCollectionScan) < autoCollectionEvery {
		return
	}
	autoMu.Lock()
	idle := len(autoActive) == 0
	autoMu.Unlock()
	if !idle {
		return
	}
	lastCollectionScan = time.Now()
	for _, root := range posters().Config().Paths {
		if root == "/" || !posters().InLibrary(root) {
			continue
		}
		groups, err := groupCollectionsIn(ctx, root, true, false)
		if err != nil {
			log.Warnf("tgvio collections %s: %v", root, err)
			continue
		}
		for _, g := range groups {
			if g.Moved {
				notifyOrganized()
				log.Infof("tgvio collections: %s -> %s/%s", strings.Join(g.Members, ", "), root, g.Target)
			}
		}
	}
}

const autoCollectionEvery = 30 * time.Minute
