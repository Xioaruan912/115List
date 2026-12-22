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
