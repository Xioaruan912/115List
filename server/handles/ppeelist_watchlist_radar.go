package handles

import (
	"context"
	"errors"
	"fmt"
	stdpath "path"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/offline_download/tool"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	pkgerrors "github.com/pkg/errors"
	log "github.com/sirupsen/logrus"
)

var (
	radarJunkRe       = regexp.MustCompile(`(?i)(?:\b(cam|hdcam|hdts|telesync|telecine|hdrip-hc|sample|trailer)\b|枪版|抢先版)`)
	radarYearRe       = regexp.MustCompile(`\b((?:19|20)\d{2})\b`)
	radar4KRe         = regexp.MustCompile(`(?i)\b(2160p|4k|uhd)\b`)
	radar1080Re       = regexp.MustCompile(`(?i)\b(2160p|4k|uhd|1080[pi]|remux|blu-?ray|web-?dl|webrip)\b`)
	radarCNSubRe      = regexp.MustCompile(`(?i)(中字|简繁|双语|特效|中英|国粤|chs|cht|\bsub\b)`)
	radarDVRe         = regexp.MustCompile(`(?i)(杜比视界|\bdv\b|dovi|dolby\.?vision)`)
	radarHDRRe        = regexp.MustCompile(`(?i)\bhdr(10\+?)?\b`)
	radarRemuxRe      = regexp.MustCompile(`(?i)\bremux\b`)
	radarSingleEpRe   = regexp.MustCompile(`(?i)\bs\d{1,2}e(\d{1,3})\b`)
	radarPackRangeRe  = regexp.MustCompile(`(?i)(?:s\d{1,2}\s*[-~]\s*s?\d{1,2}|全\s*[一二三四五六七八九十\d]+\s*[季集期]|complete|全集|合集)`)
	radarCheckMu      sync.Mutex
	radarRunMu        sync.Mutex
	lastRadarPatrolAt time.Time
)

func normalizeRadarSpec(spec string) string {
	switch strings.ToLower(strings.TrimSpace(spec)) {
	case "4k":
		return "4k"
	case "4k_cnsub":
		return "4k_cnsub"
	default:
		return "any"
	}
}

func scoreLibraryRadarHit(item WatchlistItem, hit ppeelist.ResourceHit) int {
	if hit.URL == "" || (hit.Kind != "115" && hit.Kind != "magnet") {
		return -1
	}
	title := strings.TrimSpace(hit.Title)
	if title == "" || radarJunkRe.MatchString(title) {
		return -1
	}
	if item.Year > 0 {
		years := radarYearRe.FindAllStringSubmatch(title, -1)
		if len(years) > 0 {
			matchedYear := false
			for _, m := range years {
				y, _ := strconv.Atoi(m[1])
				if y >= item.Year-1 && y <= item.Year+1 {
					matchedYear = true
					break
				}
			}
			if !matchedYear {
				return -1
			}
		}
	}
	if item.Kind == "tv" && !radarPackRangeRe.MatchString(title) {
		if m := radarSingleEpRe.FindStringSubmatch(title); m != nil {
			epNum, _ := strconv.Atoi(m[1])
			if epNum > 1 {
				return -1
			}
		} else if _, startEp, endEp := ppeelist.ParseEpisodeRange(title); startEp > 0 && endEp == startEp && startEp > 1 {
			return -1
		}
	}

	spec := normalizeRadarSpec(item.TargetSpec)
	is4K := radar4KRe.MatchString(title)
	hasCNSub := radarCNSubRe.MatchString(title)
	switch spec {
	case "4k":
		if !is4K {
			return -1
		}
	case "4k_cnsub":
		if !is4K || !hasCNSub {
			return -1
		}
	default:
		if !radar1080Re.MatchString(title) && !(hit.Kind == "115" && hit.Size >= 1<<30) {
			return -1
		}
	}

	if hit.Kind == "magnet" {
		minSeeders := 2
		if (hit.Source == "Mikan" || hit.Source == "DMHY") && hit.Size >= 800<<20 {
			minSeeders = 0
		}
		if hit.Seeders < minSeeders {
			return -1
		}
	}

	score := 10
	if hit.Kind == "115" {
		score += 500
	} else {
		seedBonus := hit.Seeders
		if seedBonus > 80 {
			seedBonus = 80
		}
		score += seedBonus
	}
	if is4K {
		score += 60
	}
	if hasCNSub {
		score += 40
	}
	if radarDVRe.MatchString(title) {
		score += 45
	}
	if radarHDRRe.MatchString(title) {
		score += 35
	}
	if radarRemuxRe.MatchString(title) {
		score += 30
	}
	return score
}

func resolveRadarTargetDir(user *model.User, preferred string) string {
	tryDir := func(p string) string {
		p = stdpath.Clean(strings.TrimSpace(p))
		if p == "" || p == "/" || p == "." || !posters().InLibrary(p) {
			return ""
		}
		if isPrivateOrLockedRealPath(p) || adultStore().Covers(p) || shortsStore().Covers(p) {
			return ""
		}
		if !user.IsAdmin() && !user.Sees(p) {
			return ""
		}
		meta, err := op.GetNearestMeta(p)
		if err != nil && !errors.Is(pkgerrors.Cause(err), errs.MetaNotFound) {
			return ""
		}
		if !webCanAccess(user, meta, p, "") || !commonCanWriteMeta(user, meta, p) {
			return ""
		}
		return p
	}
	if d := tryDir(preferred); d != "" {
		return d
	}
	if d := tryDir(resourceSites().Config().Folder); d != "" {
		return d
	}
	for _, p := range posters().Config().Paths {
		if d := tryDir(p); d != "" {
			return d
		}
	}
	return ""
}

func userCanUseRadar(user *model.User) bool {
	return user != nil && !user.Disabled && !user.IsGuest() &&
		(user.IsAdmin() || user.CanWriteContent() || user.CanAddOfflineDownloadTasks())
}

func commonCanWriteMeta(user *model.User, meta *model.Meta, dir string) bool {
	if !userCanUseRadar(user) {
		return false
	}
	if !common.CanWrite(user, meta, dir) {
		return false
	}
	if meta != nil && meta.Write {
		return true
	}
	return user.IsAdmin() || user.Sees(dir)
}

func patrolWatchlistRadar(ctx context.Context, onlyUserID uint, onlyKey string, force bool) ([]string, error) {
	if !force {
		if !radarRunMu.TryLock() {
			return nil, nil
		}
		defer radarRunMu.Unlock()
	} else {
		radarRunMu.Lock()
		defer radarRunMu.Unlock()
	}
	cfg := resourceSites().Config()
	if !cfg.Enabled || !hasDirectSearchEngine(cfg) {
		return nil, nil
	}

	store := watchlists()
	store.mu.Lock()
	var uids []uint
	if onlyUserID > 0 {
		uids = []uint{onlyUserID}
	} else {
		for uid := range store.users {
			uids = append(uids, uid)
		}
	}
	snapshot := map[uint][]WatchlistItem{}
	for _, uid := range uids {
		src := store.users[uid]
		if len(src) == 0 {
			continue
		}
		cp := make([]WatchlistItem, len(src))
		copy(cp, src)
		snapshot[uid] = cp
	}
	store.mu.Unlock()

	now := time.Now().Unix()
	var grabbed []string
	checkedCount := 0

	for uid, items := range snapshot {
		user, err := op.GetUserById(uid)
		if !userCanUseRadar(user) || err != nil {
			continue
		}
		actx := context.WithValue(ctx, conf.UserKey, user)
		for _, it := range items {
			if !it.AutoGrab {
				continue
			}
			if onlyKey != "" && it.Key != onlyKey {
				continue
			}
			if !force && it.LastChecked > 0 && now-it.LastChecked < 5*3600 {
				continue
			}
			if !force && checkedCount >= 10 {
				break
			}
			checkedCount++

			dstRoot := resolveRadarTargetDir(user, it.TargetDir)
			if dstRoot == "" {
				store.updateRadarItem(uid, it.Key, func(w *WatchlistItem) {
					w.LastChecked = now
					w.RadarState = "error"
					w.LastError = "未找到可写入的影视库目录"
				})
				continue
			}

			alt := strings.TrimSpace(it.Original)
			if alt == "" && it.ID > 0 {
				if d, dErr := posters().Details(ctx, it.Kind, it.ID); dErr == nil && d != nil {
					alt = strings.TrimSpace(d.Original)
				}
			}
			sctx, cancel := context.WithTimeout(actx, 15*time.Second)
			res, sErr := resourceSites().SearchWithAlt(sctx, it.Title, alt)
			cancel()
			if sErr != nil {
				store.updateRadarItem(uid, it.Key, func(w *WatchlistItem) {
					w.LastChecked = now
					w.LastError = sErr.Error()
				})
				continue
			}

			var best *ppeelist.ResourceHit
			bestScore := -1
			for i := range res.Items {
				sc := scoreLibraryRadarHit(it, res.Items[i])
				if sc > bestScore {
					bestScore = sc
					best = &res.Items[i]
				}
			}
			if best == nil || bestScore <= 0 {
				store.updateRadarItem(uid, it.Key, func(w *WatchlistItem) {
					w.LastChecked = now
					w.RadarState = "watching"
					w.LastError = ""
					if alt != "" && w.Original == "" {
						w.Original = alt
					}
				})
				if !force {
					time.Sleep(2 * time.Second)
				}
				continue
			}

			var grabErr error
			if best.Kind == "115" {
				_, handled, rErr := receiveShareLink(actx, dstRoot, best.URL)
				if !handled {
					grabErr = fmt.Errorf("未识别的 115 分享链接")
				} else {
					grabErr = rErr
				}
			} else {
				t, aErr := tool.AddURL(actx, &tool.AddURLArgs{URL: best.URL, DstDirPath: dstRoot, Tool: "115 Cloud"})
				if aErr != nil {
					grabErr = aErr
				} else {
					go waitAndWrap(actx, t, dstRoot, "", best.Title)
				}
			}

			if grabErr != nil {
				store.updateRadarItem(uid, it.Key, func(w *WatchlistItem) {
					w.LastChecked = now
					w.RadarState = "error"
					w.LastError = grabErr.Error()
				})
				log.Warnf("tgvio watchlist radar %s: %v", it.Title, grabErr)
				continue
			}

			store.updateRadarItem(uid, it.Key, func(w *WatchlistItem) {
				w.LastChecked = now
				w.AutoGrab = false
				w.RadarState = "grabbed"
				w.GrabbedTitle = best.Title
				w.GrabbedKind = best.Kind
				w.GrabbedAt = now
				w.LastError = ""
				if alt != "" && w.Original == "" {
					w.Original = alt
				}
			})
			summary := fmt.Sprintf("%s · %s", it.Title, best.Title)
			grabbed = append(grabbed, summary)
			log.Infof("tgvio watchlist radar grabbed (%s): %s", best.Kind, summary)

			if cfgN := notifier().Config(); cfgN.Enabled && cfgN.OnWishlist {
				go func(body string) {
					nctx, nCancel := context.WithTimeout(context.Background(), 12*time.Second)
					defer nCancel()
					_ = notifier().Send(nctx, "wishlist", "想看蹲守已命中入库", body)
				}(summary)
			}

			if !force {
				time.Sleep(2 * time.Second)
			}
		}
	}
	return grabbed, nil
}

func autoCheckWatchlistRadar(ctx context.Context) {
	radarCheckMu.Lock()
	if time.Since(lastRadarPatrolAt) < 6*time.Hour {
		radarCheckMu.Unlock()
		return
	}
	lastRadarPatrolAt = time.Now()
	radarCheckMu.Unlock()

	if _, err := patrolWatchlistRadar(ctx, 0, "", false); err != nil {
		log.Warnf("tgvio watchlist radar: %v", err)
	}
}
