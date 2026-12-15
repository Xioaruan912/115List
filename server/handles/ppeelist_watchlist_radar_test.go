package handles

import (
	"testing"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
)

func TestScoreLibraryRadarHit(t *testing.T) {
	item4K := WatchlistItem{
		Key:        "movie:100",
		Kind:       "movie",
		ID:         100,
		Title:      "沙丘2",
		Year:       2024,
		TargetSpec: "4k_cnsub",
	}

	if sc := scoreLibraryRadarHit(item4K, ppeelist.ResourceHit{
		Kind: "115", Title: "沙丘2 (2024) 1080p 中字", URL: "https://115.com/s/abc", Size: 4 << 30,
	}); sc >= 0 {
		t.Fatalf("expected 1080p hit to be rejected for 4k_cnsub, got %d", sc)
	}

	if sc := scoreLibraryRadarHit(item4K, ppeelist.ResourceHit{
		Kind: "115", Title: "沙丘2 (2024) 2160p HDR", URL: "https://115.com/s/abc", Size: 20 << 30,
	}); sc >= 0 {
		t.Fatalf("expected 4K without CN sub to be rejected for 4k_cnsub, got %d", sc)
	}

	if sc := scoreLibraryRadarHit(item4K, ppeelist.ResourceHit{
		Kind: "115", Title: "沙丘2 (2021) 2160p 中字", URL: "https://115.com/s/abc", Size: 20 << 30,
	}); sc >= 0 {
		t.Fatalf("expected mismatched year to be rejected, got %d", sc)
	}

	hit115 := ppeelist.ResourceHit{
		Kind: "115", Title: "Dune.Part.Two.2024.2160p.DV.HDR.中字", URL: "https://115.com/s/abc", Size: 22 << 30,
	}
	hitMag := ppeelist.ResourceHit{
		Kind: "magnet", Title: "Dune.Part.Two.2024.2160p.REMUX.中字", URL: "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567", Seeders: 60,
	}
	s115 := scoreLibraryRadarHit(item4K, hit115)
	sMag := scoreLibraryRadarHit(item4K, hitMag)
	if s115 <= 0 || sMag <= 0 || s115 <= sMag {
		t.Fatalf("expected verified 115 share (%d) > magnet (%d) > 0", s115, sMag)
	}

	tvItem := WatchlistItem{Key: "tv:200", Kind: "tv", ID: 200, Title: "辐射", Year: 2024, TargetSpec: "any"}
	if sc := scoreLibraryRadarHit(tvItem, ppeelist.ResourceHit{
		Kind: "magnet", Title: "Fallout.2024.S01E05.1080p.WEB-DL", URL: "magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", Seeders: 20,
	}); sc >= 0 {
		t.Fatalf("expected mid-season single episode E05 to be rejected for TV radar, got %d", sc)
	}
	if sc := scoreLibraryRadarHit(tvItem, ppeelist.ResourceHit{
		Kind: "115", Title: "辐射 Fallout 2024 S01 全集 1080p", URL: "https://115.com/s/xyz", Size: 10 << 30,
	}); sc <= 0 {
		t.Fatalf("expected full season pack to score > 0, got %d", sc)
	}
}
