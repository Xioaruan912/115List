package handles

import (
	"sync"
	"time"

	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/setting"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
)

// Folder passwords (metas) never stop a user with the 免密访问 permission, and
// the admin has it. TGVIO's Player and workers read the drive over WebDAV as
// that admin, so the permission must stay. With tgvio_admin_folder_password on,
// the web API alone asks the admin for folder passwords like anyone else.

const noPasswordBit = 1

var lastRefresh sync.Map // path -> time.Time

// refreshAllowed lets one forced re-read of a folder through every 5 seconds.
func refreshAllowed(path string) bool {
	now := time.Now()
	if last, ok := lastRefresh.Load(path); ok && now.Sub(last.(time.Time)) < 5*time.Second {
		return false
	}
	lastRefresh.Store(path, now)
	return true
}

// webCanAccess is common.CanAccess for the web front end's endpoints.
func adminFolderPasswordEnabled() bool {
	if setting.GetBool(conf.PpeelistAdminFolderPassword) {
		return true
	}
	if legacy, err := op.GetSettingItemByKey(conf.LegacyTgvioAdminFolderPassword); err == nil && legacy.Value == "true" {
		if item, err := op.GetSettingItemByKey(conf.PpeelistAdminFolderPassword); err == nil && item.Value == "false" {
			item.Value = "true"
			_ = op.SaveSettingItem(item)
		}
		return true
	}
	return false
}

func webCanAccess(user *model.User, meta *model.Meta, reqPath string, password string) bool {
	if user != nil && user.IsAdmin() && user.CanAccessWithoutPassword() && adminFolderPasswordEnabled() {
		locked := *user
		locked.Permission &^= 1 << noPasswordBit
		return common.CanAccess(&locked, meta, reqPath, password)
	}
	return common.CanAccess(user, meta, reqPath, password)
}

type folderLockReq struct {
	Enabled bool `json:"enabled"`
}

// PpeelistFolderLock: GET/POST /api/admin/ppeelist/folder_lock
func PpeelistFolderLock(c *gin.Context) {
	if c.Request.Method == "POST" {
		var req folderLockReq
		if err := c.ShouldBindJSON(&req); err != nil {
			common.ErrorResp(c, err, 400)
			return
		}
		item, err := op.GetSettingItemByKey(conf.PpeelistAdminFolderPassword)
		if err != nil {
			common.ErrorResp(c, err, 500)
			return
		}
		item.Value = "false"
		if req.Enabled {
			item.Value = "true"
		}
		if err := op.SaveSettingItem(item); err != nil {
			common.ErrorResp(c, err, 500)
			return
		}
		if legacy, err := op.GetSettingItemByKey(conf.LegacyTgvioAdminFolderPassword); err == nil {
			legacy.Value = item.Value
			_ = op.SaveSettingItem(legacy)
		}
	}
	common.SuccessResp(c, gin.H{"enabled": adminFolderPasswordEnabled()})
}
