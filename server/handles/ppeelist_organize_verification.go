package handles

import (
	"path"
	"strings"

	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/organize"
	"github.com/OpenListTeam/OpenList/v4/pkg/utils"
)

func safeVersion(plan *ppeelist.RenamePlan, item ppeelist.RenameItem) bool {
	if item.Reason != "version" || !organize.SafeTarget(item.New) || plan.Subject == nil || plan.Subject.ID <= 0 {
		return false
	}
	if plan.Subject.Kind == "tv" {
		return item.Episode > 0
	}
	if plan.Subject.Kind != "movie" || plan.Shelf || item.Into != "" {
		return false
	}
	// Different movie editions may coexist, but a generic version number is not
	// enough evidence to automatically rename an ambiguous pair.
	editions := map[string]bool{}
	seen := map[string]bool{}
	for _, row := range plan.Items {
		if row.Kind != "video" {
			continue
		}
		dest := row.New
		if dest == "" && row.Reason == "same" {
			dest = row.Old
		}
		if !organize.SafeTarget(dest) || seen[strings.ToLower(dest)] || row.Into != "" {
			return false
		}
		seen[strings.ToLower(dest)] = true
		edition := ppeelist.EditionKey(row.Old)
		if editions[edition] || edition == "" && row.New != "" {
			return false
		}
		editions[edition] = true
	}
	return len(seen) > 1
}

func inventoryFolder(inv *organize.Inventory, plan *ppeelist.RenamePlan, entries []ppeelist.RenameEntry) {
	inventoryWithHashes(inv, plan, entries, nil)
}

func organizeDigest(obj model.Obj) string {
	hashes := obj.GetHash()
	for _, algo := range []*utils.HashType{utils.SHA256, utils.SHA1} {
		if digest, ok := validHexDigest(hashes.GetHash(algo), algo.Width); ok && strings.Trim(digest, "0") != "" {
			return digest
		}
	}
	return ""
}
func inventoryWithHashes(inv *organize.Inventory, plan *ppeelist.RenamePlan, entries []ppeelist.RenameEntry, hashes map[string]string) {
	index := map[string]ppeelist.RenameItem{}
	for _, item := range plan.Items {
		if item.Kind == "video" {
			index[item.Old] = item
		}
	}
	for _, e := range entries {
		if e.IsDir || ppeelist.IsJunk(e) {
			continue
		}
		if ppeelist.IsCompanion(e.Name) {
			inv.Add(organize.Track{Kind: "sidecar"}, e.Size)
			continue
		}
		if !ppeelist.IsVideo(e.Name) {
			continue
		}
		row, ok := index[e.Name]
		track := organize.Track{Kind: "extra"}
		if ok && plan.Subject != nil {
			track = organize.Track{Kind: plan.Subject.Kind, ID: plan.Subject.ID, Season: row.Season, Episode: row.Episode}
			if track.Kind == "tv" {
				_, start, end := ppeelist.ParseEpisodeRange(e.Name)
				if start > 0 && end > start {
					track.End = row.Episode + end - start
				}
				if plan.Subject.Cat == "variety" {
					track.Part = ppeelist.OrganizeIssueLabel(e.Name)
					// An explicit S/E release may only acquire its issue label from TMDB.
					// Bind that planned enrichment to the original track, never replace an explicit part.
					if track.Part == "" && row.New != "" && row.Season > 0 && row.Episode > 0 {
						os, oe, ol := ppeelist.ParseEpisodeRange(e.Name)
						ns, ne, nl := ppeelist.ParseEpisodeRange(row.New)
						if os == row.Season && ns == os && oe == row.Episode && ne == oe && ol == oe && nl == ne {
							track.Part = ppeelist.OrganizeIssueLabel(row.New)
						}
					}
				}
			}
			if track.Kind == "movie" && row.MediaID > 0 {
				track.ID = row.MediaID
			}
		}
		inv.AddVideo(track, e.Size, hashes[e.Name])
	}
}

func validateDestinations(plan *ppeelist.RenamePlan) bool {
	seen := map[string]bool{}
	for _, r := range plan.Items {
		if r.Kind == "folder" || r.Action != "" {
			continue
		}
		if r.New == "" && (r.Reason == "exists" || r.Reason == "conflict") {
			return false
		}
		if r.New == "" {
			continue
		}
		if !organize.SafeTarget(r.New) || r.Into != "" && !organize.SafeTarget(r.Into) {
			return false
		}
		dest := strings.ToLower(path.Join(r.Into, r.New))
		if seen[dest] {
			return false
		}
		seen[dest] = true
	}
	return true
}
