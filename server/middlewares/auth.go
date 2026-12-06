package middlewares

import (
	"crypto/subtle"
	"strings"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/setting"
	"github.com/OpenListTeam/OpenList/v4/internal/tgvio"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
)

func isProfileExemptPath(reqPath string) bool {
	return reqPath == "/api/me" ||
		reqPath == "/api/auth/logout" ||
		reqPath == "/api/tgvio/profiles" ||
		strings.HasPrefix(reqPath, "/api/tgvio/profiles/") ||
		strings.HasPrefix(reqPath, "/api/public/")
}

// Auth is a middleware that checks if the user is logged in.
// if token is empty, set user to guest
func Auth(allowDisabledGuest bool) func(c *gin.Context) {
	return func(c *gin.Context) {
		token := c.GetHeader("Authorization")
		if subtle.ConstantTimeCompare([]byte(token), []byte(setting.GetStr(conf.Token))) == 1 {
			admin, err := op.GetAdmin()
			if err != nil {
				common.ErrorResp(c, err, 500)
				c.Abort()
				return
			}
			common.GinAppendValues(c, conf.UserKey, admin)
			log.Debugf("use admin token: %+v", admin)
			c.Next()
			return
		}
		if token == "" {
			guest, err := op.GetGuest()
			if err != nil {
				common.ErrorResp(c, err, 500)
				c.Abort()
				return
			}
			if !allowDisabledGuest && guest.Disabled {
				common.ErrorStrResp(c, "Guest user is disabled, login please", 401)
				c.Abort()
				return
			}
			common.GinAppendValues(c, conf.UserKey, guest)
			log.Debugf("use empty token: %+v", guest)
			c.Next()
			return
		}
		userClaims, err := common.ParseToken(token)
		if err != nil {
			common.ErrorResp(c, err, 401)
			c.Abort()
			return
		}
		user, err := op.GetUserByName(userClaims.Username)
		if err != nil {
			common.ErrorResp(c, err, 401)
			c.Abort()
			return
		}
		// validate password timestamp
		if userClaims.PwdTS != user.PwdTS {
			common.ErrorStrResp(c, "Password has been changed, login please", 401)
			c.Abort()
			return
		}
		if user.Disabled {
			common.ErrorStrResp(c, "Current user is disabled, replace please", 401)
			c.Abort()
			return
		}
		if userClaims.ID != "" && !common.TouchDeviceSession(userClaims.ID, user.ID, c.ClientIP()) {
			common.ErrorStrResp(c, "this device has been signed out, login please", 401)
			c.Abort()
			return
		}
		common.GinAppendValues(c, conf.RealUserKey, user)
		reqPath := c.Request.URL.Path
		exempt := isProfileExemptPath(reqPath)
		profileID := strings.TrimSpace(c.GetHeader("X-Profile-Id"))
		profTok := strings.TrimSpace(c.GetHeader("X-Profile-Token"))
		isWebClient := c.GetHeader("X-Profile-Client") == "1"
		pStore := tgvio.Profiles(flags.DataDir)
		if profileID != "" {
			prof, ok := pStore.Get(user.ID, profileID)
			if !ok {
				common.ErrorStrResp(c, "观影档案不存在", 403)
				c.Abort()
				return
			}
			if !exempt && prof.HasPin() && !pStore.VerifyToken(user.ID, prof.ID, profTok) {
				common.ErrorStrResp(c, "请输入档案口令", 423)
				c.Abort()
				return
			}
			sandboxed := *user
			sandboxed.Role = model.GENERAL
			sandboxed.Permission &^= (1 | 2)
			if !prof.CanWrite {
				sandboxed.Permission = 0
			}
			if len(prof.Paths) > 0 {
				sandboxed.BasePath = model.CleanBasePath(strings.Join(prof.Paths, "\n"))
			}
			user = &sandboxed
			profCopy := prof
			common.GinAppendValues(c, conf.ProfileKey, &profCopy)
		} else if isWebClient && !exempt && pStore.OwnerHasPin(user.ID) && !pStore.VerifyToken(user.ID, "", profTok) {
			common.ErrorStrResp(c, "请选择观影档案或输入主档案口令", 423)
			c.Abort()
			return
		}
		common.GinAppendValues(c, conf.UserKey, user)
		log.Debugf("use login token: %+v", user)
		c.Next()
	}
}

func Authn(c *gin.Context) {
	token := c.GetHeader("Authorization")
	if subtle.ConstantTimeCompare([]byte(token), []byte(setting.GetStr(conf.Token))) == 1 {
		admin, err := op.GetAdmin()
		if err != nil {
			common.ErrorResp(c, err, 500)
			c.Abort()
			return
		}
		common.GinAppendValues(c, conf.UserKey, admin)
		log.Debugf("use admin token: %+v", admin)
		c.Next()
		return
	}
	if token == "" {
		guest, err := op.GetGuest()
		if err != nil {
			common.ErrorResp(c, err, 500)
			c.Abort()
			return
		}
		common.GinAppendValues(c, conf.UserKey, guest)
		log.Debugf("use empty token: %+v", guest)
		c.Next()
		return
	}
	userClaims, err := common.ParseToken(token)
	if err != nil {
		common.ErrorResp(c, err, 401)
		c.Abort()
		return
	}
	user, err := op.GetUserByName(userClaims.Username)
	if err != nil {
		common.ErrorResp(c, err, 401)
		c.Abort()
		return
	}
	// validate password timestamp
	if userClaims.PwdTS != user.PwdTS {
		common.ErrorStrResp(c, "Password has been changed, login please", 401)
		c.Abort()
		return
	}
	if user.Disabled {
		common.ErrorStrResp(c, "Current user is disabled, replace please", 401)
		c.Abort()
		return
	}
	common.GinAppendValues(c, conf.UserKey, user)
	log.Debugf("use login token: %+v", user)
	c.Next()
}

func AuthNotGuest(c *gin.Context) {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	if user.IsGuest() {
		common.ErrorStrResp(c, "You are a guest", 403)
		c.Abort()
	} else {
		c.Next()
	}
}

func AuthAdmin(c *gin.Context) {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	if !user.IsAdmin() {
		common.ErrorStrResp(c, "You are not an admin", 403)
		c.Abort()
	} else {
		c.Next()
	}
}
