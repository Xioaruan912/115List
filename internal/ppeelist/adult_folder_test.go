package ppeelist

import "testing"

func TestAdultFolders(t *testing.T) {
	s := newAdultStore(t.TempDir())
	it := s.IndexFile("/fixture", "clip.webm", false, 20)
	defer func() { s.saveAt.Stop() }()
	s.SetStar(it.Key, true)
	for _, folder := range []string{"影院", "影院", "假期"} {
		if !s.SetFolder(it.Key, folder, true) {
			t.Fatal(folder)
		}
	}
	s.IndexFile("/fixture", "clip.webm", false, 20)
	s.save()
	r := newAdultStore(s.dir)
	got, _ := r.Get(it.Key)
	if len(got.Folders) != 2 || !got.Starred || r.SetFolder(it.Key, " ", true) {
		t.Fatal(got)
	}
	r.SetFolder(it.Key, "影院", false)
	defer r.saveAt.Stop()
	got, _ = r.Get(it.Key)
	if len(got.Folders) != 1 || got.Folders[0] != "假期" {
		t.Fatal(got)
	}
}
