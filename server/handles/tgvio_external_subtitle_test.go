package handles

import (
	"github.com/OpenListTeam/OpenList/v4/internal/tgvio"
	"testing"
)

func TestLibraryVideoSubtitle(t *testing.T) {
	entries := []tgvio.NameEntry{{Name: "Show.S01E01.mkv"}, {Name: "Show.S01E02.mkv"}, {Name: "Show.S01E01.zh.ass"}}
	if got := libraryVideoSubtitle("Show.S01E02.mkv", entries); got != "" {
		t.Fatalf("other episode leaked: %s", got)
	}
	entries = append(entries, tgvio.NameEntry{Name: "show.S01E02.en.srt"}, tgvio.NameEntry{Name: "SHOW.S01E02.zh.ass"})
	if got := libraryVideoSubtitle("Show.S01E02.mkv", entries); got != "SHOW.S01E02.zh.ass" {
		t.Fatalf("wanted episode 2 Chinese track, got %s", got)
	}
	if got := libraryVideoSubtitle("Movie.mkv", []tgvio.NameEntry{{Name: "Movie.mkv"}, {Name: "Chinese.srt"}}); got != "Chinese.srt" {
		t.Fatalf("single movie fallback: %s", got)
	}
}
