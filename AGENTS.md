# AGENTS.md — 115List 项目工作流与接手规范

> **【强制规则 · 只允许续写，禁止覆盖】**
> 本文件为本项目经维护者确认的基准工作流与设计契约。
> 1. 后续任何接手开发的 AI Agent，**严禁覆盖、删除或重写本文件既有章节**。
> 2. 如有新增经验、架构变更、排障结论或阶段交接，**只允许在文末 `## 交接与续写日志（Append-Only）` 区域按时间顺序向下追加**。
> 3. 除非项目维护者明确要求修改某条既有规则，否则一律以本文件当前规范为准。

---

## 1. 分支与开发交付流程

- **唯一主分支**：所有开发与推送均在 `main` 分支进行（历史分支 `cc`、`tgvio`、`tgvio-web` 已归档清理，不再保留）。
- **本地开发，验收后自动部署上线**：
  1. 在本地工作区完成代码修改、全量自动化检查（`go test ./...`、`cd tgvio-web && npm run check`、`bash tgvio/build.sh`）与真实浏览器验收。
  2. 验收全部通过后，**无需再次询问维护者确认**，自动提交并推送 `main` 分支至 `origin`，随后通过安全备份切换流程自动部署至生产服务器（`root@199.47.242.40`，SSH 密钥 `~/.ssh/tgvio_hostdzire_ed25519`）；线上运行时配置、凭据与数据库严禁进入 Git 仓库。
  3. 保留生产环境现有运行时备份（`/root/backup/`），每次升级必须先确认播放空闲、备份 `/opt/openlist/openlist` 为 `openlist.previous`、切换重启后验证本机 `127.0.0.1:5244/api/ping` 与公网 `https://file.722225.xyz` 健康，异常时自动回滚至 `openlist.previous`。
- **提交规范（Conventional Commits）**：
  - 标题格式：`type(scope): subject`（允许 `feat`, `fix`, `refactor`, `perf`, `docs`, `style`, `test`, `build`, `ci`, `chore`, `revert`），祈使语气、如实描述改动。
  - 正文用简洁 Markdown 列表说明关键变更，不虚构未执行的测试或未发生的改动。
  - 若未使用明确约定的 `Co-authored-by` 署名，不要自行编造或添加。

---

## 2. 前端与展示页标准工作流

### 2.1 常规前端开发（Global AI Frontend Design Workflow）

涉及**新页面、新组件、UI 改版或视觉打磨**时，按以下 4 阶段依次执行（纯后端/业务逻辑改动跳过）：

1. **Phase 1：设计研究（`ui-ux-pro-max`）**
   - 分析产品场景与用户目标，**优先沿用本项目既有视觉系统（见第 3 节）**，绝不另起一套互相冲突的 Design System。
   - 按需查询本地设计智能补充排版、色彩与交互规范。
2. **Phase 2：视觉设计与实现（`frontend-design`）**
   - 保持清晰的信息层级与克制留白；拒绝通用 AI 模板感（无廉价紫蓝渐变、无卡片套卡片、无无意义装饰）。
   - 补齐全部交互态：`hover`、`focus-visible`、`active`、`disabled`、`loading`、`empty`、`error`。
3. **Phase 3：真实浏览器视觉验收（绝不凭代码臆测）**
   - 在真实浏览器（Playwright / Chromium / `/browser`）打开实际渲染页面。
   - 同时检查 **桌面端（`1440px`）** 与 **移动端（`390px`）** 截图，核验布局平衡、断行溢出、对比度、深浅主题与交互反馈。
4. **Phase 4：设计评审与打磨（`impeccable`）**
   - 依次执行 `critique`（启发式评审）、`polish`（排版/间距/对齐细节）与 `audit`（可访问性、键盘焦点、响应式）。
   - 每轮修改后重新截图验证，默认至少完成 **2 轮** 基于证据的视觉打磨；确实已无问题时停止，不做多余改动。

### 2.2 展示页、落地页与 README 动效工作流（苹果工作流 / Apple-style Cinematic Frontend Workflow）

涉及**产品展示页、创意落地页、品牌横幅、动效 README 或滚动叙事体验**时，按任务体量分级执行：

- **Light（轻量级）**：局部视觉或微交互打磨，直接走精简设计 + 真实浏览器 `1440px` / `390px` 验收 + `impeccable` 打磨。
- **Standard（标准级）**：常规展示页、动效 README / SVG 视觉重塑：资产审计 → 视觉与动效设计 → Hero 优先实现 → 真实浏览器深浅主题与双端验收 → 2 轮精修。
- **Cinematic（电影级）**：多场景滚动叙事页：完整 6 阶段（视觉研究 → 艺术/资产方向与 2–3 真实原型对比 → 强制滚动分镜 → Hero First GSAP + ScrollTrigger 工程实现 → 实测性能与多进度点 QA → 跨阶段根因回溯评审）。
- **核心原则**：
  - 动效服务于空间关系与理解，而不是堆叠装饰；必须支持 `prefers-reduced-motion: reduce`。
  - 只暴露实验室指标为 **Lab**，不将合成测试伪装成真实用户数据，不编造通过结论。

---

## 3. 115List（`tgvio-web/`）产品与视觉契约

本仓库嵌入自研前端 `tgvio-web/`（React + Vite + Tailwind v4 + Motion），不依赖官方 OpenList-Frontend。详细代码地图见 `tgvio-web/README.md`，构建与部署细节见 `tgvio/README.md`。

### 3.1 定位与视觉系统

- **产品定位**：面向普通用户的私人影院与网盘（短视频、电影、剧集、图片），桌面与 iPhone / iPad 同样顺手。内容（封面与海报）是主角，界面退后。
- **色彩**：近黑底 `#0c0c0d`（浅色模式冷灰底）+ 唯一强调色 **酸橙绿 `--accent: #c4ec5c`**（`--accent-ink: #11140b`）。强调色仅用于焦点、进度、主按钮与选中；危险操作用 `--danger`。禁止紫蓝渐变、外发光、渐变大字。
- **层次与组件**：靠字号、字重、留白和 1px 发丝线（`hairline`）建立层次，少用厚重阴影；浮层（Dock、菜单、面板）使用 `glass` 与 `--shadow-float`。
- **字体与圆角**：Geist / Geist Mono（自托管），数字用 `tabular`，大标题紧字距 `-0.04em`。圆角固定三档：控件 `10`、卡片 `14`、面板 `22`，胶囊仅用于开关与徽标。
- **图标与文案**：图标统一使用 Phosphor（`XxxIcon`），不手画杂乱 SVG；界面文字用简洁中文，**不用 emoji，不用英文破折号（em dash）**。
- **隐私与主题**：深浅主题跟随系统，登录页固定深色（`.theme-dark`）且登录前不展示任何网盘内容；片库封面默认模糊（悬停或长按显示），官方 TMDB 公开海报不模糊。

### 3.2 动效与交互契约

- 动效表达空间关系（推进/拉远 `Stage`、原位放大 `Viewer`、重排 `lib/flip.ts`、Dock 变形），优先弹簧（`lib/motion.ts`），仅动画 `transform` 和 `opacity`。
- 大列表使用虚拟滚动（`@tanstack/react-virtual`，`useFlushSync: false`），连续手势值用 motion value，不进 React state，不监听 `window.scroll`。
- `prefers-reduced-motion` 下所有动效平稳降级，功能不受影响。
- 错误统一经 `tgvio-web/src/lib/errors.ts` 翻译为自然中文原因 + 下一步建议，不直接把原始英文/路径暴露给普通用户（仅保留「复制详情」）。
- 操作采用乐观更新：先更新本地缓存让界面即时响应，再后台向服务器校准，失败时回滚并提示。

---

## 4. 后端与 115 业务硬性约束

- **115 风控红线**：不要增加无谓的目录列表请求。悬停预取同时最多 1 个且仅限未缓存目录；文件夹封面（`hooks/useCover.ts`）仅排队屏幕可见项、单并发、缓存 30 分钟。
- **TMDB 海报与改名**：海报查自 `internal/tgvio/tmdb.go`（限速 4 次/秒，结果存 `data/tgvio/posters.json`，令牌存 `data/tgvio/tmdb_token`，绝不进仓库）。改名必须经过 `TMDB.Renamed` / `RenamedDir` 以保持海报记录同步；按 TMDB 整理命名必须先预览计划再逐条执行。
- **会话与多根目录**：登录会话持久化于 `data/tgvio/sessions.json`，新登录入口必须调用 `common.GenerateToken(user, c)`。所有用户路径必须经 `JoinPath` / `ShowPath`（`internal/model/tgvio_roots.go`）转换，禁止直接拼接 `BasePath`。
- **大文件续传**：分块写入 `data/tgvio/staged`（不可放进重启即清空的 `temp`），上传成功前保留暂存与恢复记录。
- **权限与视频**：保留管理员 WebDAV 免密权限（网页端密码控制走 `tgvio_admin_folder_password`）；视频缩略图由服务端单队列限速截帧缓存，不改浏览器直拉；视频优先 115 云端 HLS 转码（`/api/tgvio/video` + `/tgvio/hls/` 代理），不向浏览器暴露网盘直链。
- **缓存与静态资源**：站点位于 Cloudflare 后方，HTML `no-cache`，`/api` `no-store`，缺失静态资源返回 404（`server/static/tgvio_cache.go`），构建保留最近 6 次哈希产物防止旧页面白屏。
- **找资源站点**：遇到 Cloudflare 人机验证的站点不可在服务端绕过，应引导使用「浏览器打开」模式（配合粘贴磁力或书签送回）。

---

## 5. 本地检查与构建命令

```sh
# 后端单元测试
go test ./...

# 前端类型检查、单测与构建
cd tgvio-web && npm run check

# 离线构建脚本回归测试
bash tgvio/build_test.sh

# 构建嵌入自研前端的二进制
bash tgvio/build.sh
```

---

## 交接与续写日志（Append-Only）

> 后续每位接手开发的 Agent 请按 `### YYYY-MM-DD · <简短标题>` 格式在下方追加记录，**禁止删除或覆盖以上任何内容**。

### 2026-11-23 · 工作流定版、分支清理与面向普通用户的 README 重构

- **分支状态**：远端与本地已统一仅保留 `main` 分支（旧分支 `cc`、`tgvio`、`tgvio-web` 已确认合入并清理）。
- **找资源配置**：生产环境 `/opt/openlist/data/tgvio/resources.json` 中 SeedHub 因开启 Cloudflare Managed Challenge，已切换为「浏览器打开」模式恢复立即可用（原配置已备份为 `resources.json.bak`）。
- **README 与动效资产**：按苹果工作流重构 `README.md`（降低技术密度，面向普通用户），新增 `docs/media/hero-banner.svg` 与 `docs/media/cinema-flow.svg`，并通过 Playwright + Chromium 完成桌面 `1440px`（深/浅色）与手机 `390px` 两轮实测验收。

### 2026-11-30 · 找资源重构：内置极简 PanSou + 免验证 BT 直搜 + 页内一键秒存/离线

- **后端统一搜索**：新增 `internal/tgvio/resources_search.go` 与 `POST /api/tgvio/resources/search`，内置极简 PanSou（并发检索公开 115 TG 频道并自动拼接提取码，支持可选外部 PanSou API）、免验证 BT 直搜（Mikan / Nyaa / BitSearch / ApiBay）与可选 Torznab 直搜（Nullbr 域名已失效，未接入）。
- **前端一步到位**：重构 `tgvio-web/src/components/ResourceFinder.tsx` 为页内直出结果 + 筛选胶囊 + 单行一键「秒存 / 离线」；`ResourceSettings.tsx` 同步新增内置盘搜频道与直搜开关，`errors.ts` 补齐资源站中文报错翻译。

### 2026-11-30 · 找资源真机排障修复：115 分享免 Cookie 验活、TMDB 英文名联动与相关性过滤

- **115 秒存可靠性**：修复 TG 链接尾部 `#` 与多网盘密码串号问题；新增无 Cookie 公开 `webapi.115.com/share/snap` 验活（30 分钟缓存，自动过滤已取消/过期/错码/标题不符的分享并回填精确体积）；新增高命中 115 频道 `QukanMovie`；前端 `saveUrls` 修复同名目录判断（改查原始错误信息）并在提交失败时自动回收新建空文件夹；`errors.ts` 补齐 115 分享中文错误映射。
- **搜索洁净度与防限流**：后端 `POST /api/tgvio/resources/search` 自动调用 TMDB 解析中文片名对应的英文原名，仅对含拉丁词的查询请求 ApiBay（根治中文查 ApiBay 吐出 Top 100 脏结果），并对全源结果执行相关性过滤与单源 5 秒超时保护；前端取消打字过程中的 450ms 自动防抖搜索（改为回车/点击搜索触发），消除中文输入法高频请求触发上游限流的问题。

### 2026-11-30 · 多季综艺与剧集全量实测及分季检索/命名修复

- **多季搜索与频道扩充**：新增实测高命中剧集/综艺 115 频道 `gimy100`；新增 `splitSeasonQuery` 与 `titleCoversSeason`，当搜索带季号词（如 `庆余年 第二季`、`花儿与少年5`、`怪奇物语 第四季`）时自动按基础剧名兜底补搜并匹配覆盖该季的多季合集（如 `S01-S02`、`全三季`、`两季全`）；`ApiBay` 单源超时收紧至 3 秒避免拖慢整体响应。
- **前端多季目录命名修复**：修复 `tgvio-web/src/lib/magnets.ts` 中 `seasonOfTitle` 将多季合集（如 `庆余年 (2019) S01-S02`、`权力的游戏 S01-S08`）误判为「第一季」导致建错子目录的缺陷；`COLLECTION` 标签同步识别 `两季全`、`全X季`、`全X期` 等综艺/剧集合集格式。

### 2026-11-30 · 找资源全面增强：Knaben/动漫花园新源、115 挑文件选季、片库去重、片荒发现与追番联动

- **数据源与净化**：新增 `Knaben` 聚合 API 与 `动漫花园 (DMHY)` RSS 免验证直搜源，补齐 `isSpamHit` 垃圾标题过滤（屏蔽 BitSearch 成人短剧/博彩垃圾）；保持默认 5 个高命中 TG 频道并加单频道 3.5 秒超时，防止突发请求触发 Telegram 限流。
- **片荒发现与片库去重**：新增 `GET /api/tgvio/resources/discover`（TMDB 每周热门电影/剧集/热门综艺，内存缓存 2 小时）；`POST /api/tgvio/resources/search` 自动比对本地 `posters().Library()` 并返回用户可见的 `in_library` 已有记录，前端在结果页顶部温和提示避免重复秒存。
- **前端体验升级**：[ResourceFinder.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/ResourceFinder.tsx) 新增空态横向「片荒发现」海报架、结果页 `综合 / 4K / 合集 / 小体积` 排序切换、以及 115 分享「挑文件 / 选季」内嵌浏览转存（支持逐级进目录勾选单季秒存）；[Follow.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/manage/Follow.tsx) 新增一键「找资源」入口直连追番目录。

### 2026-11-30 · 独立私密片库（成人影片库）：独立路径、自动番号刮削、独立密码锁与专属找资源

- **后端隔离与自动刮削**：新增 [adult.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/adult.go) 与 [tgvio_adult.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_adult.go)，独立存储于 `data/tgvio/adult_config.json` / `adult.json` / `adult_posters/`；内置番号与发布标签解析（`中字 / 4K / 破解 / 无码 / VR`）、NFO 解析及限速自动刮削队列（支持可选 MetaTube、内置 `r18.dev` JSON + `JavBus` HTML 兜底）；独立访问密码（加盐 SHA-256 + 30 分钟空闲自动上锁令牌）覆盖全部私密接口与图片代理 `/api/tgvio/adult/image/:file`；在 `tgvio_library.go` 与 `tgvio_poster.go` 强制隔离私密目录，绝不泄露到普通影视库与公开分享。
- **前端私密空间与设置**：新增 [AdultLibrary.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/AdultLibrary.tsx)（`/@private`，含密码锁屏门、默认强制模糊封面墙、横/竖封面切换、演员/标签/排序筛选、详情手动重刮、专属 Sukebei/BitSearch/Knaben 找资源与按番号整理命名）与 [AdultSettings.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/manage/AdultSettings.tsx)（挂在「管理 › 设置 › 私密片库」，支持隐身入口开关）。验收阶段全程使用纯合成风景占位图与模拟番号，0 敏感图片留存。

### 2026-11-30 · 加密目录选择器内嵌解锁、Trakt 自动拉取同步与片荒高分多类型轮换

- **加密目录选择器**：在 [Dialogs.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/Dialogs.tsx) 的 `FolderPicker` 中新增内嵌文件夹密码解锁卡片，支持带访问密码目录（如加密私密目录）直接解锁浏览子目录或一键选中当前目录。
- **Trakt 自动同步**：[tgvio_trakt.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_trakt.go) 新增后台 10 分钟定时轮询（先查轻量 `/sync/last_activities` 水位，有变动才拉取），同时拉取 `/sync/watched/*` 与 `/sync/playback`（支持 VidHub / SenPlayer / Infuse 的已看与播放中进度），并修复 `traktPull` 的 N+1 目录列表请求与分季子目录匹配；[Trakt.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/manage/Trakt.tsx) 补齐「自动拉取」开关与上次同步状态展示。
- **片荒发现升级**：[tmdb.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/tmdb.go) 将 `Discover` 升级为 6 小时缓存的多类型高分候选池（覆盖科幻悬疑、剧情犯罪、动画奇幻、喜剧爱情、动作战争与 Top Rated，自动排除片库已有影片），每次打开按类型轮转随机抽样 12 部；[ResourceFinder.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/ResourceFinder.tsx) 每次打开拉取新一批并新增「换一批」按钮。

### 2026-11-30 · 私密片库全链路完善：封面直出、视频截帧兜底、自动清理与自动标准化命名

- **封面与鉴权修复**：修复 [adult.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/api/adult.ts) `adultImageSrc` 误剥离 `/api` 前缀的问题，并为 `/api/tgvio/adult/image/:file` 与 `/thumb` 新增 `?tk=` + `?at=` 图片鉴权；按维护者要求彻底移除私密片库封面模糊防窥功能，[tgvio_poster.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_poster.go) 直接为文件浏览页（`/115/Yello/长视频` 及子目录）返回清晰的私密封面与 `tgvio.VideoThumbs` 视频截帧兜底，实现 66/66 零空白卡片。
- **自动清理与标准化命名**：[tgvio_adult.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_adult.go) 与 [adult.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/adult.go) 补齐日期/粘连番号解析、自动清理广告垃圾与 `_thumbnails`（严格跳过 `.tgvio` 等内部隐藏目录）、全量扫描后自动裁剪过期/幽灵条目（`PruneMissing`），以及刮削完成与目录变动时自动按 `[演员] 番号 [标签]` 标准化重命名（并自动剥离无番号文件名前的网站广告域名）。


### 2026-12-01 · 手机端 115 云端 HLS 播放修复、私密片库体验升级与全新短视频专区

- **手机端播放与横屏修复**：修复 [fsread.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/fsread.go) `FsList` 长期写死 `provider: "unknown"` 导致 115 云端 HLS 转码链路未触发的根因；[Viewer.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/Viewer.tsx) 与 [VideoPlayer.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/VideoPlayer.tsx) 补齐 iPhone 竖屏自动旋转 90° 横屏全屏、旋转态进度条与双击快进 `clientY` 坐标映射、隐藏竖屏顶栏、原生 HLS `load()` 及窄屏单行控制栏防换行。
- **私密片库增强**：新增独立密码 ON/OFF 开关与离开/关闭自动上锁（内存令牌 + unmount/`pagehide` 销毁）；「继续观看」改为默认关闭、紧凑 52px 横卡并支持一键清空/单条移出；片荒推荐新增「返回片荒推荐」、`localStorage` 跨次去重、DMM 全量 `jp-` 高清剧照升级、FC2 素人分类（含 FC2 官方 embed + sample 自动刮削）以及「找主演」分页作品表（`GET /api/tgvio/adult/actor`）。
- **短视频专区上线**：新增 [shorts.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/shorts.go)、[tgvio_shorts.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_shorts.go)、[ShortsSection.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/ShortsSection.tsx) 与 [ShortsFeed.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/ShortsFeed.tsx)，挂在 `/@private`「长视频 | 短视频」双分区（共用私密密码锁）；支持 115 温和限速增量索引（解析 TGVIO `manifest.json`、`_COMPLETE.json` 跳过已归档历史目录、自动截帧封面）、合集联动、标签/收藏/去重/删除，以及全屏沉浸刷片流（115 云端 HLS 优先 + 极短视频签名直连回退 + 下一条票据预热 + 5000+ 条分批渐进渲染）。

### 2026-12-01 · 长视频与短视频播放器双端（PC + 手机）体验升级

- **共享偏好与工具模块**：新增 `tgvio-web/src/lib/playerPrefs.ts`（含 `playerPrefs.test.ts`），统一持久化音量/静音、倍速、长/短画面填充模式、按文件夹片头跳过秒数，并封装 90° 横屏旋转坐标映射与划屏快进算法。
- **长视频播放器（`VideoPlayer.tsx` / `Viewer.tsx`）**：新增触屏划屏快进/快退（居中时间 HUD、兼容 90° 横屏）、进度条私密书签刻度点与拖动大字浮窗、紧凑「画面与播放选项」面板（适应/铺满、水平镜像、定时停止、片头秒数自定义；手机竖屏下倍速/清晰度/选项全部升级为底部抽屉防裁切）、倍速持久化与 `0–9`/`[`/`]`/`Z`/`B` 快捷键、HLS 断流退避重连；修复锁屏未隐藏 `Viewer` 顶栏与解锁提示定时器冲突、修复桌面端外链菜单定位飞到 `(0,0)` 的 Bug。
- **短视频播放器（`ShortsFeed.tsx`）**：拖拽手势改用 `useMotionValue` 60fps 零重渲染并修复横屏滑动方向与 `resize` 适配；新增双向邻近票据与封面预热、HLS 断流自愈及自动回退 `origin_url` 签名直连、清晰度切换、静音同步、适应/铺满切换、桌面滚轮切条、拖动大字时间浮窗、清屏 2px 进度线、全套键盘快捷键及删除防幽灵条。

### 2026-12-02 · 修复 115 分享访问码强转小写导致含大写字母提取码报错（`4100008`）

- **根因与修复**：实测确认 115 `webapi/share/snap` 的 `receive_code` 严格区分大小写；移除 [tgvio_share115.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_share115.go) `parseShareLink` 对访问码的 `strings.ToLower` 强转，补充 `115an.com` 域名识别与 `shareSnapWithCaseFallback`（先按原始大小写请求，遇 `4100008` 再自动尝试全小写/全大写，且 `save` 同步复用命中的大小写），并更新 [tgvio_share115_test.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_share115_test.go) 回归测试。

### 2026-12-03 · 115 分享转存精确落盘名单返回与按 info_hash 精确取消离线任务

- **精准撤回支持**：[tgvio_share115.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_share115.go) `Tgvio115ShareSave` 返回新增 `"names": landed` 与 `"made": made`；[tgvio_offline_clean.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_offline_clean.go) `TgvioOfflineClean` 新增可选 `hashes` 列表支持按标准化 `info_hash` 精确删除对应 115 离线任务（含排队/下载中），并补齐 `TestNormalizeOfflineHashes` 单测。

### 2026-12-03 · 扩展空间双端观看进度彻底隔离与无感隐身入口改造

- **全链路防泄露与历史清理**：[tgvio_progress.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_progress.go)、[adult.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/adult.go)、[shorts.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/shorts.go) 与 [progress.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/progress.go) 统一按「私密长视频根目录 + 短视频根目录 + `x_meta` 目录访问密码锁」判定（`isPrivateOrLockedRealPath`），在 `GET/POST /api/tgvio/progress` 与 `/api/tgvio/progress/merge` 中自动剥离、拒收并清理服务端已泄露记录（`WatchStore.DeletePaths`），未泄露真实路径明文即下发 64 位 FNV-1a 哈希前缀 (`exclude_hashes` / `path_hashes`)；[progress.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/lib/progress.ts)、[adult.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/api/adult.ts)、[VideoPlayer.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/VideoPlayer.tsx)、[Library.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/Library.tsx) 与 [Browser.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/Browser.tsx) 在本地保存、跨设备拉取与继续观看渲染层同步清洗并屏蔽置顶/最近访问/全局搜索/近期整理流出。
- **隐身默认与手势直达**：`AdultConfig.HideNav` 改为指针并默认启用（`HideNavEnabled()`）；路由启用中性 `/@space`（保留 `/@private` 静音别名），口令页与管理端/缓存标签采用中性文案（「输入访问口令」「扩展空间」「扩展库」「扩展元数据图」「视频预览分镜」）；通过 [useStealthTrigger.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/hooks/useStealthTrigger.ts) 为移动端底栏「影院」（长按 0.52s）、桌面顶栏「片库」（长按 0.52s）、左上角站点徽标/片库标题（长按或连点 3 次）及命令面板 **`//`** 命令提供日常零感知、主人一秒直达的隐藏入口，并在进入 `/@space` 时自动隐藏底部导航。
- **常驻自动交付授权**：2026-12-03 起维护者明确授权每次完成功能开发与全部本地验证（Go 单测 + `npm run check` + 真实浏览器双端验收）后，无需再额外询问确认，直接提交推送 `main` 并带备份与健康检查/回滚保护自动编译部署至 `https://file.722225.xyz`。

### 2026-12-03 · 片库内容治理全套升级：搜索索引自净、串门与原盘 ISO 体检、Subs 子目录自动挂载与集号/短视频标签增强

- **搜索索引自净与防污染**：[names.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/names.go) 与 [tgvio_search.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_search.go) 新增 `IsInternalName` / `HasInternalSegment` / `Prune`，拦截并自动清理隐藏探针目录（`.staging` / `.openlist-probe` / `.tgvio-rw`）、`_thumbnails`、私密/加密目录及已卸载的历史幽灵挂载路径。
- **TMDB 过滤加固、串门巡检与蓝光 `.iso` 专页**：[tmdb.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/tmdb.go) `Skip` 排除衍生图片/字幕/NFO/特典/S00/菜单视频并在启动时自动裁剪历史无效 Miss；[tgvio_library.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_library.go) 修复带显式 `(YYYY)` 年份目录因内含串门文件被误判为书架而丢失的问题并透出 `iso` 标记；[tgvio_watchlist.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_watchlist.go) 与 [Library.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/Library.tsx) 在「片库体检：重复与错放」中新增零 115 请求的「疑似串门错放」巡检；[Viewer.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/Viewer.tsx) 为 `.iso` 原盘提供专属 `IsoDiscView`（一键唤起常用外部播放器或搜 MKV 洗版）。
- **集号解析、新片持久化、子目录字幕与短视频智能标签**：[rename.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/rename.go) `ParseEpisode` 兼容 `S1_23` / `S3 - 01` 等字幕组集号；[news.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/news.go) 将「追剧与新片」持久化至 `library_news.json` 并支持启动后台预热；[Viewer.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/Viewer.tsx) 与 [SubtitleSearch.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/SubtitleSearch.tsx) 支持自动挂载同级 `Subs / Subtitles / 字幕` 子目录字幕并补齐未配 Assrt 令牌时的配置指引；[shorts.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/shorts.go) 与 [tgvio_shorts.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_shorts.go) 自动回填标题话题/方括号智能标签并在截帧/转码时顺带补齐视频时长。

### 2026-12-03 · 片库缺集巡检、串门一键归位与长视频播放器高阶体验升级

- **单字符乱码海报防误配**：[tmdb.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/tmdb.go) `CleanName` 增加 `isSingleASCIIChar`，拦截无显式 TMDB/IMDb ID 的单 ASCII 字符或星号脱敏片名（如 `S` / `S********`），同时保留「春」等单字汉字片名，并在 `Posters()` 启动加载时自动清理历史非手动误匹配条目。
- **剧集缺集巡检与错放一键归位**：[names.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/names.go) 新增 `NameIndex.Walk`；[tgvio_watchlist.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_watchlist.go) 升级 `TgvioLibraryDuplicates`，在零 115 请求前提下自动去重嵌套错放（`seenMisReal`）、过滤同片中英分拆（`isSameTitleVariant`）与剧集衍生子目录，并扫描各非 S00 剧季文件夹的集号断档（`missing_episodes`），同时新增 `POST /api/tgvio/library/relocate`（[router.go](file:///root/.gemini/antigravity/scratch/115List/server/router.go)）一键把串门文件夹移回片库根目录或为散落单文件建目录归位并同步迁移海报指针；[Library.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/Library.tsx) 与 [SeriesPanel.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/SeriesPanel.tsx) 接入「剧集缺集巡检」「搜缺集」「一键归位」与逐集「未下载 · 找本集」。
- **播放器截图、音轨切换、片尾与字幕延迟记忆**：[playerPrefs.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/lib/playerPrefs.ts) 与 [VideoPlayer.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/VideoPlayer.tsx) 新增画面一键截图（`S` 快捷键 + 桌面快捷按钮 + 选项面板）、HLS 与原生多音轨切换、按文件夹记忆的自动跳过片尾（剩余秒数触发切下一集）与按文件夹记忆的字幕延迟微调，并修复组件卸载时 `persistProgressRef` 调用以保证私密空间进度严格隔离。

### 2026-12-06 · 隐身入口长按防误触时长调整为 5 秒

- **长按阈值调整**：[useStealthTrigger.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/hooks/useStealthTrigger.ts) 将默认长按触发时长 `DEFAULT_STEALTH_HOLD_MS` 从 `520ms` 调整为 `5000ms`（5 秒），并微调触控防抖位移容差至 `18px`；同步更新 [AdultSettings.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/manage/AdultSettings.tsx) 设置提示文案，并新增 [useStealthTrigger.test.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/hooks/useStealthTrigger.test.tsx) 单测覆盖。

### 2026-12-03 · 115 离线任务进度查询、管理员扩展磁力检索与全网搜片准确率/通道修复

- **TGVIO 配套新接口**：[tgvio_offline_clean.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_offline_clean.go) 与 [router.go](file:///root/.gemini/antigravity/scratch/115List/server/router.go) 新增 `POST /api/admin/tgvio/offline/status`（按 `hashes` 轻查询 115 离线进度与死种状态）；[tgvio_adult.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_adult.go) 新增 `POST /api/admin/tgvio/adult/resources/search`（供 TGVIO 管理员直连 6 引擎 + 日文/罗马音扩展检索）。
- **找资源准确率与源通道升级**：[tgvio_resources.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_resources.go) 防止原生中文片名（如「再见爱人」）借用低位无关 TMDB 英文原名造成外文垃圾污染；[resources_search.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/resources_search.go) 更新内置盘搜默认有效 115 频道列表（含 `gimy115iso`、`yeqingjie_GJG666` 等）、修复 `115an.com` 与中文紧跟 4 位提取码正则及大小写回退、`verify115Shares` 保留多季根合集、分季关键词与原片名并发盘搜并提速至 11s、接入 `Torrents-CSV`、修复动漫花园 4MB XML 截断解析并按做种数+中字/4K/合集质量综合排序。

### 2026-12-06 · 影院详情重构、跨目录系列归并、入库整理防撞合并与全站大字号去噪升级

- **跨目录系列补全与逻辑书架聚合**：[tmdb.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/tmdb.go) 新增 `CachedFilmCollection` 读取内存合集归属；[tgvio_poster.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_poster.go) 在 `posterOut` 透出 `collection` / `collection_name`；[tgvio_library.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_library.go) `better()` 优先保留处于合集父目录下的规范条目；[films.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/films.go) `Films()` 扩展扫描全库已入库海报条目并由 [tgvio_series.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_series.go) 经访问权限校验映射为前端可见绝对路径，彻底解决散落多目录的系列片（如《潜伏》）误报缺集；[Library.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/Library.tsx) 在搜索态下保留按 TMDB `collection` 的逻辑书架聚合，并接入片库内直开详情弹窗 [CinemaDetailSheet.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/CinemaDetailSheet.tsx)（支持合集部数状态、电影多版本选择、剧集分季选集与未播/缺集直搜）。
- **入库整理容错合并与一键目录规整**：[rename.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/rename.go) 新增 `epLead` 裸集号解析（兼容 `01.2160p...` 并排除编码分辨率数字）、`IsSpecialsFolder` 保护 `Season 0` 特别篇不被误归并或重命名为第一季、`isCuratedVersionName` 与 `specLabel` 保留多版本蓝光/压制组文件不阻断整理；[tgvio_rename.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_rename.go) 新增 `mergeDirIntoExisting` 在目标目录已存在时安全合并子项（同大小重复移入 115 回收站，不同大小保留版本不丢片）；[tgvio_collections.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_collections.go) 与 [router.go](file:///root/.gemini/antigravity/scratch/115List/server/router.go) 支持单部散落电影吸收进已有合集目录并新增 `POST /api/tgvio/library/consolidate` 一键规整残余裸剧名/根目录散落封装/散落合集影片，[tgvio_watchlist.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_watchlist.go) `TgvioLibraryRelocate` 同步支持合集父目录归位与安全合并。
- **大字号排版与目录侧车收纳**：全面提升 [Library.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/Library.tsx)、[CinemaDetailSheet.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/CinemaDetailSheet.tsx)、[SeriesPanel.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/SeriesPanel.tsx)、[TmdbRename.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/TmdbRename.tsx) 与 [DirectoryView.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/DirectoryView.tsx) 的正文字号与对比度，去除 `10px-11.5px` 微型标签与冗余说明小字，并在已命名影视目录中将 `.nfo`、字幕与海报剧照等附属文件默认折叠至「附属文件 N」胶囊开关。

### 2026-12-06 · 短视频观看体验与 UI 全面升级：竖版自适应网格、零请求分辨率回填与丝滑沉浸连刷

- **零请求分辨率回填与秒开预热**：[shorts.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/shorts.go) 新增 `SetMediaMeta` 统一回写宽高与时长并补齐 [shorts_test.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/shorts_test.go) 单测；[tgvio_shorts.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_shorts.go) 新增 `decodeThumbDims` 与 `backfillShortDimsFromThumbs` 在启动与列表加载时直接从本地 `shorts_thumbs` 零 115 请求批量回填宽高，修复 `crawlShortsSubtree` 对 `media/` 子目录继承 `manifest.json` 元数据并避免 `#media` 占位名，升级 `TgvioShortsWatched` 支持 `meta_only` 元数据上报，并为 `TgvioShortsPlay` 接入 25 分钟票据缓存与后台 `CloudPlaylist` 预热及缺失时长补全。
- **浏览网格与排版升级**：[playerPrefs.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/lib/playerPrefs.ts) 持久化短视频循环/连播模式与卡片比例；[shorts.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/api/shorts.ts) 新增 `shortOrientation` 与 `formatShortTitle` 清理域名广告前缀及十六进制归档占位名；[AdultLibrary.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/AdultLibrary.tsx) 保持分区会话状态与大号切换胶囊；[ShortsSection.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/ShortsSection.tsx) 重构为紧凑两行顶栏 + 「管理」菜单、默认 3:4 竖版自适应封面网格（横屏封面居中不裁切+模糊氛围底）、真实可用的「竖屏 / 横屏」筛选、乐观收藏更新、`IntersectionObserver` 无限滚动与退出播放器自动定位高亮原卡片。
- **沉浸播放器手势与设置重构**：[ShortsFeed.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/ShortsFeed.tsx) 新增三槽上下邻近封面滑动舞台、方向锁定手势（上下滑切条 / 左右滑进度拖拽预览）、封面到首帧无缝淡入与氛围背景、暂停秒恢复与按坐标定位双击点赞、手机端横屏片源「全屏观看」快捷胶囊、桌面端悬停音量滑块、集中式「播放设置」抽屉（倍速/清晰度/适应铺满/清屏/二次确认删除），并统一放大至 `12px-15.5px` 清晰字号。

### 2026-12-06 · 苹果工作流流体动效升级与短视频/长视频全链路零等待预缓存架构

- **服务端热分片内存缓存、ABR 主播放列表与空闲让路**：[drivers/115/tgvio_video.go](file:///root/.gemini/antigravity/scratch/115List/drivers/115/tgvio_video.go) 将 `segmentClient` 连接池扩容至 `MaxIdleConnsPerHost: 16` / `segmentSlots: 12`；[server/handles/tgvio_video.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_video.go) 新增 `auto/index.m3u8` 多码率 ABR 主播放列表（按短边 `<=1080p` 过滤兼容竖屏视频）、96 MiB 热点首分片内存 LRU 缓存 + Singleflight 并发合并（支持 200/206 Range 毫秒命中）、`prewarmCloudVideo` 后台预热及 [tgvio_video_test.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_video_test.go) 单测；[tgvio_shorts.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_shorts.go) 播放接口顺带预热 `0.ts`/`1.ts`，且后台自动补封面在活跃播放 15s 内自动让路不抢带宽。
- **前端字节级预加载、自适应降级与下一集预热**：新增 [hlsPrewarm.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/lib/hlsPrewarm.ts)（含 [hlsPrewarm.test.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/lib/hlsPrewarm.test.ts) 单测）预加载 `hls.js`、配置 `startFragPrefetch: true` 与 45s/60s 前向缓冲，并提供 `prefetchHlsSegments` 顺序预取邻近视频的 `.m3u8` 与 `0.ts`/`1.ts` 到浏览器内存缓存；[ShortsSection.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/ShortsSection.tsx) 在悬停/触屏按下及首卡就绪时提前触发票据与服务端分片预热，并移除高频率网格入场 stagger 动画；[ShortsFeed.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/ShortsFeed.tsx) 实现当前流健康度门控的邻近字节预热与卡顿 3.8s 自动切换智能 ABR 流畅模式；[VideoPlayer.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/VideoPlayer.tsx) 与 [Viewer.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/Viewer.tsx) 同步支持「自动」ABR 与播至 85%/末 90s 时预热下一集。
- **Apple 流体物理手势与克制微交互**：[motion.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/lib/motion.ts) 新增 `projectMomentum`、`rubberband` 与 `computeReleaseVelocity`；[ShortsFeed.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/ShortsFeed.tsx) 升级 1:1 跟手无缝可打断拖拽、动量投射切条、边界橡皮筋阻尼、420ms 缓冲延迟防闪烁与桌面端锚定触发器的设置/标签/合集浮层。

### 2026-12-06 · 家庭多观影档案（Profiles）、儿童目录/分类沙盒与共享设备锁屏脱敏

- **后端多档案存储与强沙盒**：新增 [profiles.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/profiles.go)（含 [profiles_test.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/profiles_test.go)）与 [tgvio_profiles.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_profiles.go)（含 [tgvio_profiles_test.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_profiles_test.go)），支持每账号主档案 + 最多 8 个成员档案、4 位数字 PIN 口令锁（SHA-256 加盐 + 60 秒 5 次限流 + 12 小时内存令牌）及启动询问开关；[progress.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/progress.go)、[tgvio_progress.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_progress.go) 与 [tgvio_watchlist.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_watchlist.go) 实现按档案彻底隔离的播放进度与想看片单（子档案不触发 Trakt）；[auth.go](file:///root/.gemini/antigravity/scratch/115List/server/middlewares/auth.go)、[tgvio_library.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_library.go)、[tgvio_adult.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_adult.go)、[fsread.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/fsread.go) 与 [tgvio_video.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_video.go) 在服务端强制实施子档案目录范围 (`BasePath`)、默认只读防误删、`OnlyKidsCat`（仅动画与纪录片）以及扩展空间/短视频全接口隐身屏蔽。
- **前端切换台、档案管理与隐私防漏**：新增 [api/profiles.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/api/profiles.ts)、[stores/profiles.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/stores/profiles.ts)（含 [profiles.test.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/stores/profiles.test.ts)）与 [Profiles.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/Profiles.tsx)（顶栏切换胶囊、「谁在观看」居中切换台、4 位 PIN 验证及成员编辑抽屉），并集成至 [App.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/App.tsx)、[TopBar.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/TopBar.tsx)、[Library.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/Library.tsx)、[MobileNav.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/MobileNav.tsx)、[Palette.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/Palette.tsx) 与 [Users.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/manage/Users.tsx)（切换时自动冲刷进度、隔离置顶/最近目录、清理私密令牌与目录密码）；同时在 [VideoPlayer.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/VideoPlayer.tsx) 补齐私密与密码保护视频的系统 MediaSession 锁屏标题与封面脱敏。

### 2026-12-06 · 修复目录合并、后台自动归组与短视频去重的内容校验数据风险

- **目录合并强制内容一致校验与权限检查**：[tgvio_rename.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_rename.go) 新增 `objsHaveVerifiedSameContent`（优先比对 `SHA-256`/`SHA-1`/`MD5` 合法摘要；对无摘要的 `<=32 MiB` `Local` 文件逐字节比对；其余无哈希远程存储或内容不一致一律返回 `false`）及 `canRemoveInContext`（未授权 `CanRemove` 时禁止移除重复项、垃圾文件或空目录），并将不确定的同名冲突安全重命名为 ` - 保留版` 移入目标目录；新增 [tgvio_merge_test.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_merge_test.go) 回归验证。
- **收紧后台自动整理、撤销与自动系列归组**：[tgvio_rename.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_rename.go) 拆分 `renameOrMergeFolderTo` / `nestOrMergeFolder`，保留 `renameFolderTo` / `nestFolder` 默认 `allowMerge=false`，恢复后台 `autoOrganize` 与 `undoRename` 遇同名目录报 `"exists"` 交由人工确认的保护契约，且手动 `TgvioRenameApply` 发生合并时不写入错误 `Op: "folder"` 撤销日志；[tgvio_collections.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_collections.go) 后台 `autoGroupCollections` 传 `allowMerge=false`，自动跳过目标合集内已存在同名冲突的子目录。
- **短视频去重取消纯大小回退**：[shorts.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/shorts.go) 与 [tgvio_shorts.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_shorts.go) 补充索引 `Sha1` 字段，并重写 `Duplicates()`（仅按合法 40 位 `Sha1` 或 64 位 `Sha256` 并查集合并判重，彻底移除按 `Size >= 2MB` 判重逻辑），同步补充 [shorts_test.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/shorts_test.go) 回归单测。


### 2026-12-07 · 扩展空间全量原生集成 Miyabi 五大核心能力

- **JavDB 原生客户端与无码多源刮削矩阵**：新增 [adult_javdb.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/adult_javdb.go) 与 [adult_providers.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/adult_providers.go)，接入 JavDB App API 榜单（热门/中字/高分/最新）、网页详情与磁力抓取、单字节 XOR 加密封面自动解码及 `proxy-image` 安全代理（兼容代理/Fake-IP 环境并拦截私有地址）；扩展 `1Pondo`、`10Musume`、`Caribbeancom`、`HEYZO`、`Tokyo-Hot`、`FC2DB`、`Jav321` 并通过 `mergeAdultMeta` 在 [adult.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/adult.go) 与 [adult_extra.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/adult_extra.go) 做字段级合并。
- **GFriends 演员头像墙、多艺名归一与资料卡**：新增 [adult_actors.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/adult_actors.go)，本地 7 天缓存 `Filetree.json`、保留查询参数精准拉取高清头像、通过并查集自动归并曾用名与中日译名，并按需抓取 AV-League 参数（30 天缓存、403 自动熔断）。
- **迅雷 + SubtitleCat 双源字幕与台词预览**：新增 [adult_subtitles.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/adult_subtitles.go)，并发检索迅雷云字幕与 SubtitleCat、支持 UTF-8/UTF-16/GB18030 自动转码及 SRT/ASS/VTT 台词时间轴预览与片长偏差提示，保存字幕后自动补充 `中字` 标签。
- **单番号心愿单与智能选种自动离线**：新增 [adult_wishlist.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/adult_wishlist.go)，实现 `ScoreAdultMagnet` 磁力评分器与「等中字 / 等破解无码 / 任意高清」心愿单，后台每 6 小时自动巡检并推送 115 离线下载。
- **外部播放器直连与隔离 STRM 导出**：新增 [tgvio_adult_strm.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_adult_strm.go) 与 [tgvio_adult_strm_test.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_adult_strm_test.go)，提供高熵 `StrmToken` + 115 HLS 中继直连（规避 UA/Cookie 403 且禁止子档案访问）、IINA/PotPlayer/MPV/VLC 一键唤起、隔离 `/_strm`（或管理员本地路径）导出及令牌重置；同步升级 [AdultLibrary.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/AdultLibrary.tsx) 与 [AdultSheets.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/AdultSheets.tsx)，并经两轮 Playwright `1440px`/`390px` 实测验收通过。

### 2026-12-07 · 验收后自动部署规范更新与 Miyabi 第二波交互体验升级

- **交付规则更新**：经维护者明确授权，将第 1 节「本地开发，验收后上线」更新为「本地开发，验收后自动部署上线」——本地完成自动化检查、真实浏览器验收与构建后，无需再次询问确认，直接推送 `main` 并经备份与健康检查流程自动部署至生产服务器。
- **官方高清剧照画廊、剧情简介与按需补全**：[adult.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/adult.go) 与 [adult_providers.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/adult_providers.go) 持久化 `Plot` 与 `Samples`（支持 `R18.dev`、`JavBus`、`MetaTube`、`NFO`、`1Pondo`/`10Musume`、`Caribbeancom`），新增 `EnrichItem`（30 分钟防重冷却）及 `POST /api/tgvio/adult/item/enrich`（[tgvio_adult.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_adult.go)、[router.go](file:///root/.gemini/antigravity/scratch/115List/server/router.go)）为历史已刮削条目按需补齐剧照与简介；[adult_miyabi_test.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/adult_miyabi_test.go) 补充提取、合并与持久化单测。
- **多维筛选、观看历史、洗版直搜与相关推荐**：[AdultLibrary.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/AdultLibrary.tsx) 与 [AdultSheets.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/AdultSheets.tsx) 新增「评分最高」排序、「历史」观看记录视图与清空、「待补全」未刮削筛选、热门题材快捷胶囊、`/` 快捷键聚焦、详情页可点击复制番号、可点击片商/系列/题材筛选、公共 `AdultLightbox` 高清剧照灯箱、「搜洗版资源」库内版本对比横幅、演员别名感知的多维加权相关推荐，以及保存外挂字幕后即时刷新目录列表缓存。

### 2026-12-07 · 协议级原生集成 `javdb-web` 五大能力（以图搜番 · 动态选线 · 账号池与预告片 · 短评 · 片单导入）

- **JavDB 动态镜像解密选线与账号池 / 纯 JSON App API**：新增 [adult_javdb_route.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/adult_javdb_route.go)（复刻 APK 1.9.28 `backup_domains_data` AES-CBC 解密与并发 `/api/v1/startup` 测速选线）与 [adult_javdb_app.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/adult_javdb_app.go)（支持可选多账号轮询登录与过期自动续期、`/api/v2/search` + `/api/v4/movies/{id}` + `/api/v1/movies/{id}/magnets` 纯 JSON 通道、官方预告片 `TrailerURL`、`weekly` 周榜与 `TOP250` 榜单，以及免登录高赞短评与关联片单解析）。
- **以图搜番（AVScan 协议）与管理接口**：新增 [adult_reverse_search.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/adult_reverse_search.go)（JPEG/PNG/WEBP magic 校验、8MB 限流、30 分钟 SHA-256 缓存、帧时间戳派生与库内已有标记），并在 [tgvio_adult.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_adult.go) 与 [router.go](file:///root/.gemini/antigravity/scratch/115List/server/router.go) 注册 `POST /api/tgvio/adult/reverse-search`、`GET /api/tgvio/adult/reviews`、`GET /api/tgvio/adult/playlist` 及 `/api/admin/tgvio/adult/javdb/*`；[adult_miyabi_test.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/adult_miyabi_test.go) 补充加解密、SSRF 过滤、片单 ID 与以图搜番单测。
- **前端全量接入与双端验收**：[adult.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/api/adult.ts)、[AdultSheets.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/AdultSheets.tsx)、[AdultLibrary.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/AdultLibrary.tsx) 与 [AdultSettings.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/manage/AdultSettings.tsx) 新增上传/粘贴以图搜番、周榜与 TOP250、片单链接导入与批量加入等中字心愿单、详情页内置预告片播放器与高赞短评联动，以及管理端镜像测速与账号池配置，经两轮 Playwright `1440px`/`390px` 验收零报错零溢出。

### 2026-12-10 · 修复片库顶部栏悬浮穿透并新增 TMDB 题材分类筛选

- **片库顶栏与「刚入库 / 追剧与新片」防悬浮改造**：[Library.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/Library.tsx) 顶栏统一改用 `glass sticky top-0 z-20 border-b border-line`（移除无模糊 `-bottom-6` 渐隐遮罩并添加 `overflow-x-clip`），[SeriesPanel.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/SeriesPanel.tsx) 为 `Strip` 增加 `isolate` 隔离滚动箭头层叠上下文；「刚入库」与「追剧与新片」改为默认折叠的可持久化胶囊开关（支持点击展开与「收起」，且在按分类、题材或搜索筛选时自动隐藏全部顶部推荐条）。
- **TMDB 题材分类提取、后台零网盘回填与前端筛选**：[tmdb.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/tmdb.go) 新增 `Genres` / `GenresKnown` 与 `GenresOf`（覆盖 `科幻 / 恐怖 / 惊悚 / 悬疑 / 动作 / 犯罪 / 奇幻 / 冒险 / 喜剧 / 爱情 / 剧情 / 战争 / 历史 / 家庭 / 音乐 / 西部`）及启动后纯 TMDB 限速后台回填（零 115 目录请求）；[tgvio_poster.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_poster.go) 与 [tgvio_library.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_library.go) 透出 `genres` 字段；[posters.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/api/posters.ts)、[Library.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/Library.tsx) 与 [CinemaDetailSheet.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/CinemaDetailSheet.tsx) 接入题材胶囊筛选、与电影/剧集分类联动及「重置筛选」，并补齐 [tmdb_test.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/tmdb_test.go)、[tgvio_library_page_test.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_library_page_test.go) 与 [Library.test.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/Library.test.tsx) 单测及双端 Playwright 验收。

### 2026-12-10 · 详情页演职员作品墙与预告片、外部播放器与零请求 STRM 导出、片库高阶速筛与主题片单分享

- **详情页导演/演员作品墙、内嵌预告片与库内相似推荐**：[tmdb_meta.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/tmdb_meta.go) 新增 `TitleMeta`（`credits,videos,recommendations` 单次聚合缓存）与 `Person`（`combined_credits`）；[tgvio_library_extra.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_library_extra.go) 提供 `GET /api/tgvio/library/meta` 与 `/person`（严格按当前档案目录沙盒切分「片库已有 / 未入库代表作」）；[CinemaDetailSheet.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/CinemaDetailSheet.tsx) 接入导演主演胶囊、人物作品墙、内嵌 `youtube-nocookie` 预告片与库内相似推荐横条。
- **普通影视库外部播放器中继与零 115 请求 STRM/NFO 导出**：[names.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/names.go) 新增 `Entries(dir)`；[tgvio_library_extra.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_library_extra.go) 与 [router.go](file:///root/.gemini/antigravity/scratch/115List/server/router.go) 新增 HMAC 签名中继（`POST /api/tgvio/library/external`、`GET/HEAD /api/tgvio/library/strm/play` 与 `/sub`，支持 Infuse / VidHub / SenPlayer / IINA / PotPlayer / MPV / VLC 直链播放与 HLS 回退）、管理员本地 STRM/NFO 目录导出、全员 `.zip` 打包下载及密钥重置；[LibraryStrmSheet.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/LibraryStrmSheet.tsx) 与 [PosterSettings.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/manage/PosterSettings.tsx) 接入导出入口。
- **片库高阶速筛与可分享主题片单**：[tmdb.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/tmdb.go) 新增 `Region`（`华语 / 欧美 / 日韩 / 其他`）与后台补全，[tgvio_library.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_library.go) 基于本地缓存检测 `uhd`（4K）标记；[progress.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/lib/progress.ts) 新增 `watchStatusMap` 支持文件夹与单文件级「未看 / 观看中 / 已看完」筛选；[Library.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/Library.tsx) 与 [LibraryListSheets.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/LibraryListSheets.tsx) 接入「更多筛选」、按档案隔离的主题片单及一键生成 `/@s/` 多片海报墙分享链接。

### 2026-12-10 · 出品与发行厂牌（A24 / 漫威 / HBO / 动画制作社等）：厂牌作品墙、片库厂牌筛选与 NFO 标签

- **TMDB 厂牌/播出平台归一与作品发现**：新增 [tmdb_studios.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/tmdb_studios.go)，分命名空间映射常见出品/发行厂牌与流媒体平台（`A24`、`漫威影业`、`DC 影业`、`皮克斯`、`吉卜力`、`华纳兄弟`、`环球影业`、`派拉蒙`、`索尼影业`、`二十世纪影业`、`迪士尼`、`传奇影业`、`布伦屋`、`NEON`、`HBO`、`Netflix`、`Apple TV+`、`MAPPA`、`飞碟社`、`京都动画`、`Madhouse`、`Bilibili`、`正午阳光`、`银河映像` 等），`ExtractStudios` 先按精选品牌优先级全量打分再截断（解决 A24 常位于制作列表末尾与日漫地区电视台刷屏问题），并按 `company`/`network` 各自聚合代表作；[tmdb.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/tmdb.go) 与 [tmdb_meta.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/tmdb_meta.go)（`meta2`）同步落地 `Studios` / `StudiosKnown` 后台零 115 请求回填。
- **后端接口、NFO 与前端交互**：[tgvio_library_extra.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_library_extra.go) 与 [router.go](file:///root/.gemini/antigravity/scratch/115List/server/router.go) 新增 `GET /api/tgvio/library/studio`（结合 `accessibleLibraryMap` 全量返回「片库已有」与 TMDB「未入库代表作」）并在 STRM `movie.nfo` / `tvshow.nfo` 写入 `<studio>`；[CinemaDetailSheet.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/CinemaDetailSheet.tsx) 新增「出品与发行」条、高对比浅底 Logo 徽标、内联厂牌作品墙（含「在片库中筛选」与「找资源」）及同厂牌相似推荐加权；[Library.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/Library.tsx) 在「更多筛选」新增「厂牌」筛选并支持搜索栏直搜厂牌。

### 2026-12-10 · 设备感知外部播放器、YouTube 预告片 153 修复、整季字幕一键配齐与内封/滑动字幕同步

- **设备感知外部播放器与 YouTube 错误 153 修复**：新增 [externalPlayers.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/lib/externalPlayers.ts) 与 [externalPlayers.test.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/lib/externalPlayers.test.ts)，自动识别 `Windows`、`iOS / iPadOS`、`macOS`、`Android`、`Linux` 并优先展示对应平台热门播放器（Windows：PotPlayer / VLC / 小幻影视 `rodelplayer://import?type=openlist...` / MPV / 弹弹play / 恒星播放器 / Fig Player；iOS：SenPlayer / Infuse / VidHub / Fileball / Outplayer / nPlayer / VLC；支持 `.m3u` 播放列表下载），同步接入 [CinemaDetailSheet.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/CinemaDetailSheet.tsx)、[VideoPlayer.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/VideoPlayer.tsx)、[Viewer.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/Viewer.tsx) 与 [AdultSheets.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/AdultSheets.tsx)；为 [CinemaDetailSheet.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/CinemaDetailSheet.tsx) 预告片 `<iframe>` 显式设置 `referrerPolicy="strict-origin-when-cross-origin"` 与 `origin` 参数，解决 `same-origin` 元标签导致的 YouTube 错误 153。
- **季别感知射手网搜索与整季一键配齐字幕**：[assrt.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/assrt.go) 新增 `SearchInDir`（结合目录季号检索并加权季包排序）、`MatchSeasonSubtitles`、`DownloadBatch`（单次解压多集）与 5 分钟包缓存，[tgvio_subtitles.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_subtitles.go) 与 [router.go](file:///root/.gemini/antigravity/scratch/115List/server/router.go) 新增 `POST /api/tgvio/subtitles/save-batch` 与 `POST /api/tgvio/subtitles/auto-season`；[subtitles.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/api/subtitles.ts) 与 [SubtitleSearch.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/SubtitleSearch.tsx) 接入「一键自动匹配整季字幕」、「替换已有同名字幕」开关及「一键下载全部 N 集到同目录」。
- **115 云端字幕、内封字幕探测与滑动播放实时同步**：[video.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/video.go)、[drivers/115/tgvio_video.go](file:///root/.gemini/antigravity/scratch/115List/drivers/115/tgvio_video.go)、[tgvio_video.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_video.go) 与 [router.go](file:///root/.gemini/antigravity/scratch/115List/server/router.go) 新增 115 云端字幕（`Pan115.CloudSubtitles`、`GET /tgvio/hls/:ticket/sub/:id`，经 `WaitLimit` 限速并 30 分钟缓存）与只读文件头的 `ffprobe` 内封字幕探测（`GET /api/tgvio/video/streams`、`GET /tgvio/hls/:ticket/embed-sub/:index`，严格限制本地或 `<= 600 MB` 远端提取）；[Subtitles.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/Subtitles.tsx) 与 [VideoPlayer.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/VideoPlayer.tsx) 修复 `AssLayer` 在 `seeked`/`canplay` 后的重新对齐，新增滑动进度条时的 `previewTime` 实时台词预览、`±5s / ±0.5s` 时间轴微调、图形内封字幕（如 PGS）提示及 [Menu.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/Menu.tsx) 高对比度磨砂菜单。

### 2026-12-11 · 修复单集字幕替换遗留旧错版、同名优先级倒置与缓存未刷新问题

- **单集保存替换与唯一回退命名**：[tgvio_subtitles.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_subtitles.go) 为 `TgvioSubtitlesSave` 接入 `replace_existing`（默认 `true`，强制刷新目录列表并清理同前缀旧字幕 `.chs&eng.ass` / `.assrt.ass` 等再统一转 UTF-8 写入）；当显式关闭替换时通过 `uniqueSubtitleFallbackName` 生成唯一 `.assrt-N` 回退名；批量与整季接口同步传 `Refresh: req.ReplaceExisting`；新增 [tgvio_subtitles_test.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_subtitles_test.go)。
- **前端轨道排序、缓存刷新与单视频记忆**：[subtitles.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/lib/subtitles.ts) 更新 `subtitlesFor` 同语言优先级（按 `modified` 时间戳与 `.assrt` 标记优先选用最新下载的字幕，同语言同格式重名自动区分 `· 新下载` / `#2`），新增 `rememberSubtitleTrack` / `rememberedSubtitleTrack` 并在 [VideoPlayer.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/VideoPlayer.tsx) 接入持久化与删轨回退；[Viewer.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/Viewer.tsx) 为字幕代理 URL 附加 `?v=size-modified` 防止 TanStack Query 命中陈旧缓存；同步补充 [subtitles.test.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/lib/subtitles.test.ts)。
- **单集入口支持整季配齐与当集文件置顶**：[subtitles.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/api/subtitles.ts) 新增 `isMatchingEpisodeFile` 并为 `save` 传入 `replace_existing`；[SubtitleSearch.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/SubtitleSearch.tsx) 在 `isDir=false`（播放器内「在线搜索字幕…」）时亦加载同目录剧集列表并开放整季一键配齐，并在多集字幕包内将当前集匹配文件置顶标注「匹配当前集」；更新 [SubtitleSearch.test.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/SubtitleSearch.test.tsx)。

### 2026-12-12 · 影视库精选与自动更新

- LibrarySpotlight 使用片库现有剧照、GSAP 和 ScrollTrigger。手势、键盘和按钮切换，精简动效模式关闭视差。分镜与浏览器记录在 docs/library。
- Library 页面显示时按 30 秒更新，超过 1000 部改为 60 秒，播放时暂停定时更新。资源保存、海报修正和整理命名后通过 librarySync 刷新相关缓存。数据来自片库索引，不主动扫描网盘。

### 2026-12-12 · 电影和剧集详情重构

- CinemaDetailSheet 统一播放区与剧照，支持选择电影版本、展开简介和观看进度。预告在播放区下方展开。外部播放、字幕和内置播放共用当前文件。
- CinemaEpisodes 每 12 集分段，支持未看完和缺集筛选。剧集优先显示当前集时长。缺少日期也可以主动搜索，未来播出的集数保留禁用态。
- GSAP 入场时间线随详情切换清理，支持精简动效。浏览器验收见 docs/library/details.md。

### 2026-12-12 · 播放器与私密片库

- VideoPlayer 与 Viewer 同步上下控制栏，手机竖屏采用全视口舞台。加入 10 秒快进快退、数字键百分比定位、按倍速计算剩余时间和暂停进度环。控制栏高度驱动字幕、跳过片头和下一集位置。
- AdultLibrary 将观看状态和属性筛选分开。提供网格、横滑、演员视图切换，封面隐藏仅针对长视频浏览区。上锁立即清除本地令牌，旧请求完成后不影响后续解锁。
- Chromium 使用模拟数据和本地 WebM 验收 320×844、390×844、844×390、1440×880。覆盖上锁、隐藏封面、搜索与筛选、拖动定位、锁屏、倍速和横屏菜单。未访问真实私密媒体，未验证真机投屏。

### 2026-12-12 · 私密长视频续播与书签体验

- 私密片库卡片直接播放，详情支持从头播放、按时间跳转和书签。保留纯数字按分钟解析，支持中文冒号，显式零秒优先于续播。进度超过 15 秒且未到 90% 才续播。
- 播放目标仅在当前页面内存传递一次，上锁时清空。按影片隔离详情状态，获取播放目标失败保留详情，关闭或切换后忽略过期请求。
- 播放器在卸载前读取最终进度，同路径串行写入。播放器新增书签不覆盖附近备注。回归检查用模拟接口与测试视频，禁止在测试材料中保存真实私密路径。

### 2026-12-12 · 私密短视频队列与播放控制

- 退出短视频播放器时仅在本次分区会话保留播放位置和队列顺序。按 shortIdentity 对照最新列表，跳过已移除或已替换的视频。续播栏支持继续、从头和移除，离开分区或 pagehide 清除。
- 页面隐藏时暂停，返回后手动继续。暂停时对至少 10 秒的短视频提供前后 5 秒跳转，清屏模式隐藏。切换视频清理延迟手势，弹层或输入框避免触发全局切片快捷键。
- 使用模拟短视频接口和测试视频验证筛选后续播、手势切换、后台暂停、进度跳转与清除。生产检查包含 shorts 和 AdultLibrary 资源摘要。

### 2026-12-12 · 私密短视频推荐、隐私和队列

- 短视频推荐只在当前筛选范围内排序，按完整有效摘要组合去重，偏好基于收藏标签、已看记录及本次分区内播放信号。省流模式禁用邻片预热与独立预览流。
- 短视频隐藏页面立即遮挡和暂停，默认后台 60 秒上锁，恢复前按时间复查。无痕模式不写已看、续播及推荐反馈，用户主动操作仍保存。
- 私密短视频索引新增可选 folders 字段，沿用解锁后的 shorts/batch 入口增减成员，重扫保留收藏夹。移出播放队列只影响当前会话，可撤销上一步，不删除文件。
- 浏览器使用模拟接口和合成 HLS、WebM 片源验证，覆盖 320、390、1440 像素宽度。移动浏览器若限制音量设置，使用设备音量键。

### 2026-12-13 · 私密长视频队列和隐私

- 片库按筛选、类型、演员、收藏与观看状态推荐，同番号只在推荐中分组，不更改文件。新增解锁后可用的 adult/folder 接口，在长视频索引内保留独立收藏夹。
- 片单按本次分区会话维护，自动连播默认关闭。开启后仅为队列下一部预热，进度按影片分别恢复。同目录文件仍参与字幕匹配，私密播放入口不再自动切换到相邻文件。
- 共用短视频的遮挡和锁定机制，分别配置后台锁定时间。长视频无痕播放跳过周期、暂停、结束和退出进度写入。分镜缺失时按需解码预览，节流或无痕时不发起额外预览流。
- 用模拟片库和测试视频检查 320、390、1440 像素宽度，覆盖恢复、拖动、手势、队列排序、换片、无痕、锁定。普通文件和公开影视库保持原入口。

### 2026-12-13 · 私密手势调整

- 私密长视频和短视频均取消右侧竖滑调音量，保留左侧亮度手势、音量控件与静音。短视频右侧竖滑沿用正常切片。

### 2026-12-13 · 私密短视频连续滑动

- 上下滑动直接跟随触点，松手用 transform 动画。再次触摸时先完成已确认的换片，忽略延迟回调。短距离滑动、停顿和反向拖回按最终运动判定，右侧竖滑不调音量。
- 390 像素宽的模拟触控连续三次上滑从第 1 条到第 4 条，再三次下滑回到第 1 条。

### 2026-12-13 · 片库增量同步、版本化字幕保留、播放诊断与短视频双槽接力审计修复

- **片库增量版本同步与剧集进度分母**：新增 [tgvio_library_sync.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_library_sync.go) 与 [tgvio_library_sync_test.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_library_sync_test.go)，`GET /api/tgvio/library?sync=1` 支持按权限/档案隔离的 `revision` / `since` 增量返回；[series.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/series.go) 与 [progress.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/lib/progress.ts) 接入 `CachedEpisodeCounts` 按正则剧季总集数精确统计观看进度，避免多副本或特别篇虚高。
- **版本化字幕保留与外部播放选轨对齐**：[tgvio_subtitles.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_subtitles.go) 改为无破坏性 `.assrt-r<nano>-<size>` 版本化写入并通过 [subtitles.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/lib/subtitles.ts) 校验完整性与优先选用最新完整版本；本次审计同步修复 [tgvio_library_extra.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_library_extra.go)（`pickSubtitleEntry` 支持 `.assrt-r` 版本排序、大小完整性校验与双语/简繁优先级，补充 [tgvio_external_subtitle_test.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_external_subtitle_test.go)）。
- **播放诊断、上传合并刷新与双槽接力审计修复**：修复 [playbackHealth.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/lib/playbackHealth.ts) `preloadLevel` 类型声明导致的 `TS2345` 构建失败；将 [uploadRefresh.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/lib/uploadRefresh.ts) 接入 [App.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/App.tsx) 避免多目录上传刷新互相覆盖；为 [shortStandby.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/lib/shortStandby.ts) 与 [ShortsFeed.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/ShortsFeed.tsx) 补充 `matches()` 防快滑错片并固定 `[0, 1]` `<video>` DOM 顺序；补全 [AdultLibrary.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/AdultLibrary.tsx) 卸载时私有查询缓存清理；优化 [PlaybackDiagnostics.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/PlaybackDiagnostics.tsx) 预解码首帧计时并移除禁用破折号。


### 2026-12-13 · 台词听声对轴与写盘、入库自动配字幕与消息推送、想看4K蹲守、虚拟STRM挂载及空间洞察

- **台词时间轴抽屉与听声点句对轴**：[subtitles.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/lib/subtitles.ts) 新增 `parseTranscriptCues` 与 `shiftSubtitleContent`（支持 SRT / WebVTT / ASS 正负平移并保留特效标签），[playerPrefs.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/lib/playerPrefs.ts) 将字幕延迟范围放宽至 `[-600, 600]` 秒并支持单视频覆盖；[Subtitles.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/Subtitles.tsx)、[VideoPlayer.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/VideoPlayer.tsx) 与 [Viewer.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/Viewer.tsx) 新增 `TranscriptDrawer`（台词搜索、点击跳播、「对齐此刻」与「写入网盘字幕」），[tgvio_subtitles.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_subtitles.go) 在 `replace_existing` 写盘前剥离旧 `.assrt-r` 后缀避免重复拼接。
- **入库自动配字幕与手机消息推送**：新增 [notify.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/notify.go)（写后隐藏密钥、SSRF 拦截、Bark / Telegram / 飞书 / 钉钉 / 通用 Webhook）与 [tgvio_notify.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_notify.go)，接入 [tgvio_autoorganize.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_autoorganize.go)（新片整理完成自动配齐中文字幕 + 推送通知，严格跳过私密目录）及 30 分钟周期 115 状态异常预警，并在 [PosterSettings.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/manage/PosterSettings.tsx) 提供配置与测试入口。
- **想看自动蹲守与 4K 洗版订阅**：[tgvio_watchlist.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_watchlist.go) 与新增 [tgvio_watchlist_radar.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_watchlist_radar.go) 实现 `any` / `4k` / `4k_cnsub` 自动巡检（优先已验活 115 秒存分享，其次高健康度磁力离线，命中后推送通知），接入 [Library.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/Library.tsx) 想看栏、[CinemaDetailSheet.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/CinemaDetailSheet.tsx)「订阅 4K 洗版」与 [ResourceFinder.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/ResourceFinder.tsx)「想看并自动蹲守」。
- **零 115 请求虚拟 STRM WebDAV 媒体树**：[tmdb.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/tmdb.go) 新增 `CachedImage` 纯本地读取，[tgvio_strm_dav.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_strm_dav.go) 与 [webdav.go](file:///root/.gemini/antigravity/scratch/115List/server/webdav.go) 在 `/dav/@strm/` 暴露只读虚拟目录树（`.strm` + `.nfo` + 本地缓存 `poster.jpg` + 外挂字幕），[LibraryStrmSheet.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/LibraryStrmSheet.tsx) 新增一键复制挂载地址卡片。
- **观影足迹回顾与多版本空间瘦身**：新增 [tgvio_library_insights.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_library_insights.go)（`GET /api/tgvio/library/insights`，零 115 请求统计观影时长、完播、偏好题材/厂牌、半途搁置与片内/跨目录多版本体积对比及推荐保留）与 [LibraryInsightsSheet.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/LibraryInsightsSheet.tsx)，接入 [Library.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/Library.tsx) 与 [Palette.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/Palette.tsx)。

### 2026-12-14 · 小幻 OpenList 播放兼容
- 登录用户通过 fs/get 读取 115 视频时，针对无 Origin 且无 UA 或标识为 RodelPlayer 的客户端签发独立临时代理地址。仅保存文件身份和路径，最多 4096 条，6 小时有效。网页、WebDAV 和其他驱动维持原有路径。
- 原画经服务器转发，绑定取链的 UA 与 Cookie，透传 Range，遇到上游拒绝仅额外尝试一次，按分钟合并刷新。发布时检查 /tgvio/relay/ 活跃请求。

### 2026-12-14 · 苹果工作流影视详情页玻璃下拉重构与 B 站风网页播放器升级

- **自定义 Apple 玻璃下拉组件与详情页重构**：[Menu.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/Menu.tsx) 新增 `tone="dark"` 深色玻璃材质、右对齐与最大高度限制；[Select.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/Select.tsx) 支持 `stage` / `pill` 变体与富选项提示；[CinemaDetailSheet.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/CinemaDetailSheet.tsx)、[CinemaEpisodes.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/CinemaEpisodes.tsx)、[cinema-detail.css](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/styles/cinema-detail.css)、[Library.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/Library.tsx)、[SubtitleSearch.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/SubtitleSearch.tsx) 与 [ResourceFinder.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/ResourceFinder.tsx) 全面替换原生 `<select>`，修复详情页两栏网格导致右侧按钮裁切的问题并将「更多」改为锚定暗玻璃菜单，剧集卡片升级为 16:9 宽屏缩略图。
- **网页播放器防误触关闭与 B 站风交互升级**：[Viewer.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/Viewer.tsx) 禁止点击或滚轮操作视频/音频/原盘背景黑边关闭或切走播放，新增 `网页全屏`（`W` / `T`、`Escape` 优先退出网页全屏）与同目录剧集清单；[VideoPlayer.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/VideoPlayer.tsx) 与 [playback.css](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/styles/playback.css) 重构为 B 站风单行底栏、悬停打开清晰度/倍速/竖向音量胶囊、内嵌悬浮「选集」抽屉、隐藏控件时底部 2px 微进度条、防抖单双击切换全屏、滚轮调音量及长按右方向键 3 倍速快进。
- **自动化检查与两轮浏览器实测**：`go test ./...`、`cd tgvio-web && npm run check`（62 文件 / 304 测试）与 `impeccable detect --json --changed` 全部通过；Playwright 实测 1440px（浅色/深色）与 390px 两轮截图并修复手机端按钮折行与下拉定位细节。

### 2026-12-14 · 全栈内置弹幕系统：多源免配置匹配、60fps Canvas 引擎、高能进度曲线与家庭互动弹幕

- **多源免配置弹幕后端（零 115 请求）**：[tmdb.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/tmdb.go) 新增只读 `CachedPosterForPath`；新增 [danmaku.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/danmaku.go) 与 [tgvio_danmaku.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_danmaku.go)（含 [danmaku_test.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/danmaku_test.go)、[tgvio_danmaku_test.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_danmaku_test.go)），支持内置 B 站番剧/影视搜索与 `BV`/`ep`/`ss`/`cid` 直连解析（兼容 raw/gzip/deflate XML）、官方弹弹play v2 签名接口及开源 `danmu_api` 聚合源（含 SSRF 校验），结果缓存于 `data/tgvio/danmaku/`。私密/加密目录与无痕模式强制禁用外网匹配与共享弹幕写入。
- **60fps HiDPI Canvas 引擎、高能进度曲线与底栏集成**：[danmaku.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/lib/danmaku.ts)（含 [danmaku.test.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/lib/danmaku.test.ts)）实现 XML/JSON 解析、6 秒窗口刷屏合并（`×N`）、密度上限、关键词/模式过滤与 72 桶平滑高能密度曲线；[Danmaku.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/Danmaku.tsx) 提供离屏描边缓存与 $O(1)$ 轨道防重叠 Canvas 2D 渲染器、B 站风弹幕设置面板（区域/防挡字幕/透明度/字号/速度/时间轴微调/换源/导入本地文件）与轻量发弹幕输入框；[Viewer.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/Viewer.tsx)、[VideoPlayer.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/VideoPlayer.tsx) 与 [PosterSettings.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/manage/PosterSettings.tsx) 完成同目录 `.xml` 识别、进度条「高能」曲线、`D` 快捷键与管理页配置测试集成。
- **自动化验证与浏览器验收**：`go test ./...`、`cd tgvio-web && npm run check`（63 文件 / 307 测试）与 `impeccable detect --json --changed` 全部通过；Playwright 两轮验收覆盖 `1440px` 与 `390px` 下的 Canvas 弹幕渲染、高能进度曲线、即时发弹幕、弹幕设置面板与管理页配置。

### 2026-12-14 · 内置多平台弹幕聚合（B站360穿透/人人美剧/爱奇艺/腾讯/弹弹play）与海外节点适配

- **海外 VPS 零结果根因与多平台原生扩展**：解决海外节点直连 B 站 `search/type` 番剧/影视结果被地域隐藏导致免配置匹配全部落空的问题，在 [danmaku.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/danmaku.go) 中新增并行多源检索：360影视聚合穿透 B 站 PGC（`ep`/`ss`）+ WBI 签名与手动 `bili_ugc`（`BV`）兜底、人人视频（`renren`，覆盖美剧如《嗜血法医》）、爱奇艺（`iqiyi` zlib XML）、腾讯视频（`tencent` 分段弹幕）与弹弹play社区镜像（`dandan_mirror`），并保留 `OPENLIST_TGVIO_DANMAKU_LOCAL_URL` 回环聚合侧车支持与 `CustomAPIURL` SSRF 校验。
- **片名季号清洗、严格匹配门禁与日志可观测性**：[tmdb.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/tmdb.go) 将 `CachedPosterForPath` 扩展至 3 级祖先目录；[danmaku.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/danmaku.go) 新增 `StripSeasonSuffix`（剥离 `"第 X 季"` 而不误伤 `"沙丘2"` 续集编号）、电影早期返回、`extractEpisodeNum` 严格集号识别、0 重叠标题与跨季硬过滤及 0 弹幕候选自动回退（且不缓存空结果）；[tgvio_danmaku.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_danmaku.go) 在隐私目录隔离检查之后补充 `[danmaku] match/search` 摘要日志，[Danmaku.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/Danmaku.tsx) 与 [PosterSettings.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/manage/PosterSettings.tsx) 补充平台来源标签与一键全网/B站解说搜索入口。

### 2026-12-15 · 普通影视库 iPad 与手机默认全屏、手机默认横屏及触屏字幕防遮挡优化

- **普通影视库专属默认全屏与手机默认横屏**：[useMedia.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/hooks/useMedia.ts) 新增 `useIsCoarsePointer` 与 `touchFormFactor`（结合 `(hover: hover) and (pointer: fine)` 区分触屏平板/手机与桌面浏览器）；[Viewer.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/Viewer.tsx) 与 [VideoPlayer.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/VideoPlayer.tsx) 仅针对普通影视库视频（排除私密/成人/加密目录，且自动跳过竖屏视频）在 iPad 与手机端默认铺满全屏（无黑边圆角），并在竖屏手机端自动启用 90 度横屏舞台（物理横持或竖屏视频时自动回正，顶部 `<` 支持一键退出播放）。
- **iPad 触屏底栏防溢出、ASS 字幕防遮挡与弹窗高度适配**：[VideoPlayer.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/VideoPlayer.tsx) 将悬停弹窗判断由 `isMobile` 改为 `!canHover` 修复 iPad 点按双重切换，触屏端隐藏桌面专属「网页全屏」并统一底部全屏按钮；[Danmaku.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/Danmaku.tsx) 与 [playback.css](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/styles/playback.css) 将行内弹幕输入框收口至 `@container (min-width: 1160px)` 并自动收纳进 `弹` 面板，避免 iPad 端「倍速」竖排折行与全屏按钮裁切；[Subtitles.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/Subtitles.tsx) 为 `AssLayer` 接入控制栏抬升避让并同步约束手机横屏弹窗最大高度 `calc(100cqh - 76px)`。

### 2026-12-15 · 零延迟雪碧图拖拽缩略图、普通播放器左手亮度手势、缓冲动画与同剧合并

- **服务端两段式雪碧图与前端预解码**：新增 [video_storyboard.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/video_storyboard.go)（含 [video_storyboard_test.go](file:///root/.gemini/antigravity/scratch/115List/internal/tgvio/video_storyboard_test.go)），在不增加任何 115 目录请求的前提下复用最低码率云端 HLS `.ts` 分片 Range 请求（并发上限 3、优先读前 640 KB），在打开播放时立即后台生成 12 帧粗扫雪碧图并渐进补全为 36 帧完整雪碧图，缓存于 `data/tgvio/video_storyboards/` 并接入 [tgvio_cache_admin.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_cache_admin.go)；[tgvio_video.go](file:///root/.gemini/antigravity/scratch/115List/server/handles/tgvio_video.go) 与 [router.go](file:///root/.gemini/antigravity/scratch/115List/server/router.go) 新增 `/api/tgvio/video/storyboard` 与 `/tgvio/hls/:ticket/storyboard/:file`；[VideoPlayer.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/VideoPlayer.tsx) 预解码并锁定雪碧图贴图（直连原画视频由离屏 `<canvas>` 预生成 4×4 雪碧图），保证拖拽或横滑选时 0ms 即时出图。
- **普通播放器手势与高对比缓冲动画**：[VideoPlayer.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/VideoPlayer.tsx) 与 [playerPrefs.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/lib/playerPrefs.ts) 移除左滑调亮度的 `privateSession` 限制并接入居中「画面亮度」磨砂 HUD 与设置滑块，明确禁用右侧上下滑调音量；使用 `mapRotatedDelta` 修复 90 度横屏手势轴向与快速甩指丢失进度的问题，并解除底栏渐变空区的触摸拦截；新增 `<video>` `seeking`/`seeked` 状态跟踪，以高对比磨砂胶囊即时展示 `.loader-bars` 缓冲动画。
- **继续观看同剧合并**：[progress.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/lib/progress.ts)（含 [progress.test.ts](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/lib/progress.test.ts)）、[Library.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/pages/Library.tsx)、[ShareLibrary.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/ShareLibrary.tsx) 与 [Cinema.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/Cinema.tsx) 按剧集归并同剧多集未看完进度为单张卡片（展示最新一集，保留不同电影独立卡片，移除单卡时同步清理该剧已合并进度并支持撤销）。
- **WebKit 跳转缓冲浮层自清与双击步长调整**：[VideoPlayer.tsx](file:///root/.gemini/antigravity/scratch/115List/tgvio-web/src/components/VideoPlayer.tsx) 补充 `onTimeUpdate` 真实时钟推进清理、`onCanPlayThrough` 以及 250ms `readyState` 看门狗，解决 iPadOS/iOS 原生 HLS 跳转后偶发漏发 `seeked` 导致「正在跳转缓冲」浮层滞留的问题；同时将触屏左右双击快进/快退步长统一调整为 `5s`。
