package handles

import (
	"errors"
	stdpath "path"
	"strings"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	pkgerr "github.com/pkg/errors"
)

func profilesStore() *ppeelist.ProfileStore {
	return ppeelist.Profiles(flags.DataDir)
}

// realUserFrom returns the underlying signed-in account user (un-sandboxed).
func realUserFrom(c *gin.Context) *model.User {
	if v, ok := c.Request.Context().Value(conf.RealUserKey).(*model.User); ok && v != nil {
		return v
	}
	if v, ok := c.Request.Context().Value(conf.UserKey).(*model.User); ok && v != nil {
		return v
	}
	return nil
}

// activeProfileFrom returns the active sub-profile for the request, or nil for primary.
func activeProfileFrom(c *gin.Context) *ppeelist.Profile {
	if v, ok := c.Request.Context().Value(conf.ProfileKey).(*ppeelist.Profile); ok && v != nil {
		return v
	}
	return nil
}

func activeProfileID(c *gin.Context) string {
	if p := activeProfileFrom(c); p != nil {
		return p.ID
	}
	return ""
}

func isSubProfileRequest(c *gin.Context) bool {
	return activeProfileFrom(c) != nil
}

// isSubProfileBlockedRealPath returns true if realPath belongs to private adult/shorts
// roots that sub-profiles must never see or open.
func isSubProfileBlockedRealPath(realPath string) bool {
	clean := stdpath.Clean(realPath)
	if clean == "/" || clean == "." {
		return false
	}
	return adultStore().CoversConfigured(clean) || shortsStore().Covers(clean)
}

type profileView struct {
	ScopeUnavailable bool     `json:"scope_unavailable,omitempty"`
	ID               string   `json:"id"`
	Name             string   `json:"name"`
	Color            string   `json:"color"`
	Icon             string   `json:"icon"`
	Kids             bool     `json:"kids,omitempty"`
	OnlyKidsCat      bool     `json:"only_kids_cat,omitempty"`
	CanWrite         bool     `json:"can_write,omitempty"`
	Paths            []string `json:"paths,omitempty"`
	HasPin           bool     `json:"has_pin,omitempty"`
	CreatedAt        int64    `json:"created_at"`
}

func buildProfilesPayload(c *gin.Context, realUser *model.User) gin.H {
	snap, ownerHasPin := profilesStore().Snapshot(realUser.ID)
	ownerTok := strings.TrimSpace(c.GetHeader("X-Profile-Owner-Token"))
	if ownerTok == "" && strings.TrimSpace(c.GetHeader("X-Profile-Id")) == "" {
		ownerTok = strings.TrimSpace(c.GetHeader("X-Profile-Token"))
	}
	ownerUnlocked := !ownerHasPin || profilesStore().VerifyToken(realUser.ID, "", ownerTok)

	activeID := strings.TrimSpace(c.GetHeader("X-Profile-Id"))
	activeUnlocked := ownerUnlocked
	if activeID != "" {
		p, exists := profilesStore().Get(realUser.ID, activeID)
		_, scopeErr := realUser.ProfileBasePath(p.Paths)
		activeUnlocked = exists && scopeErr == nil && (!p.HasPin() || profilesStore().VerifyToken(realUser.ID, activeID, strings.TrimSpace(c.GetHeader("X-Profile-Token"))))
	}

	views := make([]profileView, 0, len(snap.Items))
	for _, it := range snap.Items {
		shownPaths := make([]string, 0, len(it.Paths))
		if ownerUnlocked && (activeID == "" || ownerHasPin) {
			for _, rp := range it.Paths {
				if shown, ok := realUser.ShowPath(rp); ok {
					shownPaths = append(shownPaths, shown)
				}
			}
		}
		_, scopeErr := realUser.ProfileBasePath(it.Paths)
		views = append(views, profileView{
			ScopeUnavailable: scopeErr != nil,
			ID:               it.ID,
			Name:             it.Name,
			Color:            it.Color,
			Icon:             it.Icon,
			Kids:             it.Kids,
			OnlyKidsCat:      it.OnlyKidsCat,
			CanWrite:         it.CanWrite,
			Paths:            shownPaths,
			HasPin:           it.HasPin(),
			CreatedAt:        it.CreatedAt,
		})
	}
	ownerName := snap.OwnerName
	if ownerName == "" {
		ownerName = realUser.Username
	}
	ownerColor := snap.OwnerColor
	if ownerColor == "" {
		ownerColor = "lime"
	}
	return gin.H{
		"owner_name":      ownerName,
		"owner_color":     ownerColor,
		"owner_has_pin":   ownerHasPin,
		"owner_unlocked":  ownerUnlocked,
		"active_unlocked": activeUnlocked,
		"prompt_on_open":  snap.PromptOnOpen,
		"items":           views,
	}
}

func requireOwnerAccess(c *gin.Context, realUser *model.User) bool {
	if err := profilesStore().Ready(); err != nil {
		respondProfileErr(c, err)
		return false
	}
	if !profilesStore().OwnerHasPin(realUser.ID) {
		if isSubProfileRequest(c) {
			common.ErrorStrResp(c, "请先切换至主档案后管理观影档案", 403)
			return false
		}
		return true
	}
	tok := strings.TrimSpace(c.GetHeader("X-Profile-Owner-Token"))
	if tok == "" && strings.TrimSpace(c.GetHeader("X-Profile-Id")) == "" {
		tok = strings.TrimSpace(c.GetHeader("X-Profile-Token"))
	}
	if !profilesStore().VerifyToken(realUser.ID, "", tok) {
		common.ErrorStrResp(c, "需要主档案口令验证后才能修改观影档案", 423)
		return false
	}
	return true
}

func respondProfileErr(c *gin.Context, err error) {
	switch {
	case errors.Is(err, ppeelist.ErrProfileStorage):
		common.ErrorStrResp(c, "无法读取或保存观影档案设置", 503)
	case errors.Is(err, ppeelist.ErrInvalidPin):
		common.ErrorStrResp(c, "档案口令必须为 4 位数字", 400)
	case errors.Is(err, ppeelist.ErrWrongPin):
		common.ErrorStrResp(c, "档案口令不正确", 403)
	case errors.Is(err, ppeelist.ErrTooManyPinAttempts):
		common.ErrorStrResp(c, "口令错误次数过多，请 1 分钟后再试", 429)
	case errors.Is(err, ppeelist.ErrProfileLimit):
		common.ErrorStrResp(c, "最多支持创建 8 个成员档案", 400)
	case errors.Is(err, ppeelist.ErrInvalidProfileName):
		common.ErrorStrResp(c, "请输入档案名称", 400)
	case errors.Is(err, ppeelist.ErrProfileNotFound):
		common.ErrorStrResp(c, "观影档案不存在", 404)
	default:
		common.ErrorResp(c, err, 400)
	}
}

// PpeelistProfilesGet: GET /api/tgvio/profiles
func PpeelistProfilesGet(c *gin.Context) {
	realUser := realUserFrom(c)
	if realUser == nil || realUser.IsGuest() {
		common.ErrorStrResp(c, "unauthorized", 401)
		return
	}
	if err := profilesStore().Ready(); err != nil {
		respondProfileErr(c, err)
		return
	}
	common.SuccessResp(c, buildProfilesPayload(c, realUser))
}

// PpeelistProfilesUnlock: POST /api/tgvio/profiles/unlock {profile_id, pin}
func PpeelistProfilesUnlock(c *gin.Context) {
	realUser := realUserFrom(c)
	if realUser == nil || realUser.IsGuest() {
		common.ErrorStrResp(c, "unauthorized", 401)
		return
	}
	var req struct {
		ProfileID string `json:"profile_id"`
		Pin       string `json:"pin"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	tok, err := profilesStore().UnlockWithPin(realUser.ID, strings.TrimSpace(req.ProfileID), req.Pin)
	if err != nil {
		respondProfileErr(c, err)
		return
	}
	common.SuccessResp(c, gin.H{"token": tok})
}

// PpeelistProfilesOwner: POST /api/tgvio/profiles/owner
func PpeelistProfilesOwner(c *gin.Context) {
	realUser := realUserFrom(c)
	if realUser == nil || realUser.IsGuest() {
		common.ErrorStrResp(c, "unauthorized", 401)
		return
	}
	if !requireOwnerAccess(c, realUser) {
		return
	}
	var req struct {
		OwnerName    string `json:"owner_name"`
		OwnerColor   string `json:"owner_color"`
		PromptOnOpen bool   `json:"prompt_on_open"`
		NewPin       string `json:"new_pin"`
		ClearPin     bool   `json:"clear_pin"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	tok, err := profilesStore().UpdateOwner(realUser.ID, ppeelist.OwnerPatch{
		OwnerName:    req.OwnerName,
		OwnerColor:   req.OwnerColor,
		PromptOnOpen: req.PromptOnOpen,
		NewPin:       req.NewPin,
		ClearPin:     req.ClearPin,
	})
	if err != nil {
		respondProfileErr(c, err)
		return
	}
	payload := buildProfilesPayload(c, realUser)
	if tok != "" {
		payload["owner_token"] = tok
		payload["owner_unlocked"] = true
	}
	common.SuccessResp(c, payload)
}

// PpeelistProfilesSave: POST /api/tgvio/profiles/save
func PpeelistProfilesSave(c *gin.Context) {
	realUser := realUserFrom(c)
	if realUser == nil || realUser.IsGuest() {
		common.ErrorStrResp(c, "unauthorized", 401)
		return
	}
	if !requireOwnerAccess(c, realUser) {
		return
	}
	var req struct {
		ID          string   `json:"id"`
		Name        string   `json:"name"`
		Color       string   `json:"color"`
		Icon        string   `json:"icon"`
		Kids        bool     `json:"kids"`
		OnlyKidsCat bool     `json:"only_kids_cat"`
		CanWrite    bool     `json:"can_write"`
		Paths       []string `json:"paths"`
		NewPin      string   `json:"new_pin"`
		ClearPin    bool     `json:"clear_pin"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	var realPaths []string
	if req.Paths != nil {
		realPaths = make([]string, 0, len(req.Paths))
	}
	for _, p := range req.Paths {
		if strings.ContainsAny(p, "\r\n") {
			common.ErrorStrResp(c, "档案目录不能包含换行符", 400)
			return
		}
		p = strings.TrimSpace(p)
		if p == "" {
			common.ErrorStrResp(c, "所选目录不能为空", 400)
			return
		}
		rp, err := realUser.JoinPath(p)
		if err != nil {
			common.ErrorStrResp(c, "所选目录不在当前账号权限范围内", 400)
			return
		}
		if isPrivateOrLockedRealPath(rp) || isSubProfileBlockedRealPath(rp) {
			common.ErrorStrResp(c, "私密或加密保护目录不能分配给成员档案", 400)
			return
		}
		realPaths = append(realPaths, rp)
	}
	// Older clients send [] when they cannot display an obsolete assignment.
	// Require an actual replacement instead of silently converting it to inherit.
	if realPaths != nil && len(realPaths) == 0 && req.ID != "" {
		if old, ok := profilesStore().Get(realUser.ID, strings.TrimSpace(req.ID)); ok {
			for _, root := range old.Paths {
				if !realUser.Sees(root) {
					common.ErrorStrResp(c, "原目录范围已经变更，请选择新的可见目录", 400)
					return
				}
			}
		}
	}
	if len(realPaths) > 0 {
		if _, err := realUser.ProfileBasePath(realPaths); err != nil {
			common.ErrorStrResp(c, err.Error(), 400)
			return
		}
	}
	saved, err := profilesStore().Save(realUser.ID, ppeelist.ProfileInput{
		ID:          strings.TrimSpace(req.ID),
		Name:        req.Name,
		Color:       req.Color,
		Icon:        req.Icon,
		Kids:        req.Kids,
		OnlyKidsCat: req.OnlyKidsCat,
		CanWrite:    req.CanWrite,
		Paths:       realPaths,
		NewPin:      req.NewPin,
		ClearPin:    req.ClearPin,
	})
	if err != nil {
		respondProfileErr(c, err)
		return
	}
	payload := buildProfilesPayload(c, realUser)
	payload["saved_id"] = saved.ID
	common.SuccessResp(c, payload)
}

// PpeelistProfilesDelete: POST /api/tgvio/profiles/delete {id}
func PpeelistProfilesDelete(c *gin.Context) {
	realUser := realUserFrom(c)
	if realUser == nil || realUser.IsGuest() {
		common.ErrorStrResp(c, "unauthorized", 401)
		return
	}
	if !requireOwnerAccess(c, realUser) {
		return
	}
	var req struct {
		ID string `json:"id"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.ID) == "" {
		common.ErrorStrResp(c, "id is required", 400)
		return
	}
	id := strings.TrimSpace(req.ID)
	if err := profilesStore().Delete(realUser.ID, id); err != nil {
		respondProfileErr(c, err)
		return
	}
	watching().ClearProfile(realUser.ID, id)
	watchlists().clearProfile(realUser.ID, id)
	common.SuccessResp(c, buildProfilesPayload(c, realUser))
}

// PpeelistProfilesDirs: POST /api/tgvio/profiles/dirs {path}
// Lists folders visible to the real owner account (filtering out private roots)
// for assigning sub-profile folder scopes.
func PpeelistProfilesDirs(c *gin.Context) {
	realUser := realUserFrom(c)
	if realUser == nil || realUser.IsGuest() {
		common.ErrorStrResp(c, "unauthorized", 401)
		return
	}
	if !requireOwnerAccess(c, realUser) {
		return
	}
	var req DirReq
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	if virtualRoot(realUser, req.Path) {
		out := []DirResp{}
		for _, root := range rootObjs(realUser) {
			rp, err := realUser.JoinPath("/" + root.Name)
			if err == nil && !isPrivateOrLockedRealPath(rp) && !isSubProfileBlockedRealPath(rp) {
				out = append(out, DirResp{Name: root.Name, Modified: root.Modified})
			}
		}
		common.SuccessResp(c, out)
		return
	}
	reqPath, err := realUser.JoinPath(req.Path)
	if err != nil {
		common.ErrorResp(c, err, 403)
		return
	}
	if isPrivateOrLockedRealPath(reqPath) || isSubProfileBlockedRealPath(reqPath) {
		common.ErrorStrResp(c, "私密或加密保护目录不能分配给成员档案", 403)
		return
	}
	meta, err := op.GetNearestMeta(reqPath)
	if err != nil && !pkgerr.Is(pkgerr.Cause(err), errs.MetaNotFound) {
		common.ErrorResp(c, err, 500, true)
		return
	}
	if !webCanAccess(realUser, meta, reqPath, req.Password) {
		common.ErrorStrResp(c, "password is incorrect or you have no permission", 403)
		return
	}
	objs, err := fs.List(c.Request.Context(), reqPath, &fs.ListArgs{})
	if err != nil {
		common.ErrorResp(c, err, 500)
		return
	}
	var dirs []DirResp
	for _, obj := range objs {
		if !obj.IsDir() {
			continue
		}
		childReal := stdpath.Join(reqPath, obj.GetName())
		if isPrivateOrLockedRealPath(childReal) || isSubProfileBlockedRealPath(childReal) {
			continue
		}
		dirs = append(dirs, DirResp{
			Name:     obj.GetName(),
			Modified: obj.ModTime(),
		})
	}
	common.SuccessResp(c, dirs)
}
