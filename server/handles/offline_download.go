package handles

import (
	"strings"

	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/offline_download/tool"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/task"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	"github.com/pkg/errors"
)

func saveAndInitOfflineDownloadTool(c *gin.Context, name string, items []model.SettingItem) (string, bool) {
	if err := op.SaveSettingItems(items); err != nil {
		common.ErrorResp(c, err, 500)
		return "", false
	}
	downloadTool, err := tool.Tools.Get(name)
	if err != nil {
		common.ErrorResp(c, err, 500)
		return "", false
	}
	version, err := downloadTool.Init()
	if err != nil {
		common.ErrorResp(c, err, 500)
		return "", false
	}
	return version, true
}

func validateOfflineDownloadStorage(c *gin.Context, tempDir, nativeTool string) bool {
	if tempDir == "" {
		return true
	}
	storage, _, err := op.GetStorageAndActualPath(tempDir)
	if err != nil {
		common.ErrorStrResp(c, "storage does not exists", 400)
		return false
	}
	if storage.Config().CheckStatus && storage.GetStorage().Status != op.WORK {
		common.ErrorStrResp(c, "storage not init: "+storage.GetStorage().Status, 400)
		return false
	}
	if tool.NativeToolName(storage) != nativeTool {
		common.ErrorStrResp(c, "unsupported storage driver for offline download, only "+nativeTool+" is supported", 400)
		return false
	}
	return true
}

type SetAria2Req struct {
	Uri    string `json:"uri" form:"uri"`
	Secret string `json:"secret" form:"secret"`
}

func SetAria2(c *gin.Context) {
	var req SetAria2Req
	if err := c.ShouldBind(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	items := []model.SettingItem{
		{Key: conf.Aria2Uri, Value: req.Uri, Type: conf.TypeString, Group: model.OFFLINE_DOWNLOAD, Flag: model.PRIVATE},
		{Key: conf.Aria2Secret, Value: req.Secret, Type: conf.TypeString, Group: model.OFFLINE_DOWNLOAD, Flag: model.PRIVATE},
	}
	version, ok := saveAndInitOfflineDownloadTool(c, "aria2", items)
	if !ok {
		return
	}
	common.SuccessResp(c, version)
}

type SetQbittorrentReq struct {
	Url      string `json:"url" form:"url"`
	Seedtime string `json:"seedtime" form:"seedtime"`
}

func SetQbittorrent(c *gin.Context) {
	var req SetQbittorrentReq
	if err := c.ShouldBind(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	items := []model.SettingItem{
		{Key: conf.QbittorrentUrl, Value: req.Url, Type: conf.TypeString, Group: model.OFFLINE_DOWNLOAD, Flag: model.PRIVATE},
		{Key: conf.QbittorrentSeedtime, Value: req.Seedtime, Type: conf.TypeNumber, Group: model.OFFLINE_DOWNLOAD, Flag: model.PRIVATE},
	}
	if _, ok := saveAndInitOfflineDownloadTool(c, "qBittorrent", items); !ok {
		return
	}
	common.SuccessResp(c, "ok")
}

type SetTransmissionReq struct {
	Uri      string `json:"uri" form:"uri"`
	Seedtime string `json:"seedtime" form:"seedtime"`
}

func SetTransmission(c *gin.Context) {
	var req SetTransmissionReq
	if err := c.ShouldBind(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	items := []model.SettingItem{
		{Key: conf.TransmissionUri, Value: req.Uri, Type: conf.TypeString, Group: model.OFFLINE_DOWNLOAD, Flag: model.PRIVATE},
		{Key: conf.TransmissionSeedtime, Value: req.Seedtime, Type: conf.TypeNumber, Group: model.OFFLINE_DOWNLOAD, Flag: model.PRIVATE},
	}
	if _, ok := saveAndInitOfflineDownloadTool(c, "Transmission", items); !ok {
		return
	}
	common.SuccessResp(c, "ok")
}

type Set115Req struct {
	TempDir string `json:"temp_dir" form:"temp_dir"`
}

func Set115(c *gin.Context) {
	var req Set115Req
	if err := c.ShouldBind(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	if !validateOfflineDownloadStorage(c, req.TempDir, "115 Cloud") {
		return
	}
	items := []model.SettingItem{
		{Key: conf.Pan115TempDir, Value: req.TempDir, Type: conf.TypeString, Group: model.OFFLINE_DOWNLOAD, Flag: model.PRIVATE},
	}
	if _, ok := saveAndInitOfflineDownloadTool(c, "115 Cloud", items); !ok {
		return
	}
	common.SuccessResp(c, "ok")
}

type Set115OpenReq struct {
	TempDir string `json:"temp_dir" form:"temp_dir"`
}

func Set115Open(c *gin.Context) {
	var req Set115OpenReq
	if err := c.ShouldBind(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	if !validateOfflineDownloadStorage(c, req.TempDir, "115 Open") {
		return
	}
	items := []model.SettingItem{
		{Key: conf.Pan115OpenTempDir, Value: req.TempDir, Type: conf.TypeString, Group: model.OFFLINE_DOWNLOAD, Flag: model.PRIVATE},
	}
	if _, ok := saveAndInitOfflineDownloadTool(c, "115 Open", items); !ok {
		return
	}
	common.SuccessResp(c, "ok")
}

type Set123PanReq struct {
	TempDir string `json:"temp_dir" form:"temp_dir"`
}

func Set123Pan(c *gin.Context) {
	var req Set123PanReq
	if err := c.ShouldBind(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	if !validateOfflineDownloadStorage(c, req.TempDir, "123Pan") {
		return
	}
	items := []model.SettingItem{
		{Key: conf.Pan123TempDir, Value: req.TempDir, Type: conf.TypeString, Group: model.OFFLINE_DOWNLOAD, Flag: model.PRIVATE},
	}
	if _, ok := saveAndInitOfflineDownloadTool(c, "123Pan", items); !ok {
		return
	}
	common.SuccessResp(c, "ok")
}

type Set123OpenReq struct {
	TempDir     string `json:"temp_dir" form:"temp_dir"`
	CallbackUrl string `json:"callback_url" form:"callback_url"`
}

func Set123Open(c *gin.Context) {
	var req Set123OpenReq
	if err := c.ShouldBind(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	if !validateOfflineDownloadStorage(c, req.TempDir, "123 Open") {
		return
	}
	items := []model.SettingItem{
		{Key: conf.Pan123OpenTempDir, Value: req.TempDir, Type: conf.TypeString, Group: model.OFFLINE_DOWNLOAD, Flag: model.PRIVATE},
		{Key: conf.Pan123OpenOfflineDownloadCallbackUrl, Value: req.CallbackUrl, Type: conf.TypeString, Group: model.OFFLINE_DOWNLOAD, Flag: model.PRIVATE},
	}
	if _, ok := saveAndInitOfflineDownloadTool(c, "123 Open", items); !ok {
		return
	}
	common.SuccessResp(c, "ok")
}

type SetPikPakReq struct {
	TempDir string `json:"temp_dir" form:"temp_dir"`
}

func SetPikPak(c *gin.Context) {
	var req SetPikPakReq
	if err := c.ShouldBind(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	if !validateOfflineDownloadStorage(c, req.TempDir, "PikPak") {
		return
	}
	items := []model.SettingItem{
		{Key: conf.PikPakTempDir, Value: req.TempDir, Type: conf.TypeString, Group: model.OFFLINE_DOWNLOAD, Flag: model.PRIVATE},
	}
	if _, ok := saveAndInitOfflineDownloadTool(c, "PikPak", items); !ok {
		return
	}
	common.SuccessResp(c, "ok")
}

type SetThunderReq struct {
	TempDir string `json:"temp_dir" form:"temp_dir"`
}

func SetThunder(c *gin.Context) {
	var req SetThunderReq
	if err := c.ShouldBind(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	if !validateOfflineDownloadStorage(c, req.TempDir, "Thunder") {
		return
	}
	items := []model.SettingItem{
		{Key: conf.ThunderTempDir, Value: req.TempDir, Type: conf.TypeString, Group: model.OFFLINE_DOWNLOAD, Flag: model.PRIVATE},
	}
	if _, ok := saveAndInitOfflineDownloadTool(c, "Thunder", items); !ok {
		return
	}
	common.SuccessResp(c, "ok")
}

type SetThunderXReq struct {
	TempDir string `json:"temp_dir" form:"temp_dir"`
}

func SetThunderX(c *gin.Context) {
	var req SetThunderXReq
	if err := c.ShouldBind(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	if !validateOfflineDownloadStorage(c, req.TempDir, "ThunderX") {
		return
	}
	items := []model.SettingItem{
		{Key: conf.ThunderXTempDir, Value: req.TempDir, Type: conf.TypeString, Group: model.OFFLINE_DOWNLOAD, Flag: model.PRIVATE},
	}
	if _, ok := saveAndInitOfflineDownloadTool(c, "ThunderX", items); !ok {
		return
	}
	common.SuccessResp(c, "ok")
}

type SetThunderBrowserReq struct {
	TempDir string `json:"temp_dir" form:"temp_dir"`
}

func SetThunderBrowser(c *gin.Context) {
	var req SetThunderBrowserReq
	if err := c.ShouldBind(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	if !validateOfflineDownloadStorage(c, req.TempDir, "ThunderBrowser") {
		return
	}
	items := []model.SettingItem{
		{Key: conf.ThunderBrowserTempDir, Value: req.TempDir, Type: conf.TypeString, Group: model.OFFLINE_DOWNLOAD, Flag: model.PRIVATE},
	}
	if _, ok := saveAndInitOfflineDownloadTool(c, "ThunderBrowser", items); !ok {
		return
	}
	common.SuccessResp(c, "ok")
}

type SetGuangYaPanReq struct {
	TempDir string `json:"temp_dir" form:"temp_dir"`
}

func SetGuangYaPan(c *gin.Context) {
	var req SetGuangYaPanReq
	if err := c.ShouldBind(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	if !validateOfflineDownloadStorage(c, req.TempDir, "GuangYaPan") {
		return
	}
	items := []model.SettingItem{
		{Key: conf.GuangYaPanTempDir, Value: req.TempDir, Type: conf.TypeString, Group: model.OFFLINE_DOWNLOAD, Flag: model.PRIVATE},
	}
	if _, ok := saveAndInitOfflineDownloadTool(c, "GuangYaPan", items); !ok {
		return
	}
	common.SuccessResp(c, "ok")
}

func OfflineDownloadTools(c *gin.Context) {
	tools := tool.Tools.NamesForPath(c.Query("path"))
	common.SuccessResp(c, tools)
}

type AddOfflineDownloadReq struct {
	Urls         []string `json:"urls"`
	Path         string   `json:"path"`
	Tool         string   `json:"tool"`
	DeletePolicy string   `json:"delete_policy"`
	Receipt      bool     `json:"receipt"`
}

// A count of acknowledged submissions, not proof that bytes are visible at the destination.
type offlineBatchReceipt struct {
	Requested    int `json:"requested"`
	Accepted     int `json:"accepted"`
	ShareLinks   int `json:"share_links"`
	ShareItems   int `json:"share_items"`
	Tasks        int `json:"tasks"`
	Unconfirmed  int `json:"unconfirmed"`
	NotAttempted int `json:"not_attempted"`
}

// Keep the historical behavior of stopping after the first error. A driver error
// may happen after a submission takes effect; never claim it was rolled back.
func submitOfflineBatch(urls []string, receive func(string) (int, bool, error), enqueue func(string) (task.TaskExtensionInfo, error)) (offlineBatchReceipt, []task.TaskExtensionInfo, int, error) {
	links := make([]string, 0, len(urls))
	for _, url := range urls {
		if link := strings.TrimSpace(url); link != "" {
			links = append(links, link)
		}
	}
	receipt := offlineBatchReceipt{Requested: len(links)}
	var tasks []task.TaskExtensionInfo
	stopped := func(i, code int, err error) (offlineBatchReceipt, []task.TaskExtensionInfo, int, error) {
		receipt.Unconfirmed = 1
		receipt.NotAttempted = len(links) - i - 1
		return receipt, tasks, code, err
	}
	for i, link := range links {
		if n, handled, err := receive(link); handled {
			if err != nil {
				return stopped(i, 502, err)
			}
			receipt.ShareLinks++
			receipt.ShareItems += n
		} else {
			t, err := enqueue(link)
			if err != nil {
				return stopped(i, 500, err)
			}
			if t != nil {
				tasks = append(tasks, t)
				receipt.Tasks++
			}
		}
		receipt.Accepted++
	}
	return receipt, tasks, 200, nil
}

func AddOfflineDownload(c *gin.Context) {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	if !user.CanAddOfflineDownloadTasks() {
		common.ErrorStrResp(c, "permission denied", 403)
		return
	}

	var req AddOfflineDownloadReq
	if err := c.ShouldBind(&req); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	reqPath, err := user.JoinPath(req.Path)
	if err != nil {
		common.ErrorResp(c, err, 403)
		return
	}
	meta, err := op.GetNearestMeta(reqPath)
	if err != nil && !errors.Is(errors.Cause(err), errs.MetaNotFound) {
		common.ErrorResp(c, err, 500, true)
		return
	}
	if !common.CanWrite(user, meta, reqPath) {
		common.ErrorResp(c, errs.PermissionDenied, 403)
		return
	}
	receipt, tasks, code, err := submitOfflineBatch(req.Urls,
		func(link string) (int, bool, error) {
			// A 115 share is a drive transfer, not a URL to fetch.
			return receiveShareLink(c.Request.Context(), reqPath, link)
		},
		func(link string) (task.TaskExtensionInfo, error) {
			return tool.AddURL(c, &tool.AddURLArgs{
				URL:          link,
				DstDirPath:   reqPath,
				Tool:         req.Tool,
				DeletePolicy: tool.DeletePolicy(req.DeletePolicy),
			})
		},
	)
	if err != nil && !req.Receipt {
		common.ErrorResp(c, err, code)
		return
	}
	resp := gin.H{"tasks": getTaskInfos(tasks)}
	if receipt.ShareItems > 0 {
		resp["shares"] = receipt.ShareItems
	}
	// Opt-in clients know that a successful envelope delivers a receipt, not a
	// declaration that every link succeeded. The receipt never includes URLs.
	if req.Receipt {
		resp["receipt"] = receipt
	}
	common.SuccessResp(c, resp)
}
