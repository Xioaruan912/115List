package repository

import (
	"os"
	"path/filepath"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/classifier"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/core"
)

// V1Entry represents the v1 posters.json fields needed for zero-loss migration.
type V1Entry struct {
	Kind           string
	ID             int
	Title          string
	Original       string
	Year           int
	Poster         string
	Backdrop       string
	Overview       string
	Rating         float64
	Rev            int
	Cat            string
	Genres         []string
	GenresKnown    bool
	Region         string
	RegionKnown    bool
	Studios        []string
	StudiosKnown   bool
	Collection     int
	CollectionName string
	Runtime        int
	Certification  string
	People         []string
	Aliases        []string
	SeriesStatus   string
	TotalSeasons   int
	TotalEpisodes  int
	Season         int
	Name           string
	Dir            string
	Manual         bool
	None           bool
	At             int64
}

// EnsureV1Backup creates posters.json.v1.bak atomically if posters.json exists and no backup exists yet.
func EnsureV1Backup(dir string) error {
	src := filepath.Join(dir, "posters.json")
	dst := filepath.Join(dir, "posters.json.v1.bak")
	if _, err := os.Stat(dst); err == nil {
		return nil // already backed up
	}
	raw, err := os.ReadFile(src)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	tmp := dst + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, dst)
}

// MigrateV1Entries imports v1 poster entries into the path-scoped Index without wiping
// valid or manual records.
func MigrateV1Entries(idx *Index, entries map[string]V1Entry) int {
	migrated := 0
	for key, e := range entries {
		name := e.Name
		if name == "" {
			name = key
		}
		if name == "" || e.Dir == "" {
			continue
		}
		cls := classifier.Classify(core.ClassifyContext{
			Space: core.SpaceOrdinary,
			Dir:   e.Dir,
		}, core.EntryInput{Name: name})

		src := core.SourceAuto
		if e.Manual {
			src = core.SourceManual
		}
		mType := core.WorkType(e.Kind, e.Cat, cls.MediaTypeHint)
		rec := &InstanceRecord{
			Space:          core.SpaceOrdinary,
			Dir:            e.Dir,
			Name:           name,
			Role:           cls.Role,
			MediaType:      mType,
			Source:         src,
			Confidence:     cls.Confidence,
			Kind:           e.Kind,
			ID:             e.ID,
			Season:         e.Season,
			Title:          e.Title,
			Original:       e.Original,
			Year:           e.Year,
			Poster:         e.Poster,
			Backdrop:       e.Backdrop,
			Overview:       e.Overview,
			Rating:         e.Rating,
			Rev:            e.Rev,
			Cat:            e.Cat,
			Genres:         append([]string(nil), e.Genres...),
			GenresKnown:    e.GenresKnown,
			Region:         e.Region,
			RegionKnown:    e.RegionKnown,
			Studios:        append([]string(nil), e.Studios...),
			StudiosKnown:   e.StudiosKnown,
			Collection:     e.Collection,
			CollectionName: e.CollectionName,
			Runtime:        e.Runtime,
			Certification:  e.Certification,
			People:         append([]string(nil), e.People...),
			Aliases:        append([]string(nil), e.Aliases...),
			SeriesStatus:   e.SeriesStatus,
			TotalSeasons:   e.TotalSeasons,
			TotalEpisodes:  e.TotalEpisodes,
			None:           e.None,
			Manual:         e.Manual,
			At:             e.At,
			Reason:         "migrated-v1",
		}
		if idx.Put(rec) {
			migrated++
		}
	}
	return migrated
}
