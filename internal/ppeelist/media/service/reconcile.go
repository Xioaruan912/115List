package service

import (
	stdpath "path"
	"time"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/classifier"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/collection"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/core"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/repository"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/series"
)

// ReconcileAction records a single audited repair decision.
type ReconcileAction struct {
	Key       string `json:"key"`
	Dir       string `json:"dir"`
	Name      string `json:"name"`
	Action    string `json:"action"` // purge_aux, repair_dir, clear_false_inheritance, reclassify_collection
	Reason    string `json:"reason"`
	BeforeID  int    `json:"before_id,omitempty"`
	AfterID   int    `json:"after_id,omitempty"`
	BeforeDir string `json:"before_dir,omitempty"`
	AfterDir  string `json:"after_dir,omitempty"`
}

// ReconcileVersion increments whenever new repair rules are added so startup
// reconciliation re-runs once automatically after upgrade.
const ReconcileVersion = 3

// ReconcileReport summarizes the selective historical cache audit & repair.
type ReconcileReport struct {
	Version                int               `json:"version"`
	At                     int64             `json:"at"`
	DryRun                 bool              `json:"dry_run"`
	Total                  int               `json:"total"`
	Touched                int               `json:"touched"`
	PurgedAux              int               `json:"purged_aux"`
	RepairedDir            int               `json:"repaired_dir"`
	RepairedRole           int               `json:"repaired_role"`
	ClearedInheritance     int               `json:"cleared_inheritance"`
	ReclassifiedCollection int               `json:"reclassified_collection"`
	UntouchedManual        int               `json:"untouched_manual"`
	Actions                []ReconcileAction `json:"actions"`
}

// ReconcileIndex audits all records in idx, repairing only verified anomalies
// while leaving Manual and valid entries completely untouched.
func ReconcileIndex(
	idx *repository.Index,
	dryRun bool,
	isRoot func(dir string) bool,
	resolveParent func(dir string) *repository.InstanceRecord,
	resolveUniqueDir func(name string) string,
) *ReconcileReport {
	all := idx.All()
	rep := &ReconcileReport{
		Version: ReconcileVersion,
		At:      time.Now().Unix(),
		DryRun:  dryRun,
		Total:   len(all),
		Actions: []ReconcileAction{},
	}

	for _, rec := range all {
		if rec.Space != core.SpaceOrdinary || rec.Ignored {
			continue
		}
		if rec.Manual {
			rep.UntouchedManual++
			continue
		}

		// 1. Auxiliary directories / files or entries nested under auxiliary ancestors (e.g. Subs -> 1054041, S01E03..E10 under Subs).
		if classifier.HasAuxAncestor(rec.Dir) || classifier.IsAuxDirName(rec.Name, isRoot != nil && isRoot(rec.Dir), nil) {
			// Check if this is a real work/season whose Dir was overwritten into .../Subs by legacy name collision.
			if classifier.HasAuxAncestor(rec.Dir) && !classifier.IsAuxDirName(rec.Name, false, nil) && !classifier.SingleEpisodeRe.MatchString(rec.Name) && resolveUniqueDir != nil {
				if realDir := resolveUniqueDir(rec.Name); realDir != "" && !classifier.HasAuxAncestor(realDir) && idx.Get(rec.Space, realDir, rec.Name) == nil {
					rep.RepairedDir++
					rep.Touched++
					rep.Actions = append(rep.Actions, ReconcileAction{
						Key:       rec.Key,
						Dir:       rec.Dir,
						Name:      rec.Name,
						Action:    "repair_dir",
						Reason:    "restored-dir-from-aux-collision",
						BeforeID:  rec.ID,
						AfterID:   rec.ID,
						BeforeDir: rec.Dir,
						AfterDir:  realDir,
					})
					if !dryRun {
						idx.Rename(rec.Space, rec.Dir, rec.Name, realDir, rec.Name)
						if moved := idx.Get(rec.Space, realDir, rec.Name); moved != nil {
							cls := classifier.Classify(core.ClassifyContext{
								Space:         rec.Space,
								Dir:           realDir,
								IsLibraryRoot: isRoot != nil && isRoot(realDir),
							}, core.EntryInput{Name: rec.Name})
							moved.Role = cls.Role
							idx.ForcePut(moved)
						}
					}
					continue
				}
			}
			rep.PurgedAux++
			rep.Touched++
			rep.Actions = append(rep.Actions, ReconcileAction{
				Key:      rec.Key,
				Dir:      rec.Dir,
				Name:     rec.Name,
				Action:   "purge_aux",
				Reason:   "aux-dir-or-ancestor",
				BeforeID: rec.ID,
			})
			if !dryRun {
				idx.Delete(rec.Space, rec.Dir, rec.Name, true)
			}
			continue
		}

		// 2. Explicit single-episode entries must not sit as unmatched standalone works.
		node := PlanRecognition(core.ClassifyContext{Space: rec.Space, Dir: rec.Dir}, core.EntryInput{Name: rec.Name})
		if node.Classification.Role == core.RoleEpisode && (rec.None || rec.Role != core.RoleEpisode) {
			rep.PurgedAux++
			rep.Touched++
			rep.Actions = append(rep.Actions, ReconcileAction{
				Key:      rec.Key,
				Dir:      rec.Dir,
				Name:     rec.Name,
				Action:   "purge_aux",
				Reason:   "single-episode-not-work",
				BeforeID: rec.ID,
			})
			if !dryRun {
				idx.Delete(rec.Space, rec.Dir, rec.Name, true)
			}
			continue
		}

		// 3. Collection / category shelves mis-matched as single movies or sitting in unmatched.
		rootFlag := isRoot != nil && isRoot(rec.Dir)
		if isCol, role, aliasID := collection.Detect(core.ClassifyContext{
			Space:         rec.Space,
			Dir:           rec.Dir,
			IsLibraryRoot: rootFlag,
		}, rec.Name); isCol {
			needsFix := rec.None || (rec.Kind == "movie" && rec.ID > 0) || (rec.Role != role)
			if needsFix {
				rep.ReclassifiedCollection++
				rep.Touched++
				rep.Actions = append(rep.Actions, ReconcileAction{
					Key:      rec.Key,
					Dir:      rec.Dir,
					Name:     rec.Name,
					Action:   "reclassify_collection",
					Reason:   "collection-or-category-shelf",
					BeforeID: rec.ID,
					AfterID:  aliasID,
				})
				if !dryRun {
					cp := *rec
					cp.Role = role
					cp.MediaType = core.TypeCollection
					cp.Kind = ""
					cp.ID = aliasID
					cp.None = false
					cp.IssueKind = ""
					cp.Reason = "reconciled-collection"
					idx.ForcePut(&cp)
				}
				continue
			}
		}

		// 4. Spin-off series falsely inheriting parent TV ID (e.g. 嗜血法医：杀魔新生 第一季 (2021) -> TV 1405).
		if rec.Kind == "tv" && rec.ID > 0 && classifier.ExtractSeason(rec.Name) > 0 && resolveParent != nil {
			if parent := resolveParent(rec.Dir); parent != nil && parent.Kind == "tv" && parent.ID == rec.ID {
				ps := series.ParentSeries{
					ID:         parent.ID,
					Title:      parent.Title,
					Original:   parent.Original,
					FolderName: stdpath.Base(rec.Dir),
					Year:       parent.Year,
				}
				res := series.VerifySeasonInheritance(ps, rec.Name)
				if res.SpinOffCandidate || res.YearConflict {
					rep.ClearedInheritance++
					rep.Touched++
					rep.Actions = append(rep.Actions, ReconcileAction{
						Key:      rec.Key,
						Dir:      rec.Dir,
						Name:     rec.Name,
						Action:   "clear_false_inheritance",
						Reason:   res.Reason,
						BeforeID: rec.ID,
					})
					if !dryRun {
						idx.Delete(rec.Space, rec.Dir, rec.Name, true)
					}
					continue
				}
			}
		}

		// 5. Heal records in valid directories that previously carried a stale RoleAuxDir/RoleAuxFile.
		if rec.Role == core.RoleAuxDir || rec.Role == core.RoleAuxFile {
			cls := classifier.Classify(core.ClassifyContext{
				Space:         rec.Space,
				Dir:           rec.Dir,
				IsLibraryRoot: rootFlag,
			}, core.EntryInput{Name: rec.Name})
			if cls.Role != core.RoleAuxDir && cls.Role != core.RoleAuxFile {
				rep.RepairedRole++
				rep.Touched++
				rep.Actions = append(rep.Actions, ReconcileAction{
					Key:    rec.Key,
					Dir:    rec.Dir,
					Name:   rec.Name,
					Action: "repair_role",
					Reason: "restored-role-from-stale-aux",
				})
				if !dryRun {
					cp := *rec
					cp.Role = cls.Role
					idx.ForcePut(&cp)
				}
				continue
			}
		}
	}

	if !dryRun && rep.Touched > 0 {
		idx.Save()
	}
	return rep
}
