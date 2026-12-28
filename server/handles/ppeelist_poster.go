package handles

import (
	"strconv"

	"errors"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"io"
	"net/http"
	stdpath "path"
	"strings"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	pkgerrors "github.com/pkg/errors"
)

// Posters for films and series, from TMDB (see internal/tgvio/tmdb.go).

type posterOut struct {
	Kind           string   `json:"kind"`
	ID             int      `json:"id"`
	Title          string   `json:"title"`
	Original       string   `json:"original,omitempty"`
	Year           int      `json:"year,omitempty"`
	Poster         string   `json:"poster,omitempty"`
	Backdrop       string   `json:"backdrop,omitempty"`
	Overview       string   `json:"overview,omitempty"`
	Rating         float64  `json:"rating,omitempty"`
	Manual         bool     `json:"manual,omitempty"`
	Season         int      `json:"season,omitempty"`
	Cat            string   `json:"cat,omitempty"`
	Genres         []string `json:"genres,omitempty"`
	Region         string   `json:"region,omitempty"`
	Studios        []string `json:"studios,omitempty"`
	Collection     int      `json:"collection,omitempty"`
	CollectionName string   `json:"collection_name,omitempty"`
	Runtime        int      `json:"runtime,omitempty"`
	Certification  string   `json:"certification,omitempty"`
	People         []string `json:"people,omitempty"`
	Aliases        []string `json:"aliases,omitempty"`
	SeriesStatus   string   `json:"series_status,omitempty"`
	TotalSeasons   int      `json:"total_seasons,omitempty"`
	TotalEpisodes  int      `json:"total_episodes,omitempty"`
}

func posterURL(size, file string) string {
	if file == "" {
		return ""
	}
	return "/ppeelist/poster/" + size + "/" + strings.TrimPrefix(file, "/")
}

func toPosterOut(p *ppeelist.Poster) *posterOut {
	if p == nil || p.None {
		return nil
	}
	col, colName := p.Collection, p.CollectionName
	if col == 0 && p.Kind == "movie" {
		col, colName = posters().CachedFilmCollection(p.ID)
	}
	return &posterOut{Kind: p.Kind, ID: p.ID, Title: p.Title, Original: p.Original, Year: p.Year,
		Poster: posterURL("w342", p.Poster), Backdrop: posterURL("w1280", p.Backdrop), Overview: p.Overview, Rating: p.Rating, Manual: p.Manual, Season: p.Season, Cat: p.Cat, Genres: p.Genres, Region: p.Region,
		Studios: p.Studios, Collection: col, CollectionName: colName,
		Runtime: p.Runtime, Certification: p.Certification, People: p.People, Aliases: p.Aliases,
		SeriesStatus: p.SeriesStatus, TotalSeasons: p.TotalSeasons, TotalEpisodes: p.TotalEpisodes}
}

func posters() *ppeelist.TMDB { return ppeelist.Posters(flags.DataDir) }

type postersReq struct {
	Dir         string                      `json:"dir"` // the folder the names are in, as the user sees it
	Names       []string                    `json:"names"`
	Entries     []ppeelist.PosterEntryInput `json:"entries,omitempty"`
	FullListing bool                        `json:"full_listing,omitempty"`
}

// PpeelistPosters: POST /api/tgvio/posters {names, entries, full_listing}
// Known names answer at once; unknown ones are looked up in the background and
// counted in "pending", so the page asks again a little later.
func PpeelistPosters(c *gin.Context) {
	var req postersReq
	if err := c.ShouldBindJSON(&req); err != nil || len(req.Names) > 2000 || len(req.Entries) > 2000 {
		common.ErrorStrResp(c, "give up to 2000 names", 400)
		return
	}
	if len(req.Names) == 0 && len(req.Entries) > 0 {
		req.Names = make([]string, len(req.Entries))
		for i, e := range req.Entries {
			req.Names[i] = e.Name
		}
	}
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	dir, err := user.JoinPath(req.Dir)
	if err != nil {
		common.ErrorResp(c, err, 403)
		return
	}
	if adultStore().Covers(dir) {
		items := map[string]*posterOut{}
		pending := 0
		if adultStore().IsUnlocked(int64(user.ID), adultTokenFrom(c)) {
			all := adultStore().Library()
			cleanDir := stdpath.Clean(dir)
			byName := make(map[string]ppeelist.AdultItem, len(all))
			for _, it := range all {
				if stdpath.Clean(it.Dir) == cleanDir {
					byName[it.Name] = it
				}
			}
			thumbCache := map[string][]model.Obj{}
			ctx := c.Request.Context()
			for _, name := range req.Names {
				var matched *ppeelist.AdultItem
				if it, ok := byName[name]; ok {
					cp := it
					matched = &cp
				} else {
					subPrefix := stdpath.Join(cleanDir, name)
					for _, it := range all {
						itDir := stdpath.Clean(it.Dir)
						if (itDir == subPrefix || strings.HasPrefix(itDir, subPrefix+"/")) && (it.CoverFile != "" || it.ThumbFile != "") {
							cp := it
							matched = &cp
							break
						}
					}
				}
				if matched != nil {
					poster := ""
					if matched.CoverFile != "" {
						poster = "/api/ppeelist/adult/image/" + matched.CoverFile
					} else if matched.ThumbFile != "" {
						poster = "/api/ppeelist/adult/image/" + matched.ThumbFile
					} else {
						thumbURL, waiting := adultFallbackThumb(ctx, *matched, thumbCache)
						if thumbURL != "" {
							poster = thumbURL
						} else if waiting {
							pending++
						}
					}
					if poster != "" {
						title := matched.Code
						if title == "" {
							title = matched.Name
						}
						items[name] = &posterOut{
							Kind:   "movie",
							Title:  title,
							Year:   matched.Year,
							Poster: poster,
						}
					}
				}
			}
		}
		common.SuccessResp(c, gin.H{"items": items, "pending": pending, "enabled": len(items) > 0, "blur": false})
		return
	}
	var found map[string]*ppeelist.Poster
	var pending int
	if len(req.Entries) > 0 {
		found, pending = posters().LookupWithOptions(dir, req.Entries, ppeelist.LookupOptions{FullListing: req.FullListing})
	} else {
		found, pending = posters().Lookup(dir, req.Names)
	}
	items := make(map[string]*posterOut, len(found))
	for name, p := range found {
		if out := toPosterOut(p); out != nil {
			items[name] = out
		}
	}
	cfg := posters().Config()
	common.SuccessResp(c, gin.H{"items": items, "pending": pending, "enabled": posters().Enabled() && cfg.Enabled, "blur": cfg.Blur})
}

type posterSearchReq struct {
	Query string `json:"query"`
	Year  int    `json:"year"`
}

// PpeelistPosterSearch: POST /api/tgvio/posters/search {query, year}
func PpeelistPosterSearch(c *gin.Context) {
	var req posterSearchReq
	if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.Query) == "" {
		common.ErrorStrResp(c, "query is required", 400)
		return
	}
	query, year, _, _ := ppeelist.CleanName(req.Query)
	if query == "" {
		query = strings.TrimSpace(req.Query)
	}
	if req.Year > 0 {
		year = req.Year
	}
	results, err := posters().Search(c.Request.Context(), query, year)
	if err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	out := []*posterOut{}
	for _, p := range results {
		if o := toPosterOut(p); o != nil && o.Poster != "" {
			out = append(out, o)
		}
		if len(out) == 18 {
			break
		}
	}
	common.SuccessResp(c, gin.H{"query": query, "results": out})
}

type posterSetReq struct {
	Name   string `json:"name"`
	Kind   string `json:"kind"`
	ID     int    `json:"id"`
	Season int    `json:"season"`
	None   bool   `json:"none"`
	Dir    string `json:"dir"` // the folder the object is in (shown path), optional
}

// PpeelistPosterSet: POST /api/tgvio/posters/set {name, kind, id} or {name, none: true}
func PpeelistPosterSet(c *gin.Context) {
	var req posterSetReq
	if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.Name) == "" {
		common.ErrorStrResp(c, "name is required", 400)
		return
	}
	// The folder it is in, as the user sees it: recorded with the choice (片库 lists it by it).
	user := currentUser(c)
	if user == nil || user.IsGuest() || user.Disabled || isSubProfileRequest(c) || (!user.IsAdmin() && !user.CanWriteContent() && !user.CanRename()) {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return
	}
	dir := ""
	if req.Dir != "" {
		real, err := user.JoinPath(req.Dir)
		if err != nil {
			common.ErrorResp(c, err, 403)
			return
		}
		dir = real
	} else {
		dir = posters().UniquePosterDir(req.Name)
		if _, ok := user.ShowPath(dir); dir == "" || !ok {
			common.ErrorStrResp(c, "请选择具体目录", 400)
			return
		}
	}
	if adultStore().Covers(dir) || shortsStore().Covers(dir) || isPrivateOrLockedRealPath(dir) {
		common.ErrorStrResp(c, "该目录不属于普通影视库", 403)
		return
	}
	if meta, err := op.GetNearestMeta(dir); err != nil && !errors.Is(pkgerrors.Cause(err), errs.MetaNotFound) {
		common.ErrorResp(c, err, 500)
		return
	} else if !webCanAccess(user, meta, dir, "") || !common.CanWrite(user, meta, dir) {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return
	}
	if req.None {
		posters().Set(req.Name, dir, &ppeelist.Poster{None: true})
		common.SuccessResp(c, gin.H{"item": nil})
		return
	}
	if req.Kind != "movie" && req.Kind != "tv" || req.ID <= 0 {
		common.ErrorStrResp(c, "kind must be movie or tv, with an id", 400)
		return
	}
	p, err := posters().Details(c.Request.Context(), req.Kind, req.ID)
	if err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	if req.Kind == "tv" && req.Season > 0 {
		posters().ApplySeason(c.Request.Context(), p, req.Season)
	}
	posters().Set(req.Name, dir, p)
	target := stdpath.Join(dir, req.Name)
	forgetAutoTries(target)
	if organizeStore().ClearFailureForRetry(target) {
		KickAutoOrganize()
	}
	common.SuccessResp(c, gin.H{"item": toPosterOut(p)})
}

// PpeelistPosterSeasons: GET /api/tgvio/posters/seasons?id= (a TMDB series id)
func PpeelistPosterSeasons(c *gin.Context) {
	id, err := strconv.Atoi(c.Query("id"))
	if err != nil || id <= 0 {
		common.ErrorStrResp(c, "id is required", 400)
		return
	}
	seasons, err := posters().Seasons(c.Request.Context(), id)
	if err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	for i := range seasons {
		seasons[i].Poster = posterURL("w342", seasons[i].Poster)
	}
	common.SuccessResp(c, seasons)
}

// PpeelistPosterImage: GET /tgvio/poster/:size/:file
// Images never change for a file name, so caches may keep them for a year.
func PpeelistPosterImage(c *gin.Context) {
	path, err := posters().Image(c.Request.Context(), c.Param("size"), c.Param("file"))
	if err != nil {
		c.Header("Cache-Control", "no-store")
		c.Status(http.StatusNotFound)
		return
	}
	c.Header("Cache-Control", "public, max-age=31536000, immutable")
	c.File(path)
}

// ---------------------------------------------------------------- admin settings

func posterSettingsFor(user *model.User) gin.H {
	p := posters()
	st := p.Stats()
	if user != nil {
		for gi := range st.Review.Groups {
			if shown, ok := user.ShowPath(st.Review.Groups[gi].Dir); ok {
				st.Review.Groups[gi].Dir = shown
			}
			for ii := range st.Review.Groups[gi].Items {
				if shown, ok := user.ShowPath(st.Review.Groups[gi].Items[ii].Dir); ok {
					st.Review.Groups[gi].Items[ii].Dir = shown
				}
			}
		}
	}
	return gin.H{"config": p.Config(), "token_set": p.Enabled(), "token_hint": p.TokenHint(), "stats": st}
}

func posterSettings() gin.H {
	return posterSettingsFor(nil)
}

func currentUser(c *gin.Context) *model.User {
	if v, ok := c.Request.Context().Value(conf.UserKey).(*model.User); ok {
		return v
	}
	return nil
}

type posterSettingsReq struct {
	Config *ppeelist.PosterConfig `json:"config"`
	Token  *string                `json:"token"`
}

// PpeelistPosterSettings: GET/POST /api/admin/tgvio/posters
// The token is write-only: it is never sent back, only its last four characters.
func PpeelistPosterSettings(c *gin.Context) {
	if c.Request.Method == http.MethodPost {
		var req posterSettingsReq
		if err := c.ShouldBindJSON(&req); err != nil && !errors.Is(err, io.EOF) {
			common.ErrorResp(c, err, 400)
			return
		}
		if req.Token != nil {
			if err := posters().SetToken(*req.Token); err != nil {
				common.ErrorResp(c, err, 500)
				return
			}
		}
		if req.Config != nil {
			if err := posters().SetConfig(*req.Config); err != nil {
				common.ErrorResp(c, err, 400)
				return
			}
		}
	}
	common.SuccessResp(c, posterSettingsFor(currentUser(c)))
}

// PpeelistPosterTest: POST /api/admin/tgvio/posters/test
func PpeelistPosterTest(c *gin.Context) {
	if err := posters().Test(c.Request.Context()); err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	common.SuccessResp(c, gin.H{"ok": true})
}

type posterResetReq struct {
	Scope string `json:"scope"`
}

// PpeelistPosterReset: POST /api/admin/tgvio/posters/reset {scope: none|auto|images}
func PpeelistPosterReset(c *gin.Context) {
	var req posterResetReq
	if err := c.ShouldBindJSON(&req); err != nil || (req.Scope != "none" && req.Scope != "auto" && req.Scope != "images") {
		common.ErrorStrResp(c, "scope must be none, auto or images", 400)
		return
	}
	n := posters().Reset(req.Scope)
	common.SuccessResp(c, gin.H{"cleared": n, "settings": posterSettingsFor(currentUser(c))})
}

// PpeelistPosterResolve: POST /api/admin/ppeelist/posters/resolve
func PpeelistPosterResolve(c *gin.Context) {
	var req ppeelist.ResolveRequest
	if err := c.ShouldBindJSON(&req); err != nil || len(req.Targets) == 0 {
		common.ErrorStrResp(c, "targets and action are required", 400)
		return
	}
	user := currentUser(c)
	if user != nil {
		for i := range req.Targets {
			target := &req.Targets[i]
			real, err := user.JoinPath(target.Dir)
			if err != nil || target.Dir == "" || target.Name == "" || stdpath.Base(target.Name) != target.Name || target.Name == "." || target.Name == ".." || adultStore().Covers(real) || !posters().Covers(real) {
				common.ErrorStrResp(c, "无效的影视库目录", 400)
				return
			}
			target.Dir = real
		}
	}
	updated, err := posters().ResolveReview(c.Request.Context(), req)
	if err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	common.SuccessResp(c, gin.H{"updated": updated, "settings": posterSettingsFor(user)})
}

type posterReconcileReq struct {
	DryRun bool `json:"dry_run"`
}

// PpeelistPosterReconcile: POST /api/admin/ppeelist/posters/reconcile
func PpeelistPosterReconcile(c *gin.Context) {
	var req posterReconcileReq
	if err := c.ShouldBindJSON(&req); err != nil && !errors.Is(err, io.EOF) {
		common.ErrorResp(c, err, 400)
		return
	}
	rep, err := posters().Reconcile(req.DryRun)
	if err != nil {
		common.ErrorResp(c, err, 500)
		return
	}
	common.SuccessResp(c, gin.H{"report": rep, "settings": posterSettingsFor(currentUser(c))})
}
