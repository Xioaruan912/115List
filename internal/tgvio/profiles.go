package tgvio

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Family Profiles (观影档案): each account has a primary owner profile (ID "")
// plus up to 8 member profiles (partner, parents, kids). Sub-profiles can
// restrict visible folders, enforce read-only / kids mode, and carry an
// optional 4-digit PIN lock.

const (
	MaxProfilesPerAccount = 8
	profileTokenTTL       = 12 * time.Hour
	pinFailWindow         = 60 * time.Second
	pinMaxAttempts        = 5
)

var (
	ErrProfileLimit       = errors.New("profile limit reached")
	ErrProfileNotFound    = errors.New("profile not found")
	ErrInvalidProfileName = errors.New("profile name is required")
	ErrInvalidPin         = errors.New("pin must be 4 digits")
	ErrWrongPin           = errors.New("wrong profile pin")
	ErrTooManyPinAttempts = errors.New("too many pin attempts")
)

var fourDigitPinRe = regexp.MustCompile(`^\d{4}$`)

type Profile struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Color       string   `json:"color"`
	Icon        string   `json:"icon"`
	Kids        bool     `json:"kids,omitempty"`
	OnlyKidsCat bool     `json:"only_kids_cat,omitempty"`
	CanWrite    bool     `json:"can_write,omitempty"`
	Paths       []string `json:"paths,omitempty"` // real paths
	PinSalt     string   `json:"pin_salt,omitempty"`
	PinHash     string   `json:"pin_hash,omitempty"`
	CreatedAt   int64    `json:"created_at"`
}

func (p Profile) HasPin() bool {
	return p.PinSalt != "" && p.PinHash != ""
}

type AccountProfiles struct {
	OwnerName    string    `json:"owner_name,omitempty"`
	OwnerColor   string    `json:"owner_color,omitempty"`
	OwnerPinSalt string    `json:"owner_pin_salt,omitempty"`
	OwnerPinHash string    `json:"owner_pin_hash,omitempty"`
	PromptOnOpen bool      `json:"prompt_on_open,omitempty"`
	Items        []Profile `json:"items,omitempty"`
}

func (a AccountProfiles) OwnerHasPin() bool {
	return a.OwnerPinSalt != "" && a.OwnerPinHash != ""
}

type profileSession struct {
	userID    uint
	profileID string
	expires   time.Time
}

type pinThrottle struct {
	fails     int
	windowEnd time.Time
}

type ProfileStore struct {
	path     string
	mu       sync.Mutex
	accounts map[uint]*AccountProfiles
	tokens   map[string]*profileSession
	attempts map[string]*pinThrottle // key: fmt userID:profileID
}

var (
	profilesOnce sync.Once
	profilesInst *ProfileStore
)

// Profiles returns the process-wide family profile store.
func Profiles(dataDir string) *ProfileStore {
	profilesOnce.Do(func() {
		profilesInst = NewProfileStore(filepath.Join(dataDir, "tgvio", "profiles.json"))
	})
	return profilesInst
}

// NewProfileStore loads or creates a profile store at path (exposed for tests).
func NewProfileStore(path string) *ProfileStore {
	s := &ProfileStore{
		path:     path,
		accounts: map[uint]*AccountProfiles{},
		tokens:   map[string]*profileSession{},
		attempts: map[string]*pinThrottle{},
	}
	if raw, err := os.ReadFile(path); err == nil {
		var parsed map[uint]*AccountProfiles
		if json.Unmarshal(raw, &parsed) == nil && parsed != nil {
			s.accounts = parsed
		}
	}
	return s
}

func (s *ProfileStore) saveLocked() {
	_ = os.MkdirAll(filepath.Dir(s.path), 0o700)
	raw, err := json.Marshal(s.accounts)
	if err != nil {
		return
	}
	tmp := s.path + ".tmp"
	if os.WriteFile(tmp, raw, 0o600) == nil {
		_ = os.Rename(tmp, s.path)
	}
}

func sanitizeColor(c string) string {
	switch strings.TrimSpace(c) {
	case "lime", "sky", "amber", "rose", "teal", "slate":
		return strings.TrimSpace(c)
	default:
		return "lime"
	}
}

func sanitizeIcon(ic string) string {
	switch strings.TrimSpace(ic) {
	case "user", "smile", "star", "heart", "film", "sparkle":
		return strings.TrimSpace(ic)
	default:
		return "user"
	}
}

func hashPin(pin, salt string) string {
	sum := sha256.Sum256([]byte(salt + ":" + pin))
	return hex.EncodeToString(sum[:])
}

func setPinPair(pin string) (salt, hash string, err error) {
	if !fourDigitPinRe.MatchString(pin) {
		return "", "", ErrInvalidPin
	}
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	salt = hex.EncodeToString(b)
	return salt, hashPin(pin, salt), nil
}

func verifyPinPair(pin, salt, hash string) bool {
	if salt == "" || hash == "" || !fourDigitPinRe.MatchString(pin) {
		return false
	}
	got := hashPin(pin, salt)
	return subtle.ConstantTimeCompare([]byte(got), []byte(hash)) == 1
}

func randomID(bytesLen int) string {
	b := make([]byte, bytesLen)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func (s *ProfileStore) accountLocked(userID uint) *AccountProfiles {
	acc := s.accounts[userID]
	if acc == nil {
		acc = &AccountProfiles{OwnerColor: "lime"}
		s.accounts[userID] = acc
	}
	return acc
}

func cloneAccount(acc *AccountProfiles) AccountProfiles {
	out := *acc
	out.OwnerPinHash = ""
	out.OwnerPinSalt = ""
	items := make([]Profile, len(acc.Items))
	for i, it := range acc.Items {
		c := it
		if len(it.Paths) > 0 {
			c.Paths = append([]string(nil), it.Paths...)
		}
		items[i] = c
	}
	out.Items = items
	return out
}

// Snapshot returns the account's profiles (including pin hashes on items for HasPin checks;
// callers must project via ProfileView before sending JSON).
func (s *ProfileStore) Snapshot(userID uint) (AccountProfiles, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	acc := s.accounts[userID]
	if acc == nil {
		return AccountProfiles{OwnerColor: "lime"}, false
	}
	return cloneAccount(acc), acc.OwnerHasPin()
}

// OwnerHasPin reports whether the primary profile requires a 4-digit PIN.
func (s *ProfileStore) OwnerHasPin(userID uint) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	acc := s.accounts[userID]
	return acc != nil && acc.OwnerHasPin()
}

// Get returns a copy of a sub-profile by ID for userID.
func (s *ProfileStore) Get(userID uint, profileID string) (Profile, bool) {
	if profileID == "" {
		return Profile{}, false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	acc := s.accounts[userID]
	if acc == nil {
		return Profile{}, false
	}
	for _, it := range acc.Items {
		if it.ID == profileID {
			c := it
			if len(it.Paths) > 0 {
				c.Paths = append([]string(nil), it.Paths...)
			}
			return c, true
		}
	}
	return Profile{}, false
}

// IssueToken issues a 12-hour sliding token for (userID, profileID).
func (s *ProfileStore) IssueToken(userID uint, profileID string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.issueTokenLocked(userID, profileID)
}

func (s *ProfileStore) issueTokenLocked(userID uint, profileID string) string {
	now := time.Now()
	if len(s.tokens) > 512 {
		for k, sess := range s.tokens {
			if now.After(sess.expires) {
				delete(s.tokens, k)
			}
		}
	}
	tok := randomID(24)
	s.tokens[tok] = &profileSession{
		userID:    userID,
		profileID: profileID,
		expires:   now.Add(profileTokenTTL),
	}
	return tok
}

// VerifyToken validates and extends a profile unlock token.
func (s *ProfileStore) VerifyToken(userID uint, profileID, token string) bool {
	if token == "" {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	sess, ok := s.tokens[token]
	if !ok {
		return false
	}
	now := time.Now()
	if now.After(sess.expires) {
		delete(s.tokens, token)
		return false
	}
	if sess.userID != userID || sess.profileID != profileID {
		return false
	}
	sess.expires = now.Add(profileTokenTTL)
	return true
}

func (s *ProfileStore) revokeProfileTokensLocked(userID uint, profileID string) {
	for k, sess := range s.tokens {
		if sess.userID == userID && sess.profileID == profileID {
			delete(s.tokens, k)
		}
	}
}

func throttleKey(userID uint, profileID string) string {
	return strconv.FormatUint(uint64(userID), 10) + ":" + profileID
}

// UnlockWithPin verifies a 4-digit PIN for owner (profileID == "") or sub-profile,
// enforcing per-target rate limiting, and returns a fresh session token.
func (s *ProfileStore) UnlockWithPin(userID uint, profileID, pin string) (string, error) {
	pin = strings.TrimSpace(pin)
	s.mu.Lock()
	defer s.mu.Unlock()
	acc := s.accounts[userID]
	var salt, hash string
	if profileID == "" {
		if acc == nil || !acc.OwnerHasPin() {
			return s.issueTokenLocked(userID, ""), nil
		}
		salt, hash = acc.OwnerPinSalt, acc.OwnerPinHash
	} else {
		if acc == nil {
			return "", ErrProfileNotFound
		}
		var found *Profile
		for i := range acc.Items {
			if acc.Items[i].ID == profileID {
				found = &acc.Items[i]
				break
			}
		}
		if found == nil {
			return "", ErrProfileNotFound
		}
		if !found.HasPin() {
			return s.issueTokenLocked(userID, profileID), nil
		}
		salt, hash = found.PinSalt, found.PinHash
	}

	now := time.Now()
	tk := throttleKey(userID, profileID)
	th := s.attempts[tk]
	if th != nil && now.Before(th.windowEnd) && th.fails >= pinMaxAttempts {
		return "", ErrTooManyPinAttempts
	}

	if !verifyPinPair(pin, salt, hash) {
		if th == nil || now.After(th.windowEnd) {
			th = &pinThrottle{fails: 1, windowEnd: now.Add(pinFailWindow)}
			s.attempts[tk] = th
		} else {
			th.fails++
		}
		return "", ErrWrongPin
	}
	delete(s.attempts, tk)
	return s.issueTokenLocked(userID, profileID), nil
}

type OwnerPatch struct {
	OwnerName    string
	OwnerColor   string
	PromptOnOpen bool
	NewPin       string
	ClearPin     bool
}

// UpdateOwner updates primary profile display settings and optional 4-digit PIN.
// If a new PIN is set, it issues and returns a fresh owner unlock token so the
// active session stays unlocked.
func (s *ProfileStore) UpdateOwner(userID uint, patch OwnerPatch) (ownerToken string, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	acc := s.accountLocked(userID)
	name := strings.TrimSpace(patch.OwnerName)
	if len([]rune(name)) > 24 {
		name = string([]rune(name)[:24])
	}
	acc.OwnerName = name
	acc.OwnerColor = sanitizeColor(patch.OwnerColor)
	acc.PromptOnOpen = patch.PromptOnOpen

	if patch.ClearPin {
		acc.OwnerPinSalt = ""
		acc.OwnerPinHash = ""
		s.revokeProfileTokensLocked(userID, "")
	} else if pin := strings.TrimSpace(patch.NewPin); pin != "" {
		salt, hash, perr := setPinPair(pin)
		if perr != nil {
			return "", perr
		}
		acc.OwnerPinSalt = salt
		acc.OwnerPinHash = hash
		s.revokeProfileTokensLocked(userID, "")
		ownerToken = s.issueTokenLocked(userID, "")
	}
	s.saveLocked()
	return ownerToken, nil
}

type ProfileInput struct {
	ID          string
	Name        string
	Color       string
	Icon        string
	Kids        bool
	OnlyKidsCat bool
	CanWrite    bool
	Paths       []string // already resolved to real paths
	NewPin      string
	ClearPin    bool
}

// Save creates or updates a member sub-profile.
func (s *ProfileStore) Save(userID uint, in ProfileInput) (Profile, error) {
	name := strings.TrimSpace(in.Name)
	if name == "" {
		return Profile{}, ErrInvalidProfileName
	}
	if len([]rune(name)) > 24 {
		name = string([]rune(name)[:24])
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	acc := s.accountLocked(userID)

	var target *Profile
	if in.ID != "" {
		for i := range acc.Items {
			if acc.Items[i].ID == in.ID {
				target = &acc.Items[i]
				break
			}
		}
		if target == nil {
			return Profile{}, ErrProfileNotFound
		}
	} else {
		if len(acc.Items) >= MaxProfilesPerAccount {
			return Profile{}, ErrProfileLimit
		}
	}

	var salt, hash string
	if target != nil {
		salt, hash = target.PinSalt, target.PinHash
	}
	if in.ClearPin {
		salt, hash = "", ""
		if target != nil {
			s.revokeProfileTokensLocked(userID, target.ID)
		}
	} else if pin := strings.TrimSpace(in.NewPin); pin != "" {
		var err error
		salt, hash, err = setPinPair(pin)
		if err != nil {
			return Profile{}, err
		}
		if target != nil {
			s.revokeProfileTokensLocked(userID, target.ID)
		}
	}

	var cleanPaths []string
	seen := map[string]bool{}
	for _, p := range in.Paths {
		p = strings.TrimSpace(p)
		if p == "" || seen[p] {
			continue
		}
		seen[p] = true
		cleanPaths = append(cleanPaths, p)
	}

	// Kids profiles are always read-only.
	canWrite := in.CanWrite && !in.Kids

	if target == nil {
		prof := Profile{
			ID:          randomID(9),
			Name:        name,
			Color:       sanitizeColor(in.Color),
			Icon:        sanitizeIcon(in.Icon),
			Kids:        in.Kids,
			OnlyKidsCat: in.Kids && in.OnlyKidsCat,
			CanWrite:    canWrite,
			Paths:       cleanPaths,
			PinSalt:     salt,
			PinHash:     hash,
			CreatedAt:   time.Now().Unix(),
		}
		acc.Items = append(acc.Items, prof)
		s.saveLocked()
		return prof, nil
	}

	target.Name = name
	target.Color = sanitizeColor(in.Color)
	target.Icon = sanitizeIcon(in.Icon)
	target.Kids = in.Kids
	target.OnlyKidsCat = in.Kids && in.OnlyKidsCat
	target.CanWrite = canWrite
	target.Paths = cleanPaths
	target.PinSalt = salt
	target.PinHash = hash
	s.saveLocked()
	return *target, nil
}

// Delete removes a sub-profile and revokes its active tokens.
func (s *ProfileStore) Delete(userID uint, profileID string) error {
	if profileID == "" {
		return ErrProfileNotFound
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	acc := s.accounts[userID]
	if acc == nil {
		return ErrProfileNotFound
	}
	idx := -1
	for i := range acc.Items {
		if acc.Items[i].ID == profileID {
			idx = i
			break
		}
	}
	if idx < 0 {
		return ErrProfileNotFound
	}
	acc.Items = append(acc.Items[:idx], acc.Items[idx+1:]...)
	s.revokeProfileTokensLocked(userID, profileID)
	s.saveLocked()
	return nil
}
