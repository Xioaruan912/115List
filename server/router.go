package server

import (
	"github.com/OpenListTeam/OpenList/v4/cmd/flags"
	"github.com/OpenListTeam/OpenList/v4/internal/conf"
	"github.com/OpenListTeam/OpenList/v4/internal/message"
	multipartPkg "github.com/OpenListTeam/OpenList/v4/internal/multipart"
	"github.com/OpenListTeam/OpenList/v4/internal/sign"
	"github.com/OpenListTeam/OpenList/v4/internal/stream"
	"github.com/OpenListTeam/OpenList/v4/pkg/utils"
	"github.com/OpenListTeam/OpenList/v4/server/common"
	"github.com/OpenListTeam/OpenList/v4/server/handles"
	"github.com/OpenListTeam/OpenList/v4/server/middlewares"
	"github.com/OpenListTeam/OpenList/v4/server/static"
	"github.com/gin-contrib/cors"
	"github.com/gin-gonic/gin"
)

func Init(e *gin.Engine) {
	e.ContextWithFallback = true
	if !utils.SliceContains([]string{"", "/"}, conf.URL.Path) {
		e.GET("/", func(c *gin.Context) {
			c.Redirect(302, conf.URL.Path)
		})
	}
	Cors(e)
	g := e.Group(conf.URL.Path)
	if conf.Conf.Scheme.HttpPort != -1 && conf.Conf.Scheme.HttpsPort != -1 && conf.Conf.Scheme.ForceHttps {
		e.Use(middlewares.ForceHttps)
	}
	g.Any("/ping", func(c *gin.Context) {
		c.String(200, "pong")
	})
	g.GET("/favicon.ico", handles.Favicon)
	g.GET("/robots.txt", handles.Robots)
	g.GET("/manifest.json", static.ManifestJSON)
	g.GET("/i/:link_name", handles.Plist)
	common.SecretKey = []byte(conf.Conf.JwtSecret)
	g.Use(middlewares.StoragesLoaded)
	if conf.Conf.MaxConnections > 0 {
		g.Use(middlewares.MaxAllowed(conf.Conf.MaxConnections))
	}
	WebDav(g.Group("/dav"))
	S3(g.Group("/s3"))
	MCP(g)
	g.Any("/emby", handles.ServeEmby)
	g.Any("/emby/*path", handles.ServeEmby)

	downloadLimiter := middlewares.DownloadRateLimiter(stream.ClientDownloadLimit)
	signCheck := middlewares.Down(sign.Verify)
	g.GET("/d/*path", middlewares.PathParse, signCheck, downloadLimiter, handles.Down)
	g.GET("/p/*path", middlewares.PathParse, signCheck, downloadLimiter, handles.Proxy)
	for _, prefix := range []string{"/ppeelist", "/tgvio"} {
		g.GET(prefix+"/relay/:id", downloadLimiter, handles.PpeelistRelay)
		g.HEAD(prefix+"/relay/:id", handles.PpeelistRelay)
	}
	g.HEAD("/d/*path", middlewares.PathParse, signCheck, handles.Down)
	g.HEAD("/p/*path", middlewares.PathParse, signCheck, handles.Proxy)
	archiveSignCheck := middlewares.Down(sign.VerifyArchive)
	g.GET("/ad/*path", middlewares.PathParse, archiveSignCheck, downloadLimiter, handles.ArchiveDown)
	g.GET("/ap/*path", middlewares.PathParse, archiveSignCheck, downloadLimiter, handles.ArchiveProxy)
	g.GET("/ae/*path", middlewares.PathParse, archiveSignCheck, downloadLimiter, handles.ArchiveInternalExtract)
	g.HEAD("/ad/*path", middlewares.PathParse, archiveSignCheck, handles.ArchiveDown)
	g.HEAD("/ap/*path", middlewares.PathParse, archiveSignCheck, handles.ArchiveProxy)
	g.HEAD("/ae/*path", middlewares.PathParse, archiveSignCheck, handles.ArchiveInternalExtract)

	g.GET("/sd/:sid", middlewares.EmptyPathParse, middlewares.SharingIdParse, downloadLimiter, handles.SharingDown)
	g.GET("/sd/:sid/*path", middlewares.PathParse, middlewares.SharingIdParse, downloadLimiter, handles.SharingDown)
	g.HEAD("/sd/:sid", middlewares.EmptyPathParse, middlewares.SharingIdParse, handles.SharingDown)
	g.HEAD("/sd/:sid/*path", middlewares.PathParse, middlewares.SharingIdParse, handles.SharingDown)
	g.GET("/sad/:sid", middlewares.EmptyPathParse, middlewares.SharingIdParse, downloadLimiter, handles.SharingArchiveExtract)
	g.GET("/sad/:sid/*path", middlewares.PathParse, middlewares.SharingIdParse, downloadLimiter, handles.SharingArchiveExtract)
	g.HEAD("/sad/:sid", middlewares.EmptyPathParse, middlewares.SharingIdParse, handles.SharingArchiveExtract)
	g.HEAD("/sad/:sid/*path", middlewares.PathParse, middlewares.SharingIdParse, handles.SharingArchiveExtract)

	api := g.Group("/api", static.NoStore)
	auth := api.Group("", middlewares.Auth(false))
	webauthn := api.Group("/authn", middlewares.Authn)

	api.POST("/auth/login", handles.Login)
	api.POST("/auth/login/hash", handles.LoginHash)
	api.POST("/auth/login/ldap", handles.LoginLdap)
	auth.GET("/me", handles.CurrentUser)
	auth.POST("/me/update", handles.UpdateCurrent)
	auth.GET("/me/sshkey/list", handles.ListMyPublicKey)
	auth.POST("/me/sshkey/add", handles.AddMyPublicKey)
	auth.POST("/me/sshkey/delete", handles.DeleteMyPublicKey)
	auth.POST("/auth/2fa/generate", handles.Generate2FA)
	auth.POST("/auth/2fa/verify", handles.Verify2FA)
	auth.GET("/auth/logout", handles.LogOut)

	// auth
	api.GET("/auth/sso", handles.SSOLoginRedirect)
	api.GET("/auth/sso_callback", handles.SSOLoginCallback)
	api.GET("/auth/get_sso_id", handles.SSOLoginCallback)
	api.GET("/auth/sso_get_token", handles.SSOLoginCallback)

	// webauthn
	api.GET("/authn/webauthn_begin_login", handles.BeginAuthnLogin)
	api.POST("/authn/webauthn_finish_login", handles.FinishAuthnLogin)
	webauthn.GET("/webauthn_begin_registration", handles.BeginAuthnRegistration)
	webauthn.POST("/webauthn_finish_registration", handles.FinishAuthnRegistration)
	webauthn.POST("/delete_authn", handles.DeleteAuthnLogin)
	webauthn.GET("/getcredentials", handles.GetAuthnCredentials)

	// no need auth
	public := api.Group("/public")
	public.Any("/settings", handles.PublicSettings)
	public.Any("/offline_download_tools", handles.OfflineDownloadTools)
	public.Any("/archive_extensions", handles.ArchiveExtensions)
	public.Any("/init_status", handles.InitStatus)
	public.POST("/init/setup", handles.InitSetup)

	_fs(auth.Group("/fs"))
	fsAndShare(api.Group("/fs", middlewares.Auth(true)))
	_task(auth.Group("/task", middlewares.AuthNotGuest))
	_sharing(auth.Group("/share", middlewares.AuthNotGuest))
	admin(auth.Group("/admin", middlewares.AuthAdmin))
	// ppeelist: the caller's signed-in devices.
	auth.GET("/me/devices", middlewares.AuthNotGuest, handles.PpeelistMyDevices)
	auth.POST("/me/devices/revoke", middlewares.AuthNotGuest, handles.PpeelistMyDeviceRevoke)
	for _, prefix := range []string{"/ppeelist", "/tgvio"} {
		// ppeelist: process counters and drive quota for monitoring; recycle bin for admins.
		auth.GET(prefix+"/stats", middlewares.AuthNotGuest, handles.PpeelistStats)
		// ppeelist cloud playback: the drive's own transcodes. Share visitors use it too,
		// so it lives beside /fs with disabled guests allowed; the handler checks access.
		api.POST(prefix+"/video", middlewares.Auth(true), handles.PpeelistVideo)
		// A share's 片库, for visitors without an account: the same handlers as the
		// signed-in library, but the share is required, and guest access may be off.
		shareView := api.Group(prefix+"/share", middlewares.Auth(true))
		shareView.GET("/library", handles.PpeelistShareLibrary)
		shareView.GET("/scope", handles.PpeelistShareScope)
		shareView.POST("/series", handles.PpeelistShareSeries)
		// A share's subtitles: the files beside the video, and 射手网's for a visitor.
		shareView.GET("/subtitle", handles.PpeelistShareSubtitle)
		shareView.POST("/subtitles/search", handles.PpeelistShareSubtitlesSearch)
		shareView.POST("/subtitles/files", handles.PpeelistShareSubtitlesFiles)
		shareView.POST("/subtitles/text", handles.PpeelistShareSubtitlesText)
		g.GET(prefix+"/hls/:ticket/:quality/:file", handles.PpeelistHLS)
		g.GET(prefix+"/hls/:ticket/sub/:id", handles.PpeelistCloudSub)
		g.GET(prefix+"/hls/:ticket/embed-sub/:index", handles.PpeelistVideoEmbeddedSub)
		g.GET(prefix+"/hls/:ticket/storyboard/:file", handles.PpeelistVideoStoryboardImage)
		api.GET(prefix+"/video/cloud-subs", middlewares.Auth(true), handles.PpeelistVideoCloudSubs)
		api.GET(prefix+"/video/streams", middlewares.Auth(true), handles.PpeelistVideoStreams)
		api.GET(prefix+"/video/storyboard", middlewares.Auth(true), handles.PpeelistVideoStoryboard)
		api.POST(prefix+"/video/segments", middlewares.Auth(true), handles.PpeelistVideoSegments)
		auth.POST(prefix+"/video/segments/mark", middlewares.AuthNotGuest, handles.PpeelistVideoSegmentsMark)
		// TGVIO posters from TMDB: lookups for signed-in users, images for anyone (they are public art).
		auth.POST(prefix+"/posters", middlewares.AuthNotGuest, handles.PpeelistPosters)
		auth.POST(prefix+"/posters/search", middlewares.AuthNotGuest, handles.PpeelistPosterSearch)
		auth.POST(prefix+"/posters/set", middlewares.AuthNotGuest, handles.PpeelistPosterSet)
		auth.GET(prefix+"/posters/seasons", middlewares.AuthNotGuest, handles.PpeelistPosterSeasons)
		auth.POST(prefix+"/rename/plan", middlewares.AuthNotGuest, handles.PpeelistRenamePlan)
		auth.POST(prefix+"/rename/apply", middlewares.AuthNotGuest, handles.PpeelistRenameApply)
		auth.GET(prefix+"/rename/recovery", middlewares.AuthNotGuest, handles.PpeelistRenameRecoveryList)
		auth.POST(prefix+"/rename/recovery/apply", middlewares.AuthNotGuest, handles.PpeelistRenameRecoveryApply)
		auth.POST(prefix+"/rename/recovery/continue", middlewares.AuthNotGuest, handles.PpeelistRenameRecoveryContinue)
		auth.POST(prefix+"/rename/finish", middlewares.AuthNotGuest, handles.PpeelistRenameFinish)
		auth.POST(prefix+"/rename/tree", middlewares.AuthNotGuest, handles.PpeelistRenameTree)
		auth.GET(prefix+"/rename/journal", middlewares.AuthNotGuest, handles.PpeelistRenameJournal)
		auth.POST(prefix+"/rename/undo", middlewares.AuthNotGuest, handles.PpeelistRenameUndo)
		auth.GET(prefix+"/progress", middlewares.AuthNotGuest, handles.PpeelistProgress)
		auth.POST(prefix+"/progress", middlewares.AuthNotGuest, handles.PpeelistProgressMerge)
		auth.GET(prefix+"/profiles", middlewares.AuthNotGuest, handles.PpeelistProfilesGet)
		auth.POST(prefix+"/profiles/unlock", middlewares.AuthNotGuest, handles.PpeelistProfilesUnlock)
		auth.POST(prefix+"/profiles/owner", middlewares.AuthNotGuest, handles.PpeelistProfilesOwner)
		auth.POST(prefix+"/profiles/save", middlewares.AuthNotGuest, handles.PpeelistProfilesSave)
		auth.POST(prefix+"/profiles/delete", middlewares.AuthNotGuest, handles.PpeelistProfilesDelete)
		auth.POST(prefix+"/profiles/dirs", middlewares.AuthNotGuest, handles.PpeelistProfilesDirs)
		auth.GET(prefix+"/library", middlewares.AuthNotGuest, handles.PpeelistLibrary)
		auth.GET(prefix+"/library/scope", handles.PpeelistLibraryScope)
		auth.GET(prefix+"/library/insights", middlewares.AuthNotGuest, handles.PpeelistLibraryInsights)
		auth.GET(prefix+"/library/duplicates", middlewares.AuthNotGuest, handles.PpeelistLibraryDuplicates)
		auth.POST(prefix+"/library/relocate", middlewares.AuthNotGuest, handles.PpeelistLibraryRelocate)
		auth.POST(prefix+"/library/consolidate", middlewares.AuthNotGuest, handles.PpeelistLibraryConsolidate)
		auth.GET(prefix+"/library/meta", middlewares.AuthNotGuest, handles.PpeelistLibraryMeta)
		auth.GET(prefix+"/library/person", middlewares.AuthNotGuest, handles.PpeelistLibraryPerson)
		auth.GET(prefix+"/library/studio", middlewares.AuthNotGuest, handles.PpeelistLibraryStudio)
		auth.GET(prefix+"/library/lists", middlewares.AuthNotGuest, handles.PpeelistLibraryListsGet)
		auth.POST(prefix+"/library/lists", middlewares.AuthNotGuest, handles.PpeelistLibraryListsMutate)
		auth.POST(prefix+"/library/lists/share", middlewares.AuthNotGuest, handles.PpeelistLibraryListShare)
		auth.POST(prefix+"/library/external", middlewares.AuthNotGuest, handles.PpeelistLibraryExternal)
		auth.GET(prefix+"/library/strm/status", middlewares.AuthNotGuest, handles.PpeelistLibraryStrmStatus)
		auth.POST(prefix+"/library/strm/export", middlewares.AuthNotGuest, handles.PpeelistLibraryStrmExport)
		auth.GET(prefix+"/library/strm/zip", middlewares.AuthNotGuest, handles.PpeelistLibraryStrmZip)
		api.GET(prefix+"/library/strm/play", handles.PpeelistLibraryStrmPlay)
		api.HEAD(prefix+"/library/strm/play", handles.PpeelistLibraryStrmPlay)
		api.GET(prefix+"/library/strm/sub", handles.PpeelistLibraryStrmSub)
		api.HEAD(prefix+"/library/strm/sub", handles.PpeelistLibraryStrmSub)
		auth.GET(prefix+"/watchlist", middlewares.AuthNotGuest, handles.PpeelistWatchlistGet)
		auth.POST(prefix+"/watchlist", middlewares.AuthNotGuest, handles.PpeelistWatchlistMutate)
		auth.GET(prefix+"/search", middlewares.AuthNotGuest, handles.PpeelistSearch)
		auth.POST(prefix+"/series", middlewares.AuthNotGuest, handles.PpeelistSeries)
		auth.POST(prefix+"/115/share/peek", middlewares.AuthNotGuest, handles.Ppeelist115SharePeek)
		auth.POST(prefix+"/115/share/save", middlewares.AuthNotGuest, handles.Ppeelist115ShareSave)
		auth.GET(prefix+"/subtitles/status", middlewares.AuthNotGuest, handles.PpeelistSubtitlesStatus)
		auth.GET(prefix+"/danmaku/status", middlewares.AuthNotGuest, handles.PpeelistDanmakuStatus)
		auth.POST(prefix+"/danmaku/match", middlewares.AuthNotGuest, handles.PpeelistDanmakuMatch)
		auth.POST(prefix+"/danmaku/search", middlewares.AuthNotGuest, handles.PpeelistDanmakuSearch)
		auth.POST(prefix+"/danmaku/comments", middlewares.AuthNotGuest, handles.PpeelistDanmakuComments)
		auth.POST(prefix+"/danmaku/send", middlewares.AuthNotGuest, handles.PpeelistDanmakuSend)
		auth.GET(prefix+"/resources", middlewares.AuthNotGuest, handles.PpeelistResources)
		auth.GET(prefix+"/resources/discover", middlewares.AuthNotGuest, handles.PpeelistResourceDiscover)
		auth.GET(prefix+"/organize", middlewares.AuthNotGuest, handles.PpeelistOrganizePending)
		auth.POST(prefix+"/organize", middlewares.AuthNotGuest, handles.PpeelistOrganizeMark)
		auth.POST(prefix+"/organize/check", middlewares.AuthNotGuest, handles.PpeelistOrganizeCheck)
		auth.GET(prefix+"/organize/recent", middlewares.AuthNotGuest, handles.PpeelistOrganizeRecent)
		// 追番: a followed season's new episodes are downloaded by themselves.
		auth.GET(prefix+"/follow", middlewares.AuthNotGuest, handles.PpeelistFollowList)
		auth.POST(prefix+"/follow", middlewares.AuthNotGuest, handles.PpeelistFollowAdd)
		auth.POST(prefix+"/follow/update", middlewares.AuthNotGuest, handles.PpeelistFollowUpdate)
		auth.POST(prefix+"/follow/remove", middlewares.AuthNotGuest, handles.PpeelistFollowRemove)
		auth.POST(prefix+"/follow/check", middlewares.AuthNotGuest, handles.PpeelistFollowCheck)
		auth.GET(prefix+"/library/changes", middlewares.AuthNotGuest, handles.PpeelistLibraryChanges)
		auth.GET(prefix+"/library/news", middlewares.AuthNotGuest, handles.PpeelistLibraryNews)
		auth.POST(prefix+"/resources/search", middlewares.AuthNotGuest, handles.PpeelistResourceSearch)
		auth.POST(prefix+"/resources/titles", middlewares.AuthNotGuest, handles.PpeelistResourceTitles)
		auth.POST(prefix+"/resources/seeds", middlewares.AuthNotGuest, handles.PpeelistResourceSeeds)
		auth.POST(prefix+"/resources/magnets", middlewares.AuthNotGuest, handles.PpeelistResourceMagnets)
		auth.POST(prefix+"/subtitles/search", middlewares.AuthNotGuest, handles.PpeelistSubtitlesSearch)
		auth.POST(prefix+"/subtitles/files", middlewares.AuthNotGuest, handles.PpeelistSubtitlesFiles)
		auth.POST(prefix+"/subtitles/save", middlewares.AuthNotGuest, handles.PpeelistSubtitlesSave)
		auth.POST(prefix+"/subtitles/save-batch", middlewares.AuthNotGuest, handles.PpeelistSubtitlesSaveBatch)
		auth.POST(prefix+"/subtitles/auto-season", middlewares.AuthNotGuest, handles.PpeelistSubtitlesAutoSeason)
		auth.POST(prefix+"/subtitles/upload", middlewares.AuthNotGuest, handles.PpeelistSubtitlesUpload)
		auth.POST(prefix+"/subtitles/embedded", middlewares.AuthNotGuest, handles.PpeelistSubtitlesEmbedded)
		auth.POST(prefix+"/subtitles/extract-embedded", middlewares.AuthNotGuest, handles.PpeelistSubtitlesExtractEmbedded)
		g.GET(prefix+"/poster/:size/:file", handles.PpeelistPosterImage)
		// Trakt sends the person back here after they approve the app (PKCE).
		g.GET(prefix+"/trakt/callback", handles.PpeelistTraktCallback)
		api.GET(prefix+"/trakt/callback", handles.PpeelistTraktCallback)
		auth.POST(prefix+"/thumbs", middlewares.AuthNotGuest, handles.PpeelistThumbs)
		g.GET(prefix+"/thumb/:file", handles.PpeelistThumbImage)
		// Private adult library: strictly authenticated + vault-unlocked routes (never public).
		auth.GET(prefix+"/adult/status", middlewares.AuthNotGuest, handles.PpeelistAdultStatus)
		auth.POST(prefix+"/adult/unlock", middlewares.AuthNotGuest, handles.PpeelistAdultUnlock)
		auth.POST(prefix+"/adult/lock", middlewares.AuthNotGuest, handles.PpeelistAdultLock)
		auth.GET(prefix+"/adult/library", middlewares.AuthNotGuest, handles.PpeelistAdultLibrary)
		auth.POST(prefix+"/adult/scan", middlewares.AuthNotGuest, handles.PpeelistAdultScan)
		auth.POST(prefix+"/adult/search", middlewares.AuthNotGuest, handles.PpeelistAdultSearch)
		auth.POST(prefix+"/adult/set", middlewares.AuthNotGuest, handles.PpeelistAdultSet)
		// Image & thumb routes accept either Authorization header or ?tk=<session_token>
		// because HTML <img> tags cannot send Authorization headers; both still enforce
		// non-guest login + adult vault unlock inside the handler.
		api.GET(prefix+"/adult/image/:file", handles.PpeelistAdultImage)
		api.GET(prefix+"/shorts/thumb", handles.PpeelistShortsThumb)
		api.GET(prefix+"/adult/thumb", handles.PpeelistAdultThumb)
		api.GET(prefix+"/adult/proxy-image", handles.PpeelistAdultProxyImage)
		api.GET(prefix+"/adult/actor-avatar", handles.PpeelistAdultActorAvatar)
		api.GET(prefix+"/adult/storyboard/:hash/:idx", handles.PpeelistAdultStoryboardFrame)
		api.GET(prefix+"/adult/strm/play", handles.PpeelistAdultStrmPlay)
		api.GET(prefix+"/adult/strm/sub", handles.PpeelistAdultStrmSub)
		auth.POST(prefix+"/adult/resources/search", middlewares.AuthNotGuest, handles.PpeelistAdultResourceSearch)
		auth.POST(prefix+"/adult/rename/plan", middlewares.AuthNotGuest, handles.PpeelistAdultRenamePlan)
		auth.POST(prefix+"/adult/rename/apply", middlewares.AuthNotGuest, handles.PpeelistAdultRenameApply)
		auth.POST(prefix+"/adult/folder", middlewares.AuthNotGuest, handles.PpeelistAdultFolder)
		auth.POST(prefix+"/adult/star", middlewares.AuthNotGuest, handles.PpeelistAdultStar)
		auth.POST(prefix+"/adult/progress", middlewares.AuthNotGuest, handles.PpeelistAdultProgress)
		auth.POST(prefix+"/adult/progress/clear", middlewares.AuthNotGuest, handles.PpeelistAdultProgressClear)
		auth.POST(prefix+"/adult/bookmarks", middlewares.AuthNotGuest, handles.PpeelistAdultBookmarks)
		auth.GET(prefix+"/adult/duplicates", middlewares.AuthNotGuest, handles.PpeelistAdultDuplicates)
		auth.POST(prefix+"/adult/delete", middlewares.AuthNotGuest, handles.PpeelistAdultDelete)
		auth.POST(prefix+"/adult/organize/plan", middlewares.AuthNotGuest, handles.PpeelistAdultOrganizePlan)
		auth.POST(prefix+"/adult/organize/apply", middlewares.AuthNotGuest, handles.PpeelistAdultOrganizeApply)
		auth.GET(prefix+"/adult/storyboard", middlewares.AuthNotGuest, handles.PpeelistAdultStoryboard)
		auth.GET(prefix+"/adult/play", middlewares.AuthNotGuest, handles.PpeelistAdultPlay)
		auth.GET(prefix+"/adult/mpv", middlewares.AuthNotGuest, handles.PpeelistAdultMPV)
		auth.POST(prefix+"/adult/strm/export", middlewares.AuthNotGuest, handles.PpeelistAdultStrmExport)
		auth.POST(prefix+"/adult/strm/rotate", middlewares.AuthNotGuest, handles.PpeelistAdultStrmRotate)
		auth.POST(prefix+"/adult/subtitles/search", middlewares.AuthNotGuest, handles.PpeelistAdultSubtitlesSearch)
		auth.POST(prefix+"/adult/subtitles/preview", middlewares.AuthNotGuest, handles.PpeelistAdultSubtitlesPreview)
		auth.POST(prefix+"/adult/subtitles/save", middlewares.AuthNotGuest, handles.PpeelistAdultSubtitlesSave)
		auth.GET(prefix+"/adult/follows", middlewares.AuthNotGuest, handles.PpeelistAdultFollowsGet)
		auth.POST(prefix+"/adult/follows", middlewares.AuthNotGuest, handles.PpeelistAdultFollowsAction)
		auth.GET(prefix+"/adult/wishlist", middlewares.AuthNotGuest, handles.PpeelistAdultWishlistGet)
		auth.POST(prefix+"/adult/wishlist", middlewares.AuthNotGuest, handles.PpeelistAdultWishlistAction)
		auth.GET(prefix+"/adult/discover", middlewares.AuthNotGuest, handles.PpeelistAdultDiscover)
		auth.GET(prefix+"/adult/actors", middlewares.AuthNotGuest, handles.PpeelistAdultActorsList)
		auth.GET(prefix+"/adult/actor", middlewares.AuthNotGuest, handles.PpeelistAdultActorWorks)
		auth.GET(prefix+"/adult/actor/profile", middlewares.AuthNotGuest, handles.PpeelistAdultActorProfile)
		auth.POST(prefix+"/adult/item/enrich", middlewares.AuthNotGuest, handles.PpeelistAdultItemEnrich)
		auth.POST(prefix+"/adult/reverse-search", middlewares.AuthNotGuest, handles.PpeelistAdultReverseSearch)
		auth.GET(prefix+"/adult/reviews", middlewares.AuthNotGuest, handles.PpeelistAdultReviews)
		auth.GET(prefix+"/adult/playlist", middlewares.AuthNotGuest, handles.PpeelistAdultPlaylist)

		// Private Shorts (短视频专区 — shares adult vault password lock & isolation)
		auth.GET(prefix+"/shorts/list", middlewares.AuthNotGuest, handles.PpeelistShortsList)
		auth.POST(prefix+"/shorts/scan", middlewares.AuthNotGuest, handles.PpeelistShortsScan)
		auth.POST(prefix+"/shorts/star", middlewares.AuthNotGuest, handles.PpeelistShortsStar)
		auth.POST(prefix+"/shorts/tags", middlewares.AuthNotGuest, handles.PpeelistShortsTags)
		auth.POST(prefix+"/shorts/delete", middlewares.AuthNotGuest, handles.PpeelistShortsDelete)
		auth.GET(prefix+"/shorts/duplicates", middlewares.AuthNotGuest, handles.PpeelistShortsDuplicates)
		auth.POST(prefix+"/shorts/dedup", middlewares.AuthNotGuest, handles.PpeelistShortsDedup)
		auth.POST(prefix+"/shorts/watched", middlewares.AuthNotGuest, handles.PpeelistShortsWatched)
		auth.POST(prefix+"/shorts/batch", middlewares.AuthNotGuest, handles.PpeelistShortsBatch)
		auth.POST(prefix+"/shorts/thumbs/warm", middlewares.AuthNotGuest, handles.PpeelistShortsThumbWarm)
		auth.GET(prefix+"/shorts/play", middlewares.AuthNotGuest, handles.PpeelistShortsPlay)
	}
	handles.StartPpeelistAutoOrganize()
	handles.StartPpeelistStagedRecovery()
	handles.StartShortsAutoWarm()
	if flags.Debug || flags.Dev {
		debug(g.Group("/debug"))
	}
	static.Static(g, func(handlers ...gin.HandlerFunc) {
		wrapped := make([]gin.HandlerFunc, 0, len(handlers)+1)
		wrapped = append(wrapped, func(c *gin.Context) {
			if handles.IsRootEmbyRequest(c) {
				handles.ServeEmby(c)
				c.Abort()
				return
			}
			c.Next()
		})
		wrapped = append(wrapped, handlers...)
		e.NoRoute(wrapped...)
	})
}

func admin(g *gin.RouterGroup) {
	for _, prefix := range []string{"/ppeelist", "/tgvio"} {
		ppeelistAdmin := g.Group(prefix)
		ppeelistAdmin.GET("/recycle", handles.PpeelistRecycleList)
		ppeelistAdmin.POST("/recycle/clean", handles.PpeelistRecycleClean)
		ppeelistAdmin.GET("/cache", handles.PpeelistCacheStatus)
		ppeelistAdmin.GET("/inbox", handles.PpeelistInbox)
		ppeelistAdmin.GET("/completion", handles.PpeelistCompletion)
		ppeelistAdmin.POST("/completion", handles.PpeelistCompletion)
		ppeelistAdmin.POST("/cache/prune", handles.PpeelistCachePrune)
		ppeelistAdmin.Any("/folder_lock", handles.PpeelistFolderLock)
		ppeelistAdmin.GET("/activity", handles.PpeelistActivity)
		ppeelistAdmin.GET("/devices", handles.PpeelistDevices)
		ppeelistAdmin.POST("/devices/revoke", handles.PpeelistDeviceRevoke)
		ppeelistAdmin.Any("/sessions", handles.PpeelistSessionConfig)
		ppeelistAdmin.Any("/posters", handles.PpeelistPosterSettings)
		ppeelistAdmin.POST("/posters/test", handles.PpeelistPosterTest)
		ppeelistAdmin.POST("/posters/reset", handles.PpeelistPosterReset)
		ppeelistAdmin.POST("/posters/resolve", handles.PpeelistPosterResolve)
		ppeelistAdmin.POST("/posters/reconcile", handles.PpeelistPosterReconcile)
		ppeelistAdmin.POST("/library/strm/rotate", handles.PpeelistLibraryStrmRotate)
		ppeelistAdmin.Any("/adult", handles.PpeelistAdultAdmin)
		ppeelistAdmin.Any("/shorts", handles.PpeelistShortsAdmin)
		ppeelistAdmin.POST("/adult/reset", handles.PpeelistAdultAdminReset)
		ppeelistAdmin.POST("/adult/scan", handles.PpeelistAdultAdminScan)
		ppeelistAdmin.POST("/adult/javdb/login", handles.PpeelistAdultAdminJavDBLogin)
		ppeelistAdmin.POST("/adult/javdb/remove", handles.PpeelistAdultAdminJavDBRemove)
		ppeelistAdmin.POST("/adult/javdb/probe-host", handles.PpeelistAdultAdminJavDBProbeHost)
		ppeelistAdmin.GET("/115/sources", handles.PpeelistMountSources)
		ppeelistAdmin.GET("/115/folders", handles.PpeelistMountFolders)
		ppeelistAdmin.POST("/115/mount", handles.PpeelistMount)
		ppeelistAdmin.Any("/subtitles", handles.PpeelistSubtitlesAdmin)
		ppeelistAdmin.POST("/subtitles/test", handles.PpeelistSubtitlesTest)
		ppeelistAdmin.Any("/danmaku", handles.PpeelistDanmakuAdmin)
		ppeelistAdmin.POST("/danmaku/test", handles.PpeelistDanmakuAdminTest)
		ppeelistAdmin.GET("/playback-health", handles.PpeelistRelayHealth)
		ppeelistAdmin.Any("/notify", handles.PpeelistNotifyAdmin)
		ppeelistAdmin.POST("/notify/test", handles.PpeelistNotifyTest)
		ppeelistAdmin.Any("/resources", handles.PpeelistResourcesAdmin)
		ppeelistAdmin.POST("/resources/probe", handles.PpeelistResourcesProbe)
		// 115 keeps finished/failed cloud download records and refuses the same
		// link again (任务已存在); this clears them without touching the files.
		ppeelistAdmin.POST("/offline/clean", handles.PpeelistOfflineClean)
		ppeelistAdmin.POST("/offline/status", handles.PpeelistOfflineStatus)
		ppeelistAdmin.POST("/adult/resources/search", handles.PpeelistAdultAdminResourceSearch)
		ppeelistAdmin.GET("/trakt", handles.PpeelistTraktGet)
		ppeelistAdmin.POST("/trakt", handles.PpeelistTraktSet)
		ppeelistAdmin.POST("/trakt/connect", handles.PpeelistTraktConnect)
		ppeelistAdmin.POST("/trakt/disconnect", handles.PpeelistTraktDisconnect)
		ppeelistAdmin.POST("/trakt/sync", handles.PpeelistTraktSync)
		// Films of one TMDB series join one folder ("哥斯拉", "侏罗纪公园").
		ppeelistAdmin.POST("/collections/group", handles.PpeelistCollectionsGroup)
	}

	meta := g.Group("/meta")
	meta.GET("/list", handles.ListMetas)
	meta.GET("/get", handles.GetMeta)
	meta.POST("/create", handles.CreateMeta)
	meta.POST("/update", handles.UpdateMeta)
	meta.POST("/delete", handles.DeleteMeta)

	user := g.Group("/user")
	user.GET("/list", handles.ListUsers)
	user.GET("/get", handles.GetUser)
	user.POST("/create", handles.CreateUser)
	user.POST("/update", handles.UpdateUser)
	user.POST("/cancel_2fa", handles.Cancel2FAById)
	user.POST("/delete", handles.DeleteUser)
	user.POST("/del_cache", handles.DelUserCache)
	user.GET("/sshkey/list", handles.ListPublicKeys)
	user.POST("/sshkey/delete", handles.DeletePublicKey)

	storage := g.Group("/storage")
	storage.GET("/list", handles.ListStorages)
	storage.GET("/get", handles.GetStorage)
	storage.POST("/create", handles.CreateStorage)
	storage.POST("/update", handles.UpdateStorage)
	storage.POST("/delete", handles.DeleteStorage)
	storage.POST("/enable", handles.EnableStorage)
	storage.POST("/disable", handles.DisableStorage)
	storage.POST("/load_all", handles.LoadAllStorages)

	driver := g.Group("/driver")
	driver.GET("/list", handles.ListDriverInfo)
	driver.GET("/names", handles.ListDriverNames)
	driver.GET("/info", handles.GetDriverInfo)

	setting := g.Group("/setting")
	setting.GET("/get", handles.GetSetting)
	setting.GET("/list", handles.ListSettings)
	setting.POST("/save", handles.SaveSettings)
	setting.POST("/delete", handles.DeleteSetting)
	setting.POST("/default", handles.DefaultSettings)
	setting.POST("/reset_token", handles.ResetToken)
	setting.POST("/set_aria2", handles.SetAria2)
	setting.POST("/set_qbit", handles.SetQbittorrent)
	setting.POST("/set_transmission", handles.SetTransmission)
	setting.POST("/set_115", handles.Set115)
	setting.POST("/set_115_open", handles.Set115Open)
	setting.POST("/set_123_pan", handles.Set123Pan)
	setting.POST("/set_123_open", handles.Set123Open)
	setting.POST("/set_pikpak", handles.SetPikPak)
	setting.POST("/set_thunder", handles.SetThunder)
	setting.POST("/set_thunderx", handles.SetThunderX)
	setting.POST("/set_thunder_browser", handles.SetThunderBrowser)
	setting.POST("/set_guangyapan", handles.SetGuangYaPan)

	// retain /admin/task API to ensure compatibility with legacy automation scripts
	_task(g.Group("/task"))

	ms := g.Group("/message")
	ms.POST("/get", message.HttpInstance.GetHandle)
	ms.POST("/send", message.HttpInstance.SendHandle)

	index := g.Group("/index")
	index.POST("/build", middlewares.SearchIndex, handles.BuildIndex)
	index.POST("/update", middlewares.SearchIndex, handles.UpdateIndex)
	index.POST("/stop", middlewares.SearchIndex, handles.StopIndex)
	index.POST("/clear", middlewares.SearchIndex, handles.ClearIndex)
	index.GET("/progress", middlewares.SearchIndex, handles.GetProgress)

	scan := g.Group("/scan")
	scan.POST("/start", handles.StartManualScan)
	scan.POST("/stop", handles.StopManualScan)
	scan.GET("/progress", handles.GetManualScanProgress)
}

func fsAndShare(g *gin.RouterGroup) {
	g.Any("/list", handles.FsListSplit)
	g.Any("/get", handles.FsGetSplit)
	a := g.Group("/archive")
	a.Any("/meta", handles.FsArchiveMetaSplit)
	a.Any("/list", handles.FsArchiveListSplit)
}

func _fs(g *gin.RouterGroup) {
	g.Any("/search", middlewares.SearchIndex, handles.Search)
	g.Any("/other", handles.FsOther)
	g.Any("/dirs", handles.FsDirs)
	g.POST("/mkdir", handles.FsMkdir)
	g.POST("/rename", handles.FsRename)
	g.POST("/batch_rename", handles.FsBatchRename)
	g.POST("/regex_rename", handles.FsRegexRename)
	g.POST("/move", handles.FsMove)
	g.POST("/recursive_move", handles.FsRecursiveMove)
	g.POST("/copy", handles.FsCopy)
	g.POST("/remove", handles.FsRemove)
	g.POST("/remove_empty_directory", handles.FsRemoveEmptyDirectory)
	uploadLimiter := middlewares.UploadRateLimiter(stream.ClientUploadLimit)
	g.PUT("/put", middlewares.FsUp, uploadLimiter, handles.FsStream)
	g.PUT("/form", middlewares.FsUp, uploadLimiter, handles.FsForm)
	multipartPkg.DefaultManager.StartGC() // reclaim ring files orphaned by a previous run
	multipart := g.Group("/multipart")
	multipart.POST("/init", middlewares.FsUp, handles.MultipartInit)
	multipart.PUT("/chunk", uploadLimiter, handles.MultipartChunk)
	multipart.POST("/complete", handles.MultipartComplete)
	multipart.GET("/status", handles.MultipartStatus)
	// TGVIO staged uploads: chunks wait on the server's disk, resumable for 72 h.
	stagedUp := g.Group("/staged")
	stagedUp.POST("/init", middlewares.FsUp, handles.PpeelistStagedInit)
	stagedUp.PUT("/chunk", uploadLimiter, handles.PpeelistStagedChunk)
	stagedUp.GET("/status", handles.PpeelistStagedStatus)
	stagedUp.GET("/list", handles.PpeelistStagedList)
	stagedUp.POST("/complete", handles.PpeelistStagedComplete)
	stagedUp.POST("/abort", handles.PpeelistStagedAbort)
	multipart.POST("/abort", handles.MultipartAbort)
	g.POST("/link", middlewares.AuthAdmin, handles.Link)
	// g.POST("/add_aria2", handles.AddOfflineDownload)
	// g.POST("/add_qbit", handles.AddQbittorrent)
	// g.POST("/add_transmission", handles.SetTransmission)
	g.POST("/add_offline_download", handles.AddOfflineDownload)
	g.POST("/archive/decompress", handles.FsArchiveDecompress)
	// Torrent 相关接口
	g.POST("/torrent/parse", handles.ParseTorrent)
	g.POST("/torrent/upload_parse", handles.UploadTorrentAndParse)
	g.POST("/torrent/rapid_upload", handles.TorrentRapidUpload)
	g.POST("/torrent/generate", handles.GenerateTorrentForPath)
	// Direct upload (client-side upload to storage)
	g.POST("/get_direct_upload_info", handles.FsGetDirectUploadInfo)
}

func _task(g *gin.RouterGroup) {
	handles.SetupTaskRoute(g)
}

func _sharing(g *gin.RouterGroup) {
	g.Any("/list", handles.ListSharings)
	g.GET("/get", handles.GetSharing)
	g.POST("/create", handles.CreateSharing)
	g.POST("/update", handles.UpdateSharing)
	g.POST("/delete", handles.DeleteSharing)
	g.POST("/enable", handles.SetEnableSharing(false))
	g.POST("/disable", handles.SetEnableSharing(true))
}

func Cors(r *gin.Engine) {
	config := cors.DefaultConfig()
	// config.AllowAllOrigins = true
	config.AllowOrigins = conf.Conf.Cors.AllowOrigins
	config.AllowHeaders = conf.Conf.Cors.AllowHeaders
	config.AllowMethods = conf.Conf.Cors.AllowMethods
	r.Use(cors.New(config))
}

func InitS3(e *gin.Engine) {
	Cors(e)
	S3Server(e.Group("/"))
}
