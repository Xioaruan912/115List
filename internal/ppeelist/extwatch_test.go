package ppeelist

import (
	"fmt"
	"path/filepath"
	"testing"
	"time"
)

func TestExtWatchSenPlayerSubtitleFastConfirmAndSequentialDone(t *testing.T) {
	now := time.Date(2026, 12, 29, 12, 0, 0, 0, time.UTC)
	var commits []struct {
		user uint
		path string
		e    WatchEntry
	}
	tr := NewExtWatchTracker(func(userID uint, realPath string, entry WatchEntry) {
		commits = append(commits, struct {
			user uint
			path string
			e    WatchEntry
		}{user: userID, path: realPath, e: entry})
	})
	tr.UseTimers(false)
	tr.SetClock(func() time.Time { return now })

	dir := "/115/影视库/黑色五叶草 (2017)/黑色五叶草 第一季 (2017)"
	ep1 := dir + "/黑色五叶草 - S01E01 - 亚斯塔与尤诺.mkv"
	ep2 := dir + "/黑色五叶草 - S01E02 - 少年的誓言.mkv"
	ep3 := dir + "/黑色五叶草 - S01E03 - 王都.mkv"

	// Open S01E01 via SenPlayer, then fetch matching .ass subtitle 3s later -> immediate confirm.
	tr.ObserveVideo(ExtWatchEvent{
		UserID: 1, IP: "203.0.113.10", RealPath: ep1, FileSize: 900 << 20,
		UA: "SenPlayer/6.4.3", DurationSec: 1440, SeriesKey: "tv:73223", Season: 1, Episode: 1, FromDavOrRelay: true,
	})
	if len(commits) != 0 {
		t.Fatalf("expected dwell confirmation before subtitle fetch, got %d commits", len(commits))
	}
	now = now.Add(3 * time.Second)
	tr.ObserveSubtitle(1, "203.0.113.10", dir+"/黑色五叶草 - S01E01 - 亚斯塔与尤诺.sc.ass")
	if len(commits) != 1 || commits[0].path != ep1 || commits[0].e.Via != "SenPlayer" || !commits[0].e.Approx || commits[0].e.Done {
		t.Fatalf("unexpected commit after subtitle confirm: %+v", commits)
	}

	// 10 minutes later switch to S01E02 -> wait dwell -> S01E01 promoted to Done!
	now = now.Add(10 * time.Minute)
	tr.ObserveVideo(ExtWatchEvent{
		UserID: 1, IP: "203.0.113.10", RealPath: ep2, FileSize: 900 << 20,
		UA: "SenPlayer/6.4.3", DurationSec: 1440, SeriesKey: "tv:73223", Season: 1, Episode: 2, FromDavOrRelay: true,
	})
	now = now.Add(5 * time.Second)
	tr.ObserveSubtitle(1, "203.0.113.10", dir+"/黑色五叶草 - S01E02 - 少年的誓言.sc.ass")
	if len(commits) != 3 {
		t.Fatalf("expected ep1 done + ep2 start commits, got %+v", commits)
	}
	if commits[1].path != ep1 || !commits[1].e.Done || commits[1].e.Approx {
		t.Fatalf("expected ep1 marked Done (exact), got %+v", commits[1])
	}
	if commits[2].path != ep2 || commits[2].e.Done || !commits[2].e.Approx {
		t.Fatalf("expected ep2 started (approx), got %+v", commits[2])
	}

	// 12 minutes later open S01E03 with no subtitle -> dwell confirms after 45s.
	now = now.Add(12 * time.Minute)
	tr.ObserveVideo(ExtWatchEvent{
		UserID: 1, IP: "203.0.113.10", RealPath: ep3, FileSize: 900 << 20,
		UA: "SenPlayer/6.4.3", DurationSec: 1440, SeriesKey: "tv:73223", Season: 1, Episode: 3, FromDavOrRelay: true,
	})
	now = now.Add(44 * time.Second)
	tr.FlushDue()
	if len(commits) != 3 {
		t.Fatalf("expected no confirm before 45s, got %+v", commits)
	}
	now = now.Add(2 * time.Second)
	tr.FlushDue()
	if len(commits) != 5 || commits[3].path != ep2 || !commits[3].e.Done || commits[4].path != ep3 {
		t.Fatalf("expected ep2 done + ep3 start after dwell, got %+v", commits)
	}
}

func TestExtWatchSuppressesVidHubLavfScraperBurst(t *testing.T) {
	now := time.Date(2026, 12, 29, 12, 0, 0, 0, time.UTC)
	var commits int
	tr := NewExtWatchTracker(func(userID uint, realPath string, entry WatchEntry) {
		commits++
	})
	tr.UseTimers(false)
	tr.SetClock(func() time.Time { return now })

	// Auth lease from VidHub PROPFIND allows attributing Lavf /d/ requests.
	tr.RecordAuthLease("203.0.113.10", "/115/影视库/葬送的芙莉莲 (2023)", 1, "VidHub")
	uid, hint, ok := tr.ResolveLease("203.0.113.10", "/115/影视库/葬送的芙莉莲 (2023)/葬送的芙莉莲 - S02E03.mkv")
	if !ok || uid != 1 || hint != "VidHub" {
		t.Fatalf("expected lease resolution, got uid=%d hint=%q ok=%v", uid, hint, ok)
	}
	if _, _, ok := tr.ResolveLease("198.51.100.99", "/115/影视库/葬送的芙莉莲 (2023)/葬送的芙莉莲 - S02E03.mkv"); ok {
		t.Fatalf("different IP must not inherit auth lease")
	}

	// Simulate 15 episodes fetched by Lavf within 60 seconds (like live nginx log).
	for i := 1; i <= 15; i++ {
		tr.ObserveVideo(ExtWatchEvent{
			UserID:      1,
			IP:          "203.0.113.10",
			RealPath:    fmt.Sprintf("/115/影视库/葬送的芙莉莲 (2023)/葬送的芙莉莲 - S02E%02d.mkv", i),
			FileSize:    1 << 30,
			UA:          "Lavf/62.3.100",
			ViaHint:     "VidHub",
			DurationSec: 1440,
		})
		now = now.Add(3 * time.Second)
	}
	// Advance far past dwell time; even the 15th file must stay suppressed.
	now = now.Add(2 * time.Minute)
	tr.FlushDue()
	if commits != 0 {
		t.Fatalf("expected 0 commits for scraper burst, got %d", commits)
	}

	// After cooldown, a single real playback confirms cleanly.
	tr.ObserveVideo(ExtWatchEvent{
		UserID:      1,
		IP:          "203.0.113.10",
		RealPath:    "/115/影视库/葬送的芙莉莲 (2023)/葬送的芙莉莲 - S02E03.mkv",
		FileSize:    1 << 30,
		UA:          "Lavf/62.3.100",
		ViaHint:     "VidHub",
		DurationSec: 1440,
	})
	now = now.Add(50 * time.Second)
	tr.FlushDue()
	if commits != 1 {
		t.Fatalf("expected 1 commit after cooldown, got %d", commits)
	}
}

func TestExtWatchIgnoresProbeRangesAndSuppressedEmbyPaths(t *testing.T) {
	now := time.Date(2026, 12, 29, 12, 0, 0, 0, time.UTC)
	var commits int
	tr := NewExtWatchTracker(func(userID uint, realPath string, entry WatchEntry) {
		commits++
	})
	tr.UseTimers(false)
	tr.SetClock(func() time.Time { return now })

	ep := "/115/影视库/嗜血法医 (2006)/嗜血法医 - S01E01.mkv"
	// Head probe (< 2MB) and tail moov/Cues probe (> 96%).
	tr.ObserveVideo(ExtWatchEvent{UserID: 1, IP: "1.2.3.4", RealPath: ep, FileSize: 2 << 30, RangeHeader: "bytes=0-65535", UA: "SenPlayer/6.4.3", FromDavOrRelay: true})
	tr.ObserveVideo(ExtWatchEvent{UserID: 1, IP: "1.2.3.4", RealPath: ep, FileSize: 2 << 30, RangeHeader: fmt.Sprintf("bytes=%d-", int64(2<<30)*98/100), UA: "SenPlayer/6.4.3", FromDavOrRelay: true})
	// Browser-originated request.
	tr.ObserveVideo(ExtWatchEvent{UserID: 1, IP: "1.2.3.4", RealPath: ep, FileSize: 2 << 30, UA: "Mozilla/5.0 Chrome/150", Origin: "https://file.722225.xyz", FromDavOrRelay: true})
	// Suppressed by Emby exact session.
	tr.SuppressPassive(1, ep, time.Hour)
	tr.ObserveVideo(ExtWatchEvent{UserID: 1, IP: "1.2.3.4", RealPath: ep, FileSize: 2 << 30, UA: "SenPlayer/6.4.3", FromDavOrRelay: true})
	now = now.Add(2 * time.Minute)
	tr.FlushDue()
	if commits != 0 {
		t.Fatalf("expected 0 commits for probes/browser/suppressed, got %d", commits)
	}
}

func TestWatchStoreExactOverApproxAndDoneProtection(t *testing.T) {
	dir := t.TempDir()
	s := &WatchStore{
		path:     filepath.Join(dir, "progress.json"),
		profPath: filepath.Join(dir, "progress_profiles.json"),
		users:    map[uint]map[string]WatchEntry{},
		profiles: map[uint]map[string]map[string]WatchEntry{},
	}
	p := "/115/影视库/黑镜 (2011)/黑镜 - S01E01.mkv"

	// 1. Seed exact Web pause at 872s.
	s.MergeForProfileAccepted(1, "", map[string]WatchEntry{
		p: {Time: 872, Duration: 2640, At: 1000, Done: false},
	})
	// 2. Passive /dav reopen later must NOT regress 872s back to 60s.
	merged, accepted := s.MergeForProfileAccepted(1, "", map[string]WatchEntry{
		p: {Time: 60, Duration: 2640, At: 5000, Done: false, Via: "SenPlayer", Approx: true},
	})
	if len(accepted) != 1 || merged[p].Time != 872 || merged[p].Approx || merged[p].Via != "SenPlayer" {
		t.Fatalf("passive reopen regressed exact progress: %+v", merged[p])
	}
	// 3. Mark Done; passive reopen must NOT clear Done.
	s.MergeForProfileAccepted(1, "", map[string]WatchEntry{
		p: {Time: 2640, Duration: 2640, At: 8000, Done: true},
	})
	merged, _ = s.MergeForProfileAccepted(1, "", map[string]WatchEntry{
		p: {Time: 60, Duration: 2640, At: 9000, Done: false, Via: "VidHub", Approx: true},
	})
	if !merged[p].Done || merged[p].Approx {
		t.Fatalf("passive reopen cleared Done flag: %+v", merged[p])
	}
	// 4. Explicit Emby "mark unwatched" clears Done.
	updated, ok := s.ForceSetForProfile(1, "", p, WatchEntry{Time: 0, Duration: 2640, At: 10000, Done: false, Via: "Emby"})
	if !ok || updated.Done || updated.Time != 0 {
		t.Fatalf("ForceSetForProfile failed to mark unwatched: %+v ok=%v", updated, ok)
	}
}

func TestExtWatchFastConfirmsOnRelayPayloadThreshold(t *testing.T) {
	now := time.Date(2026, 12, 30, 11, 49, 14, 0, time.UTC)
	var commits []struct {
		path string
		e    WatchEntry
	}
	tr := NewExtWatchTracker(func(userID uint, realPath string, entry WatchEntry) {
		commits = append(commits, struct {
			path string
			e    WatchEntry
		}{path: realPath, e: entry})
	})
	tr.UseTimers(false)
	tr.SetClock(func() time.Time { return now })

	ep := "/115/影视库/黑色五叶草 (2017)/黑色五叶草 第一季 (2017)/黑色五叶草 - S01E07 - 另一名新团员.mkv"
	tr.ObserveVideo(ExtWatchEvent{
		UserID: 1, IP: "203.0.113.10", RealPath: ep, FileSize: 900 << 20,
		UA: "RodelPlayer/2.2612.30.0", DurationSec: 1440, FromDavOrRelay: true,
	})
	// Small 42 KB probe does not confirm.
	tr.ObserveTransferredBytes(1, "203.0.113.10", ep, 42039)
	if len(commits) != 0 {
		t.Fatalf("small payload must remain pending, got %+v", commits)
	}
	// Reaching 16 MiB immediately confirms RodelPlayer as 小幻影视.
	tr.ObserveTransferredBytes(1, "203.0.113.10", ep, 16<<20)
	if len(commits) != 1 || commits[0].path != ep || commits[0].e.Via != "小幻影视" || !commits[0].e.Approx {
		t.Fatalf("expected immediate confirm at 16 MiB, got %+v", commits)
	}
	// Scraper burst suppresses relay payload confirmation.
	burstIP := "203.0.113.99"
	for i := 1; i <= 3; i++ {
		tr.ObserveVideo(ExtWatchEvent{
			UserID: 1, IP: burstIP,
			RealPath: fmt.Sprintf("/115/影视库/测试剧 (2024)/S01E%02d.mkv", i),
			FileSize: 900 << 20, UA: "RodelPlayer/2.2612.30.0", DurationSec: 1440, FromDavOrRelay: true,
		})
	}
	tr.ObserveTransferredBytes(1, burstIP, "/115/影视库/测试剧 (2024)/S01E03.mkv", 32<<20)
	if len(commits) != 1 {
		t.Fatalf("burst session must stay suppressed, got %+v", commits)
	}
}
