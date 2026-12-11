package handles

import (
	"reflect"
	"testing"

	"github.com/OpenListTeam/OpenList/v4/internal/model"
)

func TestExistingVideoSubtitles(t *testing.T) {
	objs := []model.Obj{
		&model.Object{Name: "嗜血法医 - S01E01 - 德克斯特.chs&eng.ass"},
		&model.Object{Name: "嗜血法医 - S01E02 - 鳄鱼.mkv"},
		&model.Object{Name: "嗜血法医 - S01E02 - 鳄鱼.chs&eng.ass"},
		&model.Object{Name: "嗜血法医 - S01E02 - 鳄鱼.chs&eng.assrt.ass"},
		&model.Object{Name: "嗜血法医 - S01E02 - 鳄鱼.nfo"},
		&model.Object{Name: "嗜血法医 - S01E03 - 初试屠刀.srt"},
		&model.Object{Name: "subs", IsFolder: true},
	}

	got := existingVideoSubtitles(objs, "嗜血法医 - S01E02 - 鳄鱼.mkv")
	want := []string{
		"嗜血法医 - S01E02 - 鳄鱼.chs&eng.ass",
		"嗜血法医 - S01E02 - 鳄鱼.chs&eng.assrt.ass",
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("existingVideoSubtitles() = %v, want %v", got, want)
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
