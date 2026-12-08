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
	"runtime"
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
	ErrProfileStorage     = errors.New("profile settings unavailable")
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
	loadErr  error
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
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return s
	}
	var parsed map[uint]*AccountProfiles
	if err != nil || json.Unmarshal(raw, &parsed) != nil || parsed == nil {
		s.loadErr = ErrProfileStorage
		return s
	}
	for _, acc := range parsed {
		if acc == nil || (acc.OwnerPinSalt == "") != (acc.OwnerPinHash == "") {
			s.loadErr = ErrProfileStorage
			return s
		}
		ids := make(map[string]bool, len(acc.Items))
		for _, p := range acc.Items {
			if p.ID == "" || ids[p.ID] || (p.PinSalt == "") != (p.PinHash == "") {
				s.loadErr = ErrProfileStorage
				return s
			}
			ids[p.ID] = true
		}
	}
	s.accounts = parsed
	return s
}

// Ready distinguishes a first run (file absent) from an unreadable policy.
func (s *ProfileStore) Ready() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.loadErr
}

// Publish a detached account only after the replacement has committed. A failed
// pre-rename operation leaves the previous file, sessions and in-memory policy intact.
func (s *ProfileStore) commitLocked(userID uint, acc *AccountProfiles) error {
	if s.loadErr != nil {
		return s.loadErr
	}
	next := make(map[uint]*AccountProfiles, len(s.accounts)+1)
	for k, v := range s.accounts {
		next[k] = v
	}
	next[userID] = acc
	dir := filepath.Dir(s.path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return errors.Join(ErrProfileStorage, err)
	}
	file, err := os.CreateTemp(dir, ".profiles-*")
	if err != nil {
		return errors.Join(ErrProfileStorage, err)
	}
	defer os.Remove(file.Name())
	if err = json.NewEncoder(file).Encode(next); err == nil {
		err = file.Sync()
	}
	closeErr := file.Close()
	if err = errors.Join(err, closeErr); err != nil {
		return errors.Join(ErrProfileStorage, err)
	}
	if err = os.Rename(file.Name(), s.path); err != nil {
		return errors.Join(ErrProfileStorage, err)
	}
	// Windows doesn't expose directory fsync through os.File. On Unix a failed
	// post-rename sync leaves durability uncertain; stop serving the policy.
	if runtime.GOOS != "windows" {
		d, err := os.Open(dir)
		if err == nil {
			err = errors.Join(d.Sync(), d.Close())
		}
		if err != nil {
			s.loadErr = errors.Join(ErrProfileStorage, err)
			return s.loadErr
		}
	}
	s.accounts = next
	return nil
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
	if _, err := rand.Read(b); err != nil {
		return "", "", err
	}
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

func (s *ProfileStore) draftLocked(userID uint) *AccountProfiles {
	if acc := s.accounts[userID]; acc != nil {
		draft := cloneAccount(acc)
		return &draft
	}
	return &AccountProfiles{OwnerColor: "lime"}
}

func cloneAccount(acc *AccountProfiles) AccountProfiles {
	out := *acc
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
	out := cloneAccount(acc)
	out.OwnerPinHash, out.OwnerPinSalt = "", ""
	return out, acc.OwnerHasPin()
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
	if s.loadErr != nil {
		return "", s.loadErr
	}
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
	if s.loadErr != nil {
		return "", s.loadErr
	}
	acc := s.draftLocked(userID)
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
	} else if pin := strings.TrimSpace(patch.NewPin); pin != "" {
		salt, hash, perr := setPinPair(pin)
		if perr != nil {
			return "", perr
		}
		acc.OwnerPinSalt = salt
		acc.OwnerPinHash = hash
	}
	if err := s.commitLocked(userID, acc); err != nil {
		return "", err
	}
	if patch.ClearPin || strings.TrimSpace(patch.NewPin) != "" {
		s.revokeProfileTokensLocked(userID, "")
		if acc.OwnerHasPin() {
			ownerToken = s.issueTokenLocked(userID, "")
		}
	}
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
	Paths       []string // already resolved to real paths; nil preserves existing assignment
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
	if s.loadErr != nil {
		return Profile{}, s.loadErr
	}
	acc := s.draftLocked(userID)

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
	} else if pin := strings.TrimSpace(in.NewPin); pin != "" {
		var err error
		salt, hash, err = setPinPair(pin)
		if err != nil {
			return Profile{}, err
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

	// Editing a name or PIN must not expand the member to the entire account
	// when some previously assigned roots no longer appear in the picker.
	if target != nil && in.Paths == nil {
		cleanPaths = append([]string(nil), target.Paths...)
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
		if err := s.commitLocked(userID, acc); err != nil {
			return Profile{}, err
		}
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
	if err := s.commitLocked(userID, acc); err != nil {
		return Profile{}, err
	}
	if in.ClearPin || strings.TrimSpace(in.NewPin) != "" {
		s.revokeProfileTokensLocked(userID, target.ID)
	}
	return *target, nil
}

// Delete removes a sub-profile and revokes its active tokens.
func (s *ProfileStore) Delete(userID uint, profileID string) error {
	if profileID == "" {
		return ErrProfileNotFound
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.loadErr != nil {
		return s.loadErr
	}
	acc := s.draftLocked(userID)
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
	if err := s.commitLocked(userID, acc); err != nil {
		return err
	}
	s.revokeProfileTokensLocked(userID, profileID)
	return nil
}
