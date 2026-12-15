package artwork

import (
	"testing"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/core"
)

func TestArtworkPriorityMatrix(t *testing.T) {
	if d := Resolve(core.TypeMovie, core.RoleWork, Candidates{ManualPoster: "/m.jpg", MoviePoster: "/tmdb.jpg", LocalCover: "/c.jpg"}); d.URL != "/m.jpg" {
		t.Fatalf("movie manual should win, got %+v", d)
	}
	if d := Resolve(core.TypeMovie, core.RoleWork, Candidates{LocalCover: "/c.jpg"}); d.URL != "/c.jpg" {
		t.Fatalf("movie local cover fallback failed: %+v", d)
	}
	if d := Resolve(core.TypeSeries, core.RoleSeason, Candidates{SeriesPoster: "/series.jpg"}); d.URL != "/series.jpg" {
		t.Fatalf("season should inherit series poster when season poster missing: %+v", d)
	}
	if d := Resolve(core.TypeSeries, core.RoleEpisode, Candidates{VideoThumb: "/thumb.jpg", SeriesBackdrop: "/bg.jpg"}); d.Kind != "thumb" || d.URL != "/thumb.jpg" {
		t.Fatalf("episode should fall back to video thumb: %+v", d)
	}
	if d := Resolve(core.TypeUnknown, core.RoleAuxDir, Candidates{MoviePoster: "/subs.jpg"}); d.Kind != "folder_icon" {
		t.Fatalf("aux dir must always render folder_icon, got %+v", d)
	}
	if d := Resolve(core.TypeCollection, core.RoleCollectionDir, Candidates{ChildPosters: []string{"/1.jpg", "/2.jpg"}}); d.Kind != "mosaic" || len(d.Mosaic) != 2 {
		t.Fatalf("collection mosaic fallback failed: %+v", d)
	}
}
