package handles

import (
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"testing"
)

func TestLibraryVideoSubtitle(t *testing.T) {
	entries := []ppeelist.NameEntry{{Name: "Show.S01E01.mkv"}, {Name: "Show.S01E02.mkv"}, {Name: "Show.S01E01.zh.ass"}}
	if got := libraryVideoSubtitle("Show.S01E02.mkv", entries); got != "" {
		t.Fatalf("other episode leaked: %s", got)
	}
	entries = append(entries, ppeelist.NameEntry{Name: "show.S01E02.en.srt"}, ppeelist.NameEntry{Name: "SHOW.S01E02.zh.ass"})
	if got := libraryVideoSubtitle("Show.S01E02.mkv", entries); got != "SHOW.S01E02.zh.ass" {
		t.Fatalf("wanted episode 2 Chinese track, got %s", got)
	}
	if got := libraryVideoSubtitle("Movie.mkv", []ppeelist.NameEntry{{Name: "Movie.mkv"}, {Name: "Chinese.srt"}}); got != "Chinese.srt" {
		t.Fatalf("single movie fallback: %s", got)
	}
	revEntries := []ppeelist.NameEntry{
		{Name: "Show.S01E02.mkv"},
		{Name: "Show.S01E02.en.srt", Size: 100},
		{Name: "Show.S01E02.chs&eng.ass", Size: 200},
		{Name: "Show.S01E02.zh.assrt-r1790000000000000001-150.ass", Size: 150},
		{Name: "Show.S01E02.zh.assrt-r1790000000000000002-160.ass", Size: 50}, // partial write: ignored
	}
	if got := libraryVideoSubtitle("Show.S01E02.mkv", revEntries); got != "Show.S01E02.zh.assrt-r1790000000000000001-150.ass" {
		t.Fatalf("wanted complete latest revision, got %s", got)
	}
	bilingualEntries := []ppeelist.NameEntry{
		{Name: "Movie.mkv"},
		{Name: "Movie.en.srt", Size: 100},
		{Name: "Movie.chs&eng.ass", Size: 200},
	}
	if got := libraryVideoSubtitle("Movie.mkv", bilingualEntries); got != "Movie.chs&eng.ass" {
		t.Fatalf("wanted bilingual ASS over English SRT, got %s", got)
	}
}
