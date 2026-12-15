package handles

import (
	stdpath "path"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/sharing"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/classifier"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/core"
	"github.com/OpenListTeam/OpenList/v4/pkg/utils"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	"github.com/pkg/errors"
)

// TGVIO: a library of everything TMDB recognised, across folders, read from
// the poster store only (no drive request). One card per film or series: the
// series' own folder when it has one, else its first season folder. Only what
// the user may open without a password is listed, under the path they see.

type libraryItem struct {
	*posterOut
	Path    string `json:"path"`
	File    bool   `json:"file,omitempty"`    // a video file, not a folder
	ISO     bool   `json:"iso,omitempty"`     // disc image (.iso)
	UHD     bool   `json:"uhd,omitempty"`     // 4K / 2160p release detected from cached names
	Seasons int    `json:"seasons,omitempty"` // season folders found for a series
	At      int64  `json:"at"`
	// Places: every folder or file the title was found as (season folders
	// elsewhere, a copy of the film), so a video can be traced to its title.
	Places        []string `json:"places,omitempty"`
	EpisodeCounts []int    `json:"episode_counts,omitempty"`
}

var (
	explicitYearRe = regexp.MustCompile(`\((?:19|20)\d{2}\)\s*$`)
	uhdTagRe       = regexp.MustCompile(`(?i)(?:^|[^0-9a-z])(2160p|4k|uhd)(?:$|[^0-9a-z])`)
)

func hasExplicitYearSuffix(path string) bool {
	return explicitYearRe.MatchString(stdpath.Base(path))
}

// Folders of extras, never a title of their own ("Subs" once matched a film called Subs).
var libraryExtras = regexp.MustCompile(`(?i)^(subs?|subtitles?|字幕|花絮|特典|幕后花絮|extras?|featurettes?|behind the scenes|bonus|samples?|预告片?|trailers?|sp|ova|oad|pv|pvs|ncop|nced|ncop[&+ ]?nced|scans?|cds?|cd\d*|disc\s*\d*|fonts?|artwork|booklet|menus?|covers?|proof|liner|posters?|screens?|storyboards?)$`)

// extrasPath reports whether a path goes through an extras folder (Scans,
// Fonts, Subs…): what is inside is a part of a title, never a title. The
// library keeps the title and drops those, as the drive page shows them only
// once one opens the title itself.
func extrasPath(path string) bool {
	for _, seg := range strings.Split(strings.Trim(path, "/"), "/") {
		if seg != "" && libraryExtras.MatchString(strings.TrimSpace(seg)) {
			return true
		}
	}
	return false
}

// shareScope is a share looked at by someone who may not be signed in: the
// library is then built from the shared paths only, and every path it reports
// is relative to the share (as the share's own visitor sees it).
type shareScope struct {
	sharing *model.Sharing
	pwd     string
	visit   *sharing.Visit
}

// shareOf reads the share a request asks for: ?share=<id>&share_pwd=<code>.
// A share that is gone, expired or locked with another code is an error, the
// same one the share's own pages give.
func shareOf(c *gin.Context) (*shareScope, error) {
	id := c.Query("share")
	if id == "" {
		return nil, nil
	}
	return openShareScope(c, id, c.Query("share_pwd"))
}

func openShareScope(c *gin.Context, sid, pwd string) (*shareScope, error) {
	visit := beginShareVisit(c, sid, pwd)
	s, err := visit.Check()
	if err != nil {
		return nil, err
	}
	return &shareScope{sharing: s, pwd: pwd, visit: visit}, nil
}

func (s *shareScope) claim(c *gin.Context) error {
	if s == nil {
		return nil
	}
	return claimShareVisit(c, s.sharing.ID, s.visit, false)
}

// holds reports whether a real path is in the share: one of its roots, or
// something under one (a share of a single file holds that file and nothing else).
func (s *shareScope) holds(real string) bool {
	for _, f := range s.sharing.Files {
		if real == f || utils.IsSubPath(f, real) {
			return true
		}
	}
	return false
}

// under reports whether a real folder can be listed through the share: the
// folder itself, an ancestor above it that is a root, or a root under it.
func (s *shareScope) under(real string) bool {
	return s.holds(real) || s.holds(stdpath.Dir(real))
}

// shown is a real path as this share's visitor sees it. A share of one folder
// opens on that folder, so it is "/" and its contents are under it; a share of
// several lists them by name, so each is "/<name>".
func (s *shareScope) shown(real string) (string, bool) {
	if len(s.sharing.Files) == 1 {
		f := s.sharing.Files[0]
		switch {
		case real == f:
			return "/", true
		case utils.IsSubPath(f, real):
			return strings.TrimPrefix(real, f), true
		}
		return "", false
	}
	for _, f := range s.sharing.Files {
		switch {
		case real == f:
			return "/" + stdpath.Base(f), true
		case utils.IsSubPath(f, real):
			return "/" + stdpath.Base(f) + strings.TrimPrefix(real, f), true
		}
	}
	return "", false
}

// roots are the real folders the share offers, for "is this in the library".
func (s *shareScope) roots() []string { return s.sharing.Files }

// mayOpen reports whether the share lets a visitor into a real folder. The
// share is the permission: its own paths, no folder password asked again.
func (s *shareScope) mayOpen(real string) bool { return s.under(real) }

// shareErrorResp writes the errors shareOf returns, as the share pages report them.
func shareErrorResp(c *gin.Context, err error) {
	switch {
	case errors.Is(err, errs.SharingNotFound):
		common.ErrorStrResp(c, "the share does not exist", 500)
	case errors.Is(err, errs.InvalidSharing):
		common.ErrorStrResp(c, "the share has expired or is no longer valid", 500)
	case errors.Is(err, errs.WrongShareCode):
		common.ErrorResp(c, err, 403)
	default:
		common.ErrorResp(c, err, 500)
	}
}

// PpeelistLibrary: GET /api/tgvio/library — the caller's library, or with
// ?share=<id>&share_pwd=<code> the library of what that share holds.
func PpeelistLibrary(c *gin.Context) {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	share, err := shareOf(c)
	if err != nil {
		shareErrorResp(c, err)
		return
	}
	cursor, ok := parseLibraryCursor(c.Query("cursor"))
	if !ok {
		common.ErrorStrResp(c, "invalid library cursor", 400)
		return
	}
	type pick struct {
		entry   ppeelist.Poster
		path    string
		file    bool
		seasons map[int]bool
		first   int64
		places  []string
	}
	picks := map[string]*pick{}
	type cand struct {
		entry ppeelist.Poster
		path  string
		file  bool
	}
	cands := map[string][]cand{} // every place a title was found as
	type placed struct{ path, key string }
	var seen []placed
	allowed := map[string]bool{} // real folder -> may open
	mayOpen := func(dir string) bool {
		if ok, seen := allowed[dir]; seen {
			return ok
		}
		var ok bool
		if share != nil {
			// The share is the permission: its own paths, whatever the folder's password.
			ok = share.mayOpen(dir)
		} else {
			meta, err := op.GetNearestMeta(dir)
			ok = (err == nil || errors.Is(errors.Cause(err), errs.MetaNotFound)) && webCanAccess(user, meta, dir, "")
		}
		allowed[dir] = ok
		return ok
	}
	inCollectionParent := func(entry ppeelist.Poster, path string) bool {
		if entry.Kind != "movie" {
			return false
		}
		up := stdpath.Dir(path)
		if up == "/" || posters().InLibrary(up) && posters().InLibrary(stdpath.Dir(up)) == false {
			// up is the library root itself (e.g. /影视库), not a collection folder
			for _, root := range posters().Config().Paths {
				if root == up {
					return false
				}
			}
		}
		upBase := ppeelist.Fold(stdpath.Base(up))
		if upBase == "" {
			return false
		}
		titleFold := ppeelist.Fold(entry.Title)
		if titleFold != "" && (strings.HasPrefix(titleFold, upBase) || strings.HasPrefix(upBase, titleFold)) {
			return true
		}
		_, colName := posters().CachedFilmCollection(entry.ID)
		if entry.CollectionName != "" {
			colName = entry.CollectionName
		}
		colFold := ppeelist.Fold(strings.TrimSuffix(strings.TrimSuffix(colName, "（系列）"), "系列"))
		return colFold != "" && (strings.Contains(upBase, colFold) || strings.Contains(colFold, upBase))
	}
	better := func(cur *pick, file bool, entry ppeelist.Poster, path string) bool {
		// A folder over a file, the series' own folder over a season's, then inside a collection folder, then the shallower one.
		if cur.file != file {
			return !file
		}
		if (cur.entry.Season == 0) != (entry.Season == 0) {
			return entry.Season == 0
		}
		if curIn, newIn := inCollectionParent(cur.entry, cur.path), inCollectionParent(entry, path); curIn != newIn {
			return newIn
		}
		return strings.Count(path, "/") < strings.Count(cur.path, "/")
	}
	prof := activeProfileFrom(c)
	onlyKidsCat := prof != nil && prof.OnlyKidsCat
	for _, entry := range posters().Library() {
		if adultStore().Covers(entry.Dir) {
			continue // strictly isolated from normal 影视库
		}
		if onlyKidsCat && entry.Cat != "anime" && entry.Cat != "documentary" {
			continue
		}
		real := stdpath.Join(entry.Dir, entry.Name)
		var shown string
		var ok bool
		if share != nil {
			// The share is the boundary: the title may sit above the shared
			// folder (a share of one season), so the path that counts is the
			// title's own, not the folder it was looked up in.
			if !posters().Enabled() {
				continue
			}
			if shown, ok = share.shown(real); !ok {
				continue
			}
		} else {
			if !posters().InLibrary(entry.Dir) {
				continue // outside the library paths (or the library is off)
			}
			if !mayOpen(entry.Dir) {
				continue
			}
			if shown, ok = user.ShowPath(real); !ok {
				continue
			}
		}
		// Names looked up as "series + season folder" do not name a real object.
		if prefix := stdpath.Base(entry.Dir) + " "; entry.Season > 0 && strings.HasPrefix(entry.Name, prefix) && entry.Dir != "/" {
			continue
		}
		if libraryExtras.MatchString(strings.TrimSpace(entry.Name)) || classifier.HasAuxAncestor(entry.Dir) {
			continue
		}
		// Anything inside an extras/subs folder belongs to the title above it.
		if extrasPath(shown) {
			continue
		}
		cls := classifier.Classify(core.ClassifyContext{
			Space: core.SpaceOrdinary,
			Dir:   entry.Dir,
		}, core.EntryInput{Name: entry.Name})
		if cls.Role == core.RoleAuxDir || cls.Role == core.RoleAuxFile || cls.Role == core.RoleCollectionDir || cls.Role == core.RoleCategoryDir {
			if !entry.Manual {
				continue
			}
		}
		file := ppeelist.IsMediaFile(entry.Name) // a file shares its folder's access
		key := entry.Kind + "/" + strconv.Itoa(entry.ID)
		seen = append(seen, placed{shown, key})
		cands[key] = append(cands[key], cand{entry, shown, file})
		cur := picks[key]
		if cur == nil {
			cur = &pick{entry: entry, path: shown, file: file, seasons: map[int]bool{}, first: entry.At}
			picks[key] = cur
		}
		if entry.Season > 0 {
			cur.seasons[entry.Season] = true
		}
		if entry.At < cur.first {
			cur.first = entry.At
		}
	}
	// A folder holding other titles is a shelf ("我要看" once matched 阿凡达), not a title.
	sort.Slice(seen, func(i, j int) bool { return seen[i].path < seen[j].path })
	shelf := func(path, key string) bool {
		prefix := path + "/"
		i := sort.Search(len(seen), func(i int) bool { return seen[i].path >= prefix })
		for ; i < len(seen) && strings.HasPrefix(seen[i].path, prefix); i++ {
			if seen[i].key != key {
				return true
			}
		}
		return false
	}
	// A share's own root is the title the share is about: other things found
	// inside it do not turn it into a shelf.
	shareRoots := map[string]bool{}
	if share != nil {
		for _, root := range share.roots() {
			if shown, ok := share.shown(root); ok {
				shareRoots[shown] = true
			}
		}
	}
	items := make([]libraryItem, 0, len(picks))
	for key, p := range picks {
		// The card goes to the best place that is no shelf: a series' folder named
		// for its first film ("哈利·波特" as 魔法石) leaves the card to the film's own folder.
		// Folders ending with an explicit "(YYYY)" belong to that title even if a misplaced file sits inside.
		// The poster store iterates a map. Sort duplicate placements before
		// choosing ties, metadata fallbacks and the 40 visible paths so that
		// an unchanged catalogue never appears to move between polls.
		locations := cands[key]
		if len(locations) > 1 {
			sort.Slice(locations, func(i, j int) bool { return locations[i].path < locations[j].path })
		}
		var best *cand
		for i := range locations {
			c := &locations[i]
			if i < 40 {
				p.places = append(p.places, c.path)
			}
			if !c.file && shelf(c.path, key) && !shareRoots[c.path] && !hasExplicitYearSuffix(c.path) {
				continue
			}
			if best == nil || better(&pick{entry: best.entry, path: best.path, file: best.file}, c.file, c.entry, c.path) {
				best = c
			}
		}
		if best == nil {
			continue
		}
		p.entry, p.path, p.file = best.entry, best.path, best.file
		entry := p.entry
		if len(entry.Genres) == 0 {
			for _, c := range cands[key] {
				if len(c.entry.Genres) > 0 {
					entry.Genres = c.entry.Genres
					break
				}
			}
		}
		if entry.Region == "" {
			for _, c := range cands[key] {
				if c.entry.Region != "" {
					entry.Region = c.entry.Region
					break
				}
			}
		}
		if entry.Season > 0 {
			// A card for the whole series: drop the season from its title.
			if base := strings.TrimSpace(strings.SplitN(entry.Title, " 第", 2)[0]); base != "" {
				entry.Title = base
			}
			entry.Season = 0
		}
		isIso := strings.HasSuffix(strings.ToLower(p.path), ".iso")
		if !isIso && !p.file {
			hasNonIso := false
			for _, pl := range p.places {
				if pl == p.path || !strings.HasPrefix(pl, p.path+"/") {
					continue
				}
				lp := strings.ToLower(pl)
				if strings.HasSuffix(lp, ".iso") {
					isIso = true
				} else if ppeelist.IsVideo(stdpath.Base(pl)) {
					hasNonIso = true
				}
			}
			if hasNonIso {
				isIso = false
			}
		}
		isUHD := uhdTagRe.MatchString(p.path)
		if !isUHD {
			for _, pl := range p.places {
				if uhdTagRe.MatchString(pl) {
					isUHD = true
					break
				}
			}
		}
		if !isUHD && share == nil && !p.file {
			if realDir, rErr := user.JoinPath(p.path); rErr == nil {
				for _, ne := range ppeelist.Names(flags.DataDir).Entries(realDir) {
					if !ne.Dir && ppeelist.IsMediaFile(ne.Name) && uhdTagRe.MatchString(ne.Name) {
						isUHD = true
						break
					}
				}
			}
		}
		item := libraryItem{posterOut: toPosterOut(&entry), Path: p.path, File: p.file, ISO: isIso, UHD: isUHD, Seasons: len(p.seasons), At: p.first, Places: p.places}
		if share == nil && entry.Kind == "tv" {
			item.EpisodeCounts = ppeelist.CachedEpisodeCounts(entry.ID)
		}
		items = append(items, item)
	}
	key := func(i int) libraryOrder { return libraryOrder{items[i].At, items[i].Kind, items[i].ID} }
	sort.Slice(items, func(i, j int) bool { return key(i).compare(key(j)) < 0 })
	start, end, next := libraryPageBounds(len(items), key, cursor)
	cfg := posters().Config()
	if err := share.claim(c); err != nil {
		shareErrorResp(c, err)
		return
	}
	if share == nil && c.Query("sync") == "1" {
		since := c.Query("since")
		if cursor != nil {
			since = ""
		}
		scope := libraryScopeDigest(user, activeProfileID(c), onlyKidsCat)
		common.SuccessResp(c, libraryVersions.page(items, start, end, next, cfg.Blur, scope, since))
		return
	}
	common.SuccessResp(c, gin.H{"items": items[start:end], "blur": cfg.Blur, "next_cursor": next})
}

// PpeelistLibraryScope: GET /api/tgvio/library/scope tells the browser where the
// media-library features apply: whether they are on, and the library paths the
// user can see (as they see them).
func PpeelistLibraryScope(c *gin.Context) {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	share, err := shareOf(c)
	if err != nil {
		shareErrorResp(c, err)
		return
	}
	p := posters()
	enabled := p.Enabled() && p.Config().Enabled
	paths := []string{}
	if enabled {
		seen := map[string]bool{}
		add := func(shown string) {
			if !seen[shown] {
				seen[shown] = true
				paths = append(paths, shown)
			}
		}
		if share != nil {
			// A share visitor's library is the share itself: the page under
			// /@s never goes above it, so the scope is the share root.
			for _, root := range share.roots() {
				for _, lib := range p.Config().Paths {
					if utils.IsSubPath(lib, root) || utils.IsSubPath(root, lib) {
						add("/")
						break
					}
				}
			}
		} else {
			for _, lib := range p.Config().Paths {
				for _, root := range user.Roots() {
					if utils.IsSubPath(root, lib) {
						if shown, ok := user.ShowPath(lib); ok {
							add(shown)
						}
					} else if utils.IsSubPath(lib, root) {
						if shown, ok := user.ShowPath(root); ok {
							add(shown)
						}
					}
				}
			}
		}
	}
	if err := share.claim(c); err != nil {
		shareErrorResp(c, err)
		return
	}
	common.SuccessResp(c, gin.H{"enabled": enabled && len(paths) > 0, "paths": paths})
}

// PpeelistLibraryNews: GET /api/tgvio/library/news — 追剧与新片: new seasons and
// episodes of series here, films of series here that are out or coming. Worked
// out in the background (computing: true until the first answer is ready).
func PpeelistLibraryNews(c *gin.Context) {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	items, computing, at := posters().News()
	out := make([]ppeelist.NewsItem, 0, len(items))
	allowed := map[string]bool{}
	for _, item := range items {
		if item.Dir != "" {
			// A folder behind a password is left out, as in the library itself.
			ok, seen := allowed[item.Dir]
			if !seen {
				meta, err := op.GetNearestMeta(item.Dir)
				ok = (err == nil || errors.Is(errors.Cause(err), errs.MetaNotFound)) && webCanAccess(user, meta, item.Dir, "")
				allowed[item.Dir] = ok
			}
			if !ok {
				continue
			}
			shown, ok := user.ShowPath(item.Dir)
			if !ok {
				continue
			}
			item.Dir = shown
		}
		if item.Into != "" {
			item.Into, _ = user.ShowPath(item.Into)
		}
		item.Poster = posterURL("w342", item.Poster)
		out = append(out, item)
	}
	common.SuccessResp(c, gin.H{"items": out, "computing": computing, "at": at})
}

// --- a share's 片库, reachable without signing in -------------------------

// PpeelistShareLibrary: GET /api/tgvio/share/library?share=<id>&share_pwd=<code>
// The share's own library on the route guests may use (a site with guest
// access off still lets the people a share was sent to see it).
func PpeelistShareLibrary(c *gin.Context) {
	if c.Query("share") == "" {
		common.ErrorStrResp(c, "share is required", 400)
		return
	}
	PpeelistLibrary(c)
}

// PpeelistShareScope: the same for /api/tgvio/share/scope.
func PpeelistShareScope(c *gin.Context) {
	if c.Query("share") == "" {
		common.ErrorStrResp(c, "share is required", 400)
		return
	}
	PpeelistLibraryScope(c)
}

// PpeelistShareSeries: POST /api/tgvio/share/series {share, share_pwd, path}.
func PpeelistShareSeries(c *gin.Context) {
	var req seriesReq
	if err := c.ShouldBindJSON(&req); err != nil || req.Share == "" {
		common.ErrorStrResp(c, "share is required", 400)
		return
	}
	seriesFor(c, &req)
}
