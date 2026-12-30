package op

import (
	"fmt"
	"sort"
	"strconv"
	"strings"
	"sync"

	"github.com/OpenListTeam/OpenList/v4/internal/db"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/pkg/singleflight"
	"github.com/pkg/errors"
)

var settingG singleflight.Group[*model.SettingItem]
var settingCacheF = func(item *model.SettingItem) {
	Cache.SetSetting(item.Key, item)
}

var settingGroupG singleflight.Group[[]model.SettingItem]
var settingGroupCacheF = func(key string, items []model.SettingItem) {
	Cache.SetSettingGroup(key, items)
}

var settingChangingCallbacks = make([]func(), 0)

func RegisterSettingChangingCallback(f func()) {
	settingChangingCallbacks = append(settingChangingCallbacks, f)
}

func SettingCacheUpdate() {
	Cache.ClearAll()
	for _, cb := range settingChangingCallbacks {
		cb()
	}
}

func GetPublicSettingsMap() map[string]string {
	items, _ := GetPublicSettingItems()
	pSettings := make(map[string]string)
	for _, item := range items {
		pSettings[item.Key] = item.Value
	}
	return pSettings
}

func GetSettingsMap() map[string]string {
	items, _ := GetSettingItems()
	settings := make(map[string]string)
	for _, item := range items {
		settings[item.Key] = item.Value
	}
	return settings
}

func GetSettingItems() ([]model.SettingItem, error) {
	if items, exists := Cache.GetSettingGroup("ALL_SETTING_ITEMS"); exists {
		return items, nil
	}
	items, err, _ := settingGroupG.Do("ALL_SETTING_ITEMS", func() ([]model.SettingItem, error) {
		_items, err := db.GetSettingItems()
		if err != nil {
			return nil, err
		}
		settingGroupCacheF("ALL_SETTING_ITEMS", _items)
		return _items, nil
	})
	return items, err
}

func GetPublicSettingItems() ([]model.SettingItem, error) {
	if items, exists := Cache.GetSettingGroup("ALL_PUBLIC_SETTING_ITEMS"); exists {
		return items, nil
	}
	items, err, _ := settingGroupG.Do("ALL_PUBLIC_SETTING_ITEMS", func() ([]model.SettingItem, error) {
		_items, err := db.GetPublicSettingItems()
		if err != nil {
			return nil, err
		}
		settingGroupCacheF("ALL_PUBLIC_SETTING_ITEMS", _items)
		return _items, nil
	})
	return items, err
}

func GetSettingItemByKey(key string) (*model.SettingItem, error) {
	if item, exists := Cache.GetSetting(key); exists {
		return item, nil
	}

	item, err, _ := settingG.Do(key, func() (*model.SettingItem, error) {
		_item, err := db.GetSettingItemByKey(key)
		if err != nil {
			return nil, err
		}
		settingCacheF(_item)
		return _item, nil
	})
	return item, err
}

func GetSettingItemInKeys(keys []string) ([]model.SettingItem, error) {
	var items []model.SettingItem
	for _, key := range keys {
		item, err := GetSettingItemByKey(key)
		if err != nil {
			return nil, err
		}
		items = append(items, *item)
	}
	return items, nil
}

func GetSettingItemsByGroup(group int) ([]model.SettingItem, error) {
	key := fmt.Sprintf("GROUP_%d", group)
	if items, exists := Cache.GetSettingGroup(key); exists {
		return items, nil
	}
	items, err, _ := settingGroupG.Do(key, func() ([]model.SettingItem, error) {
		_items, err := db.GetSettingItemsByGroup(group)
		if err != nil {
			return nil, err
		}
		settingGroupCacheF(key, _items)
		return _items, nil
	})
	return items, err
}

func GetSettingItemsInGroups(groups []int) ([]model.SettingItem, error) {
	sort.Ints(groups)

	keyParts := make([]string, 0, len(groups))
	for _, g := range groups {
		keyParts = append(keyParts, strconv.Itoa(g))
	}
	key := "GROUPS_" + strings.Join(keyParts, "_")

	if items, exists := Cache.GetSettingGroup(key); exists {
		return items, nil
	}
	items, err, _ := settingGroupG.Do(key, func() ([]model.SettingItem, error) {
		_items, err := db.GetSettingItemsInGroups(groups)
		if err != nil {
			return nil, err
		}
		settingGroupCacheF(key, _items)
		return _items, nil
	})
	return items, err
}

var settingWriteMu sync.Mutex
var ErrSettingConflict = errors.New("设置已在其他页面修改，请放弃旧草稿后重新编辑")

func SaveSettingItems(items []model.SettingItem) error { return SaveSettingItemsChecked(items, nil) }

// Check the edited keys against persistent values under the same lock as
// the write. Older API clients may omit the per-field baseline.
func SaveSettingItemsChecked(items []model.SettingItem, expected map[string]string) error {
	settingWriteMu.Lock()
	defer settingWriteMu.Unlock()
	var publish []func()
	var external []*model.SettingItem
	for i := range items {
		item := &items[i]
		if original, ok := expected[item.Key]; ok {
			current, err := db.GetSettingItemByKey(item.Key)
			if err != nil {
				return err
			}
			if current.Value != original && current.Value != item.Value {
				return ErrSettingConflict
			}
		}
		if it, ok := MigrationSettingItems[item.Key]; ok && item.Value == it.MigrationValue {
			item.Value = it.Value
		}
		if _, ok := settingItemHooks[item.Key]; ok {
			external = append(external, item)
			continue
		}
		apply, err := prepareSettingHook(item)
		if err != nil {
			return fmt.Errorf("invalid setting %s: %w", item.Key, err)
		}
		if apply != nil {
			publish = append(publish, apply)
		}
	}
	// The search backend has to initialize successfully before saving. If
	// initialization or persistence fails, restore its previously saved mode.
	var restore []func() error
	rollback := func(err error) error {
		for i := len(restore) - 1; i >= 0; i-- {
			if e := restore[i](); e != nil {
				err = fmt.Errorf("%w (rollback: %v)", err, e)
			}
		}
		return err
	}
	for _, item := range external {
		old, err := db.GetSettingItemByKey(item.Key)
		if err != nil {
			return rollback(err)
		}
		hook := settingItemHooks[item.Key]
		restore = append(restore, func() error { return hook(old) })
		if err := hook(item); err != nil {
			return rollback(fmt.Errorf("failed to execute hook on %s: %w", item.Key, err))
		}
	}
	if err := db.SaveSettingItems(items); err != nil {
		return rollback(fmt.Errorf("failed save setting: %w", err))
	}
	for _, apply := range publish {
		apply()
	}
	SettingCacheUpdate()
	return nil
}

func SaveSettingItem(item *model.SettingItem) error {
	items := []model.SettingItem{*item}
	if err := SaveSettingItems(items); err != nil {
		return err
	}
	*item = items[0]
	return nil
}

func DeleteSettingItemByKey(key string) error {
	old, err := GetSettingItemByKey(key)
	if err != nil {
		return errors.WithMessage(err, "failed to get settingItem")
	}
	if !old.IsDeprecated() {
		return errors.Errorf("setting [%s] is not deprecated", key)
	}
	SettingCacheUpdate()
	return db.DeleteSettingItemByKey(key)
}

type MigrationValueItem struct {
	MigrationValue, Value string
}

var MigrationSettingItems map[string]MigrationValueItem
