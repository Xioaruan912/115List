package handles

import (
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"testing"
)

func TestManageSettingBatch(t *testing.T) {
	current := []model.SettingItem{{Key: "title", Value: "old"}, {Key: conf.StreamMaxServerUploadSpeed, Type: conf.TypeNumber, Flag: model.PRIVATE}}
	for _, value := range []string{"", "1abc", "0", "-1", "1"} {
		req := []model.SettingItem{{Key: "title", Value: "new"}, {Key: current[1].Key, Value: value}}
		err := prepareSettings(req, current)
		if (err == nil) != (value == "-1" || value == "1") || current[0].Value != "old" || err == nil && req[1].Flag != model.PRIVATE {
			t.Fatalf("value %q: %v", value, err)
		}
	}
}

func TestManageSettingMetadata(t *testing.T) {
	items := []model.SettingItem{
		{Key: conf.SSOLoginPlatform, Type: conf.TypeSelect, Options: "OIDC,Github"},
		{Key: "ldap_manager_password", Flag: model.PRIVATE, Group: model.LDAP},
		{Key: "version", Flag: model.READONLY},
	}
	for _, bad := range [][]model.SettingItem{{{Key: conf.SSOLoginPlatform, Value: "invalid"}}, {{Key: "version"}}, {{Key: "missing"}}, {{Key: items[1].Key}, {Key: items[1].Key}}} {
		if prepareSettings(bad, items) == nil {
			t.Fatal("accepted invalid change")
		}
	}
	req := []model.SettingItem{{Key: items[1].Key, Value: "synthetic", Flag: model.PUBLIC}}
	if prepareSettings(req, items) != nil || req[0].Flag != model.PRIVATE || req[0].Group != model.LDAP {
		t.Fatal("metadata overwritten")
	}
}
