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

	downloadLimiter := middlewares.DownloadRateLimiter(stream.ClientDownloadLimit)
	signCheck := middlewares.Down(sign.Verify)
	g.GET("/d/*path", middlewares.PathParse, signCheck, downloadLimiter, handles.Down)
	g.GET("/p/*path", middlewares.PathParse, signCheck, downloadLimiter, handles.Proxy)
	g.GET("/tgvio/relay/:id", downloadLimiter, handles.TgvioRelay)
	g.HEAD("/tgvio/relay/:id", handles.TgvioRelay)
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
	// TGVIO: process counters and drive quota for monitoring; recycle bin for admins.
	auth.GET("/tgvio/stats", middlewares.AuthNotGuest, handles.TgvioStats)
	// TGVIO: the caller's signed-in devices.
	auth.GET("/me/devices", middlewares.AuthNotGuest, handles.TgvioMyDevices)
	auth.POST("/me/devices/revoke", middlewares.AuthNotGuest, handles.TgvioMyDeviceRevoke)
	// TGVIO cloud playback: the drive's own transcodes. Share visitors use it too,
	// so it lives beside /fs with disabled guests allowed; the handler checks access.
	api.POST("/tgvio/video", middlewares.Auth(true), handles.TgvioVideo)
	// A share's 片库, for visitors without an account: the same handlers as the
	// signed-in library, but the share is required, and guest access may be off.
	shareView := api.Group("/tgvio/share", middlewares.Auth(true))
	shareView.GET("/library", handles.TgvioShareLibrary)
	shareView.GET("/scope", handles.TgvioShareScope)
	shareView.POST("/series", handles.TgvioShareSeries)
	// A share's subtitles: the files beside the video, and 射手网's for a visitor.
	shareView.GET("/subtitle", handles.TgvioShareSubtitle)
	shareView.POST("/subtitles/search", handles.TgvioShareSubtitlesSearch)
	shareView.POST("/subtitles/files", handles.TgvioShareSubtitlesFiles)
	shareView.POST("/subtitles/text", handles.TgvioShareSubtitlesText)
	g.GET("/tgvio/hls/:ticket/:quality/:file", handles.TgvioHLS)
	g.GET("/tgvio/hls/:ticket/sub/:id", handles.TgvioCloudSub)
	g.GET("/tgvio/hls/:ticket/embed-sub/:index", handles.TgvioVideoEmbeddedSub)
	api.GET("/tgvio/video/streams", middlewares.Auth(true), handles.TgvioVideoStreams)
	// TGVIO posters from TMDB: lookups for signed-in users, images for anyone (they are public art).
	auth.POST("/tgvio/posters", middlewares.AuthNotGuest, handles.TgvioPosters)
	auth.POST("/tgvio/posters/search", middlewares.AuthNotGuest, handles.TgvioPosterSearch)
	auth.POST("/tgvio/posters/set", middlewares.AuthNotGuest, handles.TgvioPosterSet)
	auth.GET("/tgvio/posters/seasons", middlewares.AuthNotGuest, handles.TgvioPosterSeasons)
	auth.POST("/tgvio/rename/plan", middlewares.AuthNotGuest, handles.TgvioRenamePlan)
	auth.POST("/tgvio/rename/apply", middlewares.AuthNotGuest, handles.TgvioRenameApply)
	auth.GET("/tgvio/rename/recovery", middlewares.AuthNotGuest, handles.TgvioRenameRecoveryList)
	auth.POST("/tgvio/rename/recovery/apply", middlewares.AuthNotGuest, handles.TgvioRenameRecoveryApply)
	auth.POST("/tgvio/rename/recovery/continue", middlewares.AuthNotGuest, handles.TgvioRenameRecoveryContinue)
	auth.POST("/tgvio/rename/finish", middlewares.AuthNotGuest, handles.TgvioRenameFinish)
	auth.POST("/tgvio/rename/tree", middlewares.AuthNotGuest, handles.TgvioRenameTree)
	auth.GET("/tgvio/rename/journal", middlewares.AuthNotGuest, handles.TgvioRenameJournal)
	auth.POST("/tgvio/rename/undo", middlewares.AuthNotGuest, handles.TgvioRenameUndo)
	auth.GET("/tgvio/progress", middlewares.AuthNotGuest, handles.TgvioProgress)
	auth.POST("/tgvio/progress", middlewares.AuthNotGuest, handles.TgvioProgressMerge)
	auth.GET("/tgvio/profiles", middlewares.AuthNotGuest, handles.TgvioProfilesGet)
	auth.POST("/tgvio/profiles/unlock", middlewares.AuthNotGuest, handles.TgvioProfilesUnlock)
	auth.POST("/tgvio/profiles/owner", middlewares.AuthNotGuest, handles.TgvioProfilesOwner)
	auth.POST("/tgvio/profiles/save", middlewares.AuthNotGuest, handles.TgvioProfilesSave)
	auth.POST("/tgvio/profiles/delete", middlewares.AuthNotGuest, handles.TgvioProfilesDelete)
	auth.POST("/tgvio/profiles/dirs", middlewares.AuthNotGuest, handles.TgvioProfilesDirs)
	auth.GET("/tgvio/library", middlewares.AuthNotGuest, handles.TgvioLibrary)
	auth.GET("/tgvio/library/scope", handles.TgvioLibraryScope)
	auth.GET("/tgvio/library/insights", middlewares.AuthNotGuest, handles.TgvioLibraryInsights)
	auth.GET("/tgvio/library/duplicates", middlewares.AuthNotGuest, handles.TgvioLibraryDuplicates)
	auth.POST("/tgvio/library/relocate", middlewares.AuthNotGuest, handles.TgvioLibraryRelocate)
	auth.POST("/tgvio/library/consolidate", middlewares.AuthNotGuest, handles.TgvioLibraryConsolidate)
	auth.GET("/tgvio/library/meta", middlewares.AuthNotGuest, handles.TgvioLibraryMeta)
	auth.GET("/tgvio/library/person", middlewares.AuthNotGuest, handles.TgvioLibraryPerson)
	auth.GET("/tgvio/library/studio", middlewares.AuthNotGuest, handles.TgvioLibraryStudio)
	auth.GET("/tgvio/library/lists", middlewares.AuthNotGuest, handles.TgvioLibraryListsGet)
	auth.POST("/tgvio/library/lists", middlewares.AuthNotGuest, handles.TgvioLibraryListsMutate)
	auth.POST("/tgvio/library/lists/share", middlewares.AuthNotGuest, handles.TgvioLibraryListShare)
	auth.POST("/tgvio/library/external", middlewares.AuthNotGuest, handles.TgvioLibraryExternal)
	auth.GET("/tgvio/library/strm/status", middlewares.AuthNotGuest, handles.TgvioLibraryStrmStatus)
	auth.POST("/tgvio/library/strm/export", middlewares.AuthNotGuest, handles.TgvioLibraryStrmExport)
	auth.GET("/tgvio/library/strm/zip", middlewares.AuthNotGuest, handles.TgvioLibraryStrmZip)
	api.GET("/tgvio/library/strm/play", handles.TgvioLibraryStrmPlay)
	api.HEAD("/tgvio/library/strm/play", handles.TgvioLibraryStrmPlay)
	api.GET("/tgvio/library/strm/sub", handles.TgvioLibraryStrmSub)
	api.HEAD("/tgvio/library/strm/sub", handles.TgvioLibraryStrmSub)
	auth.GET("/tgvio/watchlist", middlewares.AuthNotGuest, handles.TgvioWatchlistGet)
	auth.POST("/tgvio/watchlist", middlewares.AuthNotGuest, handles.TgvioWatchlistMutate)
	auth.GET("/tgvio/search", middlewares.AuthNotGuest, handles.TgvioSearch)
	auth.POST("/tgvio/series", middlewares.AuthNotGuest, handles.TgvioSeries)
	auth.POST("/tgvio/115/share/peek", middlewares.AuthNotGuest, handles.Tgvio115SharePeek)
	auth.POST("/tgvio/115/share/save", middlewares.AuthNotGuest, handles.Tgvio115ShareSave)
	auth.GET("/tgvio/subtitles/status", middlewares.AuthNotGuest, handles.TgvioSubtitlesStatus)
	auth.GET("/tgvio/resources", middlewares.AuthNotGuest, handles.TgvioResources)
	auth.GET("/tgvio/resources/discover", middlewares.AuthNotGuest, handles.TgvioResourceDiscover)
	auth.GET("/tgvio/organize", middlewares.AuthNotGuest, handles.TgvioOrganizePending)
	auth.POST("/tgvio/organize", middlewares.AuthNotGuest, handles.TgvioOrganizeMark)
	auth.POST("/tgvio/organize/check", middlewares.AuthNotGuest, handles.TgvioOrganizeCheck)
	auth.GET("/tgvio/organize/recent", middlewares.AuthNotGuest, handles.TgvioOrganizeRecent)
	// 追番: a followed season's new episodes are downloaded by themselves.
	auth.GET("/tgvio/follow", middlewares.AuthNotGuest, handles.TgvioFollowList)
	auth.POST("/tgvio/follow", middlewares.AuthNotGuest, handles.TgvioFollowAdd)
	auth.POST("/tgvio/follow/update", middlewares.AuthNotGuest, handles.TgvioFollowUpdate)
	auth.POST("/tgvio/follow/remove", middlewares.AuthNotGuest, handles.TgvioFollowRemove)
	auth.POST("/tgvio/follow/check", middlewares.AuthNotGuest, handles.TgvioFollowCheck)
	auth.GET("/tgvio/library/news", middlewares.AuthNotGuest, handles.TgvioLibraryNews)
	handles.StartTgvioAutoOrganize()
	handles.StartTgvioStagedRecovery()
	auth.POST("/tgvio/resources/search", middlewares.AuthNotGuest, handles.TgvioResourceSearch)
	auth.POST("/tgvio/resources/titles", middlewares.AuthNotGuest, handles.TgvioResourceTitles)
	auth.POST("/tgvio/resources/seeds", middlewares.AuthNotGuest, handles.TgvioResourceSeeds)
	auth.POST("/tgvio/resources/magnets", middlewares.AuthNotGuest, handles.TgvioResourceMagnets)
	auth.POST("/tgvio/subtitles/search", middlewares.AuthNotGuest, handles.TgvioSubtitlesSearch)
	auth.POST("/tgvio/subtitles/files", middlewares.AuthNotGuest, handles.TgvioSubtitlesFiles)
	auth.POST("/tgvio/subtitles/save", middlewares.AuthNotGuest, handles.TgvioSubtitlesSave)
	auth.POST("/tgvio/subtitles/save-batch", middlewares.AuthNotGuest, handles.TgvioSubtitlesSaveBatch)
	auth.POST("/tgvio/subtitles/auto-season", middlewares.AuthNotGuest, handles.TgvioSubtitlesAutoSeason)
	auth.POST("/tgvio/subtitles/upload", middlewares.AuthNotGuest, handles.TgvioSubtitlesUpload)
	g.GET("/tgvio/poster/:size/:file", handles.TgvioPosterImage)
	// Trakt sends the person back here after they approve the app (PKCE).
	g.GET("/tgvio/trakt/callback", handles.TgvioTraktCallback)
	api.GET("/tgvio/trakt/callback", handles.TgvioTraktCallback)
	auth.POST("/tgvio/thumbs", middlewares.AuthNotGuest, handles.TgvioThumbs)
	g.GET("/tgvio/thumb/:file", handles.TgvioThumbImage)
	// Private adult library: strictly authenticated + vault-unlocked routes (never public).
	auth.GET("/tgvio/adult/status", middlewares.AuthNotGuest, handles.TgvioAdultStatus)
	auth.POST("/tgvio/adult/unlock", middlewares.AuthNotGuest, handles.TgvioAdultUnlock)
	auth.POST("/tgvio/adult/lock", middlewares.AuthNotGuest, handles.TgvioAdultLock)
	auth.GET("/tgvio/adult/library", middlewares.AuthNotGuest, handles.TgvioAdultLibrary)
	auth.POST("/tgvio/adult/scan", middlewares.AuthNotGuest, handles.TgvioAdultScan)
	auth.POST("/tgvio/adult/search", middlewares.AuthNotGuest, handles.TgvioAdultSearch)
	auth.POST("/tgvio/adult/set", middlewares.AuthNotGuest, handles.TgvioAdultSet)
	// Image & thumb routes accept either Authorization header or ?tk=<session_token>
	// because HTML <img> tags cannot send Authorization headers; both still enforce
	// non-guest login + adult vault unlock inside the handler.
	api.GET("/tgvio/adult/image/:file", handles.TgvioAdultImage)
	api.GET("/tgvio/shorts/thumb", handles.TgvioShortsThumb)
	api.GET("/tgvio/adult/thumb", handles.TgvioAdultThumb)
	api.GET("/tgvio/adult/proxy-image", handles.TgvioAdultProxyImage)
	api.GET("/tgvio/adult/actor-avatar", handles.TgvioAdultActorAvatar)
	api.GET("/tgvio/adult/storyboard/:hash/:idx", handles.TgvioAdultStoryboardFrame)
	api.GET("/tgvio/adult/strm/play", handles.TgvioAdultStrmPlay)
	api.GET("/tgvio/adult/strm/sub", handles.TgvioAdultStrmSub)
	auth.POST("/tgvio/adult/resources/search", middlewares.AuthNotGuest, handles.TgvioAdultResourceSearch)
	auth.POST("/tgvio/adult/rename/plan", middlewares.AuthNotGuest, handles.TgvioAdultRenamePlan)
	auth.POST("/tgvio/adult/rename/apply", middlewares.AuthNotGuest, handles.TgvioAdultRenameApply)
	auth.POST("/tgvio/adult/folder", middlewares.AuthNotGuest, handles.TgvioAdultFolder)
	auth.POST("/tgvio/adult/star", middlewares.AuthNotGuest, handles.TgvioAdultStar)
	auth.POST("/tgvio/adult/progress", middlewares.AuthNotGuest, handles.TgvioAdultProgress)
	auth.POST("/tgvio/adult/progress/clear", middlewares.AuthNotGuest, handles.TgvioAdultProgressClear)
	auth.POST("/tgvio/adult/bookmarks", middlewares.AuthNotGuest, handles.TgvioAdultBookmarks)
	auth.GET("/tgvio/adult/duplicates", middlewares.AuthNotGuest, handles.TgvioAdultDuplicates)
	auth.POST("/tgvio/adult/delete", middlewares.AuthNotGuest, handles.TgvioAdultDelete)
	auth.POST("/tgvio/adult/organize/plan", middlewares.AuthNotGuest, handles.TgvioAdultOrganizePlan)
	auth.POST("/tgvio/adult/organize/apply", middlewares.AuthNotGuest, handles.TgvioAdultOrganizeApply)
	auth.GET("/tgvio/adult/storyboard", middlewares.AuthNotGuest, handles.TgvioAdultStoryboard)
	auth.GET("/tgvio/adult/play", middlewares.AuthNotGuest, handles.TgvioAdultPlay)
	auth.GET("/tgvio/adult/mpv", middlewares.AuthNotGuest, handles.TgvioAdultMPV)
	auth.POST("/tgvio/adult/strm/export", middlewares.AuthNotGuest, handles.TgvioAdultStrmExport)
	auth.POST("/tgvio/adult/strm/rotate", middlewares.AuthNotGuest, handles.TgvioAdultStrmRotate)
	auth.POST("/tgvio/adult/subtitles/search", middlewares.AuthNotGuest, handles.TgvioAdultSubtitlesSearch)
	auth.POST("/tgvio/adult/subtitles/preview", middlewares.AuthNotGuest, handles.TgvioAdultSubtitlesPreview)
	auth.POST("/tgvio/adult/subtitles/save", middlewares.AuthNotGuest, handles.TgvioAdultSubtitlesSave)
	auth.GET("/tgvio/adult/follows", middlewares.AuthNotGuest, handles.TgvioAdultFollowsGet)
	auth.POST("/tgvio/adult/follows", middlewares.AuthNotGuest, handles.TgvioAdultFollowsAction)
	auth.GET("/tgvio/adult/wishlist", middlewares.AuthNotGuest, handles.TgvioAdultWishlistGet)
	auth.POST("/tgvio/adult/wishlist", middlewares.AuthNotGuest, handles.TgvioAdultWishlistAction)
	auth.GET("/tgvio/adult/discover", middlewares.AuthNotGuest, handles.TgvioAdultDiscover)
	auth.GET("/tgvio/adult/actors", middlewares.AuthNotGuest, handles.TgvioAdultActorsList)
	auth.GET("/tgvio/adult/actor", middlewares.AuthNotGuest, handles.TgvioAdultActorWorks)
	auth.GET("/tgvio/adult/actor/profile", middlewares.AuthNotGuest, handles.TgvioAdultActorProfile)
	auth.POST("/tgvio/adult/item/enrich", middlewares.AuthNotGuest, handles.TgvioAdultItemEnrich)
	auth.POST("/tgvio/adult/reverse-search", middlewares.AuthNotGuest, handles.TgvioAdultReverseSearch)
	auth.GET("/tgvio/adult/reviews", middlewares.AuthNotGuest, handles.TgvioAdultReviews)
	auth.GET("/tgvio/adult/playlist", middlewares.AuthNotGuest, handles.TgvioAdultPlaylist)

	// Private Shorts (短视频专区 — shares adult vault password lock & isolation)
	auth.GET("/tgvio/shorts/list", middlewares.AuthNotGuest, handles.TgvioShortsList)
	auth.POST("/tgvio/shorts/scan", middlewares.AuthNotGuest, handles.TgvioShortsScan)
	auth.POST("/tgvio/shorts/star", middlewares.AuthNotGuest, handles.TgvioShortsStar)
	auth.POST("/tgvio/shorts/tags", middlewares.AuthNotGuest, handles.TgvioShortsTags)
	auth.POST("/tgvio/shorts/delete", middlewares.AuthNotGuest, handles.TgvioShortsDelete)
	auth.GET("/tgvio/shorts/duplicates", middlewares.AuthNotGuest, handles.TgvioShortsDuplicates)
	auth.POST("/tgvio/shorts/dedup", middlewares.AuthNotGuest, handles.TgvioShortsDedup)
	auth.POST("/tgvio/shorts/watched", middlewares.AuthNotGuest, handles.TgvioShortsWatched)
	auth.POST("/tgvio/shorts/batch", middlewares.AuthNotGuest, handles.TgvioShortsBatch)
	auth.POST("/tgvio/shorts/thumbs/warm", middlewares.AuthNotGuest, handles.TgvioShortsThumbWarm)
	handles.StartShortsAutoWarm()
	auth.GET("/tgvio/shorts/play", middlewares.AuthNotGuest, handles.TgvioShortsPlay)
	if flags.Debug || flags.Dev {
		debug(g.Group("/debug"))
	}
	static.Static(g, func(handlers ...gin.HandlerFunc) {
		e.NoRoute(handlers...)
	})
}

func admin(g *gin.RouterGroup) {
	tgvioAdmin := g.Group("/tgvio")
	tgvioAdmin.GET("/recycle", handles.TgvioRecycleList)
	tgvioAdmin.POST("/recycle/clean", handles.TgvioRecycleClean)
	tgvioAdmin.GET("/cache", handles.TgvioCacheStatus)
	tgvioAdmin.GET("/inbox", handles.TgvioInbox)
	tgvioAdmin.POST("/cache/prune", handles.TgvioCachePrune)
	tgvioAdmin.Any("/folder_lock", handles.TgvioFolderLock)
	tgvioAdmin.GET("/activity", handles.TgvioActivity)
	tgvioAdmin.GET("/devices", handles.TgvioDevices)
	tgvioAdmin.POST("/devices/revoke", handles.TgvioDeviceRevoke)
	tgvioAdmin.Any("/sessions", handles.TgvioSessionConfig)
	tgvioAdmin.Any("/posters", handles.TgvioPosterSettings)
	tgvioAdmin.POST("/posters/test", handles.TgvioPosterTest)
	tgvioAdmin.POST("/posters/reset", handles.TgvioPosterReset)
	tgvioAdmin.POST("/library/strm/rotate", handles.TgvioLibraryStrmRotate)
	tgvioAdmin.Any("/adult", handles.TgvioAdultAdmin)
	tgvioAdmin.Any("/shorts", handles.TgvioShortsAdmin)
	tgvioAdmin.POST("/adult/reset", handles.TgvioAdultAdminReset)
	tgvioAdmin.POST("/adult/scan", handles.TgvioAdultAdminScan)
	tgvioAdmin.POST("/adult/javdb/login", handles.TgvioAdultAdminJavDBLogin)
	tgvioAdmin.POST("/adult/javdb/remove", handles.TgvioAdultAdminJavDBRemove)
	tgvioAdmin.POST("/adult/javdb/probe-host", handles.TgvioAdultAdminJavDBProbeHost)
	tgvioAdmin.GET("/115/sources", handles.TgvioMountSources)
	tgvioAdmin.GET("/115/folders", handles.TgvioMountFolders)
	tgvioAdmin.POST("/115/mount", handles.TgvioMount)
	tgvioAdmin.Any("/subtitles", handles.TgvioSubtitlesAdmin)
	tgvioAdmin.POST("/subtitles/test", handles.TgvioSubtitlesTest)
	tgvioAdmin.Any("/notify", handles.TgvioNotifyAdmin)
	tgvioAdmin.POST("/notify/test", handles.TgvioNotifyTest)
	tgvioAdmin.Any("/resources", handles.TgvioResourcesAdmin)
	tgvioAdmin.POST("/resources/probe", handles.TgvioResourcesProbe)
	// 115 keeps finished/failed cloud download records and refuses the same
	// link again (任务已存在); this clears them without touching the files.
	tgvioAdmin.POST("/offline/clean", handles.TgvioOfflineClean)
	tgvioAdmin.POST("/offline/status", handles.TgvioOfflineStatus)
	tgvioAdmin.POST("/adult/resources/search", handles.TgvioAdultAdminResourceSearch)
	tgvioAdmin.GET("/trakt", handles.TgvioTraktGet)
	tgvioAdmin.POST("/trakt", handles.TgvioTraktSet)
	tgvioAdmin.POST("/trakt/connect", handles.TgvioTraktConnect)
	tgvioAdmin.POST("/trakt/disconnect", handles.TgvioTraktDisconnect)
	tgvioAdmin.POST("/trakt/sync", handles.TgvioTraktSync)
	// Films of one TMDB series join one folder ("哥斯拉", "侏罗纪公园").
	tgvioAdmin.POST("/collections/group", handles.TgvioCollectionsGroup)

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
	stagedUp.POST("/init", middlewares.FsUp, handles.TgvioStagedInit)
	stagedUp.PUT("/chunk", uploadLimiter, handles.TgvioStagedChunk)
	stagedUp.GET("/status", handles.TgvioStagedStatus)
	stagedUp.GET("/list", handles.TgvioStagedList)
	stagedUp.POST("/complete", handles.TgvioStagedComplete)
	stagedUp.POST("/abort", handles.TgvioStagedAbort)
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
