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
	order, at, ok := orderMemo.get(strconv.Itoa(id) + "/" + lang)
	var eps []tmdbEpisode
	if ok && order.Applies {
		eps = order.Episodes[strconv.Itoa(s)]
	} else {
		eps, at, ok = episodesMemo.get(fmt.Sprintf("%d/%d/%s", id, s, lang))
	}
	if !ok || time.Since(at) > memoFresh*2 || s <= 0 {
		return nil
	}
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
	return t.episodes(ctx, id, season).ok
}
