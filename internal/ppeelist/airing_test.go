package ppeelist

import (
	"testing"
	"time"
)

func TestCachedAirDatesAndOrder(t *testing.T) {
	tm := planTMDB(t, nil, nil)
	lang := tm.Config().Language
	key := "42/1/" + lang
	episodesMemo.put(key, []tmdbEpisode{{EpisodeNumber: 1, AirDate: "2026-01-01"}, {EpisodeNumber: 2, AirDate: ""}, {EpisodeNumber: 3, AirDate: "2026-01-02"}, {EpisodeNumber: 3, AirDate: "2026-01-03"}})
	if got := tm.CachedAirDates(42, 1); len(got) != 3 || got[1] != "2026-01-01" || got[3] != "" {
		t.Fatal(got)
	}
	orderMemo.put("42/"+lang, tvOrder{Applies: true, Episodes: map[string][]tmdbEpisode{"1": {{EpisodeNumber: 1, AirDate: "2025-01-01"}}}})
	if got := tm.CachedAirDates(42, 1); len(got) != 1 || got[1] != "2025-01-01" {
		t.Fatal(got)
	}
	if len(tm.CachedAirDates(42, 0)) != 0 {
		t.Fatal("specials counted")
	}
}
func TestBundleStateAndReviewAlias(t *testing.T) {
	o := &Organize{path: t.TempDir() + "/organize.json", at: map[string]organizeEntry{}}
	if err := o.QueueBundle("/root/A", "auto-1"); err != nil {
		t.Fatal(err)
	}
	o.RenamedDir("/root/A", "/root/B")
	if o.BundleBatch("/root/B") != "auto-1" {
		t.Fatal("lost batch")
	}
	if err := o.RememberRestoredFile("/root/A.mkv", 10); err != nil {
		t.Fatal(err)
	}
	if !o.WasRestored("/root/A.mkv", 10) || o.WasRestored("/root/A.mkv", 9) {
		t.Fatal("wrong override")
	}
	_, done, _ := o.Children("/root")
	if len(done) > 0 {
		t.Fatal(done)
	}
	idx := &NameIndex{dirs: map[string]*nameDir{"/root/B": {At: 12}}}
	if !idx.LastListing("/root/B").Equal(time.Unix(12, 0)) || !idx.LastListing("/other").IsZero() {
		t.Fatal("timestamp")
	}
	tm := filmsTMDB(t, nil, nil)
	tm.Set("原名 (2021)", "/lib", &Poster{Kind: "tv", ID: 555, Title: "原名", Aliases: []string{"Other Title"}, Year: 2021})
	if p := tm.EpisodeSeries("/lib", "Other.Title.S01E02.mkv"); p == nil || p.ID != 555 {
		t.Fatal(p)
	}
	if p := tm.EpisodeSeries("/other", "Other.Title.S01E02.mkv"); p != nil {
		t.Fatal(p)
	}
	tm.Set("重名 (2016)", "/lib", &Poster{Kind: "tv", ID: 556, Title: "重名", Aliases: []string{"Other Title"}, Year: 2016})
	if tm.EpisodeSeries("/lib", "Other.Title.S01E02.mkv") != nil {
		t.Fatal("ambiguous alias")
	}
}

func TestAuditEpisodes(t *testing.T) {
	for name, want := range map[string][2]int{"Show.S02E14.mkv": {2, 2}, "Show.S02E03.mkv": {2, 3}} {
		var got [2]int
		if !AuditEpisodes(name, 2, []int{12, 10}, func(s, e int) { got = [2]int{s, e} }) || got != want {
			t.Fatal(name, got)
		}
	}
}
