package ppeelist

import (
	"os"
	"path/filepath"
	"testing"
)

func TestProfileStoreLifecycleAndPinRateLimit(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "profiles.json")
	store := NewProfileStore(path)

	if store.OwnerHasPin(1) {
		t.Fatal("expected owner to start without pin")
	}

	if _, err := store.UpdateOwner(1, OwnerPatch{OwnerName: "主人", OwnerColor: "teal", PromptOnOpen: true, NewPin: "12a4"}); err != ErrInvalidPin {
		t.Fatalf("expected ErrInvalidPin, got %v", err)
	}

	ownerTok, err := store.UpdateOwner(1, OwnerPatch{OwnerName: "爸爸", OwnerColor: "sky", PromptOnOpen: true, NewPin: "2580"})
	if err != nil || ownerTok == "" {
		t.Fatalf("UpdateOwner failed: tok=%q err=%v", ownerTok, err)
	}
	if !store.VerifyToken(1, "", ownerTok) {
		t.Fatal("expected issued owner token to verify")
	}
	if store.VerifyToken(2, "", ownerTok) {
		t.Fatal("owner token must not verify for another user")
	}

	for i := 0; i < pinMaxAttempts; i++ {
		if _, err := store.UnlockWithPin(1, "", "0000"); err != ErrWrongPin {
			t.Fatalf("attempt %d expected ErrWrongPin, got %v", i, err)
		}
	}
	if _, err := store.UnlockWithPin(1, "", "2580"); err != ErrTooManyPinAttempts {
		t.Fatalf("expected rate limit after %d failures, got %v", pinMaxAttempts, err)
	}

	kid, err := store.Save(1, ProfileInput{
		Name:        "小朋友",
		Color:       "amber",
		Icon:        "smile",
		Kids:        true,
		OnlyKidsCat: true,
		CanWrite:    true, // kids must stay read-only
		Paths:       []string{"/115/动画", "/115/纪录片"},
		NewPin:      "1122",
	})
	if err != nil {
		t.Fatalf("Save kid failed: %v", err)
	}
	if kid.CanWrite {
		t.Fatal("kids profile must force CanWrite=false")
	}

	kidTok, err := store.UnlockWithPin(1, kid.ID, "1122")
	if err != nil || !store.VerifyToken(1, kid.ID, kidTok) {
		t.Fatalf("kid unlock failed: tok=%q err=%v", kidTok, err)
	}
	if store.VerifyToken(1, "", kidTok) {
		t.Fatal("sub-profile token must not unlock owner")
	}

	// Reload from disk and verify persistence.
	reloaded := NewProfileStore(path)
	snap, hasPin := reloaded.Snapshot(1)
	if !hasPin || snap.OwnerName != "爸爸" || snap.OwnerColor != "sky" || !snap.PromptOnOpen || len(snap.Items) != 1 {
		t.Fatalf("unexpected reloaded snapshot: %+v hasPin=%v", snap, hasPin)
	}
	if !reloaded.VerifyToken(1, kid.ID, reloaded.IssueToken(1, kid.ID)) {
		t.Fatal("expected fresh token verify on reloaded store")
	}

	if err := reloaded.Delete(1, kid.ID); err != nil {
		t.Fatalf("Delete failed: %v", err)
	}
	if _, ok := reloaded.Get(1, kid.ID); ok {
		t.Fatal("deleted profile still present")
	}
}

// A failed disk replacement must never be reported as a successful PIN change.
func TestProfileStoreFailedCommitKeepsLastSavedState(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "profiles.json")
	store := NewProfileStore(path)
	token, err := store.UpdateOwner(7, OwnerPatch{OwnerName: "before", NewPin: "2468"})
	if err != nil {
		t.Fatal(err)
	}
	member, err := store.Save(7, ProfileInput{Name: "first", NewPin: "1357"})
	if err != nil {
		t.Fatal(err)
	}
	// A directory is not a valid target for atomic file replacement, even under root.
	store.path = dir
	if changed, err := store.UpdateOwner(7, OwnerPatch{OwnerName: "after", ClearPin: true}); err == nil || changed != "" {
		t.Fatal("uncommitted owner change reported success")
	}
	if _, err := store.Save(7, ProfileInput{ID: member.ID, Name: "next", ClearPin: true}); err == nil {
		t.Fatal("uncommitted edit reported success")
	}
	if err := store.Delete(7, member.ID); err == nil {
		t.Fatal("uncommitted delete reported success")
	}
	for _, got := range []*ProfileStore{store, NewProfileStore(path)} {
		snap, locked := got.Snapshot(7)
		if !locked || snap.OwnerName != "before" || len(snap.Items) != 1 || snap.Items[0].Name != "first" || !snap.Items[0].HasPin() {
			t.Fatal("last committed policy was not preserved")
		}
	}
	if !store.VerifyToken(7, "", token) {
		t.Fatal("failed edit changed the existing session")
	}
}

func TestProfileStoreUnreadableStateIsPreserved(t *testing.T) {
	path := filepath.Join(t.TempDir(), "profiles.json")
	for _, original := range []string{"{", "null", `{"7":null}`, `{"7":{"owner_pin_salt":"incomplete"}}`} {
		if err := os.WriteFile(path, []byte(original), 0600); err != nil {
			t.Fatal(err)
		}
		store := NewProfileStore(path)
		if _, err := store.UpdateOwner(7, OwnerPatch{OwnerName: "new"}); err == nil {
			t.Fatal("expected load failure to prevent updates")
		}
		b, err := os.ReadFile(path)
		if err != nil || string(b) != original {
			t.Fatal("original data was not preserved")
		}
	}
}
