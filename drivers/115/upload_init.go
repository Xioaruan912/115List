package _115

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/OpenListTeam/OpenList/v4/internal/errs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/pkg/utils"
	driver115 "github.com/SheltonZhu/115driver/pkg/driver"
)

// Decode each response independently. A follow-up must not inherit the
// previous challenge's status, range or upload parameters.
func parseUploadInit(data []byte) (*driver115.UploadInitResp, error) {
	var result struct {
		driver115.UploadInitResp
		State *bool               `json:"state"`
		Errno driver115.StringInt `json:"errno"`
	}
	if err := json.Unmarshal(data, &result); err != nil {
		return nil, fmt.Errorf("%w: 115 upload init invalid fields", errs.UploadResultUnknown)
	}
	if result.ErrorCode != 0 && result.ErrorCode != 701 {
		return nil, fmt.Errorf("115 upload init rejected (code=%d): %w", result.ErrorCode, driver115.GetErr(result.ErrorCode))
	}
	if result.Status < 0 || result.Errno != 0 || (result.State != nil && !*result.State) {
		return nil, fmt.Errorf("115 upload init rejected (status=%d errno=%d)", result.Status, result.Errno)
	}
	if result.Status == 7 {
		if result.SignKey == "" || result.SignCheck == "" {
			return nil, fmt.Errorf("115 upload init incomplete challenge")
		}
		return &result.UploadInitResp, nil
	}
	if _, err := result.Ok(); err != nil {
		return nil, fmt.Errorf("%w: 115 upload init unexpected status=%d code=%d", errs.UploadResultUnknown, result.Status, result.ErrorCode)
	}
	return &result.UploadInitResp, nil
}

// An init POST may itself have created the file. Do not replay the POST or
// consume the stream again. Only a fresh, unambiguous read can confirm it.
func (d *Pan115) verifyUpload(ctx context.Context, dirID, name string, size int64, hash string, cause error) (model.Obj, error) {
	ctx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if dirID == "" || size < 0 || len(hash) != utils.SHA1.Width || guard.open() {
		return nil, cause
	}
	for attempt := 0; attempt < 2; attempt++ {
		if attempt > 0 && !partRetryWait(ctx, 1) {
			break
		}
		if guard.open() || d.WaitLimit(ctx) != nil {
			break
		}
		req := d.client.Client.R().SetContext(ctx).ForceContentType("application/json;charset=UTF-8")
		page, err := driver115.GetFiles(req, dirID, driver115.WithLimit(driver115.MaxDirPageLimit))
		if err != nil || ctx.Err() != nil {
			break
		}
		if obj := verifiedUpload(page, dirID, name, size, hash); obj != nil {
			ppeelist.Inc("115_upload_init_verified")
			return obj, nil
		}
		if !completeUploadDirectory(page, dirID) {
			break
		}
	}
	return nil, fmt.Errorf("%w; destination not confirmed", cause)
}

func completeUploadDirectory(page *driver115.FileListResp, dirID string) bool {
	return page != nil && page.State && string(page.CategoryID) == dirID && page.Offset == 0 && page.Count == len(page.Files)
}

func verifiedUpload(page *driver115.FileListResp, dirID, name string, size int64, hash string) *FileObj {
	if !completeUploadDirectory(page, dirID) || len(hash) != utils.SHA1.Width {
		return nil
	}
	var match *driver115.FileInfo
	for i := range page.Files {
		row := &page.Files[i]
		if row.Name != name {
			continue
		}
		if match != nil || row.FileID == "" || string(row.CategoryID) != dirID || int64(row.Size) != size || !strings.EqualFold(row.Sha1, hash) {
			return nil
		}
		match = row
	}
	if match == nil {
		return nil
	}
	obj := &FileObj{}
	obj.From(match)
	return obj
}
