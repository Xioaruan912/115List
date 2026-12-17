# internal/ppeelist 后端规范

本目录及 `server/handles/ppeelist_*.go`、`drivers/115/ppeelist_*.go` 负责 `ppeelist` 媒体库、云转码、私密空间、追番、整理与安全策略。

## 兼容与数据安全红线

1. **数据目录统一走 `DataDir`**：任何磁盘文件/缓存路径必须调用 `ppeelist.DataDir(base, ...)`（见 [datadir.go](datadir.go)），禁止硬编码 `filepath.Join(base, "tgvio", ...)` 或绕过旧 `data/tgvio/` 自动迁移与软链兼容逻辑。
2. **双路由与鉴权兼容**：新增或调整 `/api/ppeelist/...`、`/api/admin/ppeelist/...`、`/ppeelist/...` 接口时，必须同步在 [router.go](../../server/router.go) 与 [auth.go](../../server/middlewares/auth.go) 保持 `/tgvio/` 兼容别名与一致的档案/私密鉴权；后台守护协程（`StartPpeelistAutoOrganize`、`StartPpeelistStagedRecovery`、`StartShortsAutoWarm`）只允许在路由循环外启动一次。
3. **环境变量与设置项**：环境变量通过 `ppeelist.Env(...)` 按 `PPEELIST_*` -> `OPENLIST_*` -> `TGVIO_*` 顺序读取；管理员目录密码设置以 `ppeelist_admin_folder_password` 为主并兼容旧 `tgvio_admin_folder_password`；Trakt 默认回调保留 `https://file.722225.xyz/api/tgvio/trakt/callback` 以避免既有 OAuth 应用校验失败。
4. **115 与安全约束**：115 接口限速 4 次/秒，TMDB 海报限速 4 次/秒；去重与合并必须校验内容与删除权限；不向浏览器暴露 115 直链或私密敏感信息。

## 普通影视库

修改 `tmdb.go`、`media_identity.go`、`reconcile_bridge.go`、`rename*.go` 或处理海报、入库和整理的服务端接口时，先读[影视库隔离规范](media/AGENTS.md)。HTTP 层校验权限和真实路径，识别与整理规则留在领域模块。涉及详情展示时同时读[前端影视库规范](../../ppeelist-web/src/media/AGENTS.md)。

## 自动整理

改动自动整理、配套文件、历史检查或下载完成通知，遵循[整理模块规范](organize/AGENTS.md)。手动预览与后台执行共用 PlanRenameIn。不得复制另一套媒体分类器。
