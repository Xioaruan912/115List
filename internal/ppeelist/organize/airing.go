package organize

import (
	"fmt"
	"sort"
	"time"
)

type AirCheck struct {
	Aired, Have int
	Missing     []int
	Unknown     bool
}

// TMDB supplies calendar dates, not premiere times. Use the same UTC day as
// the episode views. Never promote an undated episode to a confirmed gap.
func CheckAir(dates map[int]string, local map[int]bool, now time.Time) AirCheck {
	var r AirCheck
	today := now.UTC().Format("2006-01-02")
	for ep, date := range dates {
		if ep <= 0 || ep > 2000 {
			continue
		}
		if _, err := time.Parse("2006-01-02", date); err != nil || date < "1800-01-01" {
			r.Unknown = true
			continue
		}
		if date > today {
			continue
		}
		r.Aired++
		if local[ep] {
			r.Have++
		} else {
			r.Missing = append(r.Missing, ep)
		}
	}
	sort.Ints(r.Missing)
	return r
}

// Restrict a task report to the season(s) covered by this inventory.
func (s Inventory) WithAirDates(dates func(int, int) map[int]string, now time.Time) Report {
	return s.WithLocalAirDates(func(id, season, highest int) map[int]string { return dates(id, season) }, now)
}
func (s Inventory) WithLocalAirDates(dates func(int, int, int) map[int]string, now time.Time) Report {
	r := s.Summary()
	groups := map[[2]int]map[int]bool{}
	ids := map[int]bool{}
	for t := range s.tracks {
		if t.Kind != "tv" || t.ID <= 0 || t.Season <= 0 || t.Episode <= 0 || t.Episode > 2000 {
			continue
		}
		ids[t.ID] = true
		key := [2]int{t.ID, t.Season}
		if groups[key] == nil {
			groups[key] = map[int]bool{}
		}
		for i := t.Episode; i <= min(max(t.Episode, t.End), 2000); i++ {
			groups[key][i] = true
		}
	}
	if len(ids) != 1 {
		return r
	}
	complete := true
	for key, local := range groups {
		high := 0
		for n := range local {
			high = max(high, n)
		}
		d := dates(key[0], key[1], high)
		if len(d) == 0 {
			complete = false
			continue
		}
		check := CheckAir(d, local, now)
		r.Aired += check.Aired
		r.Missing += len(check.Missing)
		for _, n := range check.Missing {
			r.MissingLabels = append(r.MissingLabels, fmt.Sprintf("S%02dE%02d", key[1], n))
		}
	}
	sort.Strings(r.MissingLabels)
	if len(r.MissingLabels) > 20 {
		r.MissingLabels = r.MissingLabels[:20]
	}
	if complete {
		keep := r.Gaps[:0]
		for _, label := range r.Gaps {
			if len(label) <= 4 {
				keep = append(keep, label)
			}
		}
		r.Gaps = keep
	}
	return r
}
