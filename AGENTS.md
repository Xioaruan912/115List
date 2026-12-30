# ppeelist 开发规范

本仓库采用多级 `AGENTS.md` 协同开发体系。根文件保留全局与长期规则，各子目录按职责维护作用域规范；未获维护者明确要求，不删除既有安全与交付约束。交接记录按月追加，旧记录只用于追溯。

## 必须遵守的收尾准则

所有协作者都必须以用户目标和实际验收结果为准。已有功能稳定好用、满足需求且约定的检查通过，就停止扩展并交付。不得为了凑数量、展示工作量或追求假设中的完美，强行找 bug、增加功能、改界面或顺手重构。专项检查没有发现问题时，如实记录并保留原状。

只修有复现、日志或明确代码证据支持的问题。未证实的猜测不能作为修改依据。仍有真实故障、明确要求或必要的测试、复查、发布未完成时，继续完成这些工作，不能用本准则跳过验收。

## 按功能叶子开发

1. 开工先看 [协作告知](AI-COLLAB.md) 和双方日志，核对 Git 后运行 `python3 ppeelist/features.py board`。在[功能树](FEATURES.md)按用户动作定位到 `编号/动作`，如 `SUB-04/对齐此刻`。可用 `python3 ppeelist/features.py find 字幕` 查找。不要只用组件名派工。
2. 改动前在自己的日志登记主叶子、关联叶子、设备 × 空间、类型 × 层级、文件和排除项。跟进沿用原任务号，写明复现、验证、风险和复查结论。相同文件或公共契约先协调，提交前再查一次。
3. 变更功能同步维护分册、代码入口和最低验收点。关键行为做正向、异常、相邻不变场景回归。功能树负责定位，下面的隔离、权限和交付要求仍然有效。规则、索引和开发日志本身归 OPS-02 或 OPS-05。
4. 按[送审规则](AI-COLLAB.md)分开记录开发与验收。看板优先处理「发现问题」与发给自己的「待复查」，按任务号、对方提交版本逐项回复。开发者的「完成」只表示交付。新提交必须重新复查，不能沿用旧签字。
5. 新事件完整填写七列，动作和仓库相对文件名用顿号分隔。提交前暂存本次文件及本人的日志，执行 `python3 -B ppeelist/features.py gate`。提交钩子检查暂存内容，CI 按提交复核。对照共享入口提醒检查同一动作在其他设备、空间和类型上的影响。

## 多级 AGENTS.md 与按任务阅读

- **全局前端工作区**：改前端页面、状态、存储与接口先读 [前端 AGENTS.md](ppeelist-web/AGENTS.md) 与 [ppeelist-web 代码地图](ppeelist-web/README.md)。新页面、组件、UI 改版和视觉打磨须读 [前端规范](docs/frontend-workflow.md)，依次执行 `ui-ux-pro-max`、`frontend-design`、真实浏览器验收、`impeccable`。展示页和动效 README 按其中的苹果工作流分级。纯业务逻辑跳过设计流程。
- **播放器工作区**：改播放器、手势、亮度或设备适配先读 [播放器 AGENTS.md](ppeelist-web/src/player/AGENTS.md)，严格按设备（`pc` / `ipad` / `phone`）与媒体空间（`ordinary` / `private-long` / `private-short`）隔离开发。
- **影视库隔离架构**：改影视库识别、层级分类、缓存索引与详情展示先读 [后端影视库 AGENTS.md](internal/ppeelist/media/AGENTS.md) 与 [前端影视库 AGENTS.md](ppeelist-web/src/media/AGENTS.md)，严格遵守媒体类型 × 内容层级 × 公共能力隔离边界。
- **后端核心与兼容**：改 `internal/ppeelist/`、`server/handles/ppeelist_*.go`、`drivers/115/` 先读 [后端 AGENTS.md](internal/ppeelist/AGENTS.md)。接口与构建见 [技术说明](ppeelist/README.md)，发布前看 [核对清单](docs/ppeelist-release-checklist.md)。
- **自动整理与智能补集**涉及缺集检测、资源准入、下载完成、目录布局、后台扫描、整理计划、校验、撤销、追番或任务中心时，先读[整理协作规范](internal/ppeelist/organize/AGENTS.md)。普通媒体识别、设备渲染和私密空间仍分别遵循各自作用域。
- **排查旧问题**时按需检索 [月度记录](docs/handover/)，再对照当前实现与测试。例如 `git grep -n -E '^### .*字幕' -- docs/handover/`。

## 多 Agent 协作与结构保护

- 开始前核对分支、最新提交和工作区差异。说明本次影响的设备 × 播放空间、媒体类型 × 内容层级，不涉及的维度不改。按实际调用链读子规范，组件、页面、接口和样式等外部入口同样适用。
- 只暂存本任务的文件或改动块。并行工作时给共享文件指定一位整合者，提交前复查差异，保留他人未提交改动。不得覆盖、清理或顺带发布其他任务的修改。
- 专属行为留在对应目录，共用能力提到共享层，由入口传入参数。禁止跨设备、跨空间、跨影视类型直接借用内部实现，也不能通过重导出或全局样式绕过。改共享层时验证所有受影响的入口及至少一个应保持原样的相邻场景。
- 结构变更需同步维护入口、子规范和回归测试。未明确要求调整架构时，不合并工作区、不删除隔离测试、不靠扩大例外、跳过检查或修改测试预期来消除失败。其他工具的规则文件只链接到本规范。
- 前端依赖就绪后运行 `bash ppeelist/check-boundaries.sh` 快速检查（并自动启用 `.githooks/pre-commit` 本地提交门禁）。它检查直接依赖、样式作用域和关键分发入口，行为与隐私仍按子规范验收。完整交付检查见下文。

## 权限、隐私与数据安全

- 新登录入口调用 `common.GenerateToken(user, c)`，会话持久化至 `data/ppeelist/sessions.json`（由 `ppeelist.DataDir` 自动兼容迁移旧 `data/tgvio/`）。用户路径用 `JoinPath` / `ShowPath` 转换，禁止拼接 `BasePath`。保留管理员 WebDAV 免密权限，网页目录密码由 `ppeelist_admin_folder_password`（兼容读取 `tgvio_admin_folder_password`）控制。
- 服务端按档案校验目录、分类和写权限，隔离进度、片单和增量缓存。子档案禁入私密空间，不触发 Trakt。
- 私密和加密内容不得出现在普通搜索、继续观看或锁屏详情。私密、加密和无痕播放禁用外网弹幕匹配和共享弹幕写入。无痕不自动记进度。测试使用合成媒体，不记录真实私密路径。
- 合并去重先验证内容与删除权限，不能只凭文件名或大小删除。不确定时保留两份。后台整理、归组与撤销遇同名目录不自动合并。
- 大文件分块存入 `data/ppeelist/staged`，不用重启清空的 `temp`。上传成功前保留暂存和恢复记录。

## 115、媒体与缓存

- 避免额外列目录。悬停只预取未缓存目录，每次最多请求一个。文件夹封面（`ppeelist-web/src/hooks/useCover.ts`）只排队可见项，单并发，缓存 30 分钟。
- TMDB 海报请求限 4 次/秒（`internal/ppeelist/tmdb.go`）。`data/ppeelist/media_index.json` 是路径索引，`posters.json` 为兼容快照，`tmdb_token` 单独保管。整理命名先预览再逐条执行，改名通过 `TMDB.Renamed` / `RenamedDir` 同步记录。
- 缩略图由服务端单队列限速截帧缓存。网页播放优先 115 云端 HLS（`/api/ppeelist/video`、`/ppeelist/hls/`，同时保留 `/tgvio/` 兼容别名），不向浏览器暴露网盘直链。小幻中转透传 Range，上游 Cookie 留在服务端。字幕按版本保留，选轨校验版本完整性。
- 115 分享提取码保留大小写。找资源遇 Cloudflare 人机验证，引导「浏览器打开」后粘贴磁力或用书签送回，禁止服务端绕过验证。
- Cloudflare 后的 HTML 用 `no-cache`，`/api` 用 `no-store`，缺失静态资源返回 404（`server/static/ppeelist_cache.go`）。保留最近 6 次构建的哈希资源。

## 检查与交付

只在 `main` 开发并推送到 `origin`。使用 Conventional Commits，标题为祈使语气的 `type(scope): subject`。类型限 `feat`、`fix`、`refactor`、`perf`、`docs`、`style`、`test`、`build`、`ci`、`chore`、`revert`。正文用简短列表如实记录变更，不虚构验证结果或共同作者。

在仓库根目录运行检查。最后一步要求已提交本地改动且工作区干净，默认会重新执行 `npm ci` 和 `npm run check`。

```sh
go test ./...
(cd ppeelist-web && npm run check)
bash ppeelist/build_test.sh
bash ppeelist/build.sh
```

1. 代码变更在本地完成全量检查、构建和真实浏览器验收（桌面 1440px、移动 390px）。全部通过后自动推送并部署，无需再次确认。线上配置、凭据和数据库严禁入库。
2. 生产机 `root@199.47.242.40` 使用 `~/.ssh/tgvio_hostdzire_ed25519`。切换前确认没有活跃播放，检查范围包括 `/ppeelist/hls/`、`/ppeelist/relay/` 与旧别名 `/tgvio/hls/`、`/tgvio/relay/`。保留 `/root/backup/` 既有备份，将 `/opt/openlist/openlist` 备份为同目录的 `openlist.previous`。
3. 切换重启后验证本机 `http://127.0.0.1:5244/api/ping` 和公网 `https://file.722225.xyz`，同时确认两端 `/ping` 返回 `pong`。异常时自动回滚至 `openlist.previous` 并复查。

## 交接

只在 `docs/handover/YYYY-MM.md` 末尾按时间追加，不回写旧条目。新月份参照上月文件头创建。用 `### YYYY-MM-DD · 简短标题`，简述后续维护需要知道的决定、验证或遗留问题。源码链接用仓库内相对路径，提交明细留给 Git。
