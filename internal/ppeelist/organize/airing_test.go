package organize

import (
	"slices"
	"testing"
	"time"
)

func TestAiringCutoff(t *testing.T) {
	now := time.Date(2026, 12, 17, 2, 0, 0, 0, time.FixedZone("HKT", 8*3600))
	d := map[int]string{1: "2026-11-02", 2: "2026-12-15", 3: "2026-12-16", 4: "2026-12-17", 5: "", 6: "2026-02-30", 7: "2999-01-01", 0: "2024-01-01"}
	r := CheckAir(d, map[int]bool{1: true, 4: true}, now)
	if r.Aired != 3 || r.Have != 1 || !r.Unknown || !slices.Equal(r.Missing, []int{2, 3}) {
		t.Fatal(r)
	}
	var inv Inventory
	track := Track{Kind: "tv", ID: 42, Season: 1, Episode: 1, End: 2}
	inv.AddVideo(track, 100, "same")
	inv.AddVideo(track, 100, "same")
	inv.AddVideo(track, 100, "other")
	inv.AddVideo(track, 100, "")
	inv.AddVideo(track, 100, "")
	report := inv.WithAirDates(func(id, s int) map[int]string { return d }, now)
	if report.Copies != 1 || report.Versions != 3 || report.Aired != 3 || report.Missing != 1 || !slices.Equal(report.MissingLabels, []string{"S01E03"}) || report.Episodes != 2 {
		t.Fatal(report)
	}
	inv.Add(Track{Kind: "tv", ID: 42, Season: 1, Episode: 5}, 13)
	fallback := inv.WithAirDates(func(int, int) map[int]string { return nil }, now)
	if fallback.Missing != 0 || fallback.Aired != 0 || len(fallback.Gaps) != 1 {
		t.Fatal(fallback)
	}
}
