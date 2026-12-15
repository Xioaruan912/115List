package handles

import (
	"strings"
	"time"

	_115 "github.com/OpenListTeam/OpenList/v4/drivers/115"
	"github.com/OpenListTeam/OpenList/v4/internal/op"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
)

// TGVIO: 115's cloud download keeps a record of every task, finished or failed,
// and answers "任务已存在" (10008) when the same link is added again — so
// deleting a folder and downloading it once more does nothing. Cleaning those
// records (without touching the files) lets the download run again.

type offlineCleanReq struct {
	// All also removes records 115 still has queued or running; by default only
	// finished and failed ones go.
	All bool `json:"all"`
	// Hashes, when non-empty, removes only the matching info_hash tasks
	// (including queued or running ones) for deterministic per-job Undo.
	Hashes []string `json:"hashes"`
}

func normalizeOfflineHashes(raw []string) map[string]struct{} {
	if len(raw) == 0 {
		return nil
	}
	out := make(map[string]struct{}, len(raw))
	for _, h := range raw {
		norm := strings.ToLower(strings.TrimSpace(h))
		if norm != "" {
			out[norm] = struct{}{}
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// PpeelistOfflineClean: POST /api/admin/tgvio/offline/clean {all, hashes}
func PpeelistOfflineClean(c *gin.Context) {
	var req offlineCleanReq
	_ = c.ShouldBindJSON(&req)
	targetSet := normalizeOfflineHashes(req.Hashes)
	ctx := c.Request.Context()
	removed, kept, failed, drives := 0, 0, 0, 0
	var lastKept []string
	for _, storage := range op.GetAllStorages() {
		pan, ok := storage.(*_115.Pan115)
		if !ok {
			continue
		}
		drives++
		// 115 deletes asynchronously and lists one page: a round can reveal the
		// next, so keep going while something is still being removed.
		for round := 0; round < 6; round++ {
			tasks, err := pan.OfflineList(ctx)
			if err != nil {
				log.Warnf("tgvio offline clean: list %s: %v", pan.GetStorage().MountPath, err)
				failed++
				break
			}
			hashes := make([]string, 0, len(tasks))
			keptNow := 0
			for _, task := range tasks {
				if task.InfoHash == "" {
					continue
				}
				if len(targetSet) > 0 {
					if _, matched := targetSet[strings.ToLower(strings.TrimSpace(task.InfoHash))]; !matched {
						continue
					}
					hashes = append(hashes, task.InfoHash)
					continue
				}
				if !req.All && !task.IsDone() && !task.IsFailed() {
					keptNow++
					if len(lastKept) < 8 {
						lastKept = append(lastKept, task.Name+"（"+task.GetStatus()+"）")
					}
					continue
				}
				hashes = append(hashes, task.InfoHash)
			}
			if round == 0 {
				kept += keptNow
			}
			if len(hashes) == 0 {
				break
			}
			if err := pan.DeleteOfflineTasks(ctx, hashes, false); err != nil {
				log.Warnf("tgvio offline clean: delete %s: %v", pan.GetStorage().MountPath, err)
				failed++
				break
			}
			removed += len(hashes)
			time.Sleep(300 * time.Millisecond)
		}
	}
	common.SuccessResp(c, gin.H{"removed": removed, "kept": kept, "drives": drives, "failed": failed, "keptNames": lastKept})
}

type offlineStatusReq struct {
	Hashes []string `json:"hashes"`
}

type offlineStatusItem struct {
	InfoHash string  `json:"info_hash"`
	Name     string  `json:"name"`
	Size     int64   `json:"size"`
	Peers    int64   `json:"peers"`
	Rate     float64 `json:"rate"`
	Percent  float64 `json:"percent"`
	Status   string  `json:"status"`
	Done     bool    `json:"done"`
	Failed   bool    `json:"failed"`
	Running  bool    `json:"running"`
}

// PpeelistOfflineStatus: POST /api/admin/tgvio/offline/status {hashes}
// Reads Pan115 offline task status once per 115 drive so TGVIO can report
// instant completions or 0% dead-seed warnings without polling 115 aggressively.
func PpeelistOfflineStatus(c *gin.Context) {
	var req offlineStatusReq
	_ = c.ShouldBindJSON(&req)
	targetSet := normalizeOfflineHashes(req.Hashes)
	ctx := c.Request.Context()
	items := make([]offlineStatusItem, 0)
	seen := make(map[string]struct{})
	drives, failed := 0, 0
	for _, storage := range op.GetAllStorages() {
		pan, ok := storage.(*_115.Pan115)
		if !ok {
			continue
		}
		drives++
		tasks, err := pan.OfflineList(ctx)
		if err != nil {
			log.Warnf("tgvio offline status: list %s: %v", pan.GetStorage().MountPath, err)
			failed++
			continue
		}
		for _, task := range tasks {
			norm := strings.ToLower(strings.TrimSpace(task.InfoHash))
			if norm == "" {
				continue
			}
			if _, dup := seen[norm]; dup {
				continue
			}
			if len(targetSet) > 0 {
				if _, matched := targetSet[norm]; !matched {
					continue
				}
			} else if len(items) >= 50 {
				break
			}
			seen[norm] = struct{}{}
			items = append(items, offlineStatusItem{
				InfoHash: norm,
				Name:     task.Name,
				Size:     task.Size,
				Peers:    task.Peers,
				Rate:     task.RateDownload,
				Percent:  task.Percent,
				Status:   task.GetStatus(),
				Done:     task.IsDone(),
				Failed:   task.IsFailed(),
				Running:  task.IsRunning(),
			})
		}
	}
	common.SuccessResp(c, gin.H{"tasks": items, "drives": drives, "failed": failed})
}
