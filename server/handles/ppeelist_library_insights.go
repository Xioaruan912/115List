package handles

import (
	"fmt"
	"math"
	stdpath "path"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	"github.com/pkg/errors"
)

type insightCountStat struct {
	Name  string `json:"name"`
	Count int    `json:"count"`
}

type insightStalledItem struct {
	Key         string  `json:"key"`
	Kind        string  `json:"kind"`
	ID          int     `json:"id"`
	Title       string  `json:"title"`
	Year        int     `json:"year,omitempty"`
	Poster      string  `json:"poster,omitempty"`
	PlayPath    string  `json:"play_path"`
	DirPath     string  `json:"dir_path"`
	ProgressPct int     `json:"progress_pct"`
	PositionSec float64 `json:"position_sec"`
	DurationSec float64 `json:"duration_sec"`
	LastAt      int64   `json:"last_at"`
}

type insightFootprint struct {
	TotalHours        float64              `json:"total_hours"`
	MonthCompleted    int                  `json:"month_completed"`
	YearCompleted     int                  `json:"year_completed"`
	MoviesCompleted   int                  `json:"movies_completed"`
	EpisodesCompleted int                  `json:"episodes_completed"`
	TopGenres         []insightCountStat   `json:"top_genres"`
	TopStudios        []insightCountStat   `json:"top_studios"`
	Stalled           []insightStalledItem `json:"stalled"`
}

type insightVersionCopy struct {
	Path            string   `json:"path"`
	Dir             string   `json:"dir"`
	Name            string   `json:"name"`
	File            bool     `json:"file,omitempty"`
	Size            int64    `json:"size"`
	Tags            []string `json:"tags,omitempty"`
	Score           int      `json:"score"`
	RecommendedKeep bool     `json:"recommended_keep,omitempty"`
}

type insightVersionGroup struct {
	Key              string               `json:"key"`
	Kind             string               `json:"kind"`
	ID               int                  `json:"id"`
	Title            string               `json:"title"`
	Year             int                  `json:"year,omitempty"`
	Season           int                  `json:"season,omitempty"`
	Poster           string               `json:"poster,omitempty"`
	ReclaimableBytes int64                `json:"reclaimable_bytes"`
	Copies           []insightVersionCopy `json:"copies"`
}

type insightLargestTitle struct {
	Key    string `json:"key"`
	Kind   string `json:"kind"`
	ID     int    `json:"id"`
	Title  string `json:"title"`
	Year   int    `json:"year,omitempty"`
	Poster string `json:"poster,omitempty"`
	Path   string `json:"path"`
	Size   int64  `json:"size"`
}

type insightStorage struct {
	TotalIndexedBytes int64                 `json:"total_indexed_bytes"`
	MovieBytes        int64                 `json:"movie_bytes"`
	TVBytes           int64                 `json:"tv_bytes"`
	UHDCount          int                   `json:"uhd_count"`
	ReclaimableBytes  int64                 `json:"reclaimable_bytes"`
	MultiVersionCount int                   `json:"multi_version_count"`
	VersionGroups     []insightVersionGroup `json:"version_groups"`
	LargestTitles     []insightLargestTitle `json:"largest_titles"`
}

var insightExtraVideoRe = regexp.MustCompile(`(?i)\b(sample|trailer|featurette|deleted|behind|bonus|promo|teaser|menu)\b|预告|花絮|片段|特典`)

func scoreVersionCopy(name string, size int64) int {
	low := strings.ToLower(name)
	score := 0
	if radar4KRe.MatchString(low) {
		score += 40
	} else if regexp.MustCompile(`(?i)\b1080[pi]\b`).MatchString(low) {
		score += 10
	}
	if radarRemuxRe.MatchString(low) || regexp.MustCompile(`(?i)(原盘|blu-?ray|bdmv)`).MatchString(low) {
		score += 25
	}
	if radarDVRe.MatchString(low) {
		score += 20
	}
	if radarHDRRe.MatchString(low) {
		score += 15
	}
	if radarCNSubRe.MatchString(low) {
		score += 10
	}
	if !strings.HasSuffix(low, ".iso") {
		score += 5
	}
	_ = size
	return score
}

func indexedSizeOfEntry(idx *ppeelist.NameIndex, realPath string, isFile bool, depth int) (int64, bool) {
	if idx == nil || realPath == "" {
		return 0, false
	}
	if isFile {
		parent := stdpath.Dir(realPath)
		base := stdpath.Base(realPath)
		for _, ne := range idx.Entries(parent) {
			if !ne.Dir && ne.Name == base {
				return ne.Size, radar4KRe.MatchString(ne.Name)
			}
		}
		return 0, radar4KRe.MatchString(base)
	}
	var total int64
	uhd := radar4KRe.MatchString(stdpath.Base(realPath))
	for _, ne := range idx.Entries(realPath) {
		if ne.Dir {
			if depth < 2 && !ppeelist.IsInternalName(ne.Name) {
				subSz, subUHD := indexedSizeOfEntry(idx, stdpath.Join(realPath, ne.Name), false, depth+1)
				total += subSz
				if subUHD {
					uhd = true
				}
			}
			continue
		}
		if ppeelist.IsMediaFile(ne.Name) {
			total += ne.Size
			if radar4KRe.MatchString(ne.Name) {
				uhd = true
			}
		}
	}
	return total, uhd
}

func rankVersionGroupCopies(copies []insightVersionCopy) ([]insightVersionCopy, int64) {
	if len(copies) < 2 {
		return copies, 0
	}
	for i := range copies {
		copies[i].Score = scoreVersionCopy(copies[i].Name, copies[i].Size)
	}
	sort.Slice(copies, func(i, j int) bool {
		if copies[i].Score != copies[j].Score {
			return copies[i].Score > copies[j].Score
		}
		if copies[i].Size != copies[j].Size {
			return copies[i].Size > copies[j].Size
		}
		return copies[i].Path < copies[j].Path
	})
	copies[0].RecommendedKeep = true
	var total int64
	for i := range copies {
		total += copies[i].Size
	}
	reclaim := total - copies[0].Size
	if reclaim < 0 {
		reclaim = 0
	}
	return copies, reclaim
}

// PpeelistLibraryInsights: GET /api/tgvio/library/insights
// Computes watch footprint and multi-version storage insights purely from local
// stores and NameIndex (zero 115 API calls, strictly excluding private vault paths).
func PpeelistLibraryInsights(c *gin.Context) {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	profID := activeProfileID(c)
	prof := activeProfileFrom(c)

	ownedMap := accessibleLibraryMap(c)
	idx := ppeelist.Names(flags.DataDir)
	now := time.Now()
	nowMs := now.UnixMilli()
	monthCutoff := now.Add(-30 * 24 * time.Hour).UnixMilli()
	yearCutoff := now.Add(-365 * 24 * time.Hour).UnixMilli()
	stalledCutoff := now.Add(-14 * 24 * time.Hour).UnixMilli()

	// Build shownPath -> libraryItem lookup for watch progress matching.
	byShown := make(map[string]accessibleLibraryEntry, len(ownedMap))
	for _, entry := range ownedMap {
		if entry.item.Path != "" {
			byShown[stdpath.Clean(entry.item.Path)] = entry
		}
	}

	matchTitleForShown := func(shownPath string) (accessibleLibraryEntry, bool) {
		clean := stdpath.Clean(shownPath)
		for cur := clean; cur != "/" && cur != "." && cur != ""; cur = stdpath.Dir(cur) {
			if e, ok := byShown[cur]; ok {
				return e, true
			}
		}
		return accessibleLibraryEntry{}, false
	}

	watchMap := ppeelist.Watching(flags.DataDir).AllForProfile(user.ID, profID)
	var totalWatchedSec float64
	monthDone, yearDone := 0, 0
	moviesDone, epsDone := 0, 0
	genreCounts := map[string]int{}
	studioCounts := map[string]int{}
	seenTitleStat := map[string]bool{}
	var stalled []insightStalledItem

	for shownPath, w := range watchMap {
		realPath, err := user.JoinPath(shownPath)
		if err != nil || isPrivateOrLockedRealPath(realPath) || adultStore().Covers(realPath) || shortsStore().Covers(realPath) {
			continue
		}
		matched, ok := matchTitleForShown(shownPath)
		if !ok {
			continue
		}
		if prof != nil && prof.OnlyKidsCat && matched.item.Cat != "anime" && matched.item.Cat != "documentary" {
			continue
		}
		if w.Duration <= 0 {
			continue
		}
		ratio := w.Time / w.Duration
		if ratio < 0 {
			ratio = 0
		}
		if ratio > 1 || w.Done {
			ratio = 1
		}
		if w.Done {
			totalWatchedSec += w.Duration
		} else {
			totalWatchedSec += math.Min(w.Time, w.Duration)
		}

		isDone := w.Done || ratio >= 0.90
		if isDone {
			if matched.item.Kind == "tv" {
				epsDone++
			} else {
				moviesDone++
			}
			if w.At >= monthCutoff {
				monthDone++
			}
			if w.At >= yearCutoff {
				yearDone++
			}
		} else if ratio >= 0.08 && ratio < 0.88 && w.At > 0 && w.At <= stalledCutoff && w.At <= nowMs {
			stalled = append(stalled, insightStalledItem{
				Key:         fmt.Sprintf("%s:%d", matched.item.Kind, matched.item.ID),
				Kind:        matched.item.Kind,
				ID:          matched.item.ID,
				Title:       matched.item.Title,
				Year:        matched.item.Year,
				Poster:      matched.item.Poster,
				PlayPath:    shownPath,
				DirPath:     matched.item.Path,
				ProgressPct: int(math.Round(ratio * 100)),
				PositionSec: w.Time,
				DurationSec: w.Duration,
				LastAt:      w.At,
			})
		}

		tKey := fmt.Sprintf("%s:%d", matched.item.Kind, matched.item.ID)
		if !seenTitleStat[tKey] && (isDone || ratio >= 0.15) {
			seenTitleStat[tKey] = true
			for _, g := range matched.item.Genres {
				if g != "" {
					genreCounts[g]++
				}
			}
			for _, st := range matched.item.Studios {
				if st != "" {
					studioCounts[st]++
				}
			}
		}
	}

	sort.Slice(stalled, func(i, j int) bool { return stalled[i].LastAt > stalled[j].LastAt })
	if len(stalled) > 12 {
		stalled = stalled[:12]
	}
	if stalled == nil {
		stalled = []insightStalledItem{}
	}

	topStats := func(m map[string]int) []insightCountStat {
		out := make([]insightCountStat, 0, len(m))
		for k, v := range m {
			out = append(out, insightCountStat{Name: k, Count: v})
		}
		sort.Slice(out, func(i, j int) bool {
			if out[i].Count != out[j].Count {
				return out[i].Count > out[j].Count
			}
			return out[i].Name < out[j].Name
		})
		if len(out) > 6 {
			out = out[:6]
		}
		return out
	}

	// Storage & multi-version analysis (zero 115 requests).
	allowed := map[string]bool{}
	mayOpen := func(dir string) bool {
		if ok, seen := allowed[dir]; seen {
			return ok
		}
		meta, err := op.GetNearestMeta(dir)
		ok := (err == nil || errors.Is(errors.Cause(err), errs.MetaNotFound)) && webCanAccess(user, meta, dir, "")
		allowed[dir] = ok
		return ok
	}

	var totalBytes, movieBytes, tvBytes int64
	uhdCount := 0
	var largest []insightLargestTitle
	for k, entry := range ownedMap {
		sz, uhd := indexedSizeOfEntry(idx, entry.realPath, entry.item.File, 0)
		totalBytes += sz
		if entry.item.Kind == "tv" {
			tvBytes += sz
		} else {
			movieBytes += sz
		}
		if uhd || entry.item.UHD {
			uhdCount++
		}
		if sz > 0 {
			largest = append(largest, insightLargestTitle{
				Key:    k,
				Kind:   entry.item.Kind,
				ID:     entry.item.ID,
				Title:  entry.item.Title,
				Year:   entry.item.Year,
				Poster: entry.item.Poster,
				Path:   entry.item.Path,
				Size:   sz,
			})
		}
	}
	sort.Slice(largest, func(i, j int) bool {
		if largest[i].Size != largest[j].Size {
			return largest[i].Size > largest[j].Size
		}
		return largest[i].Title < largest[j].Title
	})
	if len(largest) > 10 {
		largest = largest[:10]
	}
	if largest == nil {
		largest = []insightLargestTitle{}
	}

	// 1) Multi-folder / multi-entry duplicates across library.
	var raw []rawDupItem
	var versionGroups []insightVersionGroup
	intraHandled := map[string]bool{}

	for _, entry := range posters().Library() {
		if entry.None || entry.ID <= 0 || entry.Dir == "" || entry.Name == "" {
			continue
		}
		if adultStore().Covers(entry.Dir) || shortsStore().Covers(entry.Dir) || !posters().InLibrary(entry.Dir) || isPrivateOrLockedRealPath(entry.Dir) || !mayOpen(entry.Dir) {
			continue
		}
		if prof != nil && prof.OnlyKidsCat && entry.Cat != "anime" && entry.Cat != "documentary" {
			continue
		}
		real := stdpath.Join(entry.Dir, entry.Name)
		if ppeelist.HasAuxPath(real) {
			continue
		}
		shown, ok := user.ShowPath(real)
		if !ok {
			continue
		}
		shownDir, okDir := user.ShowPath(entry.Dir)
		if !okDir {
			shownDir = stdpath.Dir(shown)
		}
		isFile := ppeelist.IsVideo(entry.Name)
		sz, _ := indexedSizeOfEntry(idx, real, isFile, 0)

		// Intra-folder multi-version movies (e.g., 4K.mkv + 1080p.mp4 in the same movie folder).
		if entry.Kind == "movie" && !isFile {
			var vids []ppeelist.NameEntry
			for _, ne := range idx.Entries(real) {
				if !ne.Dir && ppeelist.IsVideo(ne.Name) && !insightExtraVideoRe.MatchString(ne.Name) {
					vids = append(vids, ne)
				}
			}
			if len(vids) >= 2 {
				copies := make([]insightVersionCopy, 0, len(vids))
				for _, v := range vids {
					copies = append(copies, insightVersionCopy{
						Path: stdpath.Join(shown, v.Name),
						Dir:  shown,
						Name: v.Name,
						File: true,
						Size: v.Size,
						Tags: extractQualityTags(v.Name),
					})
				}
				ranked, reclaim := rankVersionGroupCopies(copies)
				versionGroups = append(versionGroups, insightVersionGroup{
					Key:              fmt.Sprintf("movie:%d:intra:%s", entry.ID, shown),
					Kind:             entry.Kind,
					ID:               entry.ID,
					Title:            entry.Title,
					Year:             entry.Year,
					Poster:           posterURL("w185", entry.Poster),
					ReclaimableBytes: reclaim,
					Copies:           ranked,
				})
				intraHandled[fmt.Sprintf("movie:%d", entry.ID)] = true
			}
		}

		raw = append(raw, rawDupItem{
			Kind:   entry.Kind,
			ID:     entry.ID,
			Season: entry.Season,
			Title:  entry.Title,
			Year:   entry.Year,
			Poster: posterURL("w185", entry.Poster),
			Copy: LibraryDupCopy{
				Path: shown,
				Dir:  shownDir,
				Name: entry.Name,
				File: isFile,
				Size: sz,
				Tags: extractQualityTags(entry.Name),
				At:   entry.At,
			},
		})
	}

	for _, g := range groupLibraryDuplicates(raw) {
		if intraHandled[g.Key] && len(g.Copies) < 2 {
			continue
		}
		copies := make([]insightVersionCopy, 0, len(g.Copies))
		for _, cp := range g.Copies {
			copies = append(copies, insightVersionCopy{
				Path: cp.Path,
				Dir:  cp.Dir,
				Name: cp.Name,
				File: cp.File,
				Size: cp.Size,
				Tags: cp.Tags,
			})
		}
		ranked, reclaim := rankVersionGroupCopies(copies)
		versionGroups = append(versionGroups, insightVersionGroup{
			Key:              g.Key,
			Kind:             g.Kind,
			ID:               g.ID,
			Title:            g.Title,
			Year:             g.Year,
			Season:           g.Season,
			Poster:           g.Poster,
			ReclaimableBytes: reclaim,
			Copies:           ranked,
		})
	}

	sort.Slice(versionGroups, func(i, j int) bool {
		if versionGroups[i].ReclaimableBytes != versionGroups[j].ReclaimableBytes {
			return versionGroups[i].ReclaimableBytes > versionGroups[j].ReclaimableBytes
		}
		return versionGroups[i].Title < versionGroups[j].Title
	})

	var totalReclaimable int64
	for _, g := range versionGroups {
		totalReclaimable += g.ReclaimableBytes
	}
	if versionGroups == nil {
		versionGroups = []insightVersionGroup{}
	}

	common.SuccessResp(c, gin.H{
		"footprint": insightFootprint{
			TotalHours:        math.Round((totalWatchedSec/3600)*10) / 10,
			MonthCompleted:    monthDone,
			YearCompleted:     yearDone,
			MoviesCompleted:   moviesDone,
			EpisodesCompleted: epsDone,
			TopGenres:         topStats(genreCounts),
			TopStudios:        topStats(studioCounts),
			Stalled:           stalled,
		},
		"storage": insightStorage{
			TotalIndexedBytes: totalBytes,
			MovieBytes:        movieBytes,
			TVBytes:           tvBytes,
			UHDCount:          uhdCount,
			ReclaimableBytes:  totalReclaimable,
			MultiVersionCount: len(versionGroups),
			VersionGroups:     versionGroups,
			LargestTitles:     largest,
		},
	})
}
