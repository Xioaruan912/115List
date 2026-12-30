# 平台与交付

[功能总树](../../FEATURES.md) · [协作告知](../../AI-COLLAB.md) · 每个顿号分隔的动作都是可单独派工的叶子。

> 以下包含 OpenList 底座的服务端和运维能力。驱动或协议任务再指明实际实现、操作、请求方法和权限。不是所有底座能力都由自研网页直接暴露。


## 应用底座

| 节点 | 分支 | 功能叶子 | 代码与测试入口 | 至少核对 |
|---|---|---|---|---|
| SYS-01 | 启动 | 命令分派、服务启停、重启、版本、管理员、用户、存储、双因素重置、加密工具 | [main.go](../../main.go) · [root.go](../../cmd/root.go) · [server.go](../../cmd/server.go) · [start.go](../../cmd/start.go) · [cmd/](../../cmd) | 命令帮助和隔离实例 |
| SYS-02 | 引导 | 配置加载、环境变量、数据目录迁移、数据库连接、补丁、初始化 | [internal/bootstrap/](../../internal/bootstrap) · [ppeelist/env.go](../../internal/ppeelist/env.go) · [ppeelist/datadir.go](../../internal/ppeelist/datadir.go) · [internal/conf/](../../internal/conf) · [internal/db/](../../internal/db) · [internal/model/](../../internal/model) | 旧数据目录可升级，兼容旧变量 |
| SYS-03 | 网关 | API分组、兼容别名、跨域、HTTPS、限速、日志过滤、调试开关 | [router.go](../../server/router.go) · [https.go](../../server/middlewares/https.go) · [limit.go](../../server/middlewares/limit.go) · [filtered_logger.go](../../server/middlewares/filtered_logger.go) · [debug.go](../../server/debug.go) · [handles/const.go](../../server/handles/const.go) · [handles/helper.go](../../server/handles/helper.go) | 新旧前缀鉴权一致，日志不含私密信息 |
| SYS-04 | 静态服务 | SPA回退、资源缓存、压缩、缺失资源、站点图标 | [static.go](../../server/static/static.go) · [config.go](../../server/static/config.go) · [ppeelist_cache.go](../../server/static/ppeelist_cache.go) · [ppeelist_gzip.go](../../server/static/ppeelist_gzip.go) · [public/](../../public) | 缺失哈希资源返回404 |
| SYS-05 | 存储契约 | 驱动注册、初始化、根路径、列目录、取链接、读写、复制、移动、清理 | [all.go](../../drivers/all.go) · [ppeelist.go](../../internal/driver/ppeelist.go) · [internal/driver/](../../internal/driver) · [driver.go](../../internal/op/driver.go) · [fs.go](../../internal/op/fs.go) · [fs.go](../../internal/fs/fs.go) | 按具体驱动能力验证，不假设支持所有操作 |
| SYS-06 | 存储实现 | 本地盘、115、115上传密文校验、115开放平台、115分享、其他云盘、对象存储、远程文件系统、虚拟挂载 | [drivers/local/](../../drivers/local) · [drivers/115/](../../drivers/115) · [drivers/115_open/](../../drivers/115_open) · [drivers/115_share/](../../drivers/115_share) · [drivers/](../../drivers) | 具体实现以注册表和驱动目录为准，115非密文错误响应不触发解密越界 |
| SYS-07 | 协议 | WebDAV、WebDAV锁冲突降噪、WebDAV播放感知、S3、FTP、SFTP、MCP | [webdav.go](../../server/webdav.go) · [WebDAV PUT](../../server/webdav/webdav.go) · [put_test.go](../../server/webdav/put_test.go) · [存储错误](../../internal/errs/errors.go) · [webdav_test.go](../../server/webdav_test.go) · [s3.go](../../server/s3.go) · [ftp.go](../../server/ftp.go) · [sftp.go](../../server/sftp.go) · [mcp.go](../../server/mcp.go) | 独立服务与HTTP挂载分别核对，客户端锁冲突不刷屏错误日志。PUT 未能确认存储回执时返回 502，缺失路径仍为 404，其他方法不变 |
| SYS-08 | 公共服务 | 缓存失效、流式读取、网络请求、消息、定时任务、错误映射 | [internal/cache/](../../internal/cache) · [internal/hybrid_cache/](../../internal/hybrid_cache) · [internal/stream/](../../internal/stream) · [internal/net/](../../internal/net) · [internal/message/](../../internal/message) · [internal/errs/](../../internal/errs) · [pkg/cron/](../../pkg/cron) · [pkg/](../../pkg) | 先定位上游业务叶子，核对其他调用者 |
| SYS-09 | 守护任务 | 整理调度、日历预热、补集轮询、暂存恢复、短视频预热 | [router.go](../../server/router.go) · [handles/ppeelist_autoorganize.go](../../server/handles/ppeelist_autoorganize.go) · [handles/ppeelist_completion.go](../../server/handles/ppeelist_completion.go) · [handles/ppeelist_staged.go](../../server/handles/ppeelist_staged.go) · [handles/ppeelist_shorts.go](../../server/handles/ppeelist_shorts.go) | 双路由只注册一次后台任务 |

## 开发与发布

| 节点 | 分支 | 功能叶子 | 代码与测试入口 | 至少核对 |
|---|---|---|---|---|
| OPS-01 | 前端工程 | 开发代理、类型检查、单元测试、兼容样式、静态构建 | [package.json](../../ppeelist-web/package.json) · [vite.config.ts](../../ppeelist-web/vite.config.ts) · [legacy-css.ts](../../ppeelist-web/legacy-css.ts) · [ppeelist/prepare-web.sh](../../ppeelist/prepare-web.sh) | 构建产物可被二进制加载 |
| OPS-02 | 质量门禁 | 功能树检查、隔离测试、提交钩子、持续集成 | [ppeelist/check-boundaries.sh](../../ppeelist/check-boundaries.sh) · [pre-commit](../../.githooks/pre-commit) · [checks.yml](../../.github/workflows/checks.yml) · [architecture.test.ts](../../ppeelist-web/src/architecture.test.ts) · [handles/architecture_test.go](../../server/handles/architecture_test.go) · [ppeelist/architecture_test.go](../../internal/ppeelist/architecture_test.go) · [media/architecture_test.go](../../internal/ppeelist/media/architecture_test.go) | 不能跳过边界测试 |
| OPS-03 | 构建 | 选择前端、嵌入资源、多架构编译、镜像构建、离线测试 | [ppeelist/build.sh](../../ppeelist/build.sh) · [ppeelist/build_test.sh](../../ppeelist/build_test.sh) · [build.sh](../../build.sh) · [Dockerfile](../../Dockerfile) · [wrapper/](../../wrapper) · [.github/workflows/](../../.github/workflows) | 候选版本与提交一致 |
| OPS-04 | 运维 | 隔离烟测、升级、备份、切换、健康检查、回滚 | [ppeelist/smoke_candidate.py](../../ppeelist/smoke_candidate.py) · [ppeelist/probe.py](../../ppeelist/probe.py) · [ppeelist/upgrade.sh](../../ppeelist/upgrade.sh) · [docker-compose.ppeelist.yml](../../docker-compose.ppeelist.yml) · [ppeelist-release-checklist.md](../../docs/ppeelist-release-checklist.md) | 保留备份，活跃播放期间不切换 |
| OPS-05 | 协作 | 功能定位、认领、冲突检查、开发日志、交叉复查、交接、漏登记检查、待复查队列、版本提醒 | [AGENTS.md](../../AGENTS.md) · [FEATURES.md](../../FEATURES.md) · [AI-COLLAB.md](../../AI-COLLAB.md) · [查询](../../ppeelist/features.py) · [复查队列与登记检查](../../ppeelist/collaboration.py) · [回归](../../ppeelist/features_test.py) · [Codex 记录](../agents/codex.md) · [agy 记录](../agents/agy.md) · [GEMINI.md](../../GEMINI.md) · [115list.md](../../.agents/rules/115list.md) · [docs/handover/](../../docs/handover) | 对方能看到范围和验证依据，不能代签。已有功能满足需求且验收通过就收尾，不凑问题或扩功能，未证实不改。 |
