# ppeelist 文件站（OpenList 二开）

file.722225.xyz 用的 OpenList：官方 OpenList v4.2.7 + 这里的补丁和自己的前端（`ppeelist-web/`）。本地构建的版本号后缀为 `-ppeelist`。

## 目录与旧版兼容

后端位于 [internal/ppeelist/](../internal/ppeelist/)，前端位于 [ppeelist-web/](../ppeelist-web/)，构建和发布脚本位于 [ppeelist/](./)。新增请求使用 `/api/ppeelist/`、`/api/admin/ppeelist/` 或 `/ppeelist/`，服务端保留旧版 `tgvio` 路由别名。

数据路径通过 [DataDir](../internal/ppeelist/datadir.go) 解析。新目录不存在时，首次访问会尝试将 `data/tgvio/` 迁移到 `data/ppeelist/`，再为旧路径创建相对软链。重命名失败时沿用旧目录。若两个目录已独立存在，程序优先使用新目录，不自动合并。浏览器通过 [storageCompat.ts](../ppeelist-web/src/lib/storageCompat.ts) 迁移 `tgvio-web:*` 到 `ppeelist:*`，保留已有的新键值。

## 后端运行时配置

[环境变量读取规则](../internal/ppeelist/env.go) 按 `PPEELIST_*`、`OPENLIST_*`、`TGVIO_*` 的顺序查找同名后缀。字符串取第一个已定义的值，显式空字符串会阻止读取旧键。115 限速依次取有效的有限正数，全部无效时使用默认值。该顺序仅适用于下表的后端运行时配置。

| 推荐变量 | 用途 |
|---|---|
| `PPEELIST_115_API_RATE` | 所有 115 挂载共享的每秒请求数，默认 4 |
| `PPEELIST_TMDB_TOKEN` | 海报令牌，值为空时读取数据目录的 `tmdb_token` |
| `PPEELIST_ASSRT_TOKEN` | 字幕令牌，值为空时读取数据目录的 `assrt_token` |
| `PPEELIST_ASSRT_BASE` | 射手网测试接口地址 |
| `PPEELIST_DANMAKU_LOCAL_URL` | 本地弹幕服务地址，兼容旧键 `OPENLIST_TGVIO_DANMAKU_LOCAL_URL`，其优先级介于 `OPENLIST_DANMAKU_LOCAL_URL` 和 `TGVIO_DANMAKU_LOCAL_URL` 之间 |
| `PPEELIST_BILI_BASE`、`PPEELIST_DANDAN_BASE` | B 站和弹弹 play 的接口地址 |
| `PPEELIST_AUTO_ORGANIZE_GIVE_UP_MINUTES` | 自动整理等待下载的分钟数，默认 10，0 表示一直等待 |
| `PPEELIST_TRAKT_REDIRECT` | 默认保留 `https://file.722225.xyz/api/tgvio/trakt/callback`，与已有 OAuth 注册一致 |

## 补丁

| 提交 | 内容 | 原因 |
|---|---|---|
| f3beb2a1 | 115 取链走 Android 接口；API 用浏览器 UA，仅上传初始化用 115Browser UA；115 请求 30 s 超时 | 官方 chrome downurl 接口在 TGVIO 负载下被 115 风控（405） |
| 48ffd764 | 按链接 `t=` 过期时间缓存下载链接（提前 2 min，最长 15 min） | 否则每个 WebDAV GET/Range 都向 115 取一次链接 |
| c00910a5 | `/api/fs/remove` 同一存储多文件合并为一次网盘删除（`driver.BatchRemove`） | Player 删除一个视频的封面、副本、原片 |
| 446ba887 | 批量删除后从网盘重新列目录核实，残留逐个删除 | 115 曾对 148 个文件的批量删除报成功却留下 2 个 |
| 40d12fc8 | 分片上传在返回前取消并等待读取协程结束 | 提前返回后协程仍读已释放的缓存，进程 SIGSEGV（一天 4 次） |
| 366c18ab | 全部 115 存储共用限速（`PPEELIST_115_API_RATE`，默认 4 次/秒）；405 触发熔断（降到 5 s 一次，30 s 起翻倍至 15 min）；发送前的连接失败（拨号、TLS 握手超时）重试 3 次 | 风控按账号/IP 判断；本机到 115 的新 TLS 握手约一半被丢弃 |
| 5e3b5100 | 列出并按 ID 清理 115 回收站（拒绝空列表，空列表对 115 意味着全部） | 经 OpenList 的删除只进回收站，不释放空间 |
| 439c8095 | 监控与回收站接口（见下） | Player/运维可读运行状况与空间 |
| 654580d1 | 大文件上传断点续传（45 min 内同文件同目录跳过 OSS 已有分片，失败自动整传）；分片重试 5 次、间隔 1/2/4/8 s | 每次上传初始化都分配新 OSS 对象，只能沿用上次的参数续传 |

新增代码集中在 `internal/ppeelist/`、`internal/driver/ppeelist.go`、`internal/op/ppeelist_remove*.go`、`internal/fs/ppeelist_remove.go`、`drivers/115/ppeelist_*.go`、`server/handles/ppeelist.go` 和 `server/handles/ppeelist_*.go`，便于合并上游新版本。相关测试可运行 `go test ./internal/ppeelist/ ./drivers/115/ ./server/handles/ ./internal/op/`。

## 接口

| 接口 | 权限 | 内容 |
|---|---|---|
| `GET /api/ppeelist/stats` | 已登录、非访客 | 启动时间与运行时长（崩溃后会重置）、计数器（`115_calls:*`、`115_405`、`115_connect_*`、`link_cache_hits/misses`、`115_upload_*`）、熔断状态、网盘空间（缓存 10 min） |
| `GET /api/admin/ppeelist/recycle?offset=&limit=` | 管理员 | 115 回收站一页（≤1000 项）及其大小 |
| `POST /api/admin/ppeelist/recycle/clean` `{"ids":[...]}` | 管理员 | 永久清理 1–1000 个指定条目，绝不清空整个回收站 |

## 前端

默认嵌入 `ppeelist-web/` 里的自研前端（React + Vite + Tailwind v4 + Motion），与官方 OpenList-Frontend 无代码关系，只用 OpenList 的 HTTP API。代码地图与约定见 `ppeelist-web/README.md`。

- 文件：网格/列表（虚拟滚动，1500+ 项流畅）、进入文件夹的纵深缩放转场、框选/Shift 连选/拖到文件夹或面包屑移动、右键与长按菜单、新建/重命名/移动/复制/删除（FLIP 过渡）、属性与直链、离线下载、文件夹密码。
- 分享：右键或选择后生成链接（有效期、提取码、访问次数），带二维码；访客打开 `/@s/<id>` 无需登录；账户菜单里的「我的分享」可停用或删除。
- 影院模式：顶栏第三个视图，大幅海报位随机推荐（每次进入换一部，有剧照的优先，每 12 秒轮换，指针停在上面时暂停，「换一部」手动换），悬停海报时跟随悬停的条目；继续观看一行，海报墙。
- 播放器字幕：自动加载和视频同名的 .ass/.ssa/.srt/.vtt（文件夹里只有一个视频时取全部字幕），经 /p 同源读取，UTF-8/UTF-16/GB18030 自动识别；ASS 用 ASS.js 渲染保留样式（按需加载），SRT/VTT 自绘；字幕菜单可切换、关闭（记住）、±0.5 秒微调时间轴，C 开关字幕。
- 下一集：一集放完弹出下一集（按文件名自然顺序），8 秒倒计时自动播放，可取消；控制栏「下一集」按钮，Shift+N；全屏尽量延续。
- 观看进度跨设备：进度按用户存在服务器 `data/ppeelist/progress.json`（`/api/ppeelist/progress`），浏览器先写本地、5 秒后或页面隐藏时上传、打开网站或切回标签页时拉取，逐条合并新的为准；看完保留为「已看完」，海报显示标记。
- 片库：顶栏「片库」（`/@library`），从海报记录汇总所有认出的电影、剧集（`/api/ppeelist/library`，不请求网盘），按当前用户权限过滤（有密码的文件夹不出现），去掉装片子的上级文件夹和 Subs/花絮这类附属文件夹；搜索片名或原名、分类、按最近添加/评分/年份/名称排序。
- 全站搜索：不开 OpenList 索引（会爬 115）时，顶栏搜索走 `/api/ppeelist/search`：文件名来自打开过的文件夹（目录列出钩子写入 `data/ppeelist/names.json.gz`，最多 40 万条，目录删掉的子树随之清掉），片名来自海报记录（中文名、原名都能搜到），同样按权限过滤。
- 剧集详情：剧集或季文件夹顶部显示剧照、简介、评分、「继续看/开始看 第 N 集」，季文件夹列出 TMDB 的每一集（剧照、集名、简介、看完标记，没有文件的标「未下载」），剧的根目录列出各季并指向季文件夹（`/api/ppeelist/series`，TMDB 详情、季、分集缓存半天）。片库顶部「继续观看」取跨设备进度。
- 转存 115 分享：115 文件夹的上传菜单或命令面板里「转存 115 分享」，粘贴链接（支持 ?password=、提取码文字、#提取码），浏览分享里的文件夹，勾选后由 115 直接复制到当前文件夹（`/api/ppeelist/115/share/peek|save`，需要写权限）。
- 在线字幕：管理 › 海报 里填射手网(assrt.net)令牌（只写不读，`data/ppeelist/assrt_token`），播放器字幕菜单出现「在线搜索字幕」：先按文件名匹配，也可以输入片名集数，选中后保存为 `视频名.语言.扩展名`（不覆盖已有文件），播放器马上切到它。免费额度每分钟 20 次，服务端限速。`PPEELIST_ASSRT_BASE` 仅供测试替换接口地址。
- 手机和电视：锁屏/通知栏显示片名和画面，可播放暂停、快进快退、拖动、下一集（Media Session）；有可用设备时控制栏出现投屏按钮（AirPlay / Chrome 投屏）；可「添加到主屏幕」全屏使用，图标是站点标志的 PNG（`/ppeelist/icon/192.png|512.png|maskable.png|apple-touch-icon.png`）。
- 排序和分类：名称、时间、大小之外，文件夹里有 TMDB 海报时多出「评分」「年份」（按 TMDB，同年按评分，没配上的排最后）；一个文件夹里不止一类时出现分类筛选：电影、电视剧、动漫（TMDB 动画类型）、综艺（真人秀、脱口秀、新闻类剧集）、纪录片，带数量。分类存在海报记录的 `cat`，旧记录在后台按 TMDB 详情补上。
- 文件夹封面：网格视图里文件夹显示里面图片拼成的封面，悬停时轮换。
- 找资源：设置 › 影视库 › 资源搜索 打开后，「默认保存位置」那个文件夹（没设就是影视库第一个生效目录）的标题旁和 Dock 出现「找资源」（`hooks/useResourceRoot.ts`，弹窗走 `Dialogs` 的 `resources`）；片库里搜不到时的「去资源站找」跳到那个文件夹并带着片名打开它。站点存 `data/ppeelist/resources.json`（名称 + 含 `{q}` 的搜索地址），默认在用户浏览器里打开搜索页，用户复制磁力回来粘贴（纯文本、复制的网页片段里的 `<a href="magnet:">`，或「送回影视库」书签把整页磁力放进 `<默认保存位置>#resources=`，# 不经过服务器）。每个站点可选「服务器直接读取（SeedHub）」：`/api/ppeelist/resources/titles|seeds|magnets` 由服务器读搜索页、资源列表，只为要下载的资源取磁力（页面里 base64 的 `data`），400 ms 一次、缓存 10 分钟；遇到人机验证报错，换回浏览器打开即可。磁力按中字 > 国语/粤语 > 清晰度排序（`ppeelist-web/src/lib/magnets.ts`），勾选后选文件夹，交给该网盘自己的离线下载；每部片在默认保存位置下建「片名 (年份)」文件夹（取 TMDB，配好海报），一次选多部时外面再套一个「xx 系列」文件夹，文件到了以后文件夹顶部提示「按 TMDB 整理命名」。探活：管理端 `/api/admin/ppeelist/resources/probe`（正常 / 有人机验证 / 打不开），用户端按钮旁的小圆点表示这台设备能否打开该站。
- 整理模式：影视库文件夹（不含根 /）排序后面的「整理模式」开关（记在本机），打开后只显示还没整理好的：名字不是 TMDB 规范（文件夹「片名 (年份)」或「剧名 第N季 (年份)」，电影文件「片名 (年份).ext」，剧集文件「剧名 - SxxEyy - 集名.ext」，带年份）、没对上 TMDB 的，以及「找资源」建了还没整理的文件夹；字幕、图片等附属文件不单独算。应有的名字由服务器按整理命名同一套规则算（`TMDB.Wants`，`/api/ppeelist/organize/check`，只读海报记录和缓存的 TMDB 详情，不列网盘），两边不会说法不一（如 TMDB 季名「校外 第 1 季」对应的「校外 第一季 (2026)」）。顶部「全部按 TMDB 整理」一次把它们交给整理命名；整理命名走完没出错的文件夹记为「已整理」，打开整理命名时计划显示「这里的名字已经很规整了」的文件夹（比如放了几部电影、保持原名的「环太平洋」）也自动记为已整理，合集文件夹改不了名也不会再出现；右键「标为已整理」手动打发空文件夹、非影视文件夹。状态存服务器 `data/ppeelist/organize.json`（`/api/ppeelist/organize`，待整理 90 天过期，已整理保留），各设备一致；下载到了的提示条也改用这里的记录。
- 触屏：手机和平板（`pointer: coarse`）上按钮、输入框、菜单项、开关至少 44px，iPad 多选后 Dock 有「更多」；横屏手机看视频铺满全屏；安卓全屏时宽屏视频自动转横屏；海报和文件长按是多选，不弹 Safari 的图片菜单。
- 影视库范围：设置 › 影视库 的「生效目录」决定海报、剧集详情、按 TMDB 整理命名、片库、片名搜索、视频缩略图在哪里起作用；目录外服务端一律不做（`TMDB.InLibrary`），前端按 `/api/ppeelist/library/scope` 隐藏入口。
- 海报：文件夹和视频按片名自动配 TMDB 海报（网格封面、影院模式大图与简介），右键「更换封面」手动挑选（剧集可选到具体一季）。季文件夹（第一季、Season 01）用所在剧的季海报，剧集单集文件和番号不单独查。管理 › 设置 › 海报：生效目录（只在这些文件夹里找海报，可多个）、开关、令牌（只写不读，存 `data/ppeelist/tmdb_token`，权限 600，不进仓库）、测试连接、语言、海报是否跟随封面模糊、匹配统计、没配上的名字（点名挑海报、× 标为不需要）、重新匹配、清空图片缓存。开关和语言存在 `data/ppeelist/tmdb.json`。
- 只放了一部片的文件夹（文件夹名和片名不一样，比如「最后孤岛」里是「最后孤屋」）沿用那部片的海报；整套合集（「[周星驰] [原盘电影集]」）用里面几部片的海报拼封面；只由方括号组成的名字（「[大话西游][1-2集][1994-1995]…」）取第一个有意义的方括号当片名；ISO 也查海报。
- 按 TMDB 整理命名：文件夹右键（或文件夹空白处右键）「按 TMDB 整理命名」。电影改成「片名 (年份).扩展名」，剧集改成「剧名 - S01E29 - 集名.扩展名」（集数按 TMDB 的分季对齐，字幕组的连续编号会换算），字幕和 .nfo 跟着视频改，文件夹改成「片名 (年份)」或「剧名 第二季 (年份)」；多选（含全选）后在 Dock 或右键里也能用：选中的文件夹各自整理，选中的文件每个按自己的片名（剧集按集数）改，所在文件夹的名字不动；一个文件夹里有几部电影时各按各的名字，文件夹不动。子文件夹一起整理（`/api/ppeelist/rename/tree`，最多 4 层、80 个含视频或字幕的文件夹）：季文件夹按自己的名字认季（「第五季」「S02」），认不出东西的子文件夹（Subs、花絮）跟随上级的剧或电影、名字保留；对不上视频的字幕按自己的集数命名，没有集数就用上级的片名，保留 .chs 这类语言标记；剧有好几季、文件夹名和文件名都没说是哪季时，这个文件夹停下来等人选季，其余照常。先列出改名计划，逐条勾选后才改，一条一个请求、按顺序改，海报记录跟着新名字走（`server/handles/ppeelist_rename.go`、`internal/ppeelist/rename.go`）。执行时先改最深的子文件夹，最后改上级。
- 视频缩略图：115 列表不给视频图片。认得出是哪部剧的单集文件用 TMDB 的单集剧照（不碰 115，不模糊）；其余视频由服务器取 115 云端转码最小清晰度里约五分之一处的一段（最多 5 分钟处），用 ffmpeg 截一帧，存 `data/ppeelist/thumbs/`，永久缓存（文件大小或修改时间变了会重新截）。只为在屏幕上出现过的视频排队，一次一个，每小时约 300 张，115 熔断打开时暂停；没有云端转码的视频 3 天后再试（`internal/ppeelist/thumbs.go`、`server/handles/ppeelist_thumb.go`）。需要系统里有 ffmpeg。
- 挂载 115 文件夹：存储页「挂载 115 文件夹」借一个已登录的 115 存储的账号，点进网盘里的文件夹直接挂载，新存储复制它的登录和设置（Cookie 不经过浏览器）；编辑 115 存储时「根文件夹 ID」旁边可以「在网盘里选」。文件夹列表每次点击一次 115 列表请求，结果缓存 2 分钟，走统一限速（`server/handles/ppeelist_mount.go`）。
- 登录设备：每次登录是一台设备，存在 `data/ppeelist/sessions.json`，重启不掉线；一直在用就一直有效，闲置超过设置 › 登录里的天数（默认 90 天）才要重新登录。账户资料里看自己的设备、退出某台或其他全部；管理员在用户编辑里看和退出任何人的设备。
- 断点续传：32 MB 以上的文件先分块落到服务器 `data/ppeelist/staged/`，关掉浏览器或服务器重启都不丢；再选同一个文件只补传缺的块，3 天没动静自动清理。传完由服务器任务推到网盘。
- 已交给网盘上传任务的文件保留暂存内容与恢复记录，每次重试重新打开文件并核验当前权限，重启后恢复；只有网盘上传成功后才清理。正在运行的上传不能丢弃。进程恰好在远端成功、本地尚未记下成功时崩溃，允许覆盖的上传可能再执行一次；禁止覆盖的任务会保留源文件并报告目标已存在。
- 自动整理保留普通笔记、说明和保存的网页，只清理明确广告与下载残留。手动整理、自动整理、清理与撤销对重叠目录互斥；手动批次结束即释放，中途断开的空闲批次保留 90 秒。撤销会先检查原名冲突，并支持从已完成的移动或改名处继续。
- 多个根目录：用户的「根目录」可以一行一个，他的首页把它们并排列成文件夹（网页可用；WebDAV 仍只认单个根目录）。
- 强制刷新：右键文件夹或 Dock 的刷新会重读网盘并提示结果；登录用户都能用，同一文件夹 5 秒最多一次。
- 回收站清理：115 账户设了安全密钥时，清理前要输入 6 位安全密钥（只在本次浏览中记住）。
- 管理员文件夹密码：用户页或元信息页的「在网页里也输入文件夹密码」，只影响网页，WebDAV 不变。
- 云端转码播放：115 的视频默认用网盘自己的 HLS 转码（4K、1080P 等，H.264），服务器代取分片；清晰度菜单可切回原画。每个视频只多一次主列表和一次清晰度列表请求，各缓存 30 分钟，走 115 的限速与 405 熔断。
- 视频：网盘链接慢时有加载提示，浏览器放不了时给出外部播放器（Infuse、nPlayer、VLC、IINA、PotPlayer），记住进度续播；预览里滚轮切换文件。
- 压缩包：在预览里直接浏览 zip/rar/7z/tar 目录、打开或下载单个文件、带密码的压缩包、解压整个或当前文件夹到任意目录（服务器任务）。
- 预览：图片（从格子放大展开、双击/滚轮/双指缩放、左右滑动、下拉关闭、缩略图条）、视频、音频、文本/代码/Markdown；其他类型给下载。
- 上传：拖入窗口或选择文件/文件夹；16 MB 以上走 `/api/fs/multipart`（分片并发 3、单片重试、断线续传），其余 `/api/fs/put` 作为任务；传输面板含服务器任务。
- 搜索面板（`/` 或 Ctrl K）：当前文件夹模糊筛选、全局搜索（需开启索引）、命令。
- 管理（`/@manage`）：概览（115 空间、访问统计、回收站清理）、存储（按驱动定义生成表单）、用户与权限、元信息、设置、任务。
- 登录页：倾斜的电影海报墙（海报由代码绘制，不加载外部资源、不展示网盘内容），列交替上下滚动、随指针倾斜，登录后整面墙推近淡出；设备跟不上 60 fps 时自动改为静止。
- 手机：长按进入多选（再长按出菜单）、菜单改为底部操作表、双指捏合切换 2/3/4 列、下拉刷新、输入框 16px 防 iOS 放大。
- 封面默认模糊（悬停/长按显示，搜索面板可切换）；深浅主题跟随系统；`prefers-reduced-motion` 时关闭动效。

## 构建

```sh
bash ppeelist/build.sh                      # 默认嵌入 ppeelist-web（先跑 tsc、vitest、vite build）
OPENLIST_UI=official bash ppeelist/build.sh    # 改嵌官方前端 v4.2.6
```

需要在 PATH 中提供 Go、Node.js 和 npm，并保持工作区干净。默认输出 `/root/build/openlist-ppeelist/openlist-<commit>`。默认只构建自研前端，不下载官方前端；显式选择 `OPENLIST_UI=official` 时，官方前端同时解压在 `/root/build/openlist-ppeelist/web/official-v4.2.6/`，在 `data/config.json` 设 `"dist_dir"` 指向它并重启，即可不换二进制切回官方界面（清空 `dist_dir` 再重启切回）。

根目录 `build.sh`、GitHub 构建/发布与 Docker 构建也默认嵌入自研前端，先执行 `npm ci` 和 `npm run check`。它们保留 standard/lite 的产物命名，两者使用同一套 ppeelist 前端；需要官方 standard/lite 前端时显式设置 `OPENLIST_UI=official`（Docker 使用 `--build-arg OPENLIST_UI=official`）。GitHub 的 ppeelist Checks 在 main 推送与 PR 上执行前端检查、Go 测试和离线构建脚本回归测试。

本地检查：`go test ./...`、`cd ppeelist-web && npm run check`、`bash ppeelist/build_test.sh`。aria2 RPC 的三个外部集成测试需专用 `localhost:6800` 服务与网络，显式执行 `go test -tags=integration ./pkg/aria2/rpc`；默认检查不依赖该服务。

## 升级脚本（仅用于已隔离探针目标的环境）

先看[发布前核对清单](../docs/ppeelist-release-checklist.md)。旧二进制备份不等于数据库或片库状态备份；下方既有脚本会执行读写删除探针，未配置隔离测试目标前不要在真实媒体目录运行。

```sh
bash ppeelist/upgrade.sh "/root/build/openlist-ppeelist/openlist-$(git rev-parse --short HEAD)"
```

备份当前二进制到 `/root/backup/openlist-upgrade-<时间>/`，替换后核对目录列表、读写删与批量删除（[probe.py](probe.py) 在宿主机使用专用低权限账号）；任一失败自动换回旧二进制。

## 回滚

以下路径适用于 `ppeelist/upgrade.sh` 创建的备份。手动生产切换时使用部署前保存的 `/opt/openlist/openlist.previous`，恢复后复查本机和公网服务。

```sh
systemctl stop openlist
install -m 755 /root/backup/openlist-upgrade-<时间>/openlist.previous /opt/openlist/openlist
systemctl start openlist
```

## 部署事实

- 本机到 115 上传端（OSS 深圳，80 端口）RTT 约 216 ms、丢包约 5%，单连接上限约 1.8 Mbps，且分片须按序上传；宿主机已改用 BBR，30 MB 上传 744 s → 274 s。秒传命中的上传不受影响。
- WebDAV PUT 任何失败都会被 OpenList 报成 405；客户端断开不会中止上传（期间对同一路径的 PUT 得到 423）。

systemd `openlist.service`：`/opt/openlist/openlist server`，数据 `/opt/openlist/data`，端口 5244。115 为 5 个同路径挂载 `/115/{照片,Pron,我要看,读书,软件}`。
