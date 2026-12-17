# 自动整理协作规范

先读[全局](../../../AGENTS.md)、[后端](../AGENTS.md)和[影视库](../media/AGENTS.md)规范。一个任务只指定一位集成者修改共享结构、路由、构建和发布。并行贡献者在动手前声明文件、接口及测试范围，交接时说明未覆盖场景。

| 责任 | 修改入口 | 边界 |
| --- | --- | --- |
| 调度、清单对比、集号间隔 | 本包 | 纯 Go 数据和策略，不直接依赖存储、媒体解析、网络、HTTP 或设备 |
| 身份与命名 | 上层 media_identity.go、rename_movie.go、rename_series.go、media/ 各领域 | 统一由 PlanRenameIn 产生计划。禁止在任务中心或 handlers 猜片名、跨类型引用规则 |
| 队列与历史 | 上层 organize.go、server/handles/ppeelist_organize_history.go | 完成、人工标记、延迟重试、等待复核独立。旧记录缺少来源时只能被动检查 |
| 后台处理 | server/handles/ppeelist_autoorganize.go 和 ppeelist_organize_{discovery,planning,execution,verification}.go | 单轮串行、目录锁、先完整计划再执行。下载事件只唤醒，不携带路径或凭据 |
| 管理界面 | ppeelist_organize_api.go 和 ppeelist-web/src/components/organize/ | 受限档案、私密、加密路径不返回。只消费结构化结果、复用预览与撤销。保留桌面与移动边界 |

- 使用被动 NameIndex 和受限根目录轮询，禁止递归扫全盘。人工指定优先，存在多个候选、跨剧、同名、下载未完成或读取不全即停止。自动流程禁止调用目录合并。只有新鲜列表证明空目录才清理。相同大小或文件名不能作为删除依据。
- 一次整理的多轮变动共用批次，最多四轮，变更后重新读取。保留文件重数、大小、媒体身份和集号。错误、超时、消失、校验不一致不得写为成功。撤销只覆盖实际持久化的可逆操作。
- 调度或接口变更同时核对 Android/iOS/桌面使用的公共接口、旧别名和授权。只发无路径的刷新事件。不要改动播放器分发和私密索引。
- 运行 bash ppeelist/check-boundaries.sh，并按全局交付流程跑全量检查。回归用隔离临时目录、模拟 TMDB、合成媒体，覆盖手动与历史来源、跨季、合并集、版本和冲突、延迟恢复、键盘批选和只读权限。禁用测试、放宽架构门禁、用真实网盘试删均不可接受。
