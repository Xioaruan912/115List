package ppeelist

import "testing"

func TestShortFolderRescan(t *testing.T) {
	dir := t.TempDir()
	s := newShortsStore(dir)
	clip := ShortItem{Key: "/a", Starred: true, Tags: []string{"tag"}}
	s.Upsert(clip)
	for _, f := range []string{"海边", "海边", "旅行"} {
		if s.ChangeFolder([]string{"/a", "/missing"}, f, true) != 1 {
			t.Fatal(f)
		}
	}
	s.Upsert(clip)
	s.SaveNow()
	restored := newShortsStore(dir)
	a, _ := restored.Get("/a")
	if len(a.Folders) != 2 {
		t.Fatal(a)
	}
	restored.ChangeFolder([]string{"/a"}, "海边", false)
	b, _ := restored.Get("/a")
	if len(b.Folders) != 1 || b.Folders[0] != "旅行" || !b.Starred || len(b.Tags) != 1 {
		t.Fatal(b)
	}
}
