package ppeelist

import (
	"context"
	"fmt"
	"strconv"
	"time"
)

// Both methods use the same episode ordering as SeriesAt, including alternate
// TV groups. Cache reads in HTTP handlers must never trigger external I/O.
func (t *TMDB) CachedAirDates(id, s int) map[int]string {
	lang := t.Config().Language
	order, at, ok := cachedTVOrder(id, lang)
	var eps []tmdbEpisode
	if ok && order.Applies {
		eps = order.Episodes[strconv.Itoa(s)]
	} else {
		eps, at, ok = episodesMemo.get(fmt.Sprintf("%d/%d/%s", id, s, lang))
	}
	if !ok || time.Since(at) > memoFresh*2 || s <= 0 {
		return nil
	}
	eps, valid := localEpisodeNumbers(id, s, eps)
	if !valid {
		return nil
	}
	return calendarDates(eps)
}
func calendarDates(eps []tmdbEpisode) map[int]string {
	dates := map[int]string{}
	for _, e := range eps {
		if e.EpisodeNumber <= 0 || e.EpisodeNumber > 2000 {
			continue
		}
		if old, found := dates[e.EpisodeNumber]; found && old != e.AirDate {
			dates[e.EpisodeNumber] = ""
			continue
		}
		dates[e.EpisodeNumber] = e.AirDate
	}
	return dates
}
func (t *TMDB) WarmCalendar(ctx context.Context, id int) []SeasonInfo {
	return t.cachedSeasons(ctx, id)
}
func (t *TMDB) WarmEpisodeDates(ctx context.Context, id, season int) bool {
	if season == 1 {
		if o, _, ok := cachedTVOrder(id, t.Config().Language); ok && o.Applies {
			// Keep the default calendar available for single-season continuous archives.
			_, _ = t.defaultEpisodes(ctx, id, 1)
		}
	}
	return t.episodes(ctx, id, season).ok
}

// A few TMDB seasons use absolute numbers. Convert only a complete consecutive
// interval starting immediately after all previous seasons. Never mutate a memo.
func localEpisodeNumbers(id, s int, eps []tmdbEpisode) ([]tmdbEpisode, bool) {
	seasons, at, ok := seasonsMemo.get(strconv.Itoa(id))
	if !ok || time.Since(at) > memoKeep || s <= 0 {
		return eps, true
	}
	sizes := map[int]int{}
	for _, row := range seasons {
		if row.Season <= 0 {
			continue
		}
		if _, duplicate := sizes[row.Season]; duplicate {
			return eps, false
		}
		sizes[row.Season] = row.Episodes
	}
	n := sizes[s]
	if n <= 0 {
		return eps, len(sizes) == 0 || len(eps) == 0
	}
	absolute := false
	for _, e := range eps {
		if e.EpisodeNumber > n {
			absolute = true
			break
		}
	}
	if !absolute {
		return eps, true
	}
	if s == 1 || len(eps) != n {
		return eps, false
	}
	offset := 0
	for i := 1; i < s; i++ {
		if sizes[i] <= 0 {
			return eps, false
		}
		offset += sizes[i]
	}
	out := append([]tmdbEpisode(nil), eps...)
	for i := range out {
		if out[i].EpisodeNumber != offset+i+1 {
			return eps, false
		}
		out[i].EpisodeNumber = i + 1
	}
	return out, true
}

// A local S01 archive may use continuous numbering across multiple TV groups.
// Require a complete, consecutive raw calendar; never infer gaps from group totals.
func (t *TMDB) ContinuousDates(id, highest int) map[int]string {
	lang := t.Config().Language
	order, _, ok := cachedTVOrder(id, lang)
	if !ok || !order.Applies {
		return nil
	}
	eps, at, ok := episodesMemo.get(fmt.Sprintf("%d/1/%s", id, lang))
	if !ok || time.Since(at) > 2*memoFresh || len(eps) < highest || len(eps) > 2000 {
		return nil
	}
	for i, e := range eps {
		if e.EpisodeNumber != i+1 {
			return nil
		}
	}
	return calendarDates(eps)
}
func (t *TMDB) InventoryDates(id, season, highest int) map[int]string {
	if counts := CachedEpisodeCounts(id); season == 1 && len(counts) > 1 && highest > counts[0] {
		return t.ContinuousDates(id, highest)
	}
	return t.CachedAirDates(id, season)
}
