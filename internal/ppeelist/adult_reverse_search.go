package ppeelist

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"regexp"
	"strings"
	"sync"
	"time"
)

const (
	avscanBuiltinURL     = "https://avscan.cc/search"
	maxReverseImageBytes = 8 << 20
)

// AdultReverseFrame is one matched video frame returned by reverse image search.
type AdultReverseFrame struct {
	ImageName    string  `json:"image_name"`
	Similarity   float64 `json:"similarity"`
	Timestamp    string  `json:"timestamp,omitempty"`
	ThumbnailURL string  `json:"thumbnail_url,omitempty"`
}

// AdultReverseCandidate is one matched release code from reverse image search.
type AdultReverseCandidate struct {
	VideoCode  string              `json:"video_code"`
	Similarity float64             `json:"similarity"`
	InLibrary  bool                `json:"in_library"`
	Frames     []AdultReverseFrame `json:"frames,omitempty"`
}

type reverseSearchCacheEntry struct {
	items []AdultReverseCandidate
	at    time.Time
}

var (
	reverseSearchMu    sync.Mutex
	reverseSearchCache = map[string]reverseSearchCacheEntry{}
	reReverseTimestamp = regexp.MustCompile(`^\d{2}:\d{2}(:\d{2})?$`)
)

// detectAdultImageFormat checks JPEG/PNG/WEBP magic bytes without trusting filename or headers.
func detectAdultImageFormat(b []byte) (string, bool) {
	if len(b) >= 3 && b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF {
		return "image/jpeg", true
	}
	if len(b) >= 8 && b[0] == 0x89 && b[1] == 'P' && b[2] == 'N' && b[3] == 'G' && b[4] == 0x0D && b[5] == 0x0A && b[6] == 0x1A && b[7] == 0x0A {
		return "image/png", true
	}
	if len(b) >= 12 && string(b[:4]) == "RIFF" && string(b[8:12]) == "WEBP" {
		return "image/webp", true
	}
	return "", false
}

func reverseFrameBase(name string) string {
	last := name
	if i := strings.LastIndex(last, "/"); i >= 0 {
		last = last[i+1:]
	}
	if i := strings.LastIndex(last, "."); i >= 0 {
		last = last[:i]
	}
	return last
}

func deriveReverseTimestamp(base string) string {
	idx := strings.LastIndex(base, "_")
	if idx < 0 || idx == len(base)-1 {
		return ""
	}
	cand := strings.ReplaceAll(base[idx+1:], "-", ":")
	if reReverseTimestamp.MatchString(cand) {
		return cand
	}
	return ""
}

// ReverseSearchImage uploads a raw JPEG/PNG/WEBP image to AVScan to identify candidate
// release codes and matched frame timestamps, marking any codes already in the library.
func (s *AdultStore) ReverseSearchImage(ctx context.Context, raw []byte) ([]AdultReverseCandidate, error) {
	return s.reverseSearchImageWithEndpoint(ctx, raw, avscanBuiltinURL)
}

func (s *AdultStore) reverseSearchImageWithEndpoint(ctx context.Context, raw []byte, endpoint string) ([]AdultReverseCandidate, error) {
	if len(raw) < 12 || len(raw) > maxReverseImageBytes {
		return nil, fmt.Errorf("图片大小需在 12B 到 8MB 之间")
	}
	mimeType, ok := detectAdultImageFormat(raw)
	if !ok {
		return nil, fmt.Errorf("仅支持 JPEG、PNG 或 WEBP 格式图片")
	}

	sum := sha256.Sum256(raw)
	cacheKey := endpoint + "|" + hex.EncodeToString(sum[:])

	markOwned := func(in []AdultReverseCandidate) []AdultReverseCandidate {
		owned := map[string]bool{}
		for _, it := range s.Library() {
			if it.Code != "" {
				owned[strings.ToUpper(it.Code)] = true
			}
		}
		out := make([]AdultReverseCandidate, len(in))
		for i, c := range in {
			c.InLibrary = owned[strings.ToUpper(c.VideoCode)]
			out[i] = c
		}
		return out
	}

	reverseSearchMu.Lock()
	if hit, found := reverseSearchCache[cacheKey]; found && time.Since(hit.at) < 30*time.Minute {
		reverseSearchMu.Unlock()
		return markOwned(hit.items), nil
	}
	reverseSearchMu.Unlock()

	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	hdr := make(textproto.MIMEHeader)
	hdr.Set("Content-Disposition", `form-data; name="file"; filename="f.jpg"`)
	hdr.Set("Content-Type", mimeType)
	part, err := mw.CreatePart(hdr)
	if err != nil {
		return nil, err
	}
	if _, err := part.Write(raw); err != nil {
		return nil, err
	}
	if err := mw.Close(); err != nil {
		return nil, err
	}

	reqCtx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, endpoint, &buf)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set("User-Agent", javdbWebUserAgent)

	resp, err := s.httpClient().Do(req)
	if err != nil {
		return nil, fmt.Errorf("以图搜番请求失败: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusTooManyRequests {
		return nil, fmt.Errorf("以图搜番请求过于频繁，请稍后再试")
	}
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		return nil, fmt.Errorf("以图搜番服务返回 HTTP %d", resp.StatusCode)
	}
	var wire struct {
		Results []struct {
			VideoCode      string  `json:"video_code"`
			BestSimilarity float64 `json:"best_similarity"`
			Frames         []struct {
				ImageName    string  `json:"image_name"`
				Similarity   float64 `json:"similarity"`
				Timestamp    string  `json:"timestamp"`
				ThumbnailURL string  `json:"thumbnail_url"`
			} `json:"frames"`
		} `json:"results"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 2<<20)).Decode(&wire); err != nil {
		return nil, fmt.Errorf("解析识图结果失败: %w", err)
	}
	cands := make([]AdultReverseCandidate, 0, len(wire.Results))
	for _, r := range wire.Results {
		code := strings.ToUpper(strings.TrimSpace(r.VideoCode))
		if code == "" {
			continue
		}
		frames := make([]AdultReverseFrame, 0, len(r.Frames))
		for _, f := range r.Frames {
			base := reverseFrameBase(f.ImageName)
			ts := strings.TrimSpace(f.Timestamp)
			if ts == "" {
				ts = deriveReverseTimestamp(base)
			}
			thumb := strings.TrimSpace(f.ThumbnailURL)
			if thumb == "" && base != "" {
				thumb = "https://avscan.cc/thumb/" + code + "/" + base + ".webp"
			}
			frames = append(frames, AdultReverseFrame{
				ImageName:    f.ImageName,
				Similarity:   f.Similarity,
				Timestamp:    ts,
				ThumbnailURL: thumb,
			})
		}
		cands = append(cands, AdultReverseCandidate{
			VideoCode:  code,
			Similarity: r.BestSimilarity,
			Frames:     frames,
		})
	}

	reverseSearchMu.Lock()
	if len(reverseSearchCache) > 64 {
		reverseSearchCache = map[string]reverseSearchCacheEntry{}
	}
	reverseSearchCache[cacheKey] = reverseSearchCacheEntry{items: cands, at: time.Now()}
	reverseSearchMu.Unlock()

	return markOwned(cands), nil
}
