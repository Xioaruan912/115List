package handles

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"testing"

	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/stream"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
)

const testSubtitleText = "1\n00:00:01,000 --> 00:00:03,000\n字幕\n"

func TestSubtitleWriterReplacementNeverTouchesPriorVersions(t *testing.T) {
	existing := []model.Obj{
		&model.Object{Name: "Show.chs.srt"},
		&model.Object{Name: "Show.eng.ass"},
		&model.Object{Name: "Show.sub"},
		&model.Object{Name: "Show.idx"},
		&model.Object{Name: "Show.extra.chs.srt"},
	}
	w := newSubtitleWriter(context.Background(), "/fixture", existing)
	writes := 0
	w.put = func(file *stream.FileStream) error {
		writes++
		if !regexp.MustCompile(`^Show\.chs\.assrt-r[0-9]{19}-` + fmt.Sprint(len(testSubtitleText)) + `\.srt$`).MatchString(file.GetName()) {
			t.Fatalf("unsafe target %s", file.GetName())
		}
		if writes == 1 {
			return errors.New("timeout")
		}
		return nil
	}
	if name, err := w.save("Show.chs.srt", []byte("not a subtitle"), true, false); err == nil || name != "" || writes != 0 {
		t.Fatalf("invalid content was submitted %s %v", name, err)
	}
	if name, err := w.save("Show.chs.srt", []byte(testSubtitleText), true, false); err == nil || name != "" {
		t.Fatalf("unexpected success %s", name)
	}
	if name, err := w.save("Show.chs.srt", []byte(testSubtitleText), true, false); err != nil || name == "" {
		t.Fatalf("retry failed %s %v", name, err)
	}
	for _, old := range existing {
		if !w.taken[strings.ToLower(old.GetName())] {
			t.Fatalf("lost %s", old.GetName())
		}
	}
}

func TestSubtitleWriterSeasonIsolatesErrors(t *testing.T) {
	w := newSubtitleWriter(context.Background(), "/fixture", []model.Obj{
		&model.Object{Name: "S01E01.chs.srt"}, &model.Object{Name: "S01E02.chs.srt"},
	})
	w.put = func(file *stream.FileStream) error {
		if strings.HasPrefix(file.GetName(), "S01E01.") {
			return errors.New("disk full")
		}
		return nil
	}
	pairs := []ppeelist.SeasonSubMatch{
		{Video: "S01E01.mkv", File: "1.chs.srt"}, {Video: "S01E02.mkv", File: "2.chs.srt"}, {Video: "S01E03.mkv", File: "3.chs.srt"},
	}
	saved, skipped, problems := w.saveSeason(pairs, map[string][]byte{"1.chs.srt": []byte(testSubtitleText), "2.chs.srt": []byte(testSubtitleText)}, "chs", true)
	if len(saved) != 1 || saved[0]["video"] != "S01E02.mkv" || !strings.HasPrefix(saved[0]["name"].(string), "S01E02.chs.assrt-r") || skipped != 0 || len(problems) != 2 {
		t.Fatalf("unexpected batch result %v %d %v", saved, skipped, problems)
	}
}

func TestSubtitleWriterReservesNamesAndRefusesExhaustedFallback(t *testing.T) {
	w := newSubtitleWriter(context.Background(), "/fixture", []model.Obj{
		&model.Object{Name: "SHOW.chs.srt"}, &model.Object{Name: "Show.chs.local.srt", IsFolder: true},
	})
	w.put = func(file *stream.FileStream) error { return nil }
	for _, test := range []struct {
		local bool
		want  string
	}{
		{true, "Show.chs.local.assrt.srt"},
		{false, "Show.chs.assrt.srt"},
		{false, "Show.chs.assrt-2.srt"},
	} {
		got, err := w.save("Show.chs.srt", []byte(testSubtitleText), false, test.local)
		if err != nil || got != test.want {
			t.Fatalf("saved %q, want %q, err %v", got, test.want, err)
		}
	}
	if got := uniqueSubtitleFallbackName("Show.chs.srt", func(string) bool { return true }); got != "" {
		t.Fatalf("saturated names must not overwrite %q", got)
	}
}

func TestUniqueSubtitleFallbackName(t *testing.T) {
	taken := map[string]bool{
		"Show.chs&eng.ass":       true,
		"Show.chs&eng.assrt.ass": true,
	}
	got := uniqueSubtitleFallbackName("Show.chs&eng.ass", func(name string) bool { return taken[name] })
	if got != "Show.chs&eng.assrt-2.ass" {
		t.Fatalf("uniqueSubtitleFallbackName() = %q, want %q", got, "Show.chs&eng.assrt-2.ass")
	}
}

func TestSubtitleWriterStripsExistingRevisionStem(t *testing.T) {
	w := newSubtitleWriter(context.Background(), "/fixture", []model.Obj{
		&model.Object{Name: "Show.chs.assrt-r1700000000000000000-42.srt"},
	})
	w.put = func(file *stream.FileStream) error { return nil }
	got, err := w.save("Show.chs.assrt-r1700000000000000000-42.srt", []byte(testSubtitleText), true, false)
	if err != nil {
		t.Fatalf("save failed: %v", err)
	}
	wantRe := regexp.MustCompile(`^Show\.chs\.assrt-r[0-9]{19}-` + fmt.Sprint(len(testSubtitleText)) + `\.srt$`)
	if !wantRe.MatchString(got) {
		t.Fatalf("expected single revision suffix, got %q", got)
	}
}
