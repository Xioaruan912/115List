package organize

import (
	"fmt"
	"sort"
	"strings"
	"time"
)

// Completion is a durable per-episode admission ledger. Never persist source URLs.
type EpisodeKey struct {
	ID      int `json:"id"`
	Season  int `json:"season"`
	Episode int `json:"episode"`
}

func (e EpisodeKey) Key() string { return fmt.Sprintf("%d/S%02dE%02d", e.ID, e.Season, e.Episode) }

const maxFailedCandidates = 16

type FillJob struct {
	EpisodeKey
	Reason    string           `json:"reason,omitempty"`
	State     string           `json:"state"`
	Source    string           `json:"source,omitempty"`
	Candidate string           `json:"candidate,omitempty"`
	Failed    []string         `json:"failed,omitempty"`
	Next      int64            `json:"next,omitempty"`
	Attempts  int              `json:"attempts,omitempty"`
	Started   int64            `json:"started,omitempty"`
	Stage     string           `json:"stage,omitempty"`
	Target    string           `json:"target,omitempty"`
	LastTry   int64            `json:"last_try,omitempty"`
	Sidecars  map[string]int64 `json:"sidecars,omitempty"`
	File      string           `json:"file,omitempty"`
	Size      int64            `json:"size,omitempty"`
	Queued    int64            `json:"queued,omitempty"`
}

// NoteFailed records an opaque candidate token ("btih:<hash>" or "115:<code>").
// Raw URLs, queries, and credentials are rejected.
func (j *FillJob) NoteFailed(tok string) {
	tok = strings.ToLower(strings.TrimSpace(tok))
	if tok == "" || strings.Contains(tok, "://") || strings.ContainsAny(tok, "?&# ") {
		return
	}
	if !strings.HasPrefix(tok, "btih:") && !strings.HasPrefix(tok, "115:") {
		return
	}
	for _, existing := range j.Failed {
		if existing == tok {
			return
		}
	}
	j.Failed = append(j.Failed, tok)
	if len(j.Failed) > maxFailedCandidates {
		j.Failed = append([]string(nil), j.Failed[len(j.Failed)-maxFailedCandidates:]...)
	}
}

func (j FillJob) HasFailed(tok string) bool {
	tok = strings.ToLower(strings.TrimSpace(tok))
	if tok == "" {
		return false
	}
	for _, existing := range j.Failed {
		if existing == tok {
			return true
		}
	}
	return false
}

const (
	Waiting     = "waiting"
	Searching   = "searching"
	Downloading = "downloading"
	Moving      = "moving"
	Organizing  = "organizing"
	Verified    = "verified"
	Review      = "review"
)

type Completion struct {
	Enabled bool               `json:"enabled"`
	Limit   int                `json:"limit"`
	Paused  map[int]bool       `json:"paused"`
	Date    string             `json:"date"`
	Used    int                `json:"used"`
	Jobs    map[string]FillJob `json:"jobs"`
}

func NewCompletion() Completion {
	return Completion{Enabled: true, Limit: 8, Paused: map[int]bool{}, Jobs: map[string]FillJob{}}
}
func (c *Completion) Today(now time.Time) {
	if d := now.UTC().Format("2006-01-02"); d > c.Date {
		c.Date = d
		c.Used = 0
	}
}
func (c *Completion) Sync(missing []EpisodeKey, now time.Time) {
	c.Today(now)
	live := map[string]bool{}
	for _, e := range missing {
		k := e.Key()
		live[k] = true
		if _, ok := c.Jobs[k]; !ok {
			c.Jobs[k] = FillJob{EpisodeKey: e, State: Waiting}
		}
	}
	for k, j := range c.Jobs {
		if !live[k] && (j.State == Waiting || j.State == Searching || (j.State == Review && j.Stage == "")) || j.State == Verified && now.Unix()-j.Started > 7*86400 {
			delete(c.Jobs, k)
		}
	}
}

// One candidate per show per cycle. Rotate through the backlog even on search misses.
func (c Completion) Due(now time.Time) []FillJob {
	out := []FillJob{}
	busy := map[int]bool{}
	last := map[int]int64{}
	for _, j := range c.Jobs {
		last[j.ID] = max(last[j.ID], j.LastTry)
		if j.State == Downloading || j.State == Moving || j.State == Organizing {
			busy[j.ID] = true
		}
	}
	for _, j := range c.Jobs {
		if c.Enabled && !c.Paused[j.ID] && !busy[j.ID] && c.Used < c.Limit && j.Next <= now.Unix() && (j.State == Waiting || j.State == Searching) {
			out = append(out, j)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if last[a.ID] != last[b.ID] {
			return last[a.ID] < last[b.ID]
		}
		if a.Next != b.Next {
			return a.Next < b.Next
		}
		if a.ID != b.ID {
			return a.ID < b.ID
		}
		if a.Season != b.Season {
			return a.Season < b.Season
		}
		return a.Episode < b.Episode
	})
	picked := out[:0]
	for _, j := range out {
		if !busy[j.ID] {
			picked = append(picked, j)
			busy[j.ID] = true
		}
	}
	return picked
}
func (c *Completion) Retry(j FillJob, now time.Time) {
	j.LastTry = now.Unix()
	j.Sidecars = nil
	j.Attempts++
	j.Next = now.Add(15 * time.Minute * time.Duration(1<<min(j.Attempts-1, 6))).Unix()
	j.State = Waiting
	j.Source = ""
	j.Candidate = ""
	j.Stage = ""
	j.File = ""
	j.Target = ""
	j.Size = 0
	j.Queued = 0
	c.Jobs[j.Key()] = j
}

// Reserve before submitting even if the upstream result might be lost on restart.
func (c *Completion) Admit(j FillJob, now time.Time) bool {
	c.Today(now)
	old, ok := c.Jobs[j.Key()]
	if !ok || old.State != Searching || !c.Enabled || c.Paused[j.ID] || c.Used >= c.Limit || j.Stage == "" {
		return false
	}
	c.Used++
	j.LastTry = now.Unix()
	j.Started = now.Unix()
	j.Next = now.Add(time.Minute).Unix()
	j.State = Downloading
	c.Jobs[j.Key()] = j
	return true
}
