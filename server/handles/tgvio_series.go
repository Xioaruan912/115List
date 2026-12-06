package handles

import (
	stdpath "path"
	"strings"

	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/tgvio"
	"github.com/OpenListTeam/OpenList/v4/pkg/utils"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	"github.com/pkg/errors"
)

// TGVIO: the series page of a folder (internal/tgvio/series.go). One cached
// listing of the folder, then the poster store and TMDB only.

type seriesEpisodeOut struct {
	tgvio.SeriesEpisode
	Still string `json:"still,omitempty"`
}

type seriesSeasonOut struct {
	tgvio.SeriesSeason
	Poster string `json:"poster,omitempty"`
}

type seriesReq struct {
	Path     string `json:"path"`
	Password string `json:"password"`
	Share    string `json:"share"`     // a share's series page: the folder inside it
	SharePwd string `json:"share_pwd"` // that share's code
}

// TgvioSeries: POST /api/tgvio/series {path, password} or {share, share_pwd,
// path} → {series: null} when the folder is no TV series. A share's path is
// relative to the share, and the root it reports is inside the share.
func TgvioSeries(c *gin.Context) {
	var req seriesReq
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	seriesFor(c, &req)
}

// seriesFor answers TgvioSeries for a request already read: the share route
// must not read the body a second time.
func seriesFor(c *gin.Context, req *seriesReq) {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	var reqPath string
	var share *shareScope
	if req.Share != "" {
		s, err := op.GetSharingById(req.Share)
		if err != nil {
			common.ErrorResp(c, errs.SharingNotFound, 404)
			return
		}
		if !s.Valid() {
			common.ErrorResp(c, errs.InvalidSharing, 410)
			return
		}
		if !s.Verify(req.SharePwd) {
			common.ErrorResp(c, errs.WrongShareCode, 403)
			return
		}
		share = &shareScope{sharing: s, pwd: req.SharePwd}
		real, err := op.GetSharingUnwrapPath(s, utils.FixAndCleanPath(req.Path))
		if err != nil || !share.mayOpen(real) {
			common.ErrorStrResp(c, "password is incorrect or you have no permission", 403)
			return
		}
		reqPath = real
	} else {
		p, err := user.JoinPath(req.Path)
		if err != nil {
			common.ErrorResp(c, err, 403)
			return
		}
		meta, err := op.GetNearestMeta(p)
		if err != nil && !errors.Is(errors.Cause(err), errs.MetaNotFound) {
			common.ErrorResp(c, err, 500, true)
			return
		}
		if !webCanAccess(user, meta, p, req.Password) {
			common.ErrorStrResp(c, "password is incorrect or you have no permission", 403)
			return
		}
		reqPath = p
	}
	objs, err := fs.List(c.Request.Context(), reqPath, &fs.ListArgs{})
	if err != nil {
		common.ErrorResp(c, err, 500)
		return
	}
	entries := make([]tgvio.RenameEntry, 0, len(objs))
	for _, obj := range objs {
		entries = append(entries, tgvio.RenameEntry{Name: obj.GetName(), IsDir: obj.IsDir(), Size: obj.GetSize()})
	}
	view, err := posters().Series(c.Request.Context(), reqPath, entries)
	if err != nil {
		common.ErrorResp(c, err, 502)
		return
	}
	if view == nil {
		// No TV series: maybe films of one TMDB collection.
		films, err := posters().Films(c.Request.Context(), reqPath, entries)
		if err != nil || films == nil {
			common.SuccessResp(c, gin.H{"series": nil, "films": nil})
			return
		}
		films.Poster, films.Backdrop = posterURL("w342", films.Poster), posterURL("w1280", films.Backdrop)
		if f := films.Film; f != nil {
			f.Poster, f.Backdrop = posterURL("w342", f.Poster), posterURL("w1280", f.Backdrop)
		}
		for i := range films.Parts {
			films.Parts[i].Poster = posterURL("w342", films.Parts[i].Poster)
			films.Parts[i].Backdrop = posterURL("w1280", films.Parts[i].Backdrop)
			if pl := films.Parts[i].Place; strings.HasPrefix(pl, "/") {
				if share != nil {
					if share.mayOpen(pl) {
						if shown, ok := share.shown(pl); ok {
							films.Parts[i].Place = shown
						} else {
							films.Parts[i].Place = ""
						}
					} else {
						films.Parts[i].Place = ""
					}
				} else {
					dirOf := stdpath.Dir(pl)
					meta, merr := op.GetNearestMeta(dirOf)
					if (merr == nil || errors.Is(errors.Cause(merr), errs.MetaNotFound)) && webCanAccess(user, meta, dirOf, "") {
						if shown, ok := user.ShowPath(pl); ok {
							films.Parts[i].Place = shown
						} else {
							films.Parts[i].Place = ""
						}
					} else {
						films.Parts[i].Place = ""
					}
				}
			}
		}
		common.SuccessResp(c, gin.H{"series": nil, "films": films})
		return
	}
	episodes := make([]seriesEpisodeOut, 0, len(view.Episodes))
	for _, e := range view.Episodes {
		episodes = append(episodes, seriesEpisodeOut{SeriesEpisode: e, Still: posterURL("w300", e.Still)})
	}
	seasons := make([]seriesSeasonOut, 0, len(view.Seasons))
	for _, s := range view.Seasons {
		seasons = append(seasons, seriesSeasonOut{SeriesSeason: s, Poster: posterURL("w185", s.Poster)})
	}
	root := ""
	if real := posters().SeriesRoot(reqPath, view); real != "" {
		if share != nil {
			root, _ = share.shown(real)
		} else {
			root, _ = user.ShowPath(real)
		}
	}
	common.SuccessResp(c, gin.H{"series": gin.H{
		"base": toPosterOut(view.Base), "subject": toPosterOut(view.Subject), "season": view.Season,
		"seasons": seasons, "episodes": episodes, "extra": view.Extra, "root": root,
	}})
}
