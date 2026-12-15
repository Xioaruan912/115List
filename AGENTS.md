# 115List 开发规范

根文件只保留长期规则。未经维护者明确要求，不覆盖、删除或改写既有规范。交接记录按月追加，旧记录只用于追溯。

## 按任务阅读

- **前端开发**先看 [tgvio-web 代码地图](tgvio-web/README.md)。新页面、组件、UI 改版和视觉打磨须读[前端规范](docs/frontend-workflow.md)，依次执行 `ui-ux-pro-max`、`frontend-design`、真实浏览器验收、`impeccable`。展示页和动效 README 按其中的苹果工作流分级。纯业务逻辑跳过设计流程。
- **后端开发**从 `server/handles/`（接口）、`internal/tgvio/`（业务）和 `drivers/115/`（网盘）定位。接口与构建见[技术说明](tgvio/README.md)，发布前看[核对清单](docs/ppee-release-checklist.md)。
- **排查旧问题**时按需检索[月度记录](docs/handover/)，再对照当前实现与测试。例如 `git grep -n -E '^### .*字幕' -- docs/handover/`。

## 权限、隐私与数据安全

- 新登录入口调用 `common.GenerateToken(user, c)`，会话持久化至 `data/tgvio/sessions.json`。用户路径用 `JoinPath` / `ShowPath` 转换，禁止拼接 `BasePath`。保留管理员 WebDAV 免密权限，网页目录密码由 `tgvio_admin_folder_password` 控制。
- 服务端按档案校验目录、分类和写权限，隔离进度、片单和增量缓存。子档案禁入私密空间，不触发 Trakt。
- 私密和加密内容不得出现在普通搜索、继续观看或锁屏详情。私密、加密和无痕播放禁用外网弹幕匹配和共享弹幕写入。无痕不自动记进度。测试使用合成媒体，不记录真实私密路径。
- 合并去重先验证内容与删除权限，不能只凭文件名或大小删除。不确定时保留两份。后台整理、归组与撤销遇同名目录不自动合并。
- 大文件分块存入 `data/tgvio/staged`，不用重启清空的 `temp`。上传成功前保留暂存和恢复记录。

## 115、媒体与缓存

- 避免额外列目录。悬停只预取未缓存目录，每次最多请求一个。文件夹封面（`tgvio-web/src/hooks/useCover.ts`）只排队可见项，单并发，缓存 30 分钟。
- TMDB 海报请求限 4 次/秒（`internal/tgvio/tmdb.go`）。记录和令牌分别存于 `data/tgvio/posters.json`、`data/tgvio/tmdb_token`。整理命名先预览再逐条执行，改名通过 `TMDB.Renamed` / `RenamedDir` 同步记录。
- 缩略图由服务端单队列限速截帧缓存。网页播放优先 115 云端 HLS（`/api/tgvio/video`、`/tgvio/hls/`），不向浏览器暴露网盘直链。小幻中转透传 Range，上游 Cookie 留在服务端。字幕按版本保留，选轨校验版本完整性。
- 115 分享提取码保留大小写。找资源遇 Cloudflare 人机验证，引导「浏览器打开」后粘贴磁力或用书签送回，禁止服务端绕过验证。
- Cloudflare 后的 HTML 用 `no-cache`，`/api` 用 `no-store`，缺失静态资源返回 404（`server/static/tgvio_cache.go`）。保留最近 6 次构建的哈希资源。

## 检查与交付

只在 `main` 开发并推送到 `origin`。使用 Conventional Commits，标题为祈使语气的 `type(scope): subject`。类型限 `feat`、`fix`、`refactor`、`perf`、`docs`、`style`、`test`、`build`、`ci`、`chore`、`revert`。正文用简短列表如实记录变更，不虚构验证结果或共同作者。

在仓库根目录运行检查。最后一步要求已提交本地改动且工作区干净，默认会重新执行 `npm ci` 和 `npm run check`。

```sh
go test ./...
(cd tgvio-web && npm run check)
bash tgvio/build_test.sh
bash tgvio/build.sh
```

1. 代码变更在本地完成全量检查、构建和真实浏览器验收（桌面 1440px、移动 390px）。全部通过后自动推送并部署，无需再次确认。线上配置、凭据和数据库严禁入库。
2. 生产机 `root@199.47.242.40` 使用 `~/.ssh/tgvio_hostdzire_ed25519`。切换前确认没有活跃播放，检查范围包括 `/tgvio/hls/` 和 `/tgvio/relay/`。保留 `/root/backup/` 既有备份，将 `/opt/openlist/openlist` 备份为同目录的 `openlist.previous`。
3. 切换重启后验证本机 `http://127.0.0.1:5244/api/ping` 和公网 `https://file.722225.xyz`，同时确认两端 `/ping` 返回 `pong`。异常时自动回滚至 `openlist.previous` 并复查。

## 交接

只在 `docs/handover/YYYY-MM.md` 末尾按时间追加，不回写旧条目。新月份参照上月文件头创建。用 `### YYYY-MM-DD · 简短标题`，简述后续维护需要知道的决定、验证或遗留问题。源码链接用仓库内相对路径，提交明细留给 Git。
