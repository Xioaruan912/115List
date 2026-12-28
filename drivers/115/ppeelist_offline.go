package _115

import (
	"context"
	"encoding/base32"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"

	driver115 "github.com/SheltonZhu/115driver/pkg/driver"
)

// Adding offline tasks. The SDK posts to lixianssp with its own m115
// encryption, which 115 now answers with a bare "decode fail!", and it read
// only the info hashes, so a refused link came back as an empty hash with no
// error. This uses the endpoint 115's web page uses (a sign from the offline
// space call, then one plain form per link) and keeps 115's answer for every link.

type offlineAdded struct {
	State    bool   `json:"state"`
	Errcode  int    `json:"errcode"`
	Errno    int    `json:"errno"`
	ErrorMsg string `json:"error_msg"`
	InfoHash string `json:"info_hash"`
	URL      string `json:"url"`
}

// 115 answers 10008 for a link already in the list; the existing task is the one to follow.
const offlineTaskExists = 10008

var (
	reMagnetBTIH = regexp.MustCompile(`(?i)(?:^|[?&])xt=urn:btih:([0-9a-f]{40}|[a-z2-7]{32})(?:$|&|#|\s)`)
	reBareHex40  = regexp.MustCompile(`(?i)^[0-9a-f]{40}$`)
)

func extractMagnetBTIH(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if reBareHex40.MatchString(s) {
		return strings.ToLower(s)
	}
	m := reMagnetBTIH.FindStringSubmatch(s)
	if len(m) < 2 {
		return ""
	}
	token := m[1]
	if len(token) == 40 {
		return strings.ToLower(token)
	}
	if len(token) == 32 {
		dec, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(strings.ToUpper(token))
		if err == nil && len(dec) == 20 {
			return hex.EncodeToString(dec)
		}
	}
	return ""
}

func (a offlineAdded) isTaskExists() bool {
	return a.Errcode == offlineTaskExists || a.Errno == offlineTaskExists
}

func (a offlineAdded) err() error {
	code := a.Errcode
	if code == 0 {
		code = a.Errno
	}
	msg := strings.TrimSpace(a.ErrorMsg)
	if msg == "" {
		msg = "115 refused the link"
	}
	return fmt.Errorf("115 offline download: %s (code %d)", msg, code)
}

// offlineHash is the task hash of a link from 115's answer, or the reason it was refused.
// When 115 answers 10008 (task already exists) without echoing info_hash, fall back to
// extracting the BitTorrent info-hash from answer.URL or the submitted magnet URI.
func offlineHash(answer offlineAdded, fallbackURI ...string) (string, error) {
	exists := answer.isTaskExists()
	if !answer.State && !exists {
		return "", answer.err()
	}
	hash := strings.TrimSpace(answer.InfoHash)
	if hash == "" && exists {
		hash = extractMagnetBTIH(answer.URL)
		for _, u := range fallbackURI {
			if hash != "" {
				break
			}
			hash = extractMagnetBTIH(u)
		}
	}
	if hash == "" {
		return "", answer.err()
	}
	if reBareHex40.MatchString(hash) {
		hash = strings.ToLower(hash)
	}
	return hash, nil
}

const (
	offlineSpaceURL = "https://115.com/"
	offlineAddURL   = "https://115.com/web/lixian/?ct=lixian&ac=add_task_url"
)

type offlineSpace struct {
	State bool   `json:"state"`
	Sign  string `json:"sign"`
	Time  int64  `json:"time"`
}

func (d *Pan115) postOfflineTaskURL(ctx context.Context, space offlineSpace, uri, dirID string) (offlineAdded, error) {
	if err := d.WaitLimit(ctx); err != nil {
		return offlineAdded{}, err
	}
	resp, err := d.client.NewRequest().SetContext(ctx).
		SetFormData(map[string]string{
			"url":        uri,
			"wp_path_id": dirID,
			"uid":        strconv.FormatInt(d.client.UserID, 10),
			"sign":       space.Sign,
			"time":       strconv.FormatInt(space.Time, 10),
		}).
		Post(offlineAddURL)
	if err != nil {
		return offlineAdded{}, err
	}
	var answer offlineAdded
	if err := json.Unmarshal(resp.Body(), &answer); err != nil {
		return offlineAdded{}, fmt.Errorf("115 offline download: unreadable answer (HTTP %d)", resp.StatusCode())
	}
	return answer, nil
}

func (d *Pan115) addOfflineTasks(ctx context.Context, uris []string, dirID string) ([]string, error) {
	if len(uris) == 0 {
		return nil, nil
	}
	if err := d.WaitLimit(ctx); err != nil {
		return nil, err
	}
	if d.client.UserID <= 0 {
		user, err := d.client.GetUser()
		if err != nil {
			return nil, err
		}
		d.client.UserID = user.UserID
	}
	var space offlineSpace
	resp, err := d.client.NewRequest().SetContext(ctx).
		SetQueryParams(map[string]string{"ct": "offline", "ac": "space", "_": driver115.Now().String()}).
		Get(offlineSpaceURL)
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(resp.Body(), &space); err != nil || !space.State || space.Sign == "" {
		return nil, fmt.Errorf("115 offline download: no sign from 115 (HTTP %d)", resp.StatusCode())
	}
	hashes := make([]string, 0, len(uris))
	for _, uri := range uris {
		answer, err := d.postOfflineTaskURL(ctx, space, uri, dirID)
		if err != nil {
			return nil, err
		}
		hash, err := offlineHash(answer, uri)
		if err != nil {
			return nil, err
		}
		if answer.isTaskExists() {
			hash, err = d.resolveOfflineDuplicate(ctx, space, uri, dirID, hash)
			if err != nil {
				return nil, err
			}
		}
		hashes = append(hashes, hash)
	}
	return hashes, nil
}

const maxOfflineTaskScanPages int64 = 8

// FindOfflineTask searches 115's offline task list across up to maxOfflineTaskScanPages
// pages, starting with page 0 (page 1) and continuing from page 2 only when needed.
func (d *Pan115) FindOfflineTask(ctx context.Context, hash string) (*driver115.OfflineTask, error) {
	target := strings.TrimSpace(hash)
	if target == "" {
		return nil, nil
	}
	if err := d.WaitLimit(ctx); err != nil {
		return nil, err
	}
	resp, err := d.client.ListOfflineTask(0)
	if err != nil {
		return nil, err
	}
	for _, task := range resp.Tasks {
		if task != nil && strings.EqualFold(task.InfoHash, target) {
			return task, nil
		}
	}
	maxPage := resp.PageCount
	if maxPage > maxOfflineTaskScanPages {
		maxPage = maxOfflineTaskScanPages
	}
	for page := int64(2); page <= maxPage; page++ {
		if err := d.WaitLimit(ctx); err != nil {
			return nil, err
		}
		nextResp, err := d.client.ListOfflineTask(page)
		if err != nil {
			return nil, err
		}
		for _, task := range nextResp.Tasks {
			if task != nil && strings.EqualFold(task.InfoHash, target) {
				return task, nil
			}
		}
	}
	return nil, nil
}

// Only a confirmed failed task or a completed task at a different destination
// can be replaced. A removed queue entry is never proof of a successful retry.
func (d *Pan115) resolveOfflineDuplicate(ctx context.Context, space offlineSpace, uri, dirID, hash string) (string, error) {
	task, err := d.FindOfflineTask(ctx, hash)
	if err != nil {
		return "", fmt.Errorf("115 offline: verify duplicate: %w", err)
	}
	if task == nil {
		return "", fmt.Errorf("115 offline: duplicate not found in task list")
	}
	if task.IsDone() {
		if task.DirId == "" || dirID == "" {
			return "", fmt.Errorf("115 offline: cannot verify completed task destination")
		}
		if task.DirId == dirID {
			return task.InfoHash, nil
		}
	} else if task.IsTodo() || task.IsRunning() {
		if task.DirId != "" && dirID != "" && task.DirId != dirID {
			return "", fmt.Errorf("115 offline: active task already downloading to another directory")
		}
		return task.InfoHash, nil
	} else if !task.IsFailed() {
		return "", fmt.Errorf("115 offline: unexpected duplicate status %d", task.Status)
	}
	if err := d.WaitLimit(ctx); err != nil {
		return "", err
	}
	if err := d.DeleteOfflineTasks(ctx, []string{task.InfoHash}, false); err != nil {
		return "", fmt.Errorf("115 offline: remove stale queue entry: %w", err)
	}
	retry, err := d.postOfflineTaskURL(ctx, space, uri, dirID)
	if err != nil {
		return "", fmt.Errorf("115 offline: retry: %w", err)
	}
	if retry.isTaskExists() {
		return "", fmt.Errorf("115 offline: duplicate persists after retry")
	}
	return offlineHash(retry, uri)
}
