package ppeelist

import (
	"math"
	stdpath "path"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	extLeaseTTL      = 5 * time.Minute
	extMaxLeases     = 1024
	extBurstWindow   = 60 * time.Second
	extBurstCooldown = 30 * time.Second
	extBurstExtend   = 15 * time.Second
	extBurstMinFiles = 3
	extDwellConfirm  = 45 * time.Second
	extSubWindow     = 30 * time.Second
	extProbeMaxBytes         = 2 << 20
	extProbeMinFile          = 8 << 20
	extConfirmedPayloadBytes = 16 << 20
	extTailRatio             = 0.96
	extMaxSessions   = 512
)

// ExtWatchEvent describes one video GET request observed at /dav, /d/, STRM, or relay.
type ExtWatchEvent struct {
	UserID         uint
	IP             string
	RealPath       string
	FileSize       int64
	RangeHeader    string
	UA             string
	Origin         string
	ViaHint        string
	DurationSec    float64
	SeriesKey      string
	Season         int
	Episode        int
	WasDone        bool
	FromDavOrRelay bool
}

type extAuthLease struct {
	userID     uint
	clientHint string
	expiresAt  time.Time
}

type extBurstFile struct {
	path string
	at   time.Time
}

type extPendingSession struct {
	userID      uint
	ip          string
	realPath    string
	fileSize    int64
	rangeHdr    string
	via         string
	durationSec float64
	seriesKey   string
	season      int
	episode     int
	wasDone     bool
	startedAt   time.Time
	confirmAt   time.Time
	timer       *time.Timer
	gen         uint64
}

type extActiveSession struct {
	userID      uint
	realPath    string
	fileSize    int64
	via         string
	durationSec float64
	initialTime float64
	seriesKey   string
	season      int
	episode     int
	wasDone     bool
	startedAt   time.Time
	lastSeenAt  time.Time
}

type extSessionKey struct {
	userID uint
	ip     string
}

type extSuppressKey struct {
	userID   uint
	realPath string
}

// ExtWatchTracker infers external playback state from 302 direct-play entrances
// (/dav, /d/, /api/*/library/strm/play, /ppeelist/relay) while suppressing
// container probes and scraper bursts (for example VidHub Lavf scans).
type ExtWatchTracker struct {
	mu         sync.Mutex
	nowFn      func() time.Time
	useTimers  bool
	onCommit   func(userID uint, realPath string, entry WatchEntry)
	nextGen    uint64
	leases     map[string]extAuthLease // ip + "\x00" + cleanPathOrDir
	bursts     map[extSessionKey][]extBurstFile
	burstUntil map[extSessionKey]time.Time
	pending    map[extSessionKey]*extPendingSession
	active     map[extSessionKey]*extActiveSession
	suppressed map[extSuppressKey]time.Time
}

// NewExtWatchTracker creates a tracker that invokes onCommit outside its lock.
func NewExtWatchTracker(onCommit func(userID uint, realPath string, entry WatchEntry)) *ExtWatchTracker {
	return &ExtWatchTracker{
		nowFn:      time.Now,
		useTimers:  true,
		onCommit:   onCommit,
		leases:     map[string]extAuthLease{},
		bursts:     map[extSessionKey][]extBurstFile{},
		burstUntil: map[extSessionKey]time.Time{},
		pending:    map[extSessionKey]*extPendingSession{},
		active:     map[extSessionKey]*extActiveSession{},
		suppressed: map[extSuppressKey]time.Time{},
	}
}

func (t *ExtWatchTracker) now() time.Time {
	if t.nowFn != nil {
		return t.nowFn()
	}
	return time.Now()
}

// SetClock overrides the clock (used in tests).
func (t *ExtWatchTracker) SetClock(fn func() time.Time) {
	t.mu.Lock()
	t.nowFn = fn
	t.mu.Unlock()
}

// UseTimers enables or disables background time.AfterFunc timers (tests call FlushDue directly).
func (t *ExtWatchTracker) UseTimers(enabled bool) {
	t.mu.Lock()
	t.useTimers = enabled
	t.mu.Unlock()
}

// ClassifyExternalPlayer maps a client User-Agent to a concise player label.
// It returns "" for browser-originated Web player traffic.
func ClassifyExternalPlayer(ua, origin string, fromDavOrRelay bool) string {
	if strings.TrimSpace(origin) != "" {
		return ""
	}
	low := strings.ToLower(strings.TrimSpace(ua))
	switch {
	case strings.Contains(low, "senplayer"):
		return "SenPlayer"
	case strings.Contains(low, "vidhub"):
		return "VidHub"
	case strings.Contains(low, "infuse"):
		return "Infuse"
	case strings.Contains(low, "iina"):
		return "IINA"
	case strings.Contains(low, "potplayer"):
		return "PotPlayer"
	case strings.Contains(low, "kodi"):
		return "Kodi"
	case strings.Contains(low, "rodelplayer") || strings.Contains(low, "rodel player"):
		return "小幻影视"
	case strings.Contains(low, "vlc"):
		return "VLC"
	case strings.Contains(low, "mpv"):
		return "MPV"
	case strings.Contains(low, "lavf"):
		return "Lavf"
	case strings.Contains(low, "applecoremedia") || strings.Contains(low, "avfoundation"):
		return "iOS"
	}
	isBrowser := strings.Contains(low, "mozilla/") &&
		(strings.Contains(low, "chrome/") || strings.Contains(low, "safari/") || strings.Contains(low, "firefox/") || strings.Contains(low, "edg/"))
	if fromDavOrRelay {
		if isBrowser {
			return ""
		}
		return "WebDAV"
	}
	return ""
}

func isExternalSubtitleFile(name string) bool {
	switch strings.ToLower(stdpath.Ext(name)) {
	case ".srt", ".ass", ".ssa", ".vtt":
		return true
	}
	return false
}

func parseByteRange(hdr string, fileSize int64) (start int64, end int64, hasRange bool) {
	hdr = strings.TrimSpace(hdr)
	if !strings.HasPrefix(strings.ToLower(hdr), "bytes=") {
		return 0, 0, false
	}
	spec := strings.TrimSpace(hdr[6:])
	if comma := strings.IndexByte(spec, ','); comma >= 0 {
		spec = strings.TrimSpace(spec[:comma])
	}
	dash := strings.IndexByte(spec, '-')
	if dash < 0 {
		return 0, 0, false
	}
	left := strings.TrimSpace(spec[:dash])
	right := strings.TrimSpace(spec[dash+1:])
	if left == "" {
		// Suffix range bytes=-N (footer probe).
		n, err := strconv.ParseInt(right, 10, 64)
		if err != nil || n <= 0 || fileSize <= 0 {
			return 0, 0, false
		}
		st := fileSize - n
		if st < 0 {
			st = 0
		}
		return st, fileSize - 1, true
	}
	st, err := strconv.ParseInt(left, 10, 64)
	if err != nil || st < 0 {
		return 0, 0, false
	}
	var en int64 = -1
	if right != "" {
		parsed, err := strconv.ParseInt(right, 10, 64)
		if err != nil || parsed < st {
			return 0, 0, false
		}
		en = parsed
	}
	return st, en, true
}

func isContainerProbeRange(rangeHdr string, fileSize int64) bool {
	start, end, ok := parseByteRange(rangeHdr, fileSize)
	if !ok {
		return false
	}
	if fileSize > 0 && float64(start)/float64(fileSize) > extTailRatio {
		return true
	}
	if end >= start && fileSize > extProbeMinFile && (end-start+1) < extProbeMaxBytes {
		return true
	}
	return false
}

func leaseKey(ip, p string) string {
	return strings.TrimSpace(ip) + "\x00" + stdpath.Clean("/"+strings.TrimLeft(p, "/"))
}

// RecordAuthLease associates an authenticated user and client hint with a path
// or directory for 5 minutes so subsequent unsigned/signed /d/* fetches by Lavf
// or external players can be attributed safely without crediting anonymous shares.
func (t *ExtWatchTracker) RecordAuthLease(ip, realPath string, userID uint, clientHint string) {
	if userID == 0 || strings.TrimSpace(ip) == "" || strings.TrimSpace(realPath) == "" {
		return
	}
	clean := stdpath.Clean("/" + strings.TrimLeft(realPath, "/"))
	now := t.now()
	t.mu.Lock()
	defer t.mu.Unlock()
	if len(t.leases) >= extMaxLeases {
		for k, v := range t.leases {
			if now.After(v.expiresAt) {
				delete(t.leases, k)
			}
		}
		if len(t.leases) >= extMaxLeases {
			// Still full: drop one arbitrary entry to stay bounded.
			for k := range t.leases {
				delete(t.leases, k)
				break
			}
		}
	}
	t.leases[leaseKey(ip, clean)] = extAuthLease{
		userID:     userID,
		clientHint: clientHint,
		expiresAt:  now.Add(extLeaseTTL),
	}
}

// ResolveLease returns the authenticated user and client hint for a /d/* path if leased.
func (t *ExtWatchTracker) ResolveLease(ip, realPath string) (userID uint, clientHint string, ok bool) {
	if strings.TrimSpace(ip) == "" || strings.TrimSpace(realPath) == "" {
		return 0, "", false
	}
	clean := stdpath.Clean("/" + strings.TrimLeft(realPath, "/"))
	parent := stdpath.Dir(clean)
	now := t.now()
	t.mu.Lock()
	defer t.mu.Unlock()
	for _, cand := range []string{clean, parent} {
		k := leaseKey(ip, cand)
		if l, found := t.leases[k]; found {
			if now.Before(l.expiresAt) {
				return l.userID, l.clientHint, true
			}
			delete(t.leases, k)
		}
	}
	return 0, "", false
}

// SuppressPassive prevents passive /dav or /d/ heuristics from firing on a path
// currently managed by an exact protocol such as /emby.
func (t *ExtWatchTracker) SuppressPassive(userID uint, realPath string, ttl time.Duration) {
	if userID == 0 || strings.TrimSpace(realPath) == "" || ttl <= 0 {
		return
	}
	clean := stdpath.Clean("/" + strings.TrimLeft(realPath, "/"))
	now := t.now()
	key := extSuppressKey{userID: userID, realPath: clean}
	t.mu.Lock()
	t.suppressed[key] = now.Add(ttl)
	for pk, p := range t.pending {
		if p.userID == userID && p.realPath == clean {
			if p.timer != nil {
				p.timer.Stop()
			}
			delete(t.pending, pk)
		}
	}
	for ak, a := range t.active {
		if a.userID == userID && a.realPath == clean {
			delete(t.active, ak)
		}
	}
	t.mu.Unlock()
}

// IsSuppressed reports whether passive tracking is suppressed for userID + realPath.
func (t *ExtWatchTracker) IsSuppressed(userID uint, realPath string) bool {
	clean := stdpath.Clean("/" + strings.TrimLeft(realPath, "/"))
	now := t.now()
	t.mu.Lock()
	defer t.mu.Unlock()
	until, ok := t.suppressed[extSuppressKey{userID: userID, realPath: clean}]
	if !ok {
		return false
	}
	if now.After(until) {
		delete(t.suppressed, extSuppressKey{userID: userID, realPath: clean})
		return false
	}
	return true
}

type extCommitOp struct {
	userID   uint
	realPath string
	entry    WatchEntry
}

func (t *ExtWatchTracker) dispatch(ops []extCommitOp) {
	if t.onCommit == nil || len(ops) == 0 {
		return
	}
	for _, op := range ops {
		t.onCommit(op.userID, op.realPath, op.entry)
	}
}

func (t *ExtWatchTracker) isSuppressedLocked(userID uint, clean string, now time.Time) bool {
	until, ok := t.suppressed[extSuppressKey{userID: userID, realPath: clean}]
	if !ok {
		return false
	}
	if now.After(until) {
		delete(t.suppressed, extSuppressKey{userID: userID, realPath: clean})
		return false
	}
	return true
}

func (t *ExtWatchTracker) trimBurstsLocked(sk extSessionKey, now time.Time) []extBurstFile {
	cutoff := now.Add(-extBurstWindow)
	src := t.bursts[sk]
	out := src[:0]
	for _, bf := range src {
		if bf.at.After(cutoff) {
			out = append(out, bf)
		}
	}
	if len(out) == 0 {
		delete(t.bursts, sk)
		return nil
	}
	t.bursts[sk] = out
	return out
}

func (t *ExtWatchTracker) distinctBurstPaths(files []extBurstFile) int {
	seen := make(map[string]struct{}, len(files))
	for _, bf := range files {
		seen[bf.path] = struct{}{}
	}
	return len(seen)
}

func normalizeVia(via, hint string) string {
	if via == "" || via == "Lavf" || via == "WebDAV" {
		if hint != "" && hint != "Lavf" && hint != "WebDAV" {
			return hint
		}
	}
	if via == "" {
		return hint
	}
	return via
}

// ObserveVideo processes one observed external GET video request.
func (t *ExtWatchTracker) ObserveVideo(ev ExtWatchEvent) {
	if ev.UserID == 0 || strings.TrimSpace(ev.RealPath) == "" || !IsVideo(ev.RealPath) {
		return
	}
	via := normalizeVia(ClassifyExternalPlayer(ev.UA, ev.Origin, ev.FromDavOrRelay), ev.ViaHint)
	if via == "" {
		return
	}
	if isContainerProbeRange(ev.RangeHeader, ev.FileSize) {
		return
	}
	clean := stdpath.Clean("/" + strings.TrimLeft(ev.RealPath, "/"))
	dur := ev.DurationSec
	if dur < 60 {
		dur = 5400
	}
	sk := extSessionKey{userID: ev.UserID, ip: strings.TrimSpace(ev.IP)}
	now := t.now()
	var ops []extCommitOp

	t.mu.Lock()
	if t.isSuppressedLocked(ev.UserID, clean, now) {
		t.mu.Unlock()
		return
	}

	// Track sliding-window distinct video opens to suppress VidHub/Lavf scraper storms.
	files := t.trimBurstsLocked(sk, now)
	found := false
	for i := range files {
		if files[i].path == clean {
			files[i].at = now
			found = true
			break
		}
	}
	if !found {
		files = append(files, extBurstFile{path: clean, at: now})
		t.bursts[sk] = files
	}
	if until, inBurst := t.burstUntil[sk]; inBurst && now.Before(until) {
		if !found {
			t.burstUntil[sk] = now.Add(extBurstExtend)
		}
		if p := t.pending[sk]; p != nil {
			if p.timer != nil {
				p.timer.Stop()
			}
			delete(t.pending, sk)
		}
		t.mu.Unlock()
		return
	}
	if t.distinctBurstPaths(files) >= extBurstMinFiles {
		t.burstUntil[sk] = now.Add(extBurstCooldown)
		if p := t.pending[sk]; p != nil {
			if p.timer != nil {
				p.timer.Stop()
			}
			delete(t.pending, sk)
		}
		t.mu.Unlock()
		return
	}
	delete(t.burstUntil, sk)

	// Reconnect or mid-stream resume of the already-active video.
	if act := t.active[sk]; act != nil && act.realPath == clean {
		act.lastSeenAt = now
		if via != "" && via != "WebDAV" {
			act.via = via
		}
		if start, _, hasRange := parseByteRange(ev.RangeHeader, ev.FileSize); hasRange && ev.FileSize > 0 {
			ratio := float64(start) / float64(ev.FileSize)
			if ratio >= 0.05 && ratio <= 0.92 {
				approxSec := math.Round(ratio * act.durationSec)
				if approxSec > act.initialTime {
					act.initialTime = approxSec
				}
				ops = append(ops, extCommitOp{
					userID:   act.userID,
					realPath: act.realPath,
					entry: WatchEntry{
						Time:     approxSec,
						Duration: act.durationSec,
						At:       now.UnixMilli(),
						Done:     false,
						Via:      act.via,
						Approx:   true,
					},
				})
			}
		}
		t.mu.Unlock()
		t.dispatch(ops)
		return
	}

	// Replace existing pending session (cancel prior timer before scheduling new one).
	if p := t.pending[sk]; p != nil {
		if p.realPath == clean {
			if via != "" && via != "WebDAV" {
				p.via = via
			}
			t.mu.Unlock()
			return
		}
		if p.timer != nil {
			p.timer.Stop()
		}
		delete(t.pending, sk)
	}

	if len(t.pending) >= extMaxSessions {
		for k, p := range t.pending {
			if p.timer != nil {
				p.timer.Stop()
			}
			delete(t.pending, k)
			break
		}
	}

	t.nextGen++
	gen := t.nextGen
	pend := &extPendingSession{
		userID:      ev.UserID,
		ip:          sk.ip,
		realPath:    clean,
		fileSize:    ev.FileSize,
		rangeHdr:    ev.RangeHeader,
		via:         via,
		durationSec: dur,
		seriesKey:   ev.SeriesKey,
		season:      ev.Season,
		episode:     ev.Episode,
		wasDone:     ev.WasDone,
		startedAt:   now,
		confirmAt:   now.Add(extDwellConfirm),
		gen:         gen,
	}
	if t.useTimers {
		pend.timer = time.AfterFunc(extDwellConfirm, func() {
			t.confirmPending(sk, gen)
		})
	}
	t.pending[sk] = pend
	t.mu.Unlock()
}

// ObserveSubtitle fast-confirms a pending video session in the same directory
// when a matching sidecar subtitle is requested within the confirmation window.
func (t *ExtWatchTracker) ObserveSubtitle(userID uint, ip, realSubPath string) {
	if userID == 0 || !isExternalSubtitleFile(realSubPath) {
		return
	}
	cleanSub := stdpath.Clean("/" + strings.TrimLeft(realSubPath, "/"))
	subDir := stdpath.Dir(cleanSub)
	subBase := strings.ToLower(strings.TrimSuffix(stdpath.Base(cleanSub), stdpath.Ext(cleanSub)))
	sk := extSessionKey{userID: userID, ip: strings.TrimSpace(ip)}
	now := t.now()

	t.mu.Lock()
	if until, inBurst := t.burstUntil[sk]; inBurst && now.Before(until) {
		t.mu.Unlock()
		return
	}
	pend := t.pending[sk]
	if pend == nil || now.Sub(pend.startedAt) > extSubWindow {
		t.mu.Unlock()
		return
	}
	if stdpath.Dir(pend.realPath) != subDir {
		t.mu.Unlock()
		return
	}
	vidStem := strings.ToLower(strings.TrimSuffix(stdpath.Base(pend.realPath), stdpath.Ext(pend.realPath)))
	if vidStem != "" && subBase != "" && !strings.HasPrefix(subBase, vidStem) {
		// Allow episode tag match (e.g. S01E02) in case of alternate sidecar naming.
		vs, ve := ParseEpisode(stdpath.Base(pend.realPath))
		ss, se := ParseEpisode(stdpath.Base(cleanSub))
		if !(ve > 0 && ve == se && (vs == 0 || ss == 0 || vs == ss)) {
			t.mu.Unlock()
			return
		}
	}
	gen := pend.gen
	t.mu.Unlock()
	t.confirmPending(sk, gen)
}

// ObserveTransferredBytes fast-confirms a pending video session once real
// video payload bytes (for example via /ppeelist/relay/) reach 16 MiB.
func (t *ExtWatchTracker) ObserveTransferredBytes(userID uint, ip, realPath string, bytesTransferred int64) {
	if userID == 0 || bytesTransferred < extConfirmedPayloadBytes || !IsVideo(realPath) {
		return
	}
	clean := stdpath.Clean("/" + strings.TrimLeft(realPath, "/"))
	sk := extSessionKey{userID: userID, ip: strings.TrimSpace(ip)}
	now := t.now()

	t.mu.Lock()
	if until, inBurst := t.burstUntil[sk]; inBurst && now.Before(until) {
		t.mu.Unlock()
		return
	}
	if t.isSuppressedLocked(userID, clean, now) {
		t.mu.Unlock()
		return
	}
	pend := t.pending[sk]
	if pend == nil || pend.realPath != clean {
		t.mu.Unlock()
		return
	}
	gen := pend.gen
	t.mu.Unlock()
	t.confirmPending(sk, gen)
}

// FlushDue confirms every pending session whose dwell window has elapsed.
func (t *ExtWatchTracker) FlushDue() {
	now := t.now()
	type dueRef struct {
		sk  extSessionKey
		gen uint64
	}
	var due []dueRef
	t.mu.Lock()
	for sk, pend := range t.pending {
		if !now.Before(pend.confirmAt) {
			due = append(due, dueRef{sk: sk, gen: pend.gen})
		}
	}
	t.mu.Unlock()
	for _, ref := range due {
		t.confirmPending(ref.sk, ref.gen)
	}
}

func isSequentialEpisode(prev *extActiveSession, next *extPendingSession) bool {
	if prev == nil || next == nil {
		return false
	}
	if prev.seriesKey == "" || prev.seriesKey != next.seriesKey {
		return false
	}
	if prev.episode <= 0 || next.episode <= 0 {
		return false
	}
	if prev.season == next.season && next.episode == prev.episode+1 {
		return true
	}
	if next.season == prev.season+1 && next.episode == 1 {
		return true
	}
	return false
}

func (t *ExtWatchTracker) confirmPending(sk extSessionKey, gen uint64) {
	now := t.now()
	var ops []extCommitOp

	t.mu.Lock()
	pend := t.pending[sk]
	if pend == nil || pend.gen != gen {
		t.mu.Unlock()
		return
	}
	if pend.timer != nil {
		pend.timer.Stop()
	}
	delete(t.pending, sk)

	if until, inBurst := t.burstUntil[sk]; inBurst && now.Before(until) {
		t.mu.Unlock()
		return
	}
	if t.isSuppressedLocked(pend.userID, pend.realPath, now) {
		t.mu.Unlock()
		return
	}

	// Finalize any previously active session on a different file.
	if prev := t.active[sk]; prev != nil && prev.realPath != pend.realPath {
		elapsed := pend.startedAt.Sub(prev.startedAt).Seconds()
		seqThreshold := math.Max(300, math.Min(480, 0.35*prev.durationSec))
		if isSequentialEpisode(prev, pend) && elapsed >= seqThreshold {
			ops = append(ops, extCommitOp{
				userID:   prev.userID,
				realPath: prev.realPath,
				entry: WatchEntry{
					Time:     prev.durationSec,
					Duration: prev.durationSec,
					At:       pend.startedAt.UnixMilli() - 1,
					Done:     true,
					Via:      prev.via,
					Approx:   false,
				},
			})
		} else if !prev.wasDone && elapsed >= 180 && elapsed <= 1.2*prev.durationSec {
			est := math.Min(0.85*prev.durationSec, math.Max(prev.initialTime, math.Round(elapsed)))
			if est >= 60 {
				ops = append(ops, extCommitOp{
					userID:   prev.userID,
					realPath: prev.realPath,
					entry: WatchEntry{
						Time:     est,
						Duration: prev.durationSec,
						At:       pend.startedAt.UnixMilli() - 1,
						Done:     false,
						Via:      prev.via,
						Approx:   true,
					},
				})
			}
		}
	}

	initialTime := 60.0
	if start, _, hasRange := parseByteRange(pend.rangeHdr, pend.fileSize); hasRange && pend.fileSize > 0 {
		ratio := float64(start) / float64(pend.fileSize)
		if ratio >= 0.05 && ratio <= 0.92 {
			approxSec := math.Round(ratio * pend.durationSec)
			if approxSec > initialTime {
				initialTime = approxSec
			}
		}
	}

	if len(t.active) >= extMaxSessions {
		for k := range t.active {
			delete(t.active, k)
			break
		}
	}
	t.active[sk] = &extActiveSession{
		userID:      pend.userID,
		realPath:    pend.realPath,
		fileSize:    pend.fileSize,
		via:         pend.via,
		durationSec: pend.durationSec,
		initialTime: initialTime,
		seriesKey:   pend.seriesKey,
		season:      pend.season,
		episode:     pend.episode,
		wasDone:     pend.wasDone,
		startedAt:   pend.startedAt,
		lastSeenAt:  now,
	}

	ops = append(ops, extCommitOp{
		userID:   pend.userID,
		realPath: pend.realPath,
		entry: WatchEntry{
			Time:     initialTime,
			Duration: pend.durationSec,
			At:       pend.startedAt.UnixMilli(),
			Done:     false,
			Via:      pend.via,
			Approx:   true,
		},
	})
	t.mu.Unlock()
	t.dispatch(ops)
}
