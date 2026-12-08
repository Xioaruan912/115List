package db

import (
	"path/filepath"
	"testing"

	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func TestSelfEditsKeepConcurrentAccountGrants(t *testing.T) {
	original := db
	var err error
	db, err = gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "self.db")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db = original })
	if err := db.AutoMigrate(&model.User{}); err != nil {
		t.Fatal(err)
	}
	u := model.User{Username: "before", Role: model.GENERAL, BasePath: "/old", Permission: 8}
	if err := CreateUser(&u); err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.User{ID: u.ID}).Updates(map[string]any{"base_path": "/current", "permission": 16}).Error; err != nil {
		t.Fatal(err)
	}
	u.Username, u.SsoID = "after", "example"
	u.SetPassword("test-password")
	if err := UpdateSelfIdentity(&u, true); err != nil {
		t.Fatal(err)
	}
	u.OtpSecret = "example-otp"
	if err := UpdateSelfOTP(&u); err != nil {
		t.Fatal(err)
	}
	row, err := GetUserById(u.ID)
	if err != nil || row.BasePath != "/current" || row.Permission != 16 || row.Username != "after" || row.SsoID != "example" || row.OtpSecret != u.OtpSecret || row.ValidateRawPassword("test-password") != nil {
		t.Fatal("self update did not preserve the current account grants and save the intended fields", err)
	}
}
