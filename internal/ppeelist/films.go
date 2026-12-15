package ppeelist

import (
	"context"
	stdpath "path"
	"sort"
	"strconv"
	"strings"
	"time"
)

// The film-series page: a folder of films of one TMDB collection ("福尔摩斯小
// 姐" with its three films), or one film of a collection, shows the whole
// collection: every film, which ones are here (and where), which are missing,
// which are not out yet. From the poster store and TMDB (cached for half a
// day), never from the drive beyond the folder's own listing.

// FilmPart is one film of the collection.
type FilmPart struct {
	ID       int     `json:"id"`
	Title    string  `json:"title"`
	Original string  `json:"original,omitempty"`
	Year     int     `json:"year,omitempty"`
	Release  string  `json:"release,omitempty"` // "2026-03-01"; empty when TMDB has no date
	Poster   string  `json:"poster,omitempty"`
	Backdrop string  `json:"backdrop,omitempty"`
	Overview string  `json:"overview,omitempty"`
	Rating   float64 `json:"rating,omitempty"`
	// Place: the folder or video here that is this film; "." for the folder itself; empty when missing.
	// For a folder that is one film, its series' other films beside it are named as in the folder above.
	Place string `json:"place,omitempty"`
	// Released: out already (TMDB release date today or before).
	Released bool `json:"released"`
	// Kind: "movie" or "tv" (a shelf holds series too).
	Kind string `json:"kind,omitempty"`
}

// FilmsView is what a folder of films is: the collection its films belong
// to, one film of none ("film"), or a shelf of several titles ("shelf").
type FilmsView struct {
	Kind     string     `json:"kind"` // "collection", "film", "shelf"
	ID       int        `json:"id"`
	Name     string     `json:"name"`
	Overview string     `json:"overview,omitempty"`
	Poster   string     `json:"poster,omitempty"`
	Backdrop string     `json:"backdrop,omitempty"`
	Parts    []FilmPart `json:"parts"`
	// Film: the folder's own film, when the folder is one.
	Film *FilmPart `json:"film,omitempty"`
}

type tmdbCollection struct {
	ID           int        `json:"id"`
	Name         string     `json:"name"`
	Overview     string     `json:"overview"`
	PosterPath   string     `json:"poster_path"`
	BackdropPath string     `json:"backdrop_path"`
	Parts        []tmdbItem `json:"parts"`
}

var collectionMemo = newMemo[*tmdbCollection]("collections") // "id/language"

// Collection reads a TMDB collection with its films, kept for half a day.
func (t *TMDB) Collection(ctx context.Context, id int) (*tmdbCollection, error) {
	key := strconv.Itoa(id) + "/" + t.Config().Language
	return collectionMemo.fetch(ctx, key, func(ctx context.Context) (*tmdbCollection, error) {
		var c tmdbCollection
		if err := t.get(ctx, "collection/"+strconv.Itoa(id), nil, &c); err != nil {
			return nil, err
		}
		return &c, nil
	})
}

// filmsMax: a folder holding more films than this is a library shelf, not one
// series; shelfMax: more than this is too big to show as one (a library root).
const (
	filmsMax = 16
	shelfMax = 80
)

// Films finds the collection a folder's films belong to; nil when there is
// none, or the folder holds several series (a library root, a mixed shelf).
func (t *TMDB) Films(ctx context.Context, dir string, entries []RenameEntry) (*FilmsView, error) {
	if !t.Enabled() || !t.Config().Enabled || !t.Covers(dir) || dir == "/" {
		return nil, nil
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	// The films here: the folder itself when it is one, and its subfolders and videos.
	type here struct {
		place string
		p     *Poster
	}
	var films []here
	candidates := 0
	for _, e := range entries {
		if Skip(e.Name) || !e.IsDir && !mediaExt.MatchString(e.Name) {
			continue
		}
		candidates++
		if candidates > shelfMax {
			return nil, nil
		}
	}
	today := time.Now().Format("2006-01-02")
	part := func(p *Poster, place string) FilmPart {
		return FilmPart{ID: p.ID, Title: p.Title, Original: p.Original, Year: p.Year, Poster: p.Poster, Backdrop: p.Backdrop,
			Overview: p.Overview, Rating: p.Rating, Place: place, Released: true, Kind: p.Kind}
	}
	var self *Poster
	if p, err := t.subjectOf(ctx, dir, entries); err == nil && p != nil && !p.None && p.Kind == "movie" {
		self = p
	}
	// The folder's own film, with its details (overview, backdrop, collection).
	var own *FilmPart
	filmOf := func() {
		if self == nil || own != nil {
			return
		}
		p := *self
		if d, err := t.cachedDetails(ctx, "movie", self.ID); err == nil {
			p.Overview, p.Backdrop, p.Rating = firstOf(d.Overview, p.Overview), firstOf(d.Backdrop, p.Backdrop), d.Rating
			if p.Poster == "" {
				p.Poster = d.Poster
			}
		}
		f := part(&p, ".")
		own = &f
	}
	alone := func() *FilmsView {
		filmOf()
		if own == nil {
			return nil
		}
		return &FilmsView{Kind: "film", ID: own.ID, Name: own.Title, Overview: own.Overview, Poster: own.Poster, Backdrop: own.Backdrop, Film: own}
	}
	if self != nil {
		videos := 0
		for _, e := range entries {
			if !e.IsDir && mediaExt.MatchString(e.Name) {
				videos++
			}
		}
		// A folder of one film (its video, maybe in parts): the film is the folder.
		if videos > 0 && videos <= 2 && candidates == videos {
			films = append(films, here{".", self})
			filmOf()
		}
	}
	var titles []here // a shelf: every title here, films and series
	if len(films) == 0 {
		if candidates > filmsMax && t.isRoot(dir) {
			return nil, nil
		}
		for _, e := range entries {
			if Skip(e.Name) || !e.IsDir && !mediaExt.MatchString(e.Name) {
				continue
			}
			p, err := t.resolve(ctx, e.Name, dir)
			if err != nil {
				return nil, err
			}
			if !p.None && p.Kind == "movie" {
				films = append(films, here{e.Name, p})
			}
			if !p.None {
				titles = append(titles, here{e.Name, p})
			}
		}
	}
	// Several titles of no one series: a shelf ("周星驰电影合集"), never a library's root.
	shelf := func() *FilmsView {
		if len(titles) < 2 || t.isRoot(dir) {
			return alone()
		}
		view := &FilmsView{Kind: "shelf", Name: pathBase(dir)}
		for _, h := range titles {
			view.Parts = append(view.Parts, part(h.p, h.place))
		}
		sort.SliceStable(view.Parts, func(i, j int) bool {
			a, b := view.Parts[i].Year, view.Parts[j].Year
			if (a == 0) != (b == 0) {
				return b == 0
			}
			return a < b
		})
		for _, p := range view.Parts {
			if view.Backdrop == "" && p.Backdrop != "" {
				view.Backdrop = p.Backdrop
			}
		}
		return view
	}
	if len(films) == 0 || len(films) > filmsMax {
		return shelf(), nil
	}
	// Each film's collection, from its details; the one most of them share.
	counts := map[int]int{}
	byFilm := map[int]string{} // film id -> place here
	for _, f := range films {
		d, err := t.cachedDetails(ctx, "movie", f.p.ID)
		if err != nil || d.Collection == 0 {
			continue
		}
		counts[d.Collection]++
		if byFilm[f.p.ID] == "" {
			byFilm[f.p.ID] = f.place
		}
	}
	best, top := 0, 0
	for id, n := range counts {
		if n > top || n == top && id < best {
			best, top = id, n
		}
	}
	// Most of what is here has to be of that series (a shelf of many series is no series page).
	if best == 0 || top*10 < len(films)*6 || len(titles) > 0 && top*10 < len(titles)*6 {
		return shelf(), nil
	}
	c, err := t.Collection(ctx, best)
	if err != nil {
		return nil, err
	}
	// The folder is one film: its series' other films may be beside it
	// ("星球大战合集/星球大战2 (2002)/"), or anywhere else in the library
	// ("潜伏/潜伏2 (2013)/" while looking at "潜伏 (2011)/"), known from the
	// poster records (no drive listing). A folder over a video file.
	partIDs := map[int]bool{}
	for _, item := range c.Parts {
		partIDs[item.ID] = true
	}
	hasExtrasSeg := func(p string) bool {
		for _, seg := range strings.Split(strings.Trim(p, "/"), "/") {
			if seg != "" && extrasFolder.MatchString(strings.TrimSpace(seg)) {
				return true
			}
		}
		return false
	}
	up := stdpath.Dir(dir)
	var libEntries []Poster
	t.mu.Lock()
	if own != nil {
		considerSibling := func(entry *Poster) {
			if entry == nil || entry.Dir != up || entry.None || entry.Kind != "movie" || entry.Name == "" || entry.Name == pathBase(dir) {
				return
			}
			if cur := byFilm[entry.ID]; cur == "" || cur != "." && mediaExt.MatchString(cur) && !mediaExt.MatchString(entry.Name) {
				byFilm[entry.ID] = entry.Name
			}
		}
		for _, entry := range t.byPath {
			considerSibling(entry)
		}
		for _, entry := range t.entries {
			considerSibling(entry)
		}
	}
	seenLib := map[string]bool{}
	collectLib := func(entry *Poster) {
		if entry != nil && !entry.None && entry.Kind == "movie" && entry.Name != "" && partIDs[entry.ID] {
			k := entry.Dir + "/" + entry.Name
			if !seenLib[k] {
				seenLib[k] = true
				libEntries = append(libEntries, *entry)
			}
		}
	}
	for _, entry := range t.byPath {
		collectLib(entry)
	}
	for _, entry := range t.entries {
		collectLib(entry)
	}
	t.mu.Unlock()
	for _, entry := range libEntries {
		if !t.InLibrary(entry.Dir) {
			continue
		}
		full := stdpath.Join(entry.Dir, entry.Name)
		if full == dir || hasExtrasSeg(full) {
			continue
		}
		if cur := byFilm[entry.ID]; cur == "" || cur != "." && mediaExt.MatchString(cur) && !mediaExt.MatchString(entry.Name) {
			byFilm[entry.ID] = full
		}
	}
	view := &FilmsView{Kind: "collection", Film: own, ID: c.ID, Name: c.Name, Overview: c.Overview, Poster: c.PosterPath, Backdrop: c.BackdropPath}
	for _, item := range c.Parts {
		p := item.poster("movie")
		view.Parts = append(view.Parts, FilmPart{ID: p.ID, Title: p.Title, Original: p.Original, Year: p.Year, Release: item.ReleaseDate,
			Poster: p.Poster, Backdrop: p.Backdrop, Overview: p.Overview, Rating: p.Rating, Place: byFilm[p.ID],
			Released: item.ReleaseDate != "" && item.ReleaseDate <= today, Kind: "movie"})
	}
	// In release order; films without a date (announced) last.
	sort.SliceStable(view.Parts, func(i, j int) bool {
		a, b := view.Parts[i].Release, view.Parts[j].Release
		if (a == "") != (b == "") {
			return b == ""
		}
		return a < b
	})
	return view, nil
}
