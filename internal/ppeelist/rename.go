package ppeelist

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	stdpath "path"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/anime"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/classifier"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/core"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist/media/series"
)

// Renaming a folder's videos after TMDB, so a library reads the same way
// everywhere: films become "片名 (年份).mkv", episodes "剧名 - S02E05 - 集名.mkv",
// subtitles follow their video, and the folder itself can become "片名 (年份)"
// or "剧名 第二季 (年份)". The plan is computed here and shown to the person
// first; nothing is renamed until they apply the rows they keep.

// RenameEntry is one object of the folder being planned.
type RenameEntry struct {
	Name  string `json:"name"`
	IsDir bool   `json:"is_dir"`
	Size  int64  `json:"size,omitempty"`
}

// RenameItem is one proposed rename.
type RenameItem struct {
	MediaID   int    `json:"-"` // Identity of this film, including multi-film shelves.
	Old       string `json:"old"`
	New       string `json:"new,omitempty"`
	Kind      string `json:"kind"` // "video", "subtitle", "extra" (.nfo, -thumb.jpg), "folder", "junk", "unwrap", "up"
	Season    int    `json:"season,omitempty"`
	Episode   int    `json:"episode,omitempty"`
	MatchedBy string `json:"matched_by,omitempty"` // selected video: "file" or "folder"
	Reason    string `json:"reason,omitempty"`     // why there is no proposal
	Size      int64  `json:"size,omitempty"`       // for versions of one episode, to tell them apart
	// Action, for rows that are no rename: "delete" (an ad or leftover file,
	// kind "junk") or "unwrap" (a folder wrapped around the film: its contents
	// move up here and it goes, kind "unwrap").
	Action string `json:"action,omitempty"`
	// Into: a film of a folder of several goes into a folder of its own of this
	// name, made here ("流浪地球/流浪地球 (2019)/流浪地球 (2019).mkv").
	Into string `json:"into,omitempty"`
}

// RenamePlan is what the person reviews.
type RenamePlan struct {
	Subject *Poster      `json:"subject,omitempty"`
	Season  int          `json:"season,omitempty"` // the season the episodes were named under
	Items   []RenameItem `json:"items"`
	Reason  string       `json:"reason,omitempty"` // the whole folder could not be planned
	// Need is "season" when the series has several seasons and nothing says
	// which one this folder is: nothing is proposed until the person picks one.
	Need string `json:"need,omitempty"`
	// Inherited: the folder found nothing of its own (or is part of the series
	// above it) and is named after the folder above.
	Inherited bool `json:"inherited,omitempty"`
	// Film: the folder is one film's (not a series or a shelf of several):
	// what is below it is that film too.
	Film bool `json:"film,omitempty"`
	// Shelf: TMDB knows no film by the folder's name, but it holds films (a
	// collection of someone's films, a box of several series): planned film by
	// film; it keeps its name, and can spill its contents into the folder above.
	Shelf bool `json:"shelf,omitempty"`
	// SeriesFirst: the folder is named for a series; its earliest film (TMDB
	// id), recorded as the folder's cover when it is renamed.
	SeriesFirst int `json:"series_first,omitempty"`
}

// RenameInherit is what the folder above a subfolder was planned as, for
// subfolders that name nothing themselves ("Subs", "Season 2", "第五季").
type RenameInherit struct {
	Kind   string `json:"kind"`
	ID     int    `json:"id"`
	Season int    `json:"season,omitempty"`
	// Film: the folder above is one film's folder (RenamePlan.Film); a film
	// above that is a series or a shelf says nothing about its subfolders.
	Film bool `json:"film,omitempty"`
}

var (
	mediaExt     = classifier.MediaExtRe
	audioSidecar = regexp.MustCompile(`(?i)\.(ac3|eac3|dts|dtshd|mka|aac|flac|m4a|thd|truehd|atmos)$`)
	subtitleExt  = regexp.MustCompile(`(?i)\.(srt|ass|ssa|vtt|sub|idx|sup|nfo)$`)
	badChars     = regexp.MustCompile(`[/\\:*?"<>|\x00-\x1f]+`)

	epSxxEyy    = classifier.EpSxxEyyRe
	epSeasonNum = classifier.EpSeasonNumRe
	epCN        = classifier.EpCNRe
	epTag       = classifier.EpTagRe
	epBracket   = classifier.EpBracketRe
	epDash      = classifier.EpDashRe
	epBare      = classifier.EpBareRe
	// TMDB's stand-in for an episode with no title yet ("第 1 集", "Episode 1"): not worth a file name.
	placeholderTitle = regexp.MustCompile(`(?i)^(?:第\s*\d+\s*[集话話]|episode\s*\d+|ep\.?\s*\d+)$`)
	resolutionTag    = regexp.MustCompile(`(?i)\b(?:4320|2160|1440|1080|720|576|480)[pi]\b|\b[48]k\b`)
	// Artwork media servers keep beside a video ("…-thumb.jpg", "…-poster.png").
	companionImage = regexp.MustCompile(`(?i)-(?:thumb|poster|fanart|landscape|banner|clearart|logo|disc)\.(?:jpe?g|png|webp)$`)
	langTag        = regexp.MustCompile(`(?i)^(?:(?:en|eng|zh|chi|zho|chs|cht|sc|tc|gb|big5|ja|jp|jpn|ko|kor|fr|fre|de|ger|es|spa|ru|rus|it|pt|th|vi)(?:[-_](?:cn|tw|hk|hans|hant|sg|us|gb|br))?|forced|sdh|default|cc|(?:简|繁|中|英|日|韩|双语|体|文|字幕|[&+\-_])+)$`)
	partTag        = regexp.MustCompile(`(?i)(?:^|[^a-z0-9])(?:cd|disc|disk|part|pt)[ ._-]?(\d{1,2})(?:[^0-9]|$)`)
	// What downloads bring besides the film: a release site's ad (".txt",
	// ".url", a page), a torrent client's padding file, a drive's half-uploaded
	// leftover (".x.mkv.baiduyun.uploading.cfg").
	knownAd = regexp.MustCompile(`(?i)^(?:rarbg|rartv)\.(?:txt|url)$`)
	junkAny = regexp.MustCompile(`(?i)^_{3,}padding_file|\.(?:uploading|downloading)\.cfg$|\.(?:!qb|bc!|aria2|torrent)$|^(?:thumbs\.db|desktop\.ini|\.ds_store)$`)
)

// A release site's own ad, by its name: "更多电视剧集下载请访问 高清剧集网官网（www.DDHDTV.com）.png",
// "【更多无水印蓝光电影请访问 www.BBQDDQ.com】.DOC", "官方Telegram交流群@xxx.url". A film's own
// files (its video, artwork such as "poster.jpg") say none of this.
var adWords = regexp.MustCompile(`(?i)www\.|https?[:：]|\.(?:com|net|org|cc|me|tv|xyz|top|vip|cn)\b|下载|访问|官网|网址|地址|发布页|扫码|二维码|关注|公众号|交流群|电报群|telegram|t\.me|@|无水印|更多.{0,6}(?:电影|剧集|资源)`)

// adEpisode: a name with an episode in it is the title's own (ads never number episodes).
var adEpisode = regexp.MustCompile(`(?i)\bS\d{1,2}E\d{1,4}\b|第\s*\d+\s*[集话話期]`)

// adMax: an ad is small, whatever its kind (a picture, a note, a page, a
// document, a clip); a film's video is far larger, so a big file always stays.
const adMax = 20 << 20

// IsJunk reports whether a file is an ad or a leftover a download brought, not
// part of the film. One rule for any kind of file: a small file whose name
// advertises a site (subtitles excepted: their names often carry the
// subtitle site's address), and what downloads leave behind (padding files,
// unfinished uploads, torrents, Thumbs.db). Ordinary notes and saved pages stay.
func IsJunk(e RenameEntry) bool {
	if e.IsDir {
		return false
	}
	switch {
	case junkAny.MatchString(e.Name):
		return true
	case audioSidecar.MatchString(e.Name), subtitleExt.MatchString(e.Name), companionImage.MatchString(e.Name), adEpisode.MatchString(e.Name):
		// A subtitle, a film's or an episode's artwork ("…S01E720.完美的二维码比赛-thumb.jpg"), anything
		// named for an episode: its name is the title's, not an ad, whatever words it has.
		return false
	case adWords.MatchString(e.Name):
		return e.Size < adMax
	}
	return knownAd.MatchString(e.Name) && e.Size < 64<<10
}

// collectionAliases: a TMDB collection whose own Chinese name would mislead
// here (or collide with another franchise's folder).
var collectionAliases = map[int]string{
	747874: "漫威动画", // "Heroes United": TMDB calls it 英雄联盟（动画系列）
}

// CollectionFolderName names a folder of films of one TMDB collection: the
// collection's own name when the films' titles are only its short form
// ("侏罗纪" -> "侏罗纪公园"), else what their titles share ("招魂").
func CollectionFolderName(id int, collection string, titles []string) string {
	if alias, ok := collectionAliases[id]; ok {
		return alias
	}
	prefix := sharedTitlePrefix(titles)
	base := SafeName(collectionSuffix.ReplaceAllString(collection, ""))
	switch {
	case prefix != "" && base != "" && strings.HasPrefix(normalizeTitle(base), normalizeTitle(prefix)):
		return base
	case prefix != "":
		return SafeName(prefix)
	default:
		return base
	}
}

// sharedTitlePrefix: what titles start with ("侏罗纪公园", "侏罗纪世界" -> "侏罗纪").
func sharedTitlePrefix(titles []string) string {
	prefix := ""
	if len(titles) > 0 {
		prefix = titles[0]
		for _, t := range titles[1:] {
			a, b := []rune(prefix), []rune(t)
			i := 0
			for i < len(a) && i < len(b) && a[i] == b[i] {
				i++
			}
			prefix = string(a[:i])
		}
	}
	return strings.TrimRight(prefix, " 0123456789:：·.-_（(【[之的与和")
}

// seriesFolder is CollectionFolderName for a collection with no id (tests).
func seriesFolder(titles []string, collection string) string {
	return CollectionFolderName(0, collection, titles)
}

// collectionWord: a folder named as a collection of films.
var collectionWord = regexp.MustCompile(`(?i)合集|系列|全集|电影集|作品集|三部曲|套装|collection|trilogy`)

var bracketed = regexp.MustCompile(`[\[【（(]\s*([^\]】）)]+?)\s*[\]】）)]`)

// bracketTitle: the title a release puts in brackets ("[DBD-Raws][黑色五叶草][001-170TV全集+特别篇]…").
func bracketTitle(name string) string {
	best, bestHan := "", 0
	for _, m := range bracketed.FindAllStringSubmatch(name, -1) {
		part := strings.TrimSpace(m[1])
		if part == "" || strings.IndexFunc(part, func(r rune) bool { return unicode.IsDigit(r) }) >= 0 {
			continue
		}
		han := 0
		for _, r := range part {
			if unicode.Is(unicode.Han, r) {
				han++
			}
		}
		if han >= 2 && han > bestHan {
			best, bestHan = part, han
		}
	}
	return best
}

// releaseFolder: only files, a video or two (a release's own folder, not a shelf).
func releaseFolder(entries []RenameEntry) bool {
	videos := 0
	for _, e := range entries {
		if e.IsDir {
			return false
		}
		if mediaExt.MatchString(e.Name) {
			videos++
		}
	}
	return videos <= 2
}

func inheritedTV(inherit *RenameInherit) bool { return inherit != nil && inherit.Kind == "tv" }

// hasEpisodes: some video here is numbered as an episode.
func hasEpisodes(entries []RenameEntry) bool {
	for _, e := range entries {
		if !e.IsDir && mediaExt.MatchString(e.Name) {
			if _, ep := ParseEpisode(e.Name); ep > 0 {
				return true
			}
		}
	}
	return false
}

// isRoot: one of the library's own folders (its name is no film).
func (t *TMDB) isRoot(dir string) bool {
	for _, root := range t.Config().Paths {
		if dir == root {
			return true
		}
	}
	return false
}

var collectionSuffix = regexp.MustCompile(`(?i)\s*(?:[（(]?系列[）)]?|collection)\s*$`)

// extrasFolder: a release's bonus or subtitle folders, no episodes of the series.
var extrasFolder = classifier.AuxDirExactRe

// IsSpecialsFolder reports whether a folder name explicitly denotes Season 0 / Specials / Bonus.
func IsSpecialsFolder(name string) bool {
	t := strings.TrimSpace(name)
	if specialS0.MatchString(t) {
		return true
	}
	switch strings.ToLower(t) {
	case "sp", "sps", "ova", "oad", "oads", "ovas", "special", "specials", "特典", "映像特典", "番外", "番外篇", "特别篇", "特別篇":
		return true
	}
	return false
}

// releaseTail: what follows an episode number in a release's own name is
// release detail, never a title.
var releaseTail = regexp.MustCompile(`(?i)^(?:\d{3,4}[pi]|4k|uhd|web[-_. ]?dl|webrip|web|bluray|blu-ray|bdrip|bdremux|bd|hdtv|dvdrip|remux|x26[45]|h\.?26[45]|hevc|avc|av1|xvid|aac\d*(?:\.\d+)?|ddp?\d*(?:\.\d+)?|eac3|ac3|dts(?:-hd)?|truehd|atmos|flac|opus|mp3|10bit|8bit|hdr\d*\+?|dovi|dolby|vostfr|subfrench|multi|vff|vfq|vost|raws?|proper|repack|hq|nf|amzn|dsnp|atvp|hmax|end|v\d)\b`)

// releaseSpecBoundary locates the earliest standalone release-spec token so
// filenames like "S01E01 VOSTFR 1080p WEB x264 AAC -Tsundere-Raws (NF).mkv" do
// not leak release tags into the episode title.
var releaseSpecBoundary = regexp.MustCompile(`(?i)(?:^|[\s._\-\[\]()（）【】])(?:\d{3,4}[pi]|4k|uhd|web[-_. ]?dl|webrip|web|bluray|blu-ray|bdrip|bdremux|remux|hdtv|dvdrip|x26[45]|h\.?26[45]|hevc|avc|av1|xvid|aac\d*(?:\.\d+)?|ddp?\d*(?:\.\d+)?|eac3|ac3|dts(?:-hd)?|truehd|atmos|flac|opus|mp3|10bit|8bit|hdr\d*\+?|dovi|dolby|vostfr|subfrench|multi|vff|vfq|vost|raws?|proper|repack|hq|nf|amzn|dsnp|atvp|hmax)(?:$|[\s._\-\[\]()（）【】])`)

func trimBalancedBrackets(s string) string {
	pairs := [][2]string{{"(", ")"}, {"[", "]"}, {"（", "）"}, {"【", "】"}}
	for {
		s = strings.Trim(s, " ._-")
		changed := false
		for _, p := range pairs {
			if strings.HasPrefix(s, p[0]) && strings.HasSuffix(s, p[1]) && len(s) >= len(p[0])+len(p[1]) {
				inner := s[len(p[0]) : len(s)-len(p[1])]
				if strings.Count(inner, p[0]) == strings.Count(inner, p[1]) {
					s = inner
					changed = true
				}
			}
		}
		if !changed {
			break
		}
	}
	// Strip a dangling unmatched trailing bracket token (e.g. "(NF").
	for _, p := range pairs {
		if strings.Count(s, p[0]) > strings.Count(s, p[1]) {
			if idx := strings.LastIndex(s, p[0]); idx >= 0 {
				s = strings.TrimRight(s[:idx], " ._-")
			}
		}
	}
	return strings.Trim(s, " ._-")
}

// localEpisodeTitle: the episode's title as the file already carries it, for a
// series TMDB has no episode names for ("Running Man - S01E100 - 100期特辑…",
// "…S01E100.100期特辑：诸神之战.{tmdbid-33238}.mp4").
func localEpisodeTitle(name string, season, episode int) string {
	stem := mediaExt.ReplaceAllString(name, "")
	mark := fmt.Sprintf("S%02dE%02d", season, episode)
	upper := strings.ToUpper(stem)
	i := strings.Index(upper, mark)
	if i < 0 {
		return ""
	}
	rest := strings.TrimLeft(stem[i+len(mark):], " ._-")
	lower := strings.ToLower(rest)
	if j := strings.Index(lower, "{tmdbid"); j >= 0 {
		rest = rest[:j]
	}
	if j := strings.Index(strings.ToLower(rest), "-thumb"); j >= 0 {
		rest = rest[:j]
	}
	if loc := releaseSpecBoundary.FindStringIndex(rest); loc != nil {
		rest = rest[:loc[0]]
	}
	rest = trimBalancedBrackets(rest)
	if rest == "" || placeholderTitle.MatchString(rest) || releaseTail.MatchString(rest) {
		return ""
	}
	return SafeName(rest)
}

// ParseEpisode reads a season and an episode number from a video name (season 0
// when the name does not say). It ignores resolutions, codecs and years.
func ParseEpisode(name string) (int, int) {
	if classifier.FansubEpisode(name) {
		p := anime.Parse(name)
		return p.Season, p.AbsoluteEpisode
	}
	return series.ParseEpisode(name)
}

// SafeName makes a title usable as a file name on any drive.
func SafeName(s string) string {
	s = strings.NewReplacer(":", "：", "?", "？", "*", " ", "\"", "'", "<", "《", ">", "》", "|", " ").Replace(s)
	s = badChars.ReplaceAllString(s, " ")
	return strings.Trim(spaces.ReplaceAllString(s, " "), " .")
}

var cnDigits = []string{"零", "一", "二", "三", "四", "五", "六", "七", "八", "九"}

// cnNumeral writes 1..99 the way season folders are usually named: 二, 十二, 二十.
func cnNumeral(n int) string {
	switch {
	case n <= 0 || n >= 100:
		return strconv.Itoa(n)
	case n < 10:
		return cnDigits[n]
	case n == 10:
		return "十"
	case n < 20:
		return "十" + cnDigits[n%10]
	case n%10 == 0:
		return cnDigits[n/10] + "十"
	}
	return cnDigits[n/10] + "十" + cnDigits[n%10]
}

func titleYear(title string, year int) string {
	if year > 0 {
		return fmt.Sprintf("%s (%d)", title, year)
	}
	return title
}

func extOf(name string) string {
	if m := mediaExt.FindString(name); m != "" {
		return strings.ToLower(m)
	}
	return strings.ToLower(stdpath.Ext(name))
}

// ---------------------------------------------------------------- TMDB side

type tmdbEpisode struct {
	EpisodeNumber int     `json:"episode_number"`
	Name          string  `json:"name"`
	StillPath     string  `json:"still_path"`
	Overview      string  `json:"overview"`
	AirDate       string  `json:"air_date"`
	Runtime       int     `json:"runtime"`
	VoteAverage   float64 `json:"vote_average"`
}

var genericEpisode = regexp.MustCompile(`(?i)^(第\s*\d+\s*[集话話]|episode\s*\d+|エピソード\s*\d+|\d+)$`)

type seasonEpisodes struct {
	titles map[int]string
	stills map[int]string
	list   []tmdbEpisode // the whole season, for the series page
	ok     bool          // TMDB answered
}

// episodesMemo keeps one season's episodes: thumbnails ask for their names and
// stills on every folder visit.
var episodesMemo = newMemo[[]tmdbEpisode]("episodes") // "id/season/language"

func (t *TMDB) defaultEpisodes(ctx context.Context, id, season int) ([]tmdbEpisode, error) {
	key := fmt.Sprintf("%d/%d/%s", id, season, t.Config().Language)
	return episodesMemo.fetch(ctx, key, func(ctx context.Context) ([]tmdbEpisode, error) {
		var s struct {
			Episodes []tmdbEpisode `json:"episodes"`
		}
		err := t.get(ctx, "tv/"+strconv.Itoa(id)+"/season/"+strconv.Itoa(season), url.Values{}, &s)
		return s.Episodes, err
	})
}

func (t *TMDB) episodes(ctx context.Context, id, season int) *seasonEpisodes {
	out := &seasonEpisodes{titles: map[int]string{}, stills: map[int]string{}}
	list, ordered := t.orderedEpisodes(ctx, id, season)
	var err error
	if !ordered {
		list, err = t.defaultEpisodes(ctx, id, season)
	}
	if err != nil {
		return out // not kept: asked again next time
	}
	list, _ = localEpisodeNumbers(id, season, list)
	out.list, out.ok = list, true
	for _, e := range list {
		if name := strings.TrimSpace(e.Name); name != "" && !genericEpisode.MatchString(name) {
			out.titles[e.EpisodeNumber] = name
		}
		if e.StillPath != "" {
			out.stills[e.EpisodeNumber] = e.StillPath
		}
	}
	return out
}

// episodeTitles reads the episode names of one season (missing or placeholder
// names are left out).
func (t *TMDB) episodeTitles(ctx context.Context, id, season int) map[int]string {
	return t.episodes(ctx, id, season).titles
}

// EpisodeStills finds TMDB's still image for the episode files of a folder that
// is a series (or one season of it). Only the poster store and TMDB are asked.
func (t *TMDB) EpisodeStills(ctx context.Context, dir string, names []string) map[string]string {
	out := map[string]string{}
	if !t.Enabled() || !t.Config().Enabled || !t.Covers(dir) || dir == "/" {
		return out
	}
	folder := pathBase(dir)
	parentDir := stdpath.Dir(dir)
	t.mu.Lock()
	entry := t.entryAtLocked(parentDir, folder)
	if entry == nil {
		entry = t.entryAtLocked(parentDir, pathBase(parentDir)+" "+folder)
	}
	t.mu.Unlock()
	if entry == nil || entry.None || entry.Kind != "tv" {
		return out
	}
	folderSeason := entry.Season
	if folderSeason == 0 {
		folderSeason = SeasonOf(folder)
	}
	seasons := t.cachedSeasons(ctx, entry.ID)
	counts, last := map[int]int{}, 0
	for _, s := range seasons {
		counts[s.Season] = s.Episodes
		if s.Season > last {
			last = s.Season
		}
	}
	for _, name := range names {
		if !mediaExt.MatchString(name) {
			continue
		}
		s, ep := ParseEpisode(name)
		if ep == 0 {
			continue
		}
		explicit := s > 0
		switch {
		case folderSeason > 0:
			s = folderSeason
		case s == 0:
			s = 1
		}
		s, ep = placeEpisode(counts, last, s, ep, explicit)
		if still := t.episodes(ctx, entry.ID, s).stills[ep]; still != "" {
			out[name] = still
		}
	}
	return out
}

// resolve answers a name from the store, or looks it up now and stores it.
func (t *TMDB) resolve(ctx context.Context, name, in string) (*Poster, error) {
	plan := t.recognition(in, name)
	t.mu.Lock()
	blocked := t.blockedLocked(in, name)
	entry := t.entryAtLocked(in, name)
	// Kept: a choice made by hand, or a match found by the current rules. A
	// match found by older rules is looked up again (it may have been wrong).
	stray := t.strayLocked(in, name, entry)
	t.mu.Unlock()
	if blocked {
		return &Poster{None: true}, nil
	}
	if !plan.Policy.AllowWorkPosterLookup && (entry == nil || !entry.Manual) {
		if p := t.EpisodeSeries(in, name); p != nil {
			return p, nil
		}
		return &Poster{None: true}, nil
	}
	if entry != nil && !stray && (entry.Manual || !entry.None && entry.Rev >= cleanerRev) {
		return entry, nil
	}
	query := name
	if title, _, _, _ := CleanName(name); title == "" && SeasonOf(name) > 0 && in != "/" {
		query = pathBase(in) + " " + name
	}
	p, err := t.lookupIn(ctx, query, in)
	if err != nil {
		return nil, err
	}
	p.Name, p.Dir = name, in
	t.mu.Lock()
	t.storeEntryLocked(in, name, p, "", "", core.SourceAuto, 85, "resolve")
	t.mu.Unlock()
	t.save()
	return p, nil
}

// subjectOf finds what a folder is about: its own poster entry, or (for a folder
// named unlike its film) the one film its videos agree on. Lookups made here
// are stored like background ones.
func (t *TMDB) subjectOf(ctx context.Context, dir string, entries []RenameEntry) (*Poster, error) {
	folder := pathBase(dir)
	p, err := t.resolve(ctx, folder, stdpath.Dir(dir))
	if err != nil {
		return nil, err
	}
	if !p.None || p.Manual || t.recognition(stdpath.Dir(dir), folder).Classification.Role == core.RoleEpisode {
		return p, nil
	}
	// A release's own folder ("[DBD-Raws][黑色五叶草][001-170TV全集+特别篇][1080P]…"):
	// the title sits in one of its brackets.
	if q := bracketTitle(folder); q != "" && Key(q) != Key(folder) {
		if qp, qerr := t.lookup(ctx, q); qerr == nil && !qp.None {
			// Kept as this folder's own record: one named by the bare title would
			// be taken for the series' own folder in the library.
			qp.Name, qp.Dir = folder, stdpath.Dir(dir)
			t.mu.Lock()
			if cur := t.entryAtLocked(qp.Dir, folder); cur == nil || cur.None {
				t.storeEntryLocked(qp.Dir, folder, qp, "", "", core.SourceAuto, 80, "bracket-title")
			}
			t.mu.Unlock()
			t.save()
			return qp, nil
		}
	}
	// The folder found nothing: ask its videos (a few at most).
	var found *Poster
	asked := 0
	for _, e := range entries {
		if e.IsDir || !mediaExt.MatchString(e.Name) || Skip(e.Name) || asked >= 4 {
			continue
		}
		asked++
		fp, err := t.resolve(ctx, e.Name, dir)
		if err != nil {
			return nil, err
		}
		if fp.None {
			continue
		}
		if found != nil && (found.ID != fp.ID || found.Kind != fp.Kind) {
			return p, nil // the videos disagree: nothing to go by
		}
		found = fp
	}
	if found != nil {
		if asked == 1 {
			t.mu.Lock()
			t.inheritLocked(dir, found)
			t.mu.Unlock()
			t.save()
		}
		return found, nil
	}
	return p, nil
}

// videoBatch shares only the inputs and output mappings needed by both planners.
// Subtitle pairing, sidecar moves and collision checks stay in PlanRenameIn.
type videoBatch struct {
	base, subject *Poster
	title         string
	entries       []RenameEntry
	videos        []string
	plan          *RenamePlan
	newBase, into map[string]string
	add           func(RenameItem)
}

// PlanRename proposes TMDB names for a folder's videos, their subtitles and the
// folder itself. dir is the folder's real path; entries are its contents.
// season > 0 names the season by hand (the plan's season picker); 0 reads it
// from the folder's poster or name.
func (t *TMDB) PlanRename(ctx context.Context, dir string, entries []RenameEntry, season int) (*RenamePlan, error) {
	return t.PlanRenameIn(ctx, dir, entries, season, nil)
}

// PlanRenameIn plans a folder inside one already planned (a subfolder of a
// series or film being renamed as a whole). A subfolder of a series is always
// part of that series, whatever its own name finds ("Featurettes" is no film of
// its own); a subfolder of a film folder keeps its own match when it has one.
func (t *TMDB) PlanRenameIn(ctx context.Context, dir string, entries []RenameEntry, season int, inherit *RenameInherit) (*RenamePlan, error) {
	if !t.Enabled() {
		return nil, errors.New("TMDB is not configured")
	}
	ctx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	if t.reviewExcluded(dir) {
		return &RenamePlan{Need: "confirm"}, nil
	}
	subject, err := t.subjectOf(ctx, dir, entries)
	if err != nil {
		return nil, err
	}
	// A release's extras ("PV", "menu", "NCOP&NCED", "CDs", "SP") and explicit Season 0 / Specials
	// folders are kept intact (while still sweeping any ad/junk files inside).
	if (extrasFolder.MatchString(pathBase(dir)) || (IsSpecialsFolder(pathBase(dir)) && season == 0)) && !t.isRoot(dir) {
		p := &RenamePlan{Items: []RenameItem{}}
		for _, e := range entries {
			if IsJunk(e) {
				p.Items = append(p.Items, RenameItem{Old: e.Name, Kind: "junk", Action: "delete", Size: e.Size})
			}
		}
		return p, nil
	}
	plan := &RenamePlan{Items: []RenameItem{}}
	// A folder named like no film ("[DBD-Raws][潜伏3][1080P]…", a release's own
	// folder) inside a film's folder is that film. Asked before what the folders
	// further up were planned as: that may be a whole series of films.
	if up := stdpath.Dir(dir); subject.None && inherit == nil && up != "/" && !Skip(pathBase(up)) && !t.isRoot(up) && releaseFolder(entries) {
		if p, err := t.resolve(ctx, pathBase(up), stdpath.Dir(up)); err == nil && !p.None && p.Kind == "movie" {
			subject, plan.Inherited = p, true
		}
	}
	ownSeason := true
	// Below a series everything is that series; below one film's folder everything
	// is that film, whatever its own name finds ("[DBD-Raws][潜伏3]…" can find
	// the series' first film, "q伏2.2013…" another). Below a shelf, nothing.
	if inherit != nil && inherit.ID > 0 && (subject.None || subject.ID != inherit.ID || subject.Kind != inherit.Kind) &&
		(inherit.Kind == "tv" || inherit.Kind == "movie" && inherit.Film) {
		// A series keeps its own film in a folder of its own ("黑色五叶草/黑色五叶草：
		// 魔法帝之剑 (2023)"), or an independent spin-off ("嗜血法医 (2006)/嗜血法医：
		// 杀魔新生 第一季 (2021)"): verify before forcing parent inheritance.
		keepOwn := ownFilmFolder(dir, subject)
		if !keepOwn && inherit.Kind == "tv" && !subject.None && subject.Kind == "tv" && subject.ID != inherit.ID {
			if above, err := t.Details(ctx, inherit.Kind, inherit.ID); err == nil && above != nil {
				ps := series.ParentSeries{
					ID:         above.ID,
					Title:      above.Title,
					Original:   above.Original,
					FolderName: pathBase(stdpath.Dir(dir)),
					Year:       above.Year,
				}
				if res := series.VerifySeasonInheritance(ps, pathBase(dir)); res.SpinOffCandidate || res.YearConflict {
					keepOwn = true
				}
			}
		}
		if !keepOwn {
			above, err := t.Details(ctx, inherit.Kind, inherit.ID)
			if err != nil {
				return nil, err
			}
			subject, ownSeason, plan.Inherited = above, false, true
		}
	}
	folder := pathBase(dir)
	shelf := false
	// "生化危机合集", "复仇者联盟系列": films, whatever the name finds (a series of the same name).
	if !subject.None && collectionWord.MatchString(folder) && !inheritedTV(inherit) && !hasEpisodes(entries) {
		subject = &Poster{None: true}
	}
	if subject.None {
		// Several videos or folders under a name TMDB does not know: a shelf.
		loose, dirs := 0, 0
		for _, e := range entries {
			switch {
			case e.IsDir && !Skip(e.Name) && SeasonOf(e.Name) == 0:
				dirs++
			case !e.IsDir && mediaExt.MatchString(e.Name):
				loose++
			}
		}
		if loose < 2 && dirs < 2 {
			plan.Reason = "no-match"
			return plan, nil
		}
		shelf, plan.Shelf = true, true
		subject = &Poster{Kind: "movie"}
	}
	// The plain title and year of the film or series, without a season's name.
	base := &Poster{Title: folder}
	if !shelf {
		if base, err = t.Details(ctx, subject.Kind, subject.ID); err != nil {
			return nil, err
		}
		plan.Subject = subject
		// Low-confidence automatic match guard: if the folder match was neither manual,
		// inherited, nor tagged with an explicit TMDB/IMDb ID, and its cleaned stem has
		// zero token overlap with either Title or Original, require human confirmation
		// instead of auto-renaming or moving.
		if !subject.Manual && !plan.Inherited && SeasonOf(folder) == 0 {
			q, _, tid, iid := CleanName(folder)
			if tid == 0 && iid == "" && q != "" {
				nq := normalizeTitle(q)
				nt := normalizeTitle(base.Title)
				no := normalizeTitle(base.Original)
				if nq != "" && !strings.Contains(nt, nq) && !strings.Contains(nq, nt) && (no == "" || (!strings.Contains(no, nq) && !strings.Contains(nq, no))) {
					// Keep silent if Latin vs CJK translation already came from TMDB search unless it was a 1-char / mismatched stem;
					// only flag if query & title share the same script (both ASCII or both CJK) yet completely disagree!
					if isLatin(q) == isLatin(base.Title) && (no == "" || isLatin(q) == isLatin(base.Original)) {
						plan.Need = "confirm"
					}
				}
			}
		}
	}
	title := SafeName(base.Title)

	multi := false   // a folder of several films keeps its own name
	seriesName := "" // ... or takes their series' name, when they are one series
	videos := []string{}
	for _, e := range entries {
		if !e.IsDir && mediaExt.MatchString(e.Name) && !IsJunk(e) { // a site's ad clip is no episode: it goes
			videos = append(videos, e.Name)
		}
	}
	sort.Strings(videos)
	newBase := map[string]string{}     // video name without extension -> new one
	into := map[string]string{}        // ... and the folder of its own it goes into (a folder of several films)
	episodeBase := map[[2]int]string{} // season and episode -> the new name of its video
	add := func(item RenameItem) {
		if item.New == item.Old && item.Into == "" {
			item.New = ""
			if item.Reason == "" {
				item.Reason = "same"
			}
		}
		plan.Items = append(plan.Items, item)
	}

	folderSeason, seasonYear := 0, 0
	batch := videoBatch{base: base, subject: subject, title: title, entries: entries, videos: videos, plan: plan, newBase: newBase, into: into, add: add}
	if subject.Kind == "tv" {
		folderSeason, seasonYear = t.planSeriesVideos(ctx, batch, folder, season, ownSeason, inherit, episodeBase)
		if plan.Need == "season" {
			return plan, nil
		}
	} else {
		multi, seriesName = t.planMovieVideos(ctx, batch, dir, shelf)
	}

	// Subtitles and .nfo files follow the video they are named after, keeping
	// what follows its name (".chs.ass", ".zh-CN.srt").
	for _, e := range entries {
		image := companionImage.MatchString(e.Name)
		audio := audioSidecar.MatchString(e.Name)
		if e.IsDir || !subtitleExt.MatchString(e.Name) && !image && !audio {
			continue
		}
		kind := "subtitle"
		if audio || image || strings.HasSuffix(strings.ToLower(e.Name), ".nfo") {
			kind = "extra"
		}
		best := ""
		for old := range newBase {
			if (strings.HasPrefix(e.Name, old+".") || image && strings.HasPrefix(e.Name, old+"-")) && len(old) > len(best) {
				best = old
			}
		}
		if best != "" {
			add(RenameItem{Old: e.Name, New: newBase[best] + e.Name[len(best):], Kind: kind, Into: into[best]})
			continue
		}
		if kind == "extra" {
			continue // artwork and .nfo of no video here ("season.nfo", "tvshow.nfo") stay as they are
		}
		// Named after no video here (a "Subs" folder, "S05E03.chs.ass" next to
		// differently named videos): by its own episode number, else after the
		// folder's title, keeping its language tag.
		tail := subtitleTail(e.Name)
		stem := strings.TrimSuffix(e.Name, tail)
		var name string
		if subject.Kind == "tv" {
			s, ep := ParseEpisode(stem)
			if ep > 0 {
				s, ep = placeEpisodeIn(subject, folderSeason, s, ep, ctx, t)
				if name = episodeBase[[2]int{s, ep}]; name == "" {
					// Same name as its video gets in the folder beside it.
					name = fmt.Sprintf("%s - S%02dE%02d", title, s, ep)
					if et := SafeName(t.episodeTitles(ctx, subject.ID, s)[ep]); et != "" {
						name += " - " + et
					}
				}
			} else if folderSeason > 0 {
				name = title + " 第" + cnNumeral(folderSeason) + "季"
			} else {
				name = title
			}
		} else if len(videos) <= 1 && !multi {
			name = titleYear(title, base.Year)
			for _, v := range newBase {
				name = v
			}
		}
		if name == "" {
			continue
		}
		add(RenameItem{Old: e.Name, New: name + tail, Kind: kind})
	}

	// Ads and leftovers go; a lone folder wrapped around the film opens up
	// ("片名 (年份)/片名.6v电影 地址发布页…/片名.mp4").
	var kept []RenameEntry
	for _, e := range entries {
		if IsJunk(e) {
			plan.Items = append(plan.Items, RenameItem{Old: e.Name, Kind: "junk", Action: "delete", Size: e.Size})
			continue
		}
		// Another season's folder inside a season's ("第五季/第四季 (2019)/", two seasons
		// downloaded into one): it goes back up beside it, into the series' folder.
		if subject.Kind == "tv" && folderSeason > 0 && e.IsDir && !Skip(e.Name) {
			if s := SeasonOf(e.Name); s > 0 && s != folderSeason {
				parent := *subject
				parent.Dir, parent.Name = stdpath.Dir(dir), folder
				if !t.AcceptSeasonChild(parent, e.Name, s) {
					plan.Need = "confirm"
					continue
				}
				plan.Items = append(plan.Items, RenameItem{Old: e.Name, Kind: "up", Action: "up", Season: s})
				continue
			}
		}
		// A quality/release wrapper folder inside a TV series ("1080P 多语(LGNB)/鬼灭之刃 第一季 (2019)"):
		// lift its season subfolders up into the series' folder.
		if subject.Kind == "tv" && plan.Inherited && folderSeason == 0 && season == 0 && e.IsDir && !Skip(e.Name) &&
			!extrasFolder.MatchString(folder) && !IsSpecialsFolder(folder) {
			if s := SeasonOf(e.Name); s > 0 {
				parent := *subject
				parent.Dir, parent.Name = stdpath.Dir(dir), folder
				if !t.AcceptSeasonChild(parent, e.Name, s) {
					plan.Need = "confirm"
					continue
				}
				plan.Items = append(plan.Items, RenameItem{Old: e.Name, Kind: "up", Action: "up", Season: s})
				continue
			}
		}
		kept = append(kept, e)
	}
	// A folder named exactly like the one holding it is a download's own wrapper
	// ("… 第二季 (2026)/… 第二季 (2026)/"): its contents move up. It cannot be
	// another title's folder, so this runs whatever else the folder holds.
	if base := stdpath.Base(dir); dir != "/" && base != "" && base != "." {
		for _, e := range kept {
			if !e.IsDir || e.Name != base || Skip(e.Name) {
				continue
			}
			taken := false
			for _, item := range plan.Items {
				if item.Old == e.Name {
					taken = true
					break
				}
			}
			if !taken {
				plan.Items = append(plan.Items, RenameItem{Old: e.Name, Kind: "unwrap", Action: "unwrap"})
			}
		}
	}
	// A download lands as its release's folder ("片名 (年份)/【某某发布】片名[全8集].2160p…/"):
	// a film's, a series' or a show's folder holding only that opens up, so the
	// videos sit in the title's own folder. A season's folder ("第二季",
	// "Season 2") is no wrapping: a series keeps its seasons apart, except when
	// an anthology release numbered a one-season show under a different season
	// ("Monsters：… (2024)/… 第二季 (2024)/" opens up so episodes renumber to S01).
	onlySeason := 0
	if subject.Kind == "tv" && folderSeason == 0 && t.regularSeasons(ctx, subject.ID) == 1 {
		for _, s := range t.cachedSeasons(ctx, subject.ID) {
			if s.Season > 0 {
				onlySeason = s.Season
				break
			}
		}
	}
	wrongOneSeason := onlySeason > 0 && len(kept) == 1 && kept[0].IsDir && SeasonOf(kept[0].Name) > 0 && SeasonOf(kept[0].Name) != onlySeason
	// A season's folder holding nothing but a folder of that same season ("第一季/第一季/"): one too many.
	sameSeason := subject.Kind == "tv" && folderSeason > 0 && len(kept) == 1 && kept[0].IsDir && SeasonOf(kept[0].Name) == folderSeason
	if (subject.Kind == "movie" && !multi || subject.Kind == "tv") && len(kept) == 1 && kept[0].IsDir && !Skip(kept[0].Name) &&
		(SeasonOf(kept[0].Name) == 0 || wrongOneSeason || sameSeason) {
		inner, err := t.resolve(ctx, kept[0].Name, dir)
		// Not when it is clearly another title's folder ("招魂/招魂3 (2021)/"): its
		// name has that title. A guess its name hardly says ("q伏2.2013…" found
		// 潜伏) is no reason to keep the wrapping.
		var other bool
		if subject.Kind == "movie" {
			other = !inner.None && (inner.Kind != "movie" || inner.ID != subject.ID && !sequelOf(base, inner, kept[0].Name) &&
				strings.Contains(normalizeTitle(kept[0].Name), normalizeTitle(inner.Title)))
		} else {
			other = !inner.None && !(sameSeason && inner.Kind == "movie") && inner.ID != subject.ID && strings.Contains(normalizeTitle(kept[0].Name), normalizeTitle(inner.Title))
		}
		if err == nil && !other && kept[0].Name != stdpath.Base(dir) {
			plan.Items = append(plan.Items, RenameItem{Old: kept[0].Name, Kind: "unwrap", Action: "unwrap"})
		}
	}

	// The folder: "片名 (年份)", or "剧名 第二季 (年份)" for one season.
	gathered := false
	for _, it := range plan.Items {
		if it.Into != "" {
			gathered = true
			break
		}
	}
	folderName := titleYear(title, base.Year)
	if subject.Kind == "tv" && folderSeason > 0 && !gathered {
		year := base.Year
		if seasonYear > 0 {
			year = seasonYear
		}
		folderName = titleYear(title+" 第"+cnNumeral(folderSeason)+"季", year)
		// A season's folder lying in the library itself: a tree, 影视库/剧名/剧名 第二季.
		// Into the series' folder (made when missing).
		if t.isRoot(stdpath.Dir(dir)) && !plan.Inherited {
			// The series' folder already there (by its TMDB id, whatever its name), else one by its title.
			box := t.SeriesFolderIn(stdpath.Dir(dir), subject.ID)
			switch {
			case box != "" && box != folder:
				folderName = box + "/" + folderName
			case t.regularSeasons(ctx, subject.ID) > 1:
				if series := titleYear(title, base.Year); series != folder {
					folderName = series + "/" + folderName
				} else {
					folderName = series
				}
			default:
				folderName = titleYear(title, base.Year)
			}
		}
	}
	if multi && seriesName != "" && !plan.Inherited {
		add(RenameItem{Old: folder, New: seriesName, Kind: "folder"})
	} else if multi {
		add(RenameItem{Old: folder, Kind: "folder", Reason: "several"})
		if shelf && seriesName == "" {
			// A box of several series ("漫威电影系列原盘ISO合集"): it can open up into
			// the folder above, each series and film beside the others. Not ticked by default.
			for _, e := range entries {
				if e.IsDir || mediaExt.MatchString(e.Name) {
					plan.Items = append(plan.Items, RenameItem{Old: folder, Kind: "spill", Action: "spill", Reason: "spill"})
					break
				}
			}
		}
	} else if plan.Inherited && SeasonOf(folder) == 0 && season == 0 {
		// "Subs", "Featurettes": a part of the folder above keeps its name
		// (a season picked by hand says what it is, and it is named for it).
		add(RenameItem{Old: folder, Kind: "folder", Reason: "inner"})
	} else {
		add(RenameItem{Old: folder, New: folderName, Kind: "folder"})
	}

	plan.Season = folderSeason
	plan.Film = subject.Kind == "movie" && !multi
	markConflicts(plan, entries)
	freeingFirst(plan)
	return plan, nil
}

// ownFilmFolder: a folder named with the year of the film its own name found is
// that film, whatever series its parent plans ("黑色五叶草：魔法帝之剑 (2023)").
func ownFilmFolder(dir string, subject *Poster) bool {
	if subject == nil || subject.Kind != "movie" || subject.Year <= 0 {
		return false
	}
	_, year, _, _ := CleanName(pathBase(dir))
	return year > 0 && (year == subject.Year || year == subject.Year+1 || year+1 == subject.Year)
}

// sequelOf reports whether name, matched to found, is really film: film's
// title goes further than found's ("潜伏3" past "潜伏") and name has all of it.
func sequelOf(film, found *Poster, name string) bool {
	a, own := normalizeTitle(film.Title), normalizeTitle(found.Title)
	return len(a) > len(own) && strings.HasPrefix(a, own) && strings.Contains(normalizeTitle(name), a)
}

// sameCollection reports whether two films are of one TMDB series.
func (t *TMDB) sameCollection(ctx context.Context, a, b int) bool {
	da, err := t.cachedDetails(ctx, "movie", a)
	if err != nil || da.Collection == 0 {
		return false
	}
	db, err := t.cachedDetails(ctx, "movie", b)
	return err == nil && db.Collection == da.Collection
}

// seriesOf names a folder of these films when they are all of one TMDB series
// ("" when they are not, or when TMDB has no series for them).
// first is the series' earliest film here, what the folder's own cover shows.
func (t *TMDB) seriesOf(ctx context.Context, films map[int]string) (name string, first int) {
	collection, firstYear := 0, 0
	titles := make([]string, 0, len(films))
	for id, title := range films {
		d, err := t.cachedDetails(ctx, "movie", id)
		if err != nil || d.Collection == 0 || collection != 0 && d.Collection != collection {
			return "", 0
		}
		collection, name = d.Collection, d.CollectionName
		if first == 0 || d.Year > 0 && (firstYear == 0 || d.Year < firstYear) {
			first, firstYear = id, d.Year
		}
		titles = append(titles, title)
	}
	if len(titles) < 2 {
		return "", 0
	}
	sort.Strings(titles)
	return CollectionFolderName(collection, name, titles), first
}

// RenameWorthy reports whether a file is one the planner names (a video, a subtitle or .nfo).
func IsCompanion(name string) bool {
	return audioSidecar.MatchString(name) || subtitleExt.MatchString(name)
}
func RenameWorthy(name string) bool {
	return mediaExt.MatchString(name) || subtitleExt.MatchString(name)
}

// IsVideo reports a name with a video extension.
func IsVideo(name string) bool { return mediaExt.MatchString(name) }

// VideoStem strips the video extension from a name.
func VideoStem(name string) string { return mediaExt.ReplaceAllString(name, "") }

var (
	curatedSpecRe = regexp.MustCompile(`(?i)(?:-\s*(?:bluray|remux|web-?dl|webrip|uhd|hdr|dv|x26[45]|h\.?26[45]|1080p|2160p|720p)|\{tmdb-\d+\}|\[[^\]]+\])`)
	specSourceRe  = regexp.MustCompile(`(?i)\b(remux|blu-?ray|bdrip|web-?dl|webrip|hdtv)\b`)
	specHDRRe     = regexp.MustCompile(`(?i)\b(dv|dovi|dolby\.?vision|hdr10\+?|hdr)\b`)
	specCodecRe   = regexp.MustCompile(`(?i)\b([xh]\.?26[45]|hevc|avc|av1)\b`)
	specGroupRe   = regexp.MustCompile(`(?i)-([a-z0-9]{2,14})(?:\.[a-z0-9]{2,4})?$`)
)

// isCuratedVersionName reports whether a file already starts with the clean title
// (and year when known) plus explicit PT/BluRay version metadata, so multi-encode
// collections stay intact without halting autoOrganize.
func isCuratedVersionName(fileName, cleanTitle string, year int) bool {
	stem := mediaExt.ReplaceAllString(fileName, "")
	normFile := normalizeTitle(stem)
	normTitle := normalizeTitle(cleanTitle)
	if normTitle == "" || !strings.HasPrefix(normFile, normTitle) {
		return false
	}
	if year > 0 && !strings.Contains(stem, strconv.Itoa(year)) {
		return false
	}
	return curatedSpecRe.MatchString(stem)
}

func specLabel(name string) string {
	stem := mediaExt.ReplaceAllString(name, "")
	var parts []string
	if r := strings.ToLower(resolutionTag.FindString(stem)); r != "" {
		if r == "2160p" {
			r = "4K"
		}
		parts = append(parts, strings.ToUpper(r))
	}
	if s := specSourceRe.FindString(stem); s != "" {
		parts = append(parts, strings.ToUpper(strings.ReplaceAll(s, "-", "")))
	}
	if h := specHDRRe.FindString(stem); h != "" {
		parts = append(parts, strings.ToUpper(h))
	}
	if c := specCodecRe.FindString(stem); c != "" {
		parts = append(parts, strings.ToLower(strings.ReplaceAll(c, ".", "")))
	}
	if m := specGroupRe.FindStringSubmatch(name); m != nil && !resolutionTag.MatchString(m[1]) && !specCodecRe.MatchString(m[1]) {
		parts = append(parts, m[1])
	}
	return strings.Join(parts, " ")
}

var cleanVersionSuffixRe = regexp.MustCompile(`^(?:(?i:2160p|1080[pi]|720p|480p|4k|3d|imax)|标准|版本\d+)$`)

func existingVersionSuffix(fileName, baseName string, extra func(string) bool) string {
	stem := strings.TrimSuffix(fileName, stdpath.Ext(fileName))
	prefix := baseName + " - "
	if !strings.HasPrefix(stem, prefix) {
		return ""
	}
	tag := strings.TrimSpace(strings.TrimPrefix(stem, prefix))
	if tag == "" {
		return ""
	}
	if cleanVersionSuffixRe.MatchString(tag) || specLabel(tag) == tag || (extra != nil && extra(tag)) {
		return tag
	}
	return ""
}

// versionTag tells apart the versions of one episode or film: by resolution when the
// names say different ones ("2160p"), else by rich spec label, else by number ("版本2").
func versionTag(names []string, i int) string {
	seen := map[string]bool{}
	byResolution := true
	for _, name := range names {
		r := strings.ToLower(resolutionTag.FindString(name))
		if r == "" || seen[r] {
			byResolution = false
			break
		}
		seen[r] = true
	}
	if byResolution {
		return strings.ToLower(resolutionTag.FindString(names[i]))
	}
	specs := make([]string, len(names))
	seenSpec := map[string]bool{}
	uniqueSpecs := true
	for idx, name := range names {
		lbl := specLabel(name)
		if lbl == "" || seenSpec[lbl] {
			uniqueSpecs = false
			break
		}
		seenSpec[lbl] = true
		specs[idx] = lbl
	}
	if uniqueSpecs {
		return specs[i]
	}
	// Discs of one film in a box: say what each is ("3D", "4K") when the names tell them apart.
	if tags := discTags(names); tags != nil {
		return tags[i]
	}
	return "版本" + strconv.Itoa(i+1)
}

var discTag = regexp.MustCompile(`(?i)3d|4k|2160p|imax`)

// discTags names each version by its disc ("3D", "4K", "标准" for one that says
// nothing), or nil when two names would get the same.
func discTags(names []string) []string {
	out := make([]string, len(names))
	seen := map[string]bool{}
	for i, name := range names {
		tag := strings.ToUpper(discTag.FindString(mediaExt.ReplaceAllString(name, "")))
		if tag == "2160P" {
			tag = "4K"
		}
		if tag == "" {
			tag = "标准"
		}
		if seen[tag] {
			return nil
		}
		seen[tag], out[i] = true, tag
	}
	return out
}

// seasonsWithEpisodes counts a series' real seasons (specials, season 0, aside).
func seasonsWithEpisodes(counts map[int]int) int {
	n := 0
	for s, eps := range counts {
		if s > 0 && eps > 0 {
			n++
		}
	}
	return n
}

// placeEpisodeIn places a subtitle's episode like the videos of the folder.
func placeEpisodeIn(subject *Poster, folderSeason, s, ep int, ctx context.Context, t *TMDB) (int, int) {
	explicit := s > 0
	if folderSeason > 0 {
		s = folderSeason
	} else if s == 0 {
		s = 1
	}
	counts, last := map[int]int{}, 0
	if seasons, err := t.Seasons(ctx, subject.ID); err == nil {
		for _, info := range seasons {
			counts[info.Season] = info.Episodes
			if info.Season > last {
				last = info.Season
			}
		}
	}
	return placeEpisode(counts, last, s, ep, explicit)
}

// subtitleTail is what a subtitle keeps after its new name: a short language
// tag and the extension (".chs.ass", ".zh-CN.srt", ".简体.ass", ".srt").
func subtitleTail(name string) string {
	ext := stdpath.Ext(name)
	stem := strings.TrimSuffix(name, ext)
	if dot := strings.LastIndex(stem, "."); dot >= 0 && langTag.MatchString(stem[dot+1:]) {
		return stem[dot:] + ext
	}
	if langTag.MatchString(stem) { // "简体中文.srt", "eng.srt"
		return "." + stem + ext
	}
	return ext
}

// freeingFirst orders the rows so a file moving out of a name goes before the
// file moving into it (the larger version taking the name a smaller one has).
func freeingFirst(plan *RenamePlan) {
	wanted := map[string]bool{}
	for _, item := range plan.Items {
		if item.New != "" && item.Kind != "folder" {
			wanted[strings.ToLower(item.New)] = true
		}
	}
	sort.SliceStable(plan.Items, func(i, j int) bool {
		return wanted[strings.ToLower(plan.Items[i].Old)] && !wanted[strings.ToLower(plan.Items[j].Old)]
	})
}

func placeEpisode(counts map[int]int, last, season, ep int, explicit bool) (int, int) {
	return series.PlaceEpisode(counts, last, season, ep, explicit)
}

// Each row may be selected on its own. Never assume another row has already
// vacated an existing name. placeFile also stages a rename in the source dir
// before it moves the file, so that intermediate name must be free.
func markConflicts(plan *RenamePlan, entries []RenameEntry) {
	existing := map[string][]string{}
	for _, e := range entries {
		key := strings.ToLower(e.Name)
		existing[key] = append(existing[key], e.Name)
	}
	type target struct{ dir, name string }
	proposed := map[target]int{}
	for _, item := range plan.Items {
		if item.New != "" && item.Kind != "folder" {
			proposed[target{strings.ToLower(item.Into), strings.ToLower(item.New)}]++
		}
	}
	for i, item := range plan.Items {
		if item.New == "" || item.Kind == "folder" {
			continue
		}
		key := strings.ToLower(item.New)
		conflict := proposed[target{strings.ToLower(item.Into), key}] > 1
		for _, name := range existing[key] {
			if name != item.Old {
				conflict = true
				break
			}
		}
		if conflict {
			plan.Items[i].New, plan.Items[i].Into, plan.Items[i].Reason = "", "", "conflict"
		}
	}
}

// RenamedAs records what a folder renamed after a plan is: the plan's film or
// series (one season's poster for a season folder), so the new name never waits
// for a lookup, nor keeps a "nothing found" from its old, messy name. A poster
// chosen by hand for the same title stays as chosen.
func (t *TMDB) RenamedAs(ctx context.Context, dir, oldName, newName, newDir string, as RenameInherit) {
	t.mu.Lock()
	t.ensureIndexLocked()
	old := t.entryAtLocked(dir, oldName)
	t.mu.Unlock()
	if (old != nil && old.Manual) || t.index.Blocked(core.SpaceOrdinary, dir, oldName) {
		t.Renamed(dir, oldName, newName, newDir)
		return
	}
	p, err := t.Details(ctx, as.Kind, as.ID)
	if err != nil || p == nil || p.None {
		t.Renamed(dir, oldName, newName, newDir)
		return
	}
	if as.Kind == "tv" && as.Season > 0 {
		t.ApplySeason(ctx, p, as.Season)
	}
	p.Name, p.Dir, p.At = newName, newDir, time.Now().Unix()
	t.mu.Lock()
	delete(t.queued, core.InstanceKey(core.SpaceOrdinary, dir, oldName))
	t.removePosterLocked(dir, oldName)
	t.index.Delete(core.SpaceOrdinary, dir, oldName, true)
	// A record of the same title left at this folder under its old name
	// ("黑色五叶草" beside the new "黑色五叶草 (2017)") would be taken for the
	// series' folder: the one just renamed is it.
	if as.Kind == "tv" && as.Season == 0 {
		for k, e := range t.entries {
			if k != Key(newName) && !e.Manual && !e.None && e.Kind == p.Kind && e.ID == p.ID && e.Dir == newDir && SeasonOf(e.Name) == 0 {
				delete(t.entries, k)
			}
		}
		for pk, e := range t.byPath {
			if pk != core.InstanceKey(core.SpaceOrdinary, newDir, newName) && !e.Manual && !e.None && e.Kind == p.Kind && e.ID == p.ID && e.Dir == newDir && SeasonOf(e.Name) == 0 {
				delete(t.byPath, pk)
				t.index.Delete(core.SpaceOrdinary, newDir, e.Name, true)
			}
		}
	}
	t.storeEntryLocked(newDir, newName, p, "", "", core.SourceExplicitTag, 95, "renamed-as")
	t.mu.Unlock()
	t.save()
}

// Renamed carries a poster entry to an object's new name, so a renamed folder or
// video keeps its poster (and a choice made by hand) without a new lookup.
func (t *TMDB) Renamed(dir, oldName, newName, newDir string) {
	t.mu.Lock()
	t.ensureIndexLocked()
	entry := t.entryAtLocked(dir, oldName)
	delete(t.queued, core.InstanceKey(core.SpaceOrdinary, dir, oldName))
	ok := entry != nil
	if t.blockedLocked(dir, oldName) {
		ok = t.index.Rename(core.SpaceOrdinary, dir, oldName, newDir, newName)
	} else if ok && entry.None && !entry.Manual {
		// "Nothing found" was about the old name; the new one gets its own look.
		t.removePosterLocked(dir, oldName)
		t.index.Delete(core.SpaceOrdinary, dir, oldName, true)
	} else if ok && (entry.Dir == dir || entry.Dir == "") {
		moved := *entry
		moved.Name = newName
		moved.Dir = newDir
		t.removePosterLocked(dir, oldName)
		if cur := t.entries[Key(newName)]; cur == nil || !cur.Manual || cur.Dir == newDir {
			t.entries[Key(newName)] = &moved
		}
		t.byPath[core.InstanceKey(core.SpaceOrdinary, newDir, newName)] = &moved
		t.index.Rename(core.SpaceOrdinary, dir, oldName, newDir, newName)
	}
	t.mu.Unlock()
	if ok {
		t.save()
	}
}

// selectedFileMatch does not ask the containing folder which series a file
// belongs to. Directory inheritance is a separate, explicitly labelled fallback.
func (t *TMDB) selectedFileMatch(ctx context.Context, dir, name string, episode int) (*Poster, bool, error) {
	t.mu.Lock()
	cached := t.entryAtLocked(dir, name)
	if t.blockedLocked(dir, name) {
		t.mu.Unlock()
		return nil, true, nil
	}
	if cached != nil && cached.Manual && (cached.Dir == dir || cached.Dir == "") {
		copy := *cached
		t.mu.Unlock()
		return &copy, true, nil
	}
	t.mu.Unlock()
	if IsInternalName(name) || adultCode.MatchString(name) || bdMenuTag.MatchString(name) {
		return nil, true, nil
	}
	if episode == 0 {
		if Skip(name) {
			return nil, true, nil
		}
		fp, err := t.lookupBase(ctx, name)
		return fp, true, err
	}
	// Ask by the release title preceding a clear episode marker. A bare
	// S02E03 has no independent identity; don't search for the number.
	for _, re := range []*regexp.Regexp{epSxxEyy, epSeasonNum, epCN, epTag, epDash} {
		if loc := re.FindStringIndex(name); loc != nil {
			prefix := strings.Trim(name[:loc[0]], " .-_")
			query, _, id, imdb := CleanName(prefix)
			if query == "" && id == 0 && imdb == "" {
				return nil, false, nil
			}
			fp, err := t.lookupBase(ctx, prefix)
			if err != nil {
				return nil, true, err
			}
			if fp == nil || fp.None || fp.Kind != "tv" {
				return nil, true, nil
			}
			return fp, true, nil
		}
	}
	// Bare numbers are the only other inputs that can safely inherit.
	base := strings.TrimSuffix(name, stdpath.Ext(name))
	return nil, !epBare.MatchString(strings.TrimSpace(base)), nil
}

// PlanFiles proposes names for chosen files of a folder, each by its own match:
// a folder of different films ("电影/阿凡达.mkv, 盗梦空间.mkv") names every film
// after itself. Episode files, which name no film, fall back to the folder's plan.
// The folder's own name is left alone.
func (t *TMDB) PlanFiles(ctx context.Context, dir string, entries []RenameEntry, only []string, season int) (*RenamePlan, error) {
	if !t.Enabled() {
		return nil, errors.New("TMDB is not configured")
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	picked := map[string]bool{}
	for _, name := range only {
		picked[name] = true
	}
	plan := &RenamePlan{Items: []RenameItem{}}
	var folderPlan *RenamePlan
	fromFolder := func(v string) (RenameItem, error) {
		if folderPlan == nil {
			p, err := t.PlanRename(ctx, dir, entries, season)
			if err != nil {
				return RenameItem{}, err
			}
			folderPlan = p
		}
		// Only an otherwise unidentified, numbered episode may borrow a TV
		// folder's identity. A random file in a movie folder is not that film.
		if folderPlan.Subject == nil || folderPlan.Subject.Kind != "tv" {
			return RenameItem{Old: v, Kind: "video", Reason: "unknown"}, nil
		}
		for _, item := range folderPlan.Items {
			if item.Old == v && item.Kind == "video" {
				item.MatchedBy = "folder"
				return item, nil
			}
		}
		return RenameItem{Old: v, Kind: "video", Reason: "unknown"}, nil
	}
	newBase := map[string]string{}
	into := map[string]string{}
	matchSource := map[string]string{}
	ambiguousStem := map[string]bool{}
	asked := 0
	for _, e := range entries {
		if e.IsDir || !picked[e.Name] || !mediaExt.MatchString(e.Name) || IsJunk(e) {
			continue
		}
		item := RenameItem{Old: e.Name, Kind: "video"}
		seasonTag, ep := ParseEpisode(e.Name)
		switch {
		case asked >= 60:
			item.Reason = "unknown" // do not re-label unexamined files after the bound
		default:
			asked++
			fp, ownTitle, err := t.selectedFileMatch(ctx, dir, e.Name, ep)
			if err != nil {
				return nil, err
			}
			if fp != nil && !fp.None && fp.ID > 0 && SafeName(fp.Title) != "" {
				item.MatchedBy = "file"
				switch fp.Kind {
				case "movie":
					item.New = titleYear(SafeName(fp.Title), fp.Year) + extOf(e.Name)
				case "tv":
					s := seasonTag
					if season > 0 {
						s = season
					} else if s == 0 {
						s = fp.Season
					}
					switch {
					case ep <= 0:
						item.Reason = "no-episode"
					case s <= 0:
						item.Reason = "pick-season"
					default:
						item.Season, item.Episode = s, ep
						stem := fmt.Sprintf("%s - S%02dE%02d", SafeName(fp.Title), s, ep)
						if title := SafeName(t.episodeTitles(ctx, fp.ID, s)[ep]); title != "" && !placeholderTitle.MatchString(title) {
							stem += " - " + title
						}
						item.New = stem + extOf(e.Name)
					}
				}
			}
			if item.MatchedBy == "" {
				if ownTitle || ep <= 0 {
					item.Reason = "unknown"
				} else {
					var err error
					item, err = fromFolder(e.Name)
					if err != nil {
						return nil, err
					}
				}
			}
		}
		if item.New == item.Old && item.Into == "" {
			item.New, item.Reason = "", "same"
		}
		plan.Items = append(plan.Items, item)
	}
	// A subtitle should not follow a video whose own rename was suppressed.
	markConflicts(plan, entries)
	for _, v := range plan.Items {
		if v.New == "" {
			continue
		}
		oldStem := strings.TrimSuffix(v.Old, stdpath.Ext(v.Old))
		newStem := strings.TrimSuffix(v.New, stdpath.Ext(v.New))
		if prior, ok := newBase[oldStem]; ok && (prior != newStem || into[oldStem] != v.Into) {
			ambiguousStem[oldStem] = true
		}
		newBase[oldStem], into[oldStem] = newStem, v.Into
		if matchSource[oldStem] != "folder" {
			matchSource[oldStem] = v.MatchedBy
		}
	}
	for _, e := range entries {
		if e.IsDir || !subtitleExt.MatchString(e.Name) && !audioSidecar.MatchString(e.Name) {
			continue
		}
		best := ""
		for old := range newBase {
			if strings.HasPrefix(e.Name, old+".") && len(old) > len(best) {
				best = old
			}
		}
		if best != "" && !ambiguousStem[best] {
			plan.Items = append(plan.Items, RenameItem{Old: e.Name, New: newBase[best] + e.Name[len(best):], Kind: "subtitle", Into: into[best], MatchedBy: matchSource[best]})
		}
	}
	if folderPlan != nil {
		plan.Subject, plan.Season = folderPlan.Subject, folderPlan.Season
	}
	markConflicts(plan, entries)
	return plan, nil
}

// sweepFilm: a video this size or larger is a film's or an episode's, never an ad.
const sweepFilm = 100 << 20

// JunkToSweep classifies a listing. It is a pure classifier, not authorization
// to modify anything, and is not invoked by the folder-browsing path.
func JunkToSweep(entries []RenameEntry) (names []string, whole bool) {
	film, others := false, 0
	for _, e := range entries {
		switch {
		case IsJunk(e):
			names = append(names, e.Name)
		default:
			others++
			if !e.IsDir && mediaExt.MatchString(e.Name) && e.Size >= sweepFilm {
				film = true
			}
		}
	}
	if len(names) == 0 {
		return nil, false
	}
	if others == 0 {
		return names, true
	}
	if !film {
		return nil, false
	}
	return names, false
}
