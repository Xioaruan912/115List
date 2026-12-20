package handles

import (
	"context"
	"fmt"
	stdpath "path"
	"strings"
	"sync"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
)

func notifier() *ppeelist.NotifyStore { return ppeelist.Notifier(flags.DataDir) }

// PpeelistNotifyAdmin: GET/POST /api/admin/tgvio/notify
func PpeelistNotifyAdmin(c *gin.Context) {
	if c.Request.Method == "POST" {
		var patch ppeelist.NotifyPatch
		if err := c.ShouldBindJSON(&patch); err != nil {
			common.ErrorResp(c, err, 400)
			return
		}
		st, err := notifier().Update(patch)
		if err != nil {
			common.ErrorStrResp(c, err.Error(), 400)
			return
		}
		common.SuccessResp(c, st)
		return
	}
	common.SuccessResp(c, notifier().Status())
}

// PpeelistNotifyTest: POST /api/admin/tgvio/notify/test
func PpeelistNotifyTest(c *gin.Context) {
	if err := notifier().Send(c.Request.Context(), "test", "通知通道测试", "115List 消息推送连接正常"); err != nil {
		common.ErrorStrResp(c, err.Error(), 502)
		return
	}
	common.SuccessResp(c, gin.H{"ok": true})
}

var (
	notifyCooldownMu sync.Mutex
	autoSubCooldown  = map[string]time.Time{}
	orgNotifyCool    = map[string]time.Time{}
	healthAlertCool  = map[string]time.Time{}
	lastHealthCheck  time.Time
)

func hasMatchingSidecarSubtitle(video string, objs []model.Obj) bool {
	stem := strings.ToLower(videoStem(video))
	single := 0
	subCount := 0
	for _, o := range objs {
		if o.IsDir() {
			continue
		}
		n := o.GetName()
		if ppeelist.IsVideo(n) {
			single++
		} else if isLibrarySubExt(n) {
			subCount++
			if strings.HasPrefix(strings.ToLower(n), stem+".") {
				return true
			}
		}
	}
	return single == 1 && subCount > 0
}

// afterAutoOrganizeSuccess runs post-organize auto-subtitle matching (for non-private
// folders lacking Chinese subtitles) and dispatches a push notification when enabled.
func afterAutoOrganizeSuccess(ctx context.Context, finalDir string) {
	if finalDir == "" || isPrivateOrLockedRealPath(finalDir) || adultStore().Covers(finalDir) || shortsStore().Covers(finalDir) {
		return
	}
	cfg := notifier().Config()
	needSub := cfg.AutoSubtitle && subtitles().Enabled()
	needPush := cfg.Enabled && cfg.OnOrganize
	if !needSub && !needPush {
		return
	}

	subAdded := 0
	if needSub {
		notifyCooldownMu.Lock()
		lastSub, seenSub := autoSubCooldown[finalDir]
		canSub := !seenSub || time.Since(lastSub) > 6*time.Hour
		if canSub {
			autoSubCooldown[finalDir] = time.Now()
		}
		notifyCooldownMu.Unlock()
		if canSub {
			subAdded = autoMatchFolderSubtitles(ctx, finalDir)
		}
	}

	if needPush {
		notifyCooldownMu.Lock()
		lastPush, seenPush := orgNotifyCool[finalDir]
		canPush := !seenPush || time.Since(lastPush) > 30*time.Minute
		if canPush {
			orgNotifyCool[finalDir] = time.Now()
		}
		notifyCooldownMu.Unlock()
		if canPush {
			title := stdpath.Base(finalDir)
			body := title
			if subAdded > 0 {
				body = fmt.Sprintf("%s（已自动配齐 %d 份字幕）", title, subAdded)
			}
			go func(b string) {
				nctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
				defer cancel()
				if err := notifier().Send(nctx, "organize", "新片入库整理完成", b); err != nil {
					log.Warnf("tgvio notify organize: %v", err)
				}
			}(body)
		}
	}
}

func autoMatchFolderSubtitles(ctx context.Context, realDir string) int {
	objs, err := fs.List(ctx, realDir, &fs.ListArgs{NoLog: true})
	if err != nil {
		return 0
	}
	var missing []string
	var hasSubsSubdir bool
	for _, o := range objs {
		if o.IsDir() {
			low := strings.ToLower(o.GetName())
			if low == "subs" || low == "subtitles" || o.GetName() == "字幕" {
				hasSubsSubdir = true
			}
			continue
		}
		name := o.GetName()
		if ppeelist.IsMediaFile(name) && !strings.HasSuffix(strings.ToLower(name), ".iso") && !hasMatchingSidecarSubtitle(name, objs) {
			missing = append(missing, name)
		}
	}
	if len(missing) == 0 || hasSubsSubdir {
		return 0
	}

	dirBase := stdpath.Base(realDir)
	hints := subtitleHintsForPath(stdpath.Join(realDir, missing[0]), dirBase)
	sctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	results, err := subtitles().SearchWithHints(sctx, missing[0], dirBase, "", hints)
	cancel()
	if err != nil || len(results) == 0 {
		return 0
	}

	// Episode or multi-video directory: use season pack matcher across top 6 packs.
	defaultSeason := ppeelist.SeasonOf(dirBase)
	_, firstEp := ppeelist.ParseEpisode(missing[0])
	if len(missing) > 1 || firstEp > 0 {
		var bestRes *ppeelist.SubtitleResult
		var bestMatches []ppeelist.SeasonSubMatch
		scanned := 0
		for i := 0; i < len(results) && scanned < 6; i++ {
			if results[i].ID <= 0 {
				continue
			}
			if len(missing) > 1 {
				if _, candEp := ppeelist.ParseEpisode(results[i].Name + " " + results[i].Video); candEp > 0 {
					continue
				}
			}
			scanned++
			files, fErr := subtitles().Files(ctx, results[i].ID)
			if fErr != nil || len(files) == 0 {
				continue
			}
			matched := ppeelist.MatchSeasonSubtitles(missing, files, defaultSeason)
			if len(matched) > len(bestMatches) {
				cp := results[i]
				bestRes = &cp
				bestMatches = matched
				if len(matched) == len(missing) {
					break
				}
			}
		}
		if bestRes != nil && len(bestMatches) > 0 {
			saved, _, _, sErr := writeSeasonSubtitles(ctx, realDir, objs, bestRes.ID, bestRes.Lang, false, bestMatches)
			if sErr == nil {
				return len(saved)
			}
		}
		return 0
	}

	// Single movie: pick highest-ranked text subtitle from top 2 results.
	for i := 0; i < len(results) && i < 2; i++ {
		if results[i].ID <= 0 {
			continue
		}
		files, fErr := subtitles().Files(ctx, results[i].ID)
		if fErr != nil || len(files) == 0 {
			continue
		}
		bestFile := ""
		bestRank := -1
		for _, f := range files {
			ext := strings.ToLower(stdpath.Ext(f.Name))
			if !isTextSubExt(ext) {
				continue
			}
			rank := subtitleLangFormatRank(f.Name+" "+results[i].Lang, ext)
			if rank > bestRank {
				bestRank = rank
				bestFile = f.Name
			}
		}
		if bestFile == "" {
			continue
		}
		data, dErr := subtitles().Download(ctx, results[i].ID, bestFile)
		if dErr != nil || len(data) == 0 {
			continue
		}
		name := ppeelist.SubtitleName(missing[0], bestFile, results[i].Lang)
		if _, sErr := newSubtitleWriter(ctx, realDir, objs).save(name, data, false, false); sErr == nil {
			return 1
		}
	}
	return 0
}

func autoCheck115HealthAlert(ctx context.Context) {
	notifyCooldownMu.Lock()
	if time.Since(lastHealthCheck) < 30*time.Minute {
		notifyCooldownMu.Unlock()
		return
	}
	lastHealthCheck = time.Now()
	notifyCooldownMu.Unlock()

	cfg := notifier().Config()
	if !cfg.Enabled || !cfg.OnCookieAlert {
		return
	}
	var problems []string
	for _, st := range op.GetAllStorages() {
		s := st.GetStorage()
		if s == nil || s.Disabled || st.Config().Name != tgvioDrive {
			continue
		}
		if s.Status != op.WORK {
			problems = append(problems, fmt.Sprintf("%s（%s）", s.MountPath, s.Status))
		}
	}
	if breaker, ok := ppeelist.State()["115_breaker"].(map[string]any); ok {
		if open, _ := breaker["open"].(bool); open {
			problems = append(problems, "115 风控熔断器已触发，已自动暂停高频请求")
		}
	}
	if len(problems) == 0 {
		notifyCooldownMu.Lock()
		healthAlertCool = map[string]time.Time{}
		notifyCooldownMu.Unlock()
		return
	}
	key := strings.Join(problems, "|")
	notifyCooldownMu.Lock()
	last, ok := healthAlertCool[key]
	shouldSend := !ok || time.Since(last) > 12*time.Hour
	if shouldSend {
		healthAlertCool[key] = time.Now()
	}
	notifyCooldownMu.Unlock()
	if shouldSend {
		if err := notifier().Send(ctx, "cookie_alert", "115 网盘状态异常预警", strings.Join(problems, "；")); err != nil {
			log.Warnf("tgvio notify 115 health: %v", err)
		}
	}
}
