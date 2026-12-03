package handles

import (
	"context"
	"strconv"
	"strings"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/tgvio"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
)

// TGVIO: resource search (internal/tgvio/resources.go). The browser opens the
// sites; the server keeps the list and checks the sites answer.

func resourceSites() *tgvio.Resources { return tgvio.ResourceSites(flags.DataDir) }

type resourceSiteView struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Search string `json:"search"`
	Reader string `json:"reader,omitempty"`
}

// TgvioResources: GET /api/tgvio/resources — the enabled sites, when the feature is on.
func TgvioResources(c *gin.Context) {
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

// TgvioResourceSearch: POST /api/tgvio/resources/search {q, alt?} — unified direct search
// across built-in minimal PanSou, Cloudflare-free BT indexers, and Torznab sites.
func TgvioResourceSearch(c *gin.Context) {
	var req struct {
		Query string `json:"q"`
		Alt   string `json:"alt"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	q := strings.TrimSpace(req.Query)
	alt := strings.TrimSpace(req.Alt)
	var tmdbHits []*tgvio.Poster
	// When the user searches a title, resolve TMDB metadata so international BT engines
	// can search by English/Latin original title and we can detect existing library copies.
	if q != "" && posters().Enabled() {
		tctx, cancel := context.WithTimeout(c.Request.Context(), 2500*time.Millisecond)
		clean, year, _, _ := tgvio.CleanName(q)
		if clean == "" {
			clean = q
		}
		if results, err := posters().Search(tctx, clean, year); err == nil {
			tmdbHits = results
			if alt == "" && !tgvio.IsLatinTitle(q) && len(results) > 0 {
				top := results[0]
				if top != nil && tgvio.Fold(top.Title) == tgvio.Fold(clean) && !tgvio.IsLatinTitle(top.Original) {
					// Native CJK film/show (e.g. "再见爱人"); do not hijack an unrelated lower-ranked hit's English title.
					alt = ""
				} else if top != nil && tgvio.IsLatinTitle(top.Original) {
					alt = strings.TrimSpace(top.Original)
				} else {
					for _, p := range results {
						if p != nil && tgvio.Fold(p.Title) == tgvio.Fold(clean) && tgvio.IsLatinTitle(p.Original) {
							alt = strings.TrimSpace(p.Original)
							break
						}
					}
				}
			}
		}
		cancel()
	}
	res, err := resourceSites().SearchWithAlt(c.Request.Context(), q, alt)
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

// TgvioResourceDiscover: GET /api/tgvio/resources/discover?exclude_movies=...&exclude_tv=...&refresh=1
// Returns a fresh diverse batch of movies, TV shows, and variety shows from TMDB,
// excluding library titles and previously displayed IDs.
func TgvioResourceDiscover(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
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
	pack := func(list []*tgvio.Poster) []*posterOut {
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

func findLibraryMatches(c *gin.Context, q, alt string, tmdbHits []*tgvio.Poster) []tgvio.LibraryMatch {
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
	qClean, _, _, _ := tgvio.CleanName(q)
	if qClean == "" {
		qClean = q
	}
	wantNorm := strings.ToLower(strings.TrimSpace(qClean))
	altNorm := strings.ToLower(strings.TrimSpace(alt))

	entries := posters().Library()
	seen := map[string]bool{}
	var out []tgvio.LibraryMatch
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
		shownDir, visible := user.ShowPath(entry.Dir)
		if !visible {
			continue
		}
		key := shownDir + "/" + entry.Name
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, tgvio.LibraryMatch{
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

// TgvioResourcesAdmin: GET/POST /api/admin/tgvio/resources {enabled, sites}
func TgvioResourcesAdmin(c *gin.Context) {
	if c.Request.Method == "POST" {
		var req tgvio.ResourceConfig
		if err := c.ShouldBindJSON(&req); err != nil {
			common.ErrorResp(c, err, 400)
			return
		}
		if _, err := resourceSites().Save(req); err != nil {
			common.ErrorResp(c, err, 400)
			return
		}
	}
	common.SuccessResp(c, gin.H{"config": resourceSites().Config(), "default": tgvio.DefaultResources().Sites})
}

// TgvioResourcesProbe: POST /api/admin/tgvio/resources/probe — how each site answers the server.
func TgvioResourcesProbe(c *gin.Context) {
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
func readerFor(c *gin.Context) (tgvio.Reader, *resourceReadReq, bool) {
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

// TgvioResourceTitles: POST /api/tgvio/resources/titles {site, q}
func TgvioResourceTitles(c *gin.Context) {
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

// TgvioResourceSeeds: POST /api/tgvio/resources/seeds {site, id}
func TgvioResourceSeeds(c *gin.Context) {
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

// TgvioResourceMagnets: POST /api/tgvio/resources/magnets {site, seeds} — the magnets of the picked seeds.
func TgvioResourceMagnets(c *gin.Context) {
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
	if !ok {
		return ""
	}
	shown, ok := user.ShowPath(folder)
	if !ok {
		return ""
	}
	return shown
}
