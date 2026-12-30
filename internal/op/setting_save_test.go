package op_test

import (
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/db"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"regexp"
	"testing"
)

func TestRejectedSettingsKeepLiveRules(t *testing.T) {
	prev := conf.PrivacyReg
	defer func() { conf.PrivacyReg = prev }()
	conf.PrivacyReg = []*regexp.Regexp{regexp.MustCompile("old")}
	req := []model.SettingItem{{Key: conf.PrivacyRegs, Type: conf.TypeText, Value: "new"}, {Key: conf.FilenameCharMapping, Type: conf.TypeText, Value: "{"}}
	if err := op.SaveSettingItems(req); err == nil {
		t.Fatal("invalid JSON accepted")
	}
	if conf.PrivacyReg[0].String() != "old" {
		t.Error("rejected change is live")
	}
}
func TestSettingsConflictRejectsWholeBatch(t *testing.T) {
	keys := []model.SettingItem{{Key: "manage_test_title", Value: "old"}, {Key: "manage_test_logo", Value: "old"}}
	if err := db.SaveSettingItems(keys); err != nil {
		t.Fatal(err)
	}
	for _, item := range keys {
		defer db.DeleteSettingItemByKey(item.Key)
	}
	keys[0].Value = "first"
	if err := op.SaveSettingItems(keys[:1]); err != nil {
		t.Fatal(err)
	}
	keys[0].Value = "late"
	keys[1].Value = "other"
	if err := op.SaveSettingItemsChecked(keys, map[string]string{keys[0].Key: "old", keys[1].Key: "old"}); err != op.ErrSettingConflict {
		t.Fatalf("stale write: %v", err)
	}
	for i, want := range []string{"first", "old"} {
		item, err := db.GetSettingItemByKey(keys[i].Key)
		if err != nil || item.Value != want {
			t.Errorf("item %d changed", i)
		}
	}
	if err := op.SaveSettingItemsChecked(keys[1:], map[string]string{keys[1].Key: "old"}); err != nil {
		t.Fatal(err)
	}
}

func TestDatabaseFailureKeepsLiveRules(t *testing.T) {
	prev := conf.PrivacyReg
	defer func() { conf.PrivacyReg = prev }()
	conf.PrivacyReg = []*regexp.Regexp{regexp.MustCompile("old")}
	conn := db.GetDb()
	if err := conn.Exec("CREATE TEMP TRIGGER refuse_manage_change BEFORE INSERT ON setting_items BEGIN SELECT RAISE(ABORT, 'fixture'); END").Error; err != nil {
		t.Fatal(err)
	}
	defer conn.Exec("DROP TRIGGER refuse_manage_change")
	if err := op.SaveSettingItems([]model.SettingItem{{Key: conf.PrivacyRegs, Value: "new"}}); err == nil {
		t.Fatal("write succeeded")
	}
	if conf.PrivacyReg[0].String() != "old" {
		t.Error("database failure changed active rules")
	}
}
