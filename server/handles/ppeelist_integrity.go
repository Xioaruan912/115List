package handles

import (
	"context"
	"path"
	"slices"
	"strings"
	"time"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/organize"
)

// Only the serial organizer round touches this rate limiter. Never replay writes.
var integrityChecks = map[string]time.Time{}

func recoverIntegrityNote(ctx context.Context, admin uint) {
	autoMu.Lock()
	notes := slices.Clone(autoRecent)
	autoMu.Unlock()
	for _, n := range notes {
		if n.Done || n.Need != "integrity" || n.Why != "person" || n.Report == nil || n.Report.Verified || !strings.HasPrefix(n.Batch, "auto-") || time.Since(integrityChecks[n.Batch]) < time.Hour {
			continue
		}
		if busyUnder(downloadingInto(), n.Path) || !fillSafe(n.Path) || !fillSafe(path.Dir(n.Path)) || !posters().CanAutoOrganize(n.Path) {
			continue
		}
		release, ok := acquireOrganize([]string{n.Path, path.Dir(n.Path)}, "", false)
		if !ok {
			continue
		}
		defer release()
		integrityChecks[n.Batch] = time.Now()
		ctx, cancel := context.WithTimeout(ctx, 40*time.Second)
		defer cancel()
		recheckIntegrity(ctx, n, admin)
		return
	}
}

func integrityJournal(n autoNote, admin uint) []journalOp {
	journalMu.Lock()
	defer journalMu.Unlock()
	journalLoadLocked()
	for _, b := range journal {
		if b.ID == n.Batch && b.User == admin && b.Root == n.Path && !b.Undone && b.Deleted == 0 && !b.At.After(n.At) {
			return slices.Clone(b.Ops)
		}
	}
	return nil
}

func recheckIntegrity(ctx context.Context, n autoNote, admin uint) {
	ops := integrityJournal(n, admin)
	if len(ops) == 0 || len(ops) != n.Report.Changes {
		return
	}
	parent := path.Dir(n.Path)
	p := posters().CachedPosterForPath(parent)
	if p == nil || p.Kind != "tv" || p.Cat != "variety" || p.ID <= 0 || path.Join(p.Dir, p.Name) != parent || !posters().AcceptSeasonChild(*p, path.Base(n.Path), ppeelist.SeasonOf(path.Base(n.Path))) {
		return
	}
	files, err := fillList(ctx, n.Path)
	if err != nil || !verifiedIssueRenames(*p, n, ops, files) {
		return
	}
	if busyUnder(downloadingInto(), n.Path) || ctx.Err() != nil || !fillSafe(n.Path) || !organizeStore().ResolveIntegrity(n.Path, n.At) {
		return
	}
	report := *n.Report
	report.Verified = true
	noteAuto(autoNote{Path: n.Path, At: time.Now(), Done: true, Batch: n.Batch, Report: &report})
	delete(integrityChecks, n.Batch)
	notifyOrganized()
}

// Older journals have no per-file size. Require a complete bijection, exact
// aggregate bytes, one explicit episode per file and a proven label addition.
func verifiedIssueRenames(p ppeelist.Poster, n autoNote, ops []journalOp, files []ppeelist.NameEntry) bool {
	r := n.Report
	if r == nil || r.Videos != len(files) || r.Changes != len(ops) || r.Extras != 0 || r.Sidecars != 0 || r.Versions != 0 || r.Copies != 0 || r.Episodes != len(files) {
		return false
	}
	season := ppeelist.SeasonOf(path.Base(n.Path))
	if season <= 0 {
		return false
	}
	renamed := map[string]string{}
	for _, o := range ops {
		if o.Op != "rename" || o.Dir != n.Path || o.Into != "" || !organize.SafeTarget(o.Old) || !organize.SafeTarget(o.New) || renamed[o.New] != "" || !ppeelist.IsVideo(o.Old) {
			return false
		}
		renamed[o.New] = o.Old
	}
	seen := map[int]bool{}
	var bytes int64
	enriched := false
	for _, e := range files {
		if e.Dir || !ppeelist.IsVideo(e.Name) || e.Size <= 0 {
			return false
		}
		bytes += e.Size
		s, ep, end := ppeelist.ParseEpisodeRange(e.Name)
		if s != season || ep <= 0 || end != ep || seen[ep] || !p.MatchesRelease(e.Name, s, ep) {
			return false
		}
		seen[ep] = true
		if old, ok := renamed[e.Name]; ok {
			if !p.MatchesRelease(old, s, ep) || path.Ext(old) != path.Ext(e.Name) {
				return false
			}
			a, b := ppeelist.OrganizeIssueLabel(old), ppeelist.OrganizeIssueLabel(e.Name)
			if a != "" && a != b {
				return false
			}
			if a == "" && b != "" {
				enriched = true
			}
			delete(renamed, e.Name)
		}
	}
	return enriched && bytes == r.Bytes && len(renamed) == 0
}
