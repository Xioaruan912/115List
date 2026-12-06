package tgvio

import (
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
