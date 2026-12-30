package middlewares

import (
	"crypto/subtle"
	"strings"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/setting"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
)

func canonicalizeApiRoute(route string) string {
	switch {
	case strings.HasPrefix(route, "/api/tgvio/"):
		return "/api/ppeelist/" + strings.TrimPrefix(route, "/api/tgvio/")
	case route == "/api/tgvio":
		return "/api/ppeelist"
	case strings.HasPrefix(route, "/api/admin/tgvio/"):
		return "/api/admin/ppeelist/" + strings.TrimPrefix(route, "/api/admin/tgvio/")
	case route == "/api/admin/tgvio":
		return "/api/admin/ppeelist"
	default:
		return route
	}
}

// Use the registered path, relative to the configured site mount.
func profileRoute(c *gin.Context) string {
	route := c.FullPath()
	if route == "" {
		route = c.Request.URL.Path
	}
	if conf.URL != nil {
		route = strings.TrimPrefix(route, strings.TrimRight(conf.URL.Path, "/"))
	}
	return canonicalizeApiRoute(route)
}

func isProfileBootstrap(path string) bool {
	path = canonicalizeApiRoute(path)
	switch path {
	case "/api/me", "/api/auth/logout", "/api/ppeelist/profiles", "/api/ppeelist/profiles/unlock":
		return true
	}
	return false
}

func isAccountManagementRoute(path string) bool {
	return strings.HasPrefix(path, "/api/me/") || strings.HasPrefix(path, "/api/auth/2fa/") || strings.HasPrefix(path, "/api/authn/")
}

// The owner management endpoints authenticate the owner token themselves. Do
// not classify arbitrary future routes as exempt from profile proof.
func isProfileExemptPath(reqPath string) bool {
	reqPath = canonicalizeApiRoute(reqPath)
	switch reqPath {
	case "/api/ppeelist/profiles/owner", "/api/ppeelist/profiles/save", "/api/ppeelist/profiles/delete", "/api/ppeelist/profiles/dirs":
		return true
	}
	return isProfileBootstrap(reqPath)
}

// Do not silently change the authentication contract of ordinary native
// OpenList or 115 integration clients. Scope proof to family media/security.
func familyProofRoute(path string) bool {
	path = canonicalizeApiRoute(path)
	if isAccountManagementRoute(path) || path == "/api/admin/ppeelist/inbox" || path == "/api/admin/ppeelist/completion" {
		return true
	}
	for _, root := range []string{
		"/api/ppeelist/profiles", "/api/ppeelist/progress", "/api/ppeelist/watchlist",
		"/api/ppeelist/library", "/api/ppeelist/adult", "/api/ppeelist/shorts",
		"/api/ppeelist/rename/recovery", "/api/ppeelist/rename",
		"/api/ppeelist/115/share", "/api/ppeelist/follow",
		"/api/ppeelist/resources", "/api/ppeelist/organize", "/api/ppeelist/posters/set",
		"/api/ppeelist/video/segments/mark",
	} {
		if path == root || strings.HasPrefix(path, root+"/") {
			return true
		}
	}
	return false
}

// Members can browse media and update only their own viewing records. Routes
// that manage account-wide jobs, shares, integrations or upload sessions do not
// acquire member isolation simply because both profiles share one user ID.
func memberRouteAllowed(route string, writable bool) bool {
	route = canonicalizeApiRoute(route)
	if isProfileExemptPath(route) {
		return true
	}
	if strings.HasPrefix(route, "/api/ppeelist/share/") {
		return true
	} // independent share capability
	switch route {
	case "/api/fs/list", "/api/fs/get", "/api/fs/dirs",
		"/api/ppeelist/library", "/api/ppeelist/library/scope", "/api/ppeelist/library/news",
		"/api/ppeelist/video", "/api/ppeelist/video/cloud-subs", "/api/ppeelist/video/streams",
		"/api/ppeelist/video/storyboard", "/api/ppeelist/video/segments", "/api/ppeelist/video/segments/mark",
		"/api/ppeelist/series", "/api/ppeelist/search", "/api/ppeelist/posters",
		"/api/ppeelist/posters/seasons", "/api/ppeelist/thumbs", "/api/ppeelist/subtitles/status",
		"/api/ppeelist/subtitles/search", "/api/ppeelist/subtitles/files", "/api/ppeelist/subtitles/embedded",
		"/api/ppeelist/danmaku/status", "/api/ppeelist/danmaku/match",
		"/api/ppeelist/danmaku/search", "/api/ppeelist/danmaku/comments", "/api/ppeelist/danmaku/send",
		"/api/ppeelist/progress", "/api/ppeelist/watchlist":
		return true
	case "/api/fs/mkdir", "/api/fs/rename", "/api/fs/move", "/api/fs/copy", "/api/fs/remove",
		"/api/fs/form", "/api/fs/put":
		// Underlying handlers still enforce the account's per-operation bits,
		// real path and folder metadata. A meta may never override read-only.
		return writable
	default:
		return false
	}
}

// Auth is a middleware that checks if the user is logged in.
// if token is empty, set user to guest
func Auth(allowDisabledGuest bool) func(c *gin.Context) {
	return func(c *gin.Context) {
		token := c.GetHeader("Authorization")
		if token != "" && subtle.ConstantTimeCompare([]byte(token), []byte(setting.GetStr(conf.Token))) == 1 {
			admin, err := op.GetAdmin()
			if err != nil {
				common.ErrorResp(c, err, 500)
				c.Abort()
				return
			}
			common.GinAppendValues(c, conf.UserKey, admin)
			log.Debugf("admin token: user_id=%d", admin.ID)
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
			log.Debugf("guest request: user_id=%d", guest.ID)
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
		reqPath := profileRoute(c)
		exempt := isProfileExemptPath(reqPath)
		profileID := strings.TrimSpace(c.GetHeader("X-Profile-Id"))
		profTok := strings.TrimSpace(c.GetHeader("X-Profile-Token"))
		isWebClient := c.GetHeader("X-Profile-Client") == "1"
		pStore := ppeelist.Profiles(flags.DataDir)
		// Native account clients keep their existing policy for ordinary OpenList
		// APIs. Family media and account-security APIs enforce primary proof
		// independently of a caller declaring itself to be the web frontend.
		profileAware := isWebClient || profileID != "" || familyProofRoute(reqPath)
		if profileAware && pStore.Ready() != nil && reqPath != "/api/auth/logout" {
			if reqPath == "/api/me" {
				common.GinAppendValues(c, conf.UserKey, &model.User{ID: user.ID, Username: user.Username, Role: model.GENERAL})
				c.Next()
				return
			}
			common.ErrorStrResp(c, "观影档案设置暂时无法读取", 503)
			c.Abort()
			return
		}
		if profileID != "" {
			prof, exists := pStore.Get(user.ID, profileID)
			member := model.User{ID: user.ID, Username: user.Username, Role: model.GENERAL}
			base, scopeErr := user.ProfileBasePath(prof.Paths)
			if !exists || scopeErr != nil {
				if !isProfileBootstrap(reqPath) {
					common.ErrorStrResp(c, "观影档案或目录范围已变更，请重新选择", 423)
					c.Abort()
					return
				}
				// Bootstrap may show the selector, never promote a retired member
				// to primary or pass their account roots to content handlers.
				prof = ppeelist.Profile{ID: profileID}
			} else {
				unlocked := !prof.HasPin() || pStore.VerifyToken(user.ID, prof.ID, profTok)
				if !exempt && !unlocked {
					common.ErrorStrResp(c, "请输入档案口令", 423)
					c.Abort()
					return
				}
				if unlocked {
					member.BasePath = base
					if prof.CanWrite && !prof.Kids {
						member.Permission = user.Permission &^ (1 | 2)
					}
				}
			}
			if !memberRouteAllowed(reqPath, prof.CanWrite && !prof.Kids) {
				common.ErrorStrResp(c, "当前观影档案不支持此操作", 403)
				c.Abort()
				return
			}
			user = &member
			common.GinAppendValues(c, conf.ProfileKey, &prof)
		} else if profileAware && pStore.OwnerHasPin(user.ID) && !pStore.VerifyToken(user.ID, "", profTok) {
			if !exempt {
				common.ErrorStrResp(c, "请选择观影档案或输入主档案口令", 423)
				c.Abort()
				return
			}
			if reqPath == "/api/me" {
				user = &model.User{ID: user.ID, Username: user.Username, Role: model.GENERAL}
			}
		}
		common.GinAppendValues(c, conf.UserKey, user)
		log.Debugf("signed-in request: user_id=%d", user.ID)
		c.Next()
	}
}

// The registration and credential-management endpoints use the same account,
// device-session and family-profile policy as the other security settings.
func Authn(c *gin.Context) {
	Auth(false)(c)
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
