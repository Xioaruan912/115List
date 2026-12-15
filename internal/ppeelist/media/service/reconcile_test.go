package service

import (
	"testing"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/core"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/repository"
)

func TestReconcileProductionFixture(t *testing.T) {
	idx, _ := repository.OpenIndex(t.TempDir())

	// Valid parent & manual entries (must remain untouched)
	idx.ForcePut(&repository.InstanceRecord{
		Space: core.SpaceOrdinary, Dir: "/115/影视库", Name: "嗜血法医 (2006)",
		Role: core.RoleWork, MediaType: core.TypeSeries, Kind: "tv", ID: 1405, Title: "嗜血法医", Original: "Dexter", Year: 2006,
		Source: core.SourceAuto, At: 100,
	})
	idx.ForcePut(&repository.InstanceRecord{
		Space: core.SpaceOrdinary, Dir: "/115/影视库", Name: "手动指定影片 (2020)",
		Role: core.RoleWork, MediaType: core.TypeMovie, Kind: "movie", ID: 9999, Manual: true, Source: core.SourceManual, At: 100,
	})

	// Anomaly 1: Subs -> Movie 1054041 + 7 RARBG episode dirs under .../Subs
	releaseDir := "/115/影视库/嗜血法医 (2006)/嗜血法医：杀魔新生 第一季 (2021)/Dexter.New.Blood.S01.1080p"
	idx.ForcePut(&repository.InstanceRecord{
		Space: core.SpaceOrdinary, Dir: releaseDir, Name: "Subs",
		Kind: "movie", ID: 1054041, Source: core.SourceAuto, At: 100,
	})
	idx.ForcePut(&repository.InstanceRecord{
		Space: core.SpaceOrdinary, Dir: releaseDir + "/Subs", Name: "Dexter.New.Blood.S01E03.1080p.BluRay.x265-RARBG[eztv.re]",
		None: true, Source: core.SourceAuto, At: 100,
	})

	// Anomaly 2: Legacy Dir corruption on 嗜血法医 第一季 (2006) (even with stale RoleAuxDir)
	idx.ForcePut(&repository.InstanceRecord{
		Space: core.SpaceOrdinary, Dir: releaseDir + "/Subs", Name: "嗜血法医 第一季 (2006)",
		Role: core.RoleAuxDir, Kind: "tv", ID: 1405, Season: 1, Source: core.SourceAuto, At: 100,
	})

	// Anomaly 3: Spin-off falsely inheriting TV 1405
	idx.ForcePut(&repository.InstanceRecord{
		Space: core.SpaceOrdinary, Dir: "/115/影视库/嗜血法医 (2006)", Name: "嗜血法医：杀魔新生 第一季 (2021)",
		Kind: "tv", ID: 1405, Season: 1, Source: core.SourceAuto, At: 100,
	})

	// Anomaly 4: Collection / category shelves
	idx.ForcePut(&repository.InstanceRecord{
		Space: core.SpaceOrdinary, Dir: "/115/影视库", Name: "周星驰电影合集", None: true, Source: core.SourceAuto, At: 100,
	})
	idx.ForcePut(&repository.InstanceRecord{
		Space: core.SpaceOrdinary, Dir: "/115/影视库", Name: "漫威动画", None: true, Source: core.SourceAuto, At: 100,
	})
	idx.ForcePut(&repository.InstanceRecord{
		Space: core.SpaceOrdinary, Dir: "/115/影视库/蜘蛛侠合集", Name: "蜘蛛侠系列 (三部曲 + 超凡 + 漫威 +动画)",
		Kind: "movie", ID: 557, Source: core.SourceAuto, At: 100,
	})

	rep := ReconcileIndex(
		idx,
		false,
		func(dir string) bool { return dir == "/115/影视库" },
		func(dir string) *repository.InstanceRecord {
			if dir == "/115/影视库/嗜血法医 (2006)" {
				return idx.Get(core.SpaceOrdinary, "/115/影视库", "嗜血法医 (2006)")
			}
			return nil
		},
		func(name string) string {
			if name == "嗜血法医 第一季 (2006)" {
				return "/115/影视库/嗜血法医 (2006)"
			}
			return ""
		},
	)

	if rep.UntouchedManual != 1 || rep.PurgedAux != 2 || rep.RepairedDir != 1 || rep.ClearedInheritance != 1 || rep.ReclassifiedCollection != 3 {
		t.Fatalf("unexpected reconcile report: %+v", rep)
	}
	if idx.Get(core.SpaceOrdinary, "/115/影视库", "嗜血法医 (2006)").ID != 1405 {
		t.Fatal("parent TV 1405 was unexpectedly modified")
	}
	if s1 := idx.Get(core.SpaceOrdinary, "/115/影视库/嗜血法医 (2006)", "嗜血法医 第一季 (2006)"); s1 == nil || s1.ID != 1405 || s1.Role != core.RoleSeason {
		t.Fatalf("repaired Season 1 missing or wrong role: %+v", s1)
	}
	if idx.Get(core.SpaceOrdinary, "/115/影视库/嗜血法医 (2006)", "嗜血法医：杀魔新生 第一季 (2021)") != nil {
		t.Fatal("false spin-off inheritance should be cleared for re-lookup")
	}
	if sp := idx.Get(core.SpaceOrdinary, "/115/影视库/蜘蛛侠合集", "蜘蛛侠系列 (三部曲 + 超凡 + 漫威 +动画)"); sp == nil || sp.ID != 0 || sp.Role != core.RoleCollectionDir {
		t.Fatalf("expected 蜘蛛侠系列 reclassified as collection without ID 557, got %+v", sp)
	}
}
