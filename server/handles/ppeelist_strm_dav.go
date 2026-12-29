package handles

import (
	"bytes"
	"context"
	"encoding/xml"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	stdpath "path"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	ofs "github.com/OpenListTeam/OpenList/v4/internal/fs"
	"github.com/OpenListTeam/OpenList/v4/internal/model"
	"github.com/OpenListTeam/OpenList/v4/internal/ppeelist"
	"github.com/gin-gonic/gin"
	xwebdav "golang.org/x/net/webdav"
)

// IsStrmVirtualDAVPath reports whether a WebDAV path (relative to /dav)
// targets the zero-115-request virtual STRM media tree.
func IsStrmVirtualDAVPath(relAfterDav string) bool {
	clean := stdpath.Clean("/" + strings.TrimLeft(relAfterDav, "/"))
	return clean == "/@strm" || strings.HasPrefix(clean, "/@strm/")
}

type strmDavNode struct {
	name        string
	isDir       bool
	modTime     time.Time
	data        []byte
	localFile   string
	subRealPath string
	size        int64
	children    map[string]*strmDavNode
	childList   []*strmDavNode
}

type strmDavInfo struct {
	node *strmDavNode
	size int64
}

func (i strmDavInfo) Name() string       { return i.node.name }
func (i strmDavInfo) Size() int64        { return i.size }
func (i strmDavInfo) ModTime() time.Time { return i.node.modTime }
func (i strmDavInfo) IsDir() bool        { return i.node.isDir }
func (i strmDavInfo) Mode() fs.FileMode {
	if i.node.isDir {
		return fs.ModeDir | 0o555
	}
	return 0o444
}
func (i strmDavInfo) Sys() any { return nil }

type strmDavFile struct {
	node   *strmDavNode
	reader *bytes.Reader
	osFile *os.File
	size   int64
}

func (f *strmDavFile) Close() error {
	if f.osFile != nil {
		return f.osFile.Close()
	}
	return nil
}

func (f *strmDavFile) Read(p []byte) (int, error) {
	if f.osFile != nil {
		return f.osFile.Read(p)
	}
	if f.reader != nil {
		return f.reader.Read(p)
	}
	return 0, io.EOF
}

func (f *strmDavFile) Seek(offset int64, whence int) (int64, error) {
	if f.osFile != nil {
		return f.osFile.Seek(offset, whence)
	}
	if f.reader != nil {
		return f.reader.Seek(offset, whence)
	}
	return 0, os.ErrInvalid
}

func (f *strmDavFile) Write([]byte) (int, error) {
	return 0, os.ErrPermission
}

func (f *strmDavFile) Readdir(count int) ([]fs.FileInfo, error) {
	if !f.node.isDir {
		return nil, os.ErrInvalid
	}
	list := f.node.childList
	if count > 0 && count < len(list) {
		list = list[:count]
	}
	out := make([]fs.FileInfo, len(list))
	for i, child := range list {
		out[i] = strmDavInfo{node: child, size: child.size}
	}
	return out, nil
}

func (f *strmDavFile) Stat() (fs.FileInfo, error) {
	return strmDavInfo{node: f.node, size: f.size}, nil
}

type strmDavFS struct {
	root *strmDavNode
}

func (fsys *strmDavFS) lookup(name string) *strmDavNode {
	clean := stdpath.Clean("/" + strings.TrimLeft(name, "/"))
	if clean == "/" {
		return fsys.root
	}
	cur := fsys.root
	for _, seg := range strings.Split(strings.TrimPrefix(clean, "/"), "/") {
		if seg == "" || cur == nil || !cur.isDir {
			return nil
		}
		cur = cur.children[seg]
	}
	return cur
}

func (fsys *strmDavFS) Mkdir(context.Context, string, os.FileMode) error {
	return os.ErrPermission
}

func (fsys *strmDavFS) RemoveAll(context.Context, string) error {
	return os.ErrPermission
}

func (fsys *strmDavFS) Rename(context.Context, string, string) error {
	return os.ErrPermission
}

func (fsys *strmDavFS) Stat(_ context.Context, name string) (os.FileInfo, error) {
	node := fsys.lookup(name)
	if node == nil {
		return nil, os.ErrNotExist
	}
	return strmDavInfo{node: node, size: node.size}, nil
}

func (fsys *strmDavFS) OpenFile(ctx context.Context, name string, flag int, _ os.FileMode) (xwebdav.File, error) {
	if flag&(os.O_WRONLY|os.O_RDWR|os.O_CREATE|os.O_TRUNC|os.O_APPEND) != 0 {
		return nil, os.ErrPermission
	}
	node := fsys.lookup(name)
	if node == nil {
		return nil, os.ErrNotExist
	}
	if node.isDir {
		return &strmDavFile{node: node}, nil
	}
	if node.localFile != "" {
		f, err := os.Open(node.localFile)
		if err != nil {
			return nil, os.ErrNotExist
		}
		fi, err := f.Stat()
		if err != nil {
			_ = f.Close()
			return nil, err
		}
		return &strmDavFile{node: node, osFile: f, size: fi.Size()}, nil
	}
	if node.subRealPath != "" {
		raw, err := fetchNormalizedSubBytes(ctx, node.subRealPath)
		if err != nil {
			return nil, err
		}
		return &strmDavFile{node: node, reader: bytes.NewReader(raw), size: int64(len(raw))}, nil
	}
	return &strmDavFile{node: node, reader: bytes.NewReader(node.data), size: int64(len(node.data))}, nil
}

func fetchNormalizedSubBytes(ctx context.Context, realPath string) ([]byte, error) {
	link, _, err := ofs.Link(ctx, realPath, model.LinkArgs{})
	if err != nil || link == nil || link.URL == "" {
		return nil, os.ErrNotExist
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, link.URL, nil)
	if err != nil {
		return nil, err
	}
	for k, vs := range link.Header {
		for _, v := range vs {
			req.Header.Add(k, v)
		}
	}
	resp, err := (&http.Client{Timeout: 15 * time.Second}).Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	return []byte(ppeelist.NormalizeSubtitleUTF8(raw)), nil
}

var (
	strmDavLocks   = xwebdav.NewMemLS()
	strmDavCacheMu sync.Mutex
	strmDavCache   = map[string]strmDavCacheEntry{}
)

type strmDavCacheEntry struct {
	at   time.Time
	fsys *strmDavFS
}

type strmDavMovieNFO struct {
	XMLName       xml.Name `xml:"movie"`
	Title         string   `xml:"title"`
	OriginalTitle string   `xml:"originaltitle,omitempty"`
	Year          int      `xml:"year,omitempty"`
	Plot          string   `xml:"plot,omitempty"`
	Rating        float64  `xml:"rating,omitempty"`
	TMDBID        int      `xml:"tmdbid,omitempty"`
	Thumb         string   `xml:"thumb,omitempty"`
	Genres        []string `xml:"genre,omitempty"`
	Studios       []string `xml:"studio,omitempty"`
}

type strmDavTVNFO struct {
	XMLName       xml.Name `xml:"tvshow"`
	Title         string   `xml:"title"`
	OriginalTitle string   `xml:"originaltitle,omitempty"`
	Year          int      `xml:"year,omitempty"`
	Plot          string   `xml:"plot,omitempty"`
	Rating        float64  `xml:"rating,omitempty"`
	TMDBID        int      `xml:"tmdbid,omitempty"`
	Thumb         string   `xml:"thumb,omitempty"`
	Genres        []string `xml:"genre,omitempty"`
	Studios       []string `xml:"studio,omitempty"`
}

func newDirNode(name string, mod time.Time) *strmDavNode {
	return &strmDavNode{
		name:     name,
		isDir:    true,
		modTime:  mod,
		children: map[string]*strmDavNode{},
	}
}

func addChildNode(parent, child *strmDavNode) {
	if _, exists := parent.children[child.name]; exists {
		return
	}
	parent.children[child.name] = child
	parent.childList = append(parent.childList, child)
}

func sortTree(node *strmDavNode) {
	if !node.isDir {
		return
	}
	sort.Slice(node.childList, func(i, j int) bool {
		if node.childList[i].isDir != node.childList[j].isDir {
			return node.childList[i].isDir
		}
		return node.childList[i].name < node.childList[j].name
	})
	for _, ch := range node.childList {
		sortTree(ch)
	}
}

func cleanSubtitleSidecarName(targetStem, videoName, subName string) string {
	ext := strings.ToLower(stdpath.Ext(subName))
	subStem := strings.TrimSuffix(subName, stdpath.Ext(subName))
	subStem = subtitleRevisionRe.ReplaceAllString(subStem, "")
	vidStem := strings.TrimSuffix(videoName, stdpath.Ext(videoName))
	suffix := ""
	if len(subStem) > len(vidStem) && strings.EqualFold(subStem[:len(vidStem)], vidStem) {
		suffix = subStem[len(vidStem):]
	} else if idx := strings.LastIndex(subStem, "."); idx >= 0 {
		suffix = subStem[idx:]
	}
	return targetStem + suffix + ext
}

func getOrBuildStrmDavFS(c *gin.Context, base string) *strmDavFS {
	user := c.Request.Context().Value(conf.UserKey).(*model.User)
	st := posters().Stats()
	cacheKey := fmt.Sprintf("%d|%s|%d|%d|%d", user.ID, base, st.Matched, st.Manual, len(posters().Library()))

	strmDavCacheMu.Lock()
	if entry, ok := strmDavCache[cacheKey]; ok && time.Since(entry.at) < 30*time.Second {
		strmDavCacheMu.Unlock()
		return entry.fsys
	}
	strmDavCacheMu.Unlock()

	fsys := buildStrmDavFS(c, base)
	strmDavCacheMu.Lock()
	if len(strmDavCache) >= 32 {
		strmDavCache = map[string]strmDavCacheEntry{}
	}
	strmDavCache[cacheKey] = strmDavCacheEntry{at: time.Now(), fsys: fsys}
	strmDavCacheMu.Unlock()
	return fsys
}

func buildStrmDavFS(c *gin.Context, base string) *strmDavFS {
	now := time.Now()
	root := newDirNode("", now)
	moviesDir := newDirNode("电影", now)
	tvDir := newDirNode("剧集", now)
	addChildNode(root, moviesDir)
	addChildNode(root, tvDir)

	ownedMap := accessibleLibraryMap(c)
	strm := libraryStrm()
	exp := now.Add(30 * 24 * time.Hour).Unix()
	makePlayURL := func(realPath string) string {
		sig := strm.signPath(realPath, exp)
		return fmt.Sprintf("%s/api/tgvio/library/strm/play?p=%s&exp=%d&sig=%s", base, url.QueryEscape(realPath), exp, url.QueryEscape(sig))
	}

	type epFile struct {
		season   int
		ep       int
		realPath string
		dir      string
		name     string
		modTime  time.Time
		entries  []ppeelist.NameEntry
	}
	tvSeasons := map[string][]epFile{}
	nameIdx := ppeelist.Names(flags.DataDir)
	for _, e := range posters().Library() {
		if e.Kind != "tv" || adultStore().Covers(e.Dir) || shortsStore().Covers(e.Dir) || isPrivateOrLockedRealPath(e.Dir) {
			continue
		}
		key := e.Kind + "/" + strconv.Itoa(e.ID)
		dirPath := stdpath.Join(e.Dir, e.Name)
		seasonNum := e.Season
		if seasonNum == 0 {
			seasonNum = ppeelist.SeasonOf(e.Name)
		}
		dirEntries := nameIdx.Entries(dirPath)
		for _, ne := range dirEntries {
			if ne.Dir || !ppeelist.IsVideo(ne.Name) {
				continue
			}
			epNum, _ := ppeelist.ParseEpisode(ne.Name)
			if epNum <= 0 {
				continue
			}
			sNum := seasonNum
			if sNum <= 0 {
				sNum = ppeelist.SeasonOf(ne.Name)
			}
			if sNum <= 0 {
				sNum = 1
			}
			mt := now
			if e.At > 0 {
				mt = time.Unix(e.At, 0)
			}
			tvSeasons[key] = append(tvSeasons[key], epFile{
				season:   sNum,
				ep:       epNum,
				realPath: stdpath.Join(dirPath, ne.Name),
				dir:      dirPath,
				name:     ne.Name,
				modTime:  mt,
				entries:  dirEntries,
			})
		}
	}

	keys := make([]string, 0, len(ownedMap))
	for k := range ownedMap {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	for _, k := range keys {
		entry := ownedMap[k]
		it := entry.item
		if isPrivateOrLockedRealPath(entry.realPath) {
			continue
		}
		safeTitle := ppeelist.SafeName(it.Title)
		if safeTitle == "" {
			safeTitle = strconv.Itoa(it.ID)
		}
		folderName := safeTitle
		if it.Year > 0 {
			folderName = fmt.Sprintf("%s (%d)", safeTitle, it.Year)
		}
		mod := now
		if it.At > 0 {
			mod = time.Unix(it.At, 0)
		}
		thumbURL := ""
		if it.Poster != "" {
			thumbURL = base + posterURL("w500", it.Poster)
		}

		if it.Kind == "movie" {
			itemDir := newDirNode(folderName, mod)
			addChildNode(moviesDir, itemDir)

			targetPath := entry.realPath
			parentDir := stdpath.Dir(entry.realPath)
			if !it.File {
				parentDir = entry.realPath
				if vPath, _, err := resolveLibraryVideoAndSub(c.Request.Context(), entry.realPath, false); err == nil && vPath != "" {
					targetPath = vPath
				}
			}
			strmData := []byte(makePlayURL(targetPath) + "\n")
			addChildNode(itemDir, &strmDavNode{
				name:    folderName + ".strm",
				modTime: mod,
				data:    strmData,
				size:    int64(len(strmData)),
			})

			entries := nameIdx.Entries(parentDir)
			if subName := libraryVideoSubtitle(stdpath.Base(targetPath), entries); subName != "" {
				var subSize int64 = 4096
				for _, ne := range entries {
					if ne.Name == subName && ne.Size > 0 {
						subSize = ne.Size
						break
					}
				}
				addChildNode(itemDir, &strmDavNode{
					name:        cleanSubtitleSidecarName(folderName, stdpath.Base(targetPath), subName),
					modTime:     mod,
					subRealPath: stdpath.Join(parentDir, subName),
					size:        subSize,
				})
			}

			nfoRaw, _ := xml.MarshalIndent(strmDavMovieNFO{
				Title:         it.Title,
				OriginalTitle: it.Original,
				Year:          it.Year,
				Plot:          it.Overview,
				Rating:        it.Rating,
				TMDBID:        it.ID,
				Thumb:         thumbURL,
				Genres:        it.Genres,
				Studios:       it.Studios,
			}, "", "  ")
			nfoBytes := append([]byte(xml.Header), nfoRaw...)
			addChildNode(itemDir, &strmDavNode{
				name:    "movie.nfo",
				modTime: mod,
				data:    nfoBytes,
				size:    int64(len(nfoBytes)),
			})

			if imgPath, imgSize := posters().CachedImage(it.Poster); imgPath != "" {
				addChildNode(itemDir, &strmDavNode{
					name:      "poster.jpg",
					modTime:   mod,
					localFile: imgPath,
					size:      imgSize,
				})
			}
			continue
		}

		// TV / Anime
		itemDir := newDirNode(folderName, mod)
		addChildNode(tvDir, itemDir)

		nfoRaw, _ := xml.MarshalIndent(strmDavTVNFO{
			Title:         it.Title,
			OriginalTitle: it.Original,
			Year:          it.Year,
			Plot:          it.Overview,
			Rating:        it.Rating,
			TMDBID:        it.ID,
			Thumb:         thumbURL,
			Genres:        it.Genres,
			Studios:       it.Studios,
		}, "", "  ")
		nfoBytes := append([]byte(xml.Header), nfoRaw...)
		addChildNode(itemDir, &strmDavNode{
			name:    "tvshow.nfo",
			modTime: mod,
			data:    nfoBytes,
			size:    int64(len(nfoBytes)),
		})
		if imgPath, imgSize := posters().CachedImage(it.Poster); imgPath != "" {
			addChildNode(itemDir, &strmDavNode{
				name:      "poster.jpg",
				modTime:   mod,
				localFile: imgPath,
				size:      imgSize,
			})
		}

		eps := tvSeasons[k]
		if len(eps) == 0 {
			sDir := newDirNode("Season 01", mod)
			addChildNode(itemDir, sDir)
			strmData := []byte(makePlayURL(entry.realPath) + "\n")
			addChildNode(sDir, &strmDavNode{
				name:    folderName + " - S01E01.strm",
				modTime: mod,
				data:    strmData,
				size:    int64(len(strmData)),
			})
		} else {
			seenEp := map[string]bool{}
			seasonDirs := map[int]*strmDavNode{}
			for _, ep := range eps {
				tag := fmt.Sprintf("S%02dE%02d", ep.season, ep.ep)
				if seenEp[tag] {
					continue
				}
				seenEp[tag] = true
				sDir := seasonDirs[ep.season]
				if sDir == nil {
					sDir = newDirNode(fmt.Sprintf("Season %02d", ep.season), ep.modTime)
					seasonDirs[ep.season] = sDir
					addChildNode(itemDir, sDir)
				}
				epStem := fmt.Sprintf("%s - %s", safeTitle, tag)
				strmData := []byte(makePlayURL(ep.realPath) + "\n")
				addChildNode(sDir, &strmDavNode{
					name:    epStem + ".strm",
					modTime: ep.modTime,
					data:    strmData,
					size:    int64(len(strmData)),
				})
				if subName := libraryVideoSubtitle(ep.name, ep.entries); subName != "" {
					var subSize int64 = 4096
					for _, ne := range ep.entries {
						if ne.Name == subName && ne.Size > 0 {
							subSize = ne.Size
							break
						}
					}
					addChildNode(sDir, &strmDavNode{
						name:        cleanSubtitleSidecarName(epStem, ep.name, subName),
						modTime:     ep.modTime,
						subRealPath: stdpath.Join(ep.dir, subName),
						size:        subSize,
					})
				}
			}
		}
	}

	sortTree(root)
	return &strmDavFS{root: root}
}

// ServeStrmWebDAV serves the zero-115-request read-only virtual STRM media tree at /dav/@strm/.
func ServeStrmWebDAV(c *gin.Context) {
	switch c.Request.Method {
	case http.MethodOptions, "PROPFIND", http.MethodGet, http.MethodHead:
	default:
		c.AbortWithStatus(http.StatusForbidden)
		return
	}
	user, ok := c.Request.Context().Value(conf.UserKey).(*model.User)
	if !ok || user == nil || user.Disabled || !user.CanWebdavRead() {
		c.AbortWithStatus(http.StatusForbidden)
		return
	}

	basePrefix := ""
	if conf.URL != nil {
		basePrefix = conf.URL.Path
	}
	prefix := stdpath.Join(basePrefix, "/dav/@strm")
	req := c.Request
	if req.URL.Path == prefix {
		cloned := req.Clone(req.Context())
		u := *req.URL
		u.Path = prefix + "/"
		cloned.URL = &u
		req = cloned
	}

	fsys := getOrBuildStrmDavFS(c, requestExternalBase(c))
	h := &xwebdav.Handler{
		Prefix:     prefix,
		FileSystem: fsys,
		LockSystem: strmDavLocks,
	}
	h.ServeHTTP(c.Writer, req)
	if !isSubProfileRequest(c) && !user.IsGuest() && c.Writer.Status() < 400 {
		rel := strings.TrimPrefix(req.URL.Path, prefix)
		if node := fsys.lookup(rel); node != nil && node.subRealPath != "" {
			observeExternalSubtitle(c, user.ID, node.subRealPath)
		} else if hint := ppeelist.ClassifyExternalPlayer(c.Request.UserAgent(), c.GetHeader("Origin"), true); hint != "" {
			extWatch().RecordAuthLease(c.ClientIP(), "/@strm", user.ID, hint)
		}
	}
}
