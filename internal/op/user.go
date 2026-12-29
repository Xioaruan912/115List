package op

import (
	"github.com/OpenListTeam/OpenList/v4/internal/db"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/pkg/singleflight"
	"github.com/pkg/errors"
)

var userG singleflight.Group[*model.User]
var guestUser *model.User
var adminUser *model.User

func GetAdmin() (*model.User, error) {
	if adminUser == nil {
		user, err := db.GetUserByRole(model.ADMIN)
		if err != nil {
			return nil, err
		}
		adminUser = user
	}
	return adminUser, nil
}

func GetGuest() (*model.User, error) {
	if guestUser == nil {
		user, err := db.GetUserByRole(model.GUEST)
		if err != nil {
			return nil, err
		}
		guestUser = user
	}
	return guestUser, nil
}

func GetUserByRole(role int) (*model.User, error) {
	return db.GetUserByRole(role)
}

func GetUserByName(username string) (*model.User, error) {
	if username == "" {
		return nil, errs.EmptyUsername
	}
	if user, exists := Cache.GetUser(username); exists {
		return user, nil
	}
	user, err, _ := userG.Do(username, func() (*model.User, error) {
		_user, err := db.GetUserByName(username)
		if err != nil {
			return nil, err
		}
		Cache.SetUser(username, _user)
		return _user, nil
	})
	return user, err
}

func GetUserById(id uint) (*model.User, error) {
	return db.GetUserById(id)
}

func GetUsers(pageIndex, pageSize int) (users []model.User, count int64, err error) {
	return db.GetUsers(pageIndex, pageSize)
}

func CreateUser(u *model.User) error {
	if err := model.ValidateBasePath(u.BasePath); err != nil {
		return err
	}
	u.BasePath = model.CleanBasePath(u.BasePath)
	return db.CreateUser(u)
}

func DeleteUserById(id uint) error {
	old, err := db.GetUserById(id)
	if err != nil {
		return err
	}
	if old.IsAdmin() || old.IsGuest() {
		return errs.DeleteAdminOrGuest
	}
	Cache.DeleteUser(old.Username)
	if err := DeleteSharingsByCreatorId(id); err != nil {
		return errors.WithMessage(err, "failed to delete user's sharings")
	}
	return db.DeleteUserById(id)
}

func UpdateUser(u *model.User) error {
	if err := model.ValidateBasePath(u.BasePath); err != nil {
		return err
	}
	old, err := db.GetUserById(u.ID)
	if err != nil {
		return err
	}
	if u.IsAdmin() {
		adminUser = nil
	}
	if u.IsGuest() {
		guestUser = nil
	}
	Cache.DeleteUser(old.Username)
	u.BasePath = model.CleanBasePath(u.BasePath)
	return db.UpdateUser(u)
}

func UpdateManagedUser(u *model.User, previousName string, passwordChanged bool) error {
	if err := model.ValidateBasePath(u.BasePath); err != nil {
		return err
	}
	u.BasePath = model.CleanBasePath(u.BasePath)
	if err := db.UpdateManagedUser(u, passwordChanged); err != nil {
		return err
	}
	if u.IsGuest() {
		guestUser = nil
	}
	clearSelfAccountCache(u, previousName)
	return nil
}

func Cancel2FAByUser(u *model.User) error {
	u.OtpSecret = ""
	return UpdateSelfOTP(u)
}

func Cancel2FAById(id uint) error {
	user, err := db.GetUserById(id)
	if err != nil {
		return err
	}
	return Cancel2FAByUser(user)
}

func DelUserCache(username string) error {
	user, err := GetUserByName(username)
	if err != nil {
		return err
	}
	if user.IsAdmin() {
		adminUser = nil
	}
	if user.IsGuest() {
		guestUser = nil
	}
	Cache.DeleteUser(username)
	return nil
}

func clearSelfAccountCache(u *model.User, previousName string) {
	if u.IsAdmin() {
		adminUser = nil
	}
	Cache.DeleteUser(previousName)
	if u.Username != previousName {
		Cache.DeleteUser(u.Username)
	}
}

func UpdateSelfIdentity(u *model.User, previousName string, passwordChanged bool) error {
	if err := db.UpdateSelfIdentity(u, passwordChanged); err != nil {
		return err
	}
	clearSelfAccountCache(u, previousName)
	return nil
}

func UpdateSelfOTP(u *model.User) error {
	if err := db.UpdateSelfOTP(u); err != nil {
		return err
	}
	clearSelfAccountCache(u, u.Username)
	return nil
}
