package handles

import (
	"fmt"
	"slices"
	"sort"
	"strconv"
	"strings"

	"github.com/OpenListTeam/OpenList/v4/internal/bootstrap/data"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/sign"
	"github.com/OpenListTeam/OpenList/v4/pkg/utils/random"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/OpenListTeam/OpenList/v4/server/static"
	"github.com/gin-gonic/gin"
)

func ResetToken(c *gin.Context) {
	token := random.Token()
	item := model.SettingItem{Key: "token", Value: token, Type: conf.TypeString, Group: model.SINGLE, Flag: model.PRIVATE}
	if err := op.SaveSettingItem(&item); err != nil {
		common.ErrorResp(c, err, 500)
		return
	}
	sign.Instance()
	common.SuccessResp(c, token)
}

func GetSetting(c *gin.Context) {
	key := c.Query("key")
	keys := c.Query("keys")
	if key != "" {
		item, err := op.GetSettingItemByKey(key)
		if err != nil {
			common.ErrorResp(c, err, 400)
			return
		}
		common.SuccessResp(c, item)
	} else {
		items, err := op.GetSettingItemInKeys(strings.Split(keys, ","))
		if err != nil {
			common.ErrorResp(c, err, 400)
			return
		}
		common.SuccessResp(c, items)
	}
}

// Validate the complete batch before any setting hook can change live state.
// Only the value comes from the editor, including for private settings.
func prepareSettings(req, current []model.SettingItem) error {
	known := make(map[string]model.SettingItem, len(current))
	for _, item := range current {
		known[item.Key] = item
	}
	for i, input := range req {
		item, ok := known[input.Key]
		if !ok || item.Flag == model.READONLY || item.IsDeprecated() {
			return fmt.Errorf("unknown, duplicate or read-only setting %s", input.Key)
		}
		delete(known, input.Key)
		item.Value = input.Value
		if item.Type == conf.TypeNumber {
			n, err := strconv.Atoi(item.Value)
			if err != nil {
				return fmt.Errorf("invalid integer for %s", item.Key)
			}
			switch item.Key {
			case conf.StreamMaxClientDownloadSpeed, conf.StreamMaxClientUploadSpeed, conf.StreamMaxServerDownloadSpeed, conf.StreamMaxServerUploadSpeed:
				if n == 0 || n > int(^uint(0)>>1)/1024 {
					return fmt.Errorf("invalid speed for %s: use -1 for unlimited", item.Key)
				}
			case conf.TaskUploadThreadsNum, conf.TaskCopyThreadsNum, conf.TaskMoveThreadsNum, conf.TaskOfflineDownloadThreadsNum, conf.TaskOfflineDownloadTransferThreadsNum, conf.TaskDecompressDownloadThreadsNum, conf.TaskDecompressUploadThreadsNum:
				if n < 1 {
					return fmt.Errorf("并发数必须为正整数")
				}
			case "default_page_size":
				if n <= 0 {
					return fmt.Errorf("invalid page size")
				}
			}
		}
		if item.Type == conf.TypeSelect && item.Options != "" && !slices.Contains(strings.Split(item.Options, ","), item.Value) && !(item.Key == conf.SSOLoginPlatform && item.Value == "") {
			return fmt.Errorf("invalid selection for %s", item.Key)
		}
		if item.Type == conf.TypeBool && item.Value != "true" && item.Value != "false" {
			return fmt.Errorf("invalid boolean for %s", item.Key)
		}
		req[i] = item
	}
	return nil
}

func SaveSettings(c *gin.Context) {
	var input []struct {
		model.SettingItem
		Original *string `json:"original"`
	}
	if err := c.ShouldBind(&input); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	req := make([]model.SettingItem, len(input))
	expected := make(map[string]string)
	for i, v := range input {
		req[i] = v.SettingItem
		if v.Original != nil {
			expected[v.Key] = *v.Original
		}
	}
	current, err := op.GetSettingItems()
	if err != nil {
		common.ErrorResp(c, err, 500)
		return
	}
	if err := prepareSettings(req, current); err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	if err := op.SaveSettingItemsChecked(req, expected); err == op.ErrSettingConflict {
		common.ErrorResp(c, err, 409)
	} else if err != nil {
		common.ErrorResp(c, err, 500)
	} else {
		common.SuccessResp(c)
		static.UpdateIndex()
	}
}

func ListSettings(c *gin.Context) {
	groupStr := c.Query("group")
	groupsStr := c.Query("groups")
	var settings []model.SettingItem
	var err error
	if groupsStr == "" && groupStr == "" {
		settings, err = op.GetSettingItems()
	} else {
		var groupStrings []string
		if groupsStr != "" {
			groupStrings = strings.Split(groupsStr, ",")
		} else {
			groupStrings = append(groupStrings, groupStr)
		}
		var groups []int
		for _, str := range groupStrings {
			group, err := strconv.Atoi(str)
			if err != nil {
				common.ErrorResp(c, err, 400)
				return
			}
			groups = append(groups, group)
		}
		settings, err = op.GetSettingItemsInGroups(groups)
	}
	if err != nil {
		common.ErrorResp(c, err, 400)
		return
	}
	common.SuccessResp(c, settings)
}

func DefaultSettings(c *gin.Context) {
	groupStr := c.Query("group")
	groupsStr := c.Query("groups")
	settings := data.InitialSettings()
	if groupsStr == "" && groupStr == "" {
		for i := range settings {
			(&settings[i]).Index = uint(i)
		}
		common.SuccessResp(c, settings)
	} else {
		var groupStrings []string
		if groupsStr != "" {
			groupStrings = strings.Split(groupsStr, ",")
		} else {
			groupStrings = append(groupStrings, groupStr)
		}
		var groups []int
		for _, str := range groupStrings {
			group, err := strconv.Atoi(str)
			if err != nil {
				common.ErrorResp(c, err, 400)
				return
			}
			groups = append(groups, group)
		}
		sort.Ints(groups)
		var resultItems []model.SettingItem
		for _, group := range groups {
			for i := range settings {
				item := settings[i]
				if group == item.Group {
					item.Index = uint(i)
					resultItems = append(resultItems, item)
				}
			}
		}
		common.SuccessResp(c, resultItems)
	}
}

func DeleteSetting(c *gin.Context) {
	key := c.Query("key")
	if err := op.DeleteSettingItemByKey(key); err != nil {
		common.ErrorResp(c, err, 500)
		return
	}
	common.SuccessResp(c)
}

func PublicSettings(c *gin.Context) {
	common.SuccessResp(c, op.GetPublicSettingsMap())
}
