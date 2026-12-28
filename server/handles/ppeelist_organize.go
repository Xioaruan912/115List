package handles

import (
	"context"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	"github.com/pkg/errors"
)

// ppeelist: folders waiting to be organized (internal/ppeelist/organize.go).

func organizeStore() *ppeelist.Organize { return ppeelist.OrganizeStore(flags.DataDir) }

func canReadOrganizeDir(user *model.User, real string) bool {
	if user == nil || real == "" || isPrivateOrLockedRealPath(real) {
		return false
	}
	meta, err := op.GetNearestMeta(real)
	if err != nil && !errors.Is(errors.Cause(err), errs.MetaNotFound) {
		return false
	}
	return webCanAccess(user, meta, real, "")
}

// PpeelistOrganizePending: GET /api/ppeelist/organize?dir= - folders directly in dir waiting (names) or organized (done), and dir's own state.
func PpeelistOrganizePending(c *gin.Context) {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	dir, err := user.JoinPath(c.Query("dir"))
	if err != nil {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return
	}
	if !canReadOrganizeDir(user, dir) {
		common.SuccessResp(c, gin.H{"names": []string{}, "done": []string{}, "self": ""})
		return
	}
	pending, done, self := organizeStore().Children(dir)
	common.SuccessResp(c, gin.H{"names": pending, "done": done, "self": self})
}

type organizeReq struct {
	Paths   []string `json:"paths"`
	Pending bool     `json:"pending"`
}

// PpeelistOrganizeMark: POST /api/ppeelist/organize {paths, pending} - pending, or organized (false).
func PpeelistOrganizeMark(c *gin.Context) {
	var req organizeReq
	if err := c.ShouldBindJSON(&req); err != nil || len(req.Paths) > 200 {
		common.ErrorStrResp(c, "bad request", 400)
		return
	}
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	if user == nil || user.IsGuest() || user.Disabled || isSubProfileRequest(c) {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return
	}
	if !user.IsAdmin() && (!user.CanRename() || !user.CanMove() || !user.CanRemove()) {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return
	}
	if prof := activeProfileFrom(c); prof != nil && (prof.Kids || prof.OnlyKidsCat || len(prof.Paths) > 0) {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return
	}
	realPaths := make([]string, 0, len(req.Paths))
	for _, p := range req.Paths {
		real, err := user.JoinPath(p)
		if err != nil || real == "/" || isPrivateOrLockedRealPath(real) || req.Pending && isLibraryRoot(real) {
			common.ErrorResp(c, errs.PermissionDenied, 403)
			return
		}
		meta, err := op.GetNearestMeta(real)
		if err != nil && !errors.Is(errors.Cause(err), errs.MetaNotFound) {
			common.ErrorResp(c, err, 500)
			return
		}
		if !webCanAccess(user, meta, real, "") || !common.CanWrite(user, meta, real) {
			common.ErrorResp(c, errs.PermissionDenied, 403)
			return
		}
		realPaths = append(realPaths, real)
	}
	for _, real := range realPaths {
		if err := organizeStore().Mark(real, req.Pending); err != nil {
			common.ErrorResp(c, err, 500)
			return
		}
		if req.Pending {
			forgetAutoTries(real) // marked again: look at it afresh, now
		}
	}
	if req.Pending {
		KickAutoOrganize()
	} else {
		reconcileAutoNotes()
	}
	common.SuccessResp(c)
}

type organizeCheckReq struct {
	Dir     string   `json:"dir"`
	Folders []string `json:"folders"`
	Files   []string `json:"files"`
}

// PpeelistOrganizeCheck: POST /api/ppeelist/organize/check {dir, folders, files} - what 按 TMDB 整理命名 would call each.
func PpeelistOrganizeCheck(c *gin.Context) {
	var req organizeCheckReq
	if err := c.ShouldBindJSON(&req); err != nil || len(req.Folders)+len(req.Files) > 2000 {
		common.ErrorStrResp(c, "bad request", 400)
		return
	}
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	dir, err := user.JoinPath(req.Dir)
	if err != nil || !canReadOrganizeDir(user, dir) {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return
	}
	t := posters()
	if !t.InLibrary(dir) {
		common.SuccessResp(c, gin.H{"wants": gin.H{}})
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 60*time.Second)
	defer cancel()
	common.SuccessResp(c, gin.H{"wants": t.Wants(ctx, dir, req.Folders, req.Files)})
}
