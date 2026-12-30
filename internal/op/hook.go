package op

import (
	"context"
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/driver"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/pkg/utils"
)

// Obj
type ObjsUpdateHook = func(ctx context.Context, parent string, objs []model.Obj)

var (
	objsUpdateHooks = make([]ObjsUpdateHook, 0)
)

func RegisterObjsUpdateHook(hook ObjsUpdateHook) {
	objsUpdateHooks = append(objsUpdateHooks, hook)
}

func HandleObjsUpdateHook(ctx context.Context, parent string, objs []model.Obj) {
	for _, hook := range objsUpdateHooks {
		hook(ctx, parent, objs)
	}
}

// Setting
type SettingItemHook func(item *model.SettingItem) error

var settingItemHooks = map[string]SettingItemHook{}

func RegisterSettingItemHook(key string, hook SettingItemHook) {
	settingItemHooks[key] = hook
}

// Compile values into private copies. Do not publish live configuration
// until every field has validated and the database has accepted the batch.
func prepareSettingHook(item *model.SettingItem) (func(), error) {
	key := item.Key
	switch key {
	case conf.VideoTypes, conf.AudioTypes, conf.ImageTypes, conf.TextTypes, conf.ProxyTypes, conf.ProxyIgnoreHeaders, conf.IgnoreDirectLinkParams:
		values := strings.Split(item.Value, ",")
		return func() { conf.SlicesMap[key] = values }, nil
	case conf.PrivacyRegs:
		var regs []*regexp.Regexp
		for _, line := range strings.Split(item.Value, "\n") {
			re, err := regexp.Compile(line)
			if err != nil {
				return nil, err
			}
			regs = append(regs, re)
		}
		return func() { conf.PrivacyReg = regs }, nil
	case conf.FilenameCharMapping:
		var mapping map[string]string
		if err := utils.Json.UnmarshalFromString(item.Value, &mapping); err != nil {
			return nil, err
		}
		return func() { conf.FilenameCharMap = mapping }, nil
	case conf.MultipartChunkSize:
		size, err := strconv.Atoi(strings.TrimSpace(item.Value))
		if err != nil || size < 1 || size > int(^uint(0)>>1)/(1024*1024) {
			return nil, fmt.Errorf("multipart chunk size must be a positive integer (MB)")
		}
		item.Value = strconv.Itoa(size)
		return func() {}, nil
	}
	return nil, nil
}

func HandleSettingItemHook(item *model.SettingItem) (bool, error) {
	if hook, ok := settingItemHooks[item.Key]; ok {
		return true, hook(item)
	}
	apply, err := prepareSettingHook(item)
	if err != nil {
		return true, err
	}
	if apply == nil {
		return false, nil
	}
	apply()
	return true, nil
}

// Storage
type StorageHook func(typ string, storage driver.Driver)

var storageHooks = make([]StorageHook, 0)

func callStorageHooks(typ string, storage driver.Driver) {
	for _, hook := range storageHooks {
		hook(typ, storage)
	}
}

func RegisterStorageHook(hook StorageHook) {
	storageHooks = append(storageHooks, hook)
}
