package handles

import (
	"context"
	"errors"
	"fmt"

	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/task"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/gin-gonic/gin"
)

type moveCopyStatus string

const (
	moveCopyCompleted       moveCopyStatus = "completed"
	moveCopyQueued          moveCopyStatus = "queued"
	moveCopySkippedConflict moveCopyStatus = "skipped_conflict"
	moveCopyUncertain       moveCopyStatus = "uncertain"
	moveCopyUnattempted     moveCopyStatus = "unattempted"
	moveCopyCopyRequired    moveCopyStatus = "copy_required"
)

type moveCopyReceiptItem struct {
	Name   string         `json:"name"`
	Status moveCopyStatus `json:"status"`
	TaskID string         `json:"task_id,omitempty"`
}

type moveCopyReceipt struct {
	Version int                   `json:"version"`
	Items   []moveCopyReceiptItem `json:"items"`
}

func newMoveCopyReceipt(req MoveCopyReq) *moveCopyReceipt {
	if req.ReceiptVersion != 1 {
		return nil
	}
	items := make([]moveCopyReceiptItem, len(req.Names))
	for i, name := range req.Names {
		items[i] = moveCopyReceiptItem{Name: name, Status: moveCopyUnattempted}
	}
	return &moveCopyReceipt{Version: 1, Items: items}
}

func (receipt *moveCopyReceipt) skipConflict(index int) {
	if receipt != nil {
		receipt.Items[index].Status = moveCopySkippedConflict
	}
}

type moveCopyFunc func(ctx context.Context, src, dst string, skipHook ...bool) (task.TaskExtensionInfo, error)

// allowMoveBatch detects known unsupported items before mutating other rows.
func allowMoveBatch(c *gin.Context, paths []string, dst string, receipt *moveCopyReceipt) bool {
	blocked := false
	for i, path := range paths {
		if path == "" {
			continue
		}
		if err := fs.CheckNativeMove(path, dst); err != nil {
			if !errors.Is(err, errs.MoveRequiresCopy) {
				common.ErrorResp(c, err, 500)
				return false
			}
			if receipt == nil {
				common.ErrorResp(c, errs.MoveRequiresCopy, 409)
				return false
			}
			receipt.Items[i].Status = moveCopyCopyRequired
			blocked = true
		}
	}
	if blocked {
		common.SuccessResp(c, gin.H{"receipt": receipt})
	}
	return !blocked
}

func runMoveCopy(c *gin.Context, action string, paths []string, dst string, receipt *moveCopyReceipt, transfer moveCopyFunc) {
	var addedTasks []task.TaskExtensionInfo
	for i, path := range paths {
		if path == "" {
			continue
		}
		t, err := transfer(c.Request.Context(), path, dst, len(paths) > i+1)
		copyRequired := action == "move" && errors.Is(err, errs.MoveRequiresCopy)
		if receipt != nil {
			item := &receipt.Items[i]
			if err != nil {
				item.Status = moveCopyUncertain
				if copyRequired {
					item.Status = moveCopyCopyRequired
				}
				// A driver can report an error after doing some work. Do not
				// describe that item as failed safely or as successful.
				for j := i + 1; j < len(receipt.Items); j++ {
					receipt.Items[j].Status = moveCopyUnattempted
				}
				break
			}
			// fs.Move/Copy/Merge return nil for a successful synchronous
			// transfer. The task manager assigns IDs before returning tasks.
			if t == nil {
				item.Status = moveCopyCompleted
			} else if id := t.GetID(); id != "" {
				item.Status = moveCopyQueued
				item.TaskID = id
			} else {
				item.Status = moveCopyUncertain
			}
			continue
		}

		// Preserve the old stop-on-error and task response for callers who
		// have not opted in to receipts.
		if t != nil {
			addedTasks = append(addedTasks, t)
		}
		if err != nil {
			// Only the preflight path can promise that no row ran.
			common.ErrorResp(c, err, 500)
			return
		}
	}
	if receipt != nil {
		common.SuccessResp(c, gin.H{"receipt": receipt})
		return
	}
	if len(addedTasks) > 0 {
		common.SuccessResp(c, gin.H{
			"message": fmt.Sprintf("Successfully created %d %s task(s)", len(addedTasks), action),
			"tasks":   getTaskInfos(addedTasks),
		})
		return
	}
	message := "Move operations completed immediately"
	if action == "copy" {
		message = "Copy operations completed immediately"
	}
	common.SuccessResp(c, gin.H{"message": message})
}
