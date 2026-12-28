package organize

import (
	"testing"
	"time"
)

func TestCompletionLedger(t *testing.T) {
	now := time.Date(2026, 12, 22, 23, 50, 0, 0, time.UTC)
	c := NewCompletion()
	c.Limit = 1
	var missing []EpisodeKey
	for _, n := range CheckAir(map[int]string{1: "2023-01-01", 2: "2023-01-02", 3: "", 4: "2099-01-01"}, nil, now).Missing {
		missing = append(missing, EpisodeKey{7, 2, n})
	}
	missing = append(missing, missing[0], EpisodeKey{8, 1, 1})
	c.Sync(missing, now)
	if len(c.Jobs) != 3 || len(c.Due(now)) != 2 {
		t.Fatal(c)
	}
	j := c.Due(now)[0]
	c.Retry(j, now)
	if due := c.Due(now); len(due) != 2 || due[0].ID != 8 || due[1].ID != 7 || due[1].Episode != 2 {
		t.Fatal("retry blocks other gaps")
	}
	j = c.Jobs[j.Key()]
	j.State = Searching
	j.Stage = "/isolated"
	c.Jobs[j.Key()] = j
	c.Paused[j.ID] = true
	if c.Admit(j, now) {
		t.Fatal("paused")
	}
	c.Enabled = false
	delete(c.Paused, j.ID)
	if c.Admit(j, now) || len(c.Due(now)) > 0 {
		t.Fatal("disabled")
	}
	c.Enabled = true
	if !c.Admit(j, now) || c.Admit(j, now) || c.Used != 1 || len(c.Due(now)) != 0 {
		t.Fatal(c)
	}
	c.Sync(missing, now.Add(20*time.Minute))
	if len(c.Due(now.Add(time.Hour))) != 1 || c.Used != 0 {
		t.Fatal("daily rollover or double submission")
	}
	c.Sync(nil, now.Add(time.Hour))
	if len(c.Jobs) != 1 || c.Jobs[j.Key()].State != Downloading {
		t.Fatal("calendar cache loss cleared active job")
	}
}

func TestCompletionReviewDoesNotDeadlockAndRetryClearsSource(t *testing.T) {
	now := time.Date(2026, 12, 28, 10, 0, 0, 0, time.UTC)
	c := NewCompletion()
	c.Limit = 4
	ep15 := EpisodeKey{ID: 338938, Season: 1, Episode: 15}
	ep16 := EpisodeKey{ID: 338938, Season: 1, Episode: 16}
	c.Sync([]EpisodeKey{ep15, ep16}, now)

	// One episode stuck in Review must not freeze other missing episodes of the same show.
	j15 := c.Jobs[ep15.Key()]
	j15.State = Review
	j15.Stage = ""
	c.Jobs[ep15.Key()] = j15
	due := c.Due(now)
	if len(due) != 1 || due[0].Episode != 16 {
		t.Fatalf("review job froze sibling episode: %+v", due)
	}

	// Sync retires Review jobs without a stage once the episode is no longer missing.
	c.Sync([]EpisodeKey{ep16}, now)
	if _, exists := c.Jobs[ep15.Key()]; exists {
		t.Fatalf("expected stageless review job to retire when episode is present")
	}

	// Retry clears Source and Candidate while preserving opaque Failed tokens.
	j16 := c.Jobs[ep16.Key()]
	j16.Source = "115"
	j16.Candidate = "115:abc123"
	j16.NoteFailed("115:abc123")
	j16.NoteFailed("magnet:?xt=urn:btih:shouldbeignored")
	j16.NoteFailed("https://115.com/s/shouldbeignored?pwd=1234")
	for i := 0; i < 20; i++ {
		j16.NoteFailed("btih:00000000000000000000000000000000000000" + string(rune('a'+i)))
	}
	if len(j16.Failed) != maxFailedCandidates {
		t.Fatalf("expected failed cap %d, got %d", maxFailedCandidates, len(j16.Failed))
	}
	j16.NoteFailed("btih:deadbeef00000000000000000000000000000000")
	c.Retry(j16, now)
	got := c.Jobs[ep16.Key()]
	if got.Source != "" || got.Candidate != "" {
		t.Fatalf("retry must clear Source and Candidate, got %+v", got)
	}
	if !got.HasFailed("btih:deadbeef00000000000000000000000000000000") {
		t.Fatalf("retry lost failed token: %+v", got.Failed)
	}
	if got.HasFailed("115:abc123") {
		t.Fatalf("expected oldest token to evict past cap")
	}
}
