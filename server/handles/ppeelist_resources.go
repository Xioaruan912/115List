package handles

import (
	"context"
	"strconv"
	"strings"
	"time"

	"errors"
	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	pkgerrors "github.com/pkg/errors"
)

// TGVIO: resource search (internal/tgvio/resources.go). The browser opens the
// sites; the server keeps the list and checks the sites answer.

func resourceSites() *ppeelist.Resources { return ppeelist.ResourceSites(flags.DataDir) }

type resourceSiteView struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Search string `json:"search"`
	Reader string `json:"reader,omitempty"`
}

func requireResourceUser(c *gin.Context) bool {
	user, _ := c.Request.Context().Value(conf.UserKey).(*model.User)
	if user == nil || user.IsGuest() || user.Disabled || isSubProfileRequest(c) {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return false
	}
	return true
}

// PpeelistResources: GET /api/ppeelist/resources - the enabled sites, when the feature is on.
func PpeelistResources(c *gin.Context) {
	if !requireResourceUser(c) {
		return
	}
	cfg := resourceSites().Config()
	sites := []resourceSiteView{}
	if cfg.Enabled {
		for _, p := range resourceSites().Providers() {
			sites = append(sites, resourceSiteView{ID: p.ID, Name: p.Name, Search: p.Search, Reader: p.Reader})
		}
	}
	hasDirect := cfg.PanSouEnabled() || cfg.BTEnabled()
	for _, s := range sites {
		if s.Reader == "torznab" {
			hasDirect = true
		}
	}
	common.SuccessResp(c, gin.H{
		"enabled":        cfg.Enabled && (len(sites) > 0 || hasDirect),
		"sites":          sites,
		"folder":         showFolder(c, cfg.Folder),
		"auto_organize":  !cfg.ManualOrganize,
		"direct_search":  hasDirect,
		"builtin_pansou": cfg.PanSouEnabled(),
		"builtin_bt":     cfg.BTEnabled(),
	})
}

// PpeelistResourceSearch: POST /api/ppeelist/resources/search {q, alt?, kind?, tmdb_id?, year?, raw?} - unified direct search
// across built-in minimal PanSou, Cloudflare-free BT indexers, and Torznab sites.
func PpeelistResourceSearch(c *gin.Context) {
	if !requireResourceUser(c) {
		return
	}
	var req struct {
		Query  string `json:"q"`
		Alt    string `json:"alt"`
		Kind   string `json:"kind"`
		TMDBID int    `json:"tmdb_id"`
		Year   int    `json:"year"`
		Raw    bool   `json:"raw"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	q := strings.TrimSpace(req.Query)
	alt := strings.TrimSpace(req.Alt)
	target := ppeelist.SearchTarget{English: alt}
	var tmdbHits []*ppeelist.Poster
	// When the user searches a title, resolve TMDB metadata so international BT engines
	// can search by English title/CJK aliases and we can detect existing library copies.
	if q != "" && posters().Enabled() {
		tctx, cancel := context.WithTimeout(c.Request.Context(), 3500*time.Millisecond)
		clean, year, _, _ := ppeelist.CleanName(q)
		if clean == "" {
			clean = q
		}
		if req.Year > 0 {
			year = req.Year
		}
		if results, err := posters().Search(tctx, clean, year); err == nil {
			tmdbHits = results
		}
		if !req.Raw {
			var chosen *ppeelist.Poster
			if req.TMDBID > 0 && (req.Kind == "movie" || req.Kind == "tv") {
				if d, err := posters().Details(tctx, req.Kind, req.TMDBID); err == nil && d != nil && !d.None {
					chosen = d
				} else {
					for _, p := range tmdbHits {
						if p != nil && p.Kind == req.Kind && p.ID == req.TMDBID {
							chosen = p
							break
						}
					}
					if chosen == nil {
						chosen = &ppeelist.Poster{Kind: req.Kind, ID: req.TMDBID, Title: clean, Year: year}
					}
				}
			} else if len(tmdbHits) > 0 {
				wantFold := ppeelist.Fold(clean)
				for i, p := range tmdbHits {
					if i >= 3 || p == nil {
						break
					}
					if ppeelist.Fold(p.Title) == wantFold || ppeelist.Fold(p.Original) == wantFold {
						if year > 0 && p.Year == year {
							chosen = p
							break
						}
						if chosen == nil {
							chosen = p
						}
					}
				}
			}
			if chosen != nil && chosen.ID > 0 && (chosen.Kind == "movie" || chosen.Kind == "tv") {
				enTitle, cjkAliases := posters().SearchIdentity(tctx, chosen.Kind, chosen.ID, chosen)
				if alt == "" && enTitle != "" && !ppeelist.IsLatinTitle(q) {
					alt = enTitle
				}
				target = ppeelist.SearchTarget{
					Kind:          chosen.Kind,
					ID:            chosen.ID,
					Title:         chosen.Title,
					Original:      chosen.Original,
					English:       alt,
					Aliases:       cjkAliases,
					Year:          chosen.Year,
					StrictSubject: true,
				}
			} else if alt == "" && !ppeelist.IsLatinTitle(q) && len(tmdbHits) > 0 {
				top := tmdbHits[0]
				if top != nil && ppeelist.IsLatinTitle(top.Original) {
					alt = strings.TrimSpace(top.Original)
					target.English = alt
				}
			}
		}
		cancel()
	}
	res, err := resourceSites().SearchWithTarget(c.Request.Context(), q, target)
	if err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	res.InLibrary = findLibraryMatches(c, q, alt, tmdbHits)
	common.SuccessResp(c, res)
}

func parseIDSet(raw string) map[int]bool {
	out := map[int]bool{}
	if strings.TrimSpace(raw) == "" {
		return out
	}
	for i, part := range strings.Split(raw, ",") {
		if i >= 400 {
			break
		}
		if id, err := strconv.Atoi(strings.TrimSpace(part)); err == nil && id > 0 {
			out[id] = true
		}
	}
	return out
}

// PpeelistResourceDiscover: GET /api/tgvio/resources/discover?exclude_movies=...&exclude_tv=...&refresh=1
// Returns a fresh diverse batch of movies, TV shows, and variety shows from TMDB,
// excluding library titles and previously displayed IDs.
func PpeelistResourceDiscover(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	if !requireResourceUser(c) {
		return
	}
	if !posters().Enabled() {
		common.SuccessResp(c, gin.H{"enabled": false, "movies": []*posterOut{}, "tv": []*posterOut{}, "variety": []*posterOut{}})
		return
	}
	exMovies := parseIDSet(c.Query("exclude_movies"))
	exTV := parseIDSet(c.Query("exclude_tv"))
	refresh := c.Query("refresh") == "1" || c.Query("refresh") == "true"

	ctx, cancel := context.WithTimeout(c.Request.Context(), 8*time.Second)
	defer cancel()
	shelf, err := posters().DiscoverWithExclude(ctx, exMovies, exTV, refresh)
	if err != nil {
		common.SuccessResp(c, gin.H{"enabled": false, "movies": []*posterOut{}, "tv": []*posterOut{}, "variety": []*posterOut{}})
		return
	}
	pack := func(list []*ppeelist.Poster) []*posterOut {
		out := make([]*posterOut, 0, len(list))
		for _, p := range list {
			if o := toPosterOut(p); o != nil && o.Poster != "" {
				out = append(out, o)
			}
		}
		return out
	}
	common.SuccessResp(c, gin.H{
		"enabled": true,
		"movies":  pack(shelf.Movies),
		"tv":      pack(shelf.TV),
		"variety": pack(shelf.Variety),
	})
}

func findLibraryMatches(c *gin.Context, q, alt string, tmdbHits []*ppeelist.Poster) []ppeelist.LibraryMatch {
	if q == "" {
		return nil
	}
	user, ok := c.Request.Context().Value(conf.UserKey).(*model.User)
	if !ok {
		return nil
	}
	wantIDs := map[string]bool{}
	for i, p := range tmdbHits {
		if i >= 2 || p == nil || p.ID <= 0 {
			break
		}
		wantIDs[p.Kind+":"+strconv.Itoa(p.ID)] = true
	}
	qClean, _, _, _ := ppeelist.CleanName(q)
	if qClean == "" {
		qClean = q
	}
	wantNorm := strings.ToLower(strings.TrimSpace(qClean))
	altNorm := strings.ToLower(strings.TrimSpace(alt))

	entries := posters().Library()
	seen := map[string]bool{}
	var out []ppeelist.LibraryMatch
	for _, entry := range entries {
		if entry.None || entry.Dir == "" || entry.Name == "" {
			continue
		}
		matched := false
		if entry.ID > 0 && wantIDs[entry.Kind+":"+strconv.Itoa(entry.ID)] {
			matched = true
		} else {
			tLow := strings.ToLower(strings.TrimSpace(entry.Title))
			nLow := strings.ToLower(strings.TrimSpace(entry.Name))
			oLow := strings.ToLower(strings.TrimSpace(entry.Original))
			if wantNorm != "" && (tLow == wantNorm || strings.Contains(nLow, wantNorm)) {
				matched = true
			} else if altNorm != "" && (oLow == altNorm || tLow == altNorm) {
				matched = true
			}
		}
		if !matched {
			continue
		}
		if isPrivateOrLockedRealPath(entry.Dir) || adultStore().Covers(entry.Dir) || shortsStore().Covers(entry.Dir) {
			continue
		}
		if meta, err := op.GetNearestMeta(entry.Dir); err != nil && !errors.Is(pkgerrors.Cause(err), errs.MetaNotFound) {
			continue
		} else if !webCanAccess(user, meta, entry.Dir, "") {
			continue
		}
		shownDir, visible := user.ShowPath(entry.Dir)
		if !visible {
			continue
		}
		key := shownDir + "/" + entry.Name
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, ppeelist.LibraryMatch{
			Name:   entry.Name,
			Path:   shownDir,
			Title:  entry.Title,
			Year:   entry.Year,
			Season: entry.Season,
		})
		if len(out) >= 5 {
			break
		}
	}
	return out
}

// PpeelistResourcesAdmin: GET/POST /api/admin/tgvio/resources {enabled, sites}
func PpeelistResourcesAdmin(c *gin.Context) {
	if c.Request.Method == "POST" {
		var req struct {
			ppeelist.ResourceConfig
			Base *ppeelist.ResourceConfig `json:"base"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			common.ErrorResp(c, err, 400)
			return
		}
		if _, err := resourceSites().SaveFrom(req.ResourceConfig, req.Base); err != nil {
			if errors.Is(err, ppeelist.ErrResourceConflict) {
				common.ErrorResp(c, err, 409)
				return
			}
			common.ErrorResp(c, err, 400)
			return
		}
	}
	common.SuccessResp(c, gin.H{"config": resourceSites().Config(), "default": ppeelist.DefaultResources().Sites})
}

// PpeelistResourcesProbe: POST /api/admin/tgvio/resources/probe — how each site answers the server.
func PpeelistResourcesProbe(c *gin.Context) {
	ctx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
	defer cancel()
	common.SuccessResp(c, gin.H{"results": resourceSites().ProbeAll(ctx)})
}

type resourceReadReq struct {
	Site  string   `json:"site"`
	Query string   `json:"q"`
	ID    string   `json:"id"`
	Seeds []string `json:"seeds"`
}

// readerFor binds the request and finds the site's server-side reader.
func readerFor(c *gin.Context) (ppeelist.Reader, *resourceReadReq, bool) {
	if !requireResourceUser(c) {
		return nil, nil, false
	}
	var req resourceReadReq
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return nil, nil, false
	}
	reader, err := resourceSites().ReaderFor(req.Site)
	if err != nil {
		common.ErrorResp(c, err, 400)
		return nil, nil, false
	}
	return reader, &req, true
}

// PpeelistResourceTitles: POST /api/tgvio/resources/titles {site, q}
func PpeelistResourceTitles(c *gin.Context) {
	reader, req, ok := readerFor(c)
	if !ok {
		return
	}
	titles, err := reader.Titles(c.Request.Context(), req.Query)
	if err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	common.SuccessResp(c, gin.H{"items": titles})
}

// PpeelistResourceSeeds: POST /api/tgvio/resources/seeds {site, id}
func PpeelistResourceSeeds(c *gin.Context) {
	reader, req, ok := readerFor(c)
	if !ok {
		return
	}
	seeds, err := reader.Seeds(c.Request.Context(), req.ID)
	if err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	common.SuccessResp(c, gin.H{"items": seeds})
}

// PpeelistResourceMagnets: POST /api/tgvio/resources/magnets {site, seeds} — the magnets of the picked seeds.
func PpeelistResourceMagnets(c *gin.Context) {
	reader, req, ok := readerFor(c)
	if !ok {
		return
	}
	if len(req.Seeds) == 0 || len(req.Seeds) > 60 {
		common.ErrorStrResp(c, "pick between 1 and 60 seeds", 400)
		return
	}
	type found struct {
		Seed  string `json:"seed"`
		URL   string `json:"url,omitempty"`
		Error string `json:"error,omitempty"`
	}
	out := make([]found, 0, len(req.Seeds))
	for _, seed := range req.Seeds {
		magnet, err := reader.Magnet(c.Request.Context(), seed)
		if err != nil {
			out = append(out, found{Seed: seed, Error: err.Error()})
			continue
		}
		out = append(out, found{Seed: seed, URL: magnet})
	}
	common.SuccessResp(c, gin.H{"items": out})
}

// showFolder is the default download folder as this user sees it (their root
// may be below it); empty when it is outside what they can see.
func showFolder(c *gin.Context, folder string) string {
	if folder == "" {
		return ""
	}
	user, ok := c.Request.Context().Value(conf.UserKey).(*model.User)
	if !ok || user == nil || isPrivateOrLockedRealPath(folder) || adultStore().Covers(folder) || shortsStore().Covers(folder) {
		return ""
	}
	if meta, err := op.GetNearestMeta(folder); err != nil && !errors.Is(pkgerrors.Cause(err), errs.MetaNotFound) {
		return ""
	} else if !webCanAccess(user, meta, folder, "") {
		return ""
	}
	shown, ok := user.ShowPath(folder)
	if !ok {
		return ""
	}
	return shown
}
