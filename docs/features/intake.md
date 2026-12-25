# 资源与入库

[功能总树](../../FEATURES.md) · [协作告知](../../AI-COLLAB.md) · 每个顿号分隔的动作都是可单独派工的叶子。

> 主链路为资源候选 → 下载或转存 → 目录发现 → 整理计划 → 执行 → 新清单校验 → 库变更。整理成功与整季齐全分别判断。后台入口在 server/router.go，服务端规则见整理子规范。


## 找资源

| 节点 | 分支 | 功能叶子 | 代码与测试入口 | 至少核对 |
|---|---|---|---|---|
| RES-01 | 发现 | 关键词、作品候选、分类发现、来源筛选、分页、保存根目录解析 | [ResourceFinder.tsx](../../ppeelist-web/src/components/ResourceFinder.tsx) · [hooks/useResourceRoot.ts](../../ppeelist-web/src/hooks/useResourceRoot.ts) · [resourceQuery.ts](../../ppeelist-web/src/media/services/resourceQuery.ts) · [api/resources.ts](../../ppeelist-web/src/api/resources.ts) · [handles/ppeelist_resources.go](../../server/handles/ppeelist_resources.go) · [ppeelist/resources.go](../../internal/ppeelist/resources.go) | 标题与季集范围不串，独立作品保存至库根目录 |
| RES-02 | 搜索 | 站点查询、种子列表、磁力解析、浏览器回填、来源失败 | [ResourceFinder.tsx](../../ppeelist-web/src/components/ResourceFinder.tsx) · [ppeelist/resources_search.go](../../internal/ppeelist/resources_search.go) · [ppeelist/seedhub.go](../../internal/ppeelist/seedhub.go) · [handles/ppeelist_resources.go](../../server/handles/ppeelist_resources.go) · [ResourceFinder.test.tsx](../../ppeelist-web/src/components/ResourceFinder.test.tsx) | 不可用来源不影响其他候选 |
| RES-03 | 转存 | 115分享预览、提取码、选择文件、保存目录、结果回执 | [Share115.tsx](../../ppeelist-web/src/components/Share115.tsx) · [api/share115.ts](../../ppeelist-web/src/api/share115.ts) · [handles/ppeelist_share115.go](../../server/handles/ppeelist_share115.go) · [115/ppeelist_share.go](../../drivers/115/ppeelist_share.go) · [handles/ppeelist_share115_test.go](../../server/handles/ppeelist_share115_test.go) | 大小写保留，失败不报已入库 |
| RES-04 | 追番 | 新建订阅、调整策略、检查更新、移除订阅 | [manage/Follow.tsx](../../ppeelist-web/src/pages/manage/Follow.tsx) · [api/follow.ts](../../ppeelist-web/src/api/follow.ts) · [handles/ppeelist_follow.go](../../server/handles/ppeelist_follow.go) · [handles/ppeelist_follow_test.go](../../server/handles/ppeelist_follow_test.go) | 同集不重复下载 |
| RES-05 | 收件箱 | 入库清单、问题定位、转到处理、查看后续结果 | [manage/Inbox.tsx](../../ppeelist-web/src/pages/manage/Inbox.tsx) · [handles/ppeelist_inbox.go](../../server/handles/ppeelist_inbox.go) · [manage/Inbox.test.tsx](../../ppeelist-web/src/pages/manage/Inbox.test.tsx) · [handles/ppeelist_inbox_test.go](../../server/handles/ppeelist_inbox_test.go) | 空态和待复核可区分 |

## 自动整理

| 节点 | 分支 | 功能叶子 | 代码与测试入口 | 至少核对 |
|---|---|---|---|---|
| ORG-01 | 发现 | 根目录基线、新增识别、下载完成唤醒、稳定等待、消失复查 | [handles/ppeelist_autoorganize.go](../../server/handles/ppeelist_autoorganize.go) · [handles/ppeelist_organize_discovery.go](../../server/handles/ppeelist_organize_discovery.go) · [ppeelist/names.go](../../internal/ppeelist/names.go) · [organize/scheduler.go](../../internal/ppeelist/organize/scheduler.go) | 下载中不动，禁止扫描全盘 |
| ORG-02 | 状态 | 待整理、检查目录、自动完成、人工标记、延迟重试、待复核 | [RenameNudge.tsx](../../ppeelist-web/src/components/RenameNudge.tsx) · [lib/organized.ts](../../ppeelist-web/src/lib/organized.ts) · [api/organize.ts](../../ppeelist-web/src/api/organize.ts) · [handles/ppeelist_organize.go](../../server/handles/ppeelist_organize.go) · [ppeelist/organize.go](../../internal/ppeelist/organize.go) | 人工状态不被轮询覆盖 |
| ORG-03 | 计划 | 媒体身份、计划生成、文件夹布局、字幕随行、附属文件、目标冲突 | [handles/ppeelist_organize_planning.go](../../server/handles/ppeelist_organize_planning.go) · [ppeelist/rename.go](../../internal/ppeelist/rename.go) · [service/organize.go](../../internal/ppeelist/media/service/organize.go) · [ppeelist/plan_test.go](../../internal/ppeelist/plan_test.go) | 手动与自动共用 PlanRenameIn |
| ORG-04 | 执行 | 目录互斥、批次执行、改名、移动、空目录检查、重新列目录 | [handles/ppeelist_organize_lock.go](../../server/handles/ppeelist_organize_lock.go) · [handles/ppeelist_organize_execution.go](../../server/handles/ppeelist_organize_execution.go) · [handles/ppeelist_junk.go](../../server/handles/ppeelist_junk.go) · [handles/ppeelist_organize_safety_test.go](../../server/handles/ppeelist_organize_safety_test.go) | 并发同目录只执行一次，不合并目录 |
| ORG-05 | 完整性 | 数量、字节、季集身份、多版本、综艺分段、配套文件、历史误报复核 | [handles/ppeelist_organize_verification.go](../../server/handles/ppeelist_organize_verification.go) · [organize/verification.go](../../internal/ppeelist/organize/verification.go) · [handles/ppeelist_integrity.go](../../server/handles/ppeelist_integrity.go) · [handles/ppeelist_integrity_test.go](../../server/handles/ppeelist_integrity_test.go) · [ppeelist/organize_integrity_test.go](../../internal/ppeelist/organize_integrity_test.go) | 证据不全不结案，复核不重放写入 |
| ORG-06 | 恢复 | 失败分类、退避、可恢复检查、历史批次、结果展示 | [handles/ppeelist_organize_repair.go](../../server/handles/ppeelist_organize_repair.go) · [handles/ppeelist_organize_history.go](../../server/handles/ppeelist_organize_history.go) · [handles/ppeelist_organize_api.go](../../server/handles/ppeelist_organize_api.go) · [organize/OrganizeRows.tsx](../../ppeelist-web/src/components/organize/OrganizeRows.tsx) · [handles/ppeelist_organize_pipeline_test.go](../../server/handles/ppeelist_organize_pipeline_test.go) | 成功晚于对应批次，旧失败不覆盖新状态 |
| ORG-07 | 手动预览 | 目录树、预览计划、逐项选择、提交、结束批次 | [TmdbRename.tsx](../../ppeelist-web/src/components/TmdbRename.tsx) · [api/rename.ts](../../ppeelist-web/src/api/rename.ts) · [handles/ppeelist_rename.go](../../server/handles/ppeelist_rename.go) · [handles/ppeelist_organize_lock.go](../../server/handles/ppeelist_organize_lock.go) · [handles/ppeelist_journal.go](../../server/handles/ppeelist_journal.go) · [TmdbRenameSafety.test.tsx](../../ppeelist-web/src/components/TmdbRenameSafety.test.tsx) | 过期预览和同名操作必须阻止 |
| ORG-08 | 日志撤销 | 日志读取、可逆项撤销、恢复候选、继续未完成批次 | [handles/ppeelist_journal.go](../../server/handles/ppeelist_journal.go) · [handles/ppeelist_rename_recovery.go](../../server/handles/ppeelist_rename_recovery.go) · [handles/ppeelist_undo_test.go](../../server/handles/ppeelist_undo_test.go) · [handles/ppeelist_rename_recovery_linux_test.go](../../server/handles/ppeelist_rename_recovery_linux_test.go) | 只撤销真实落盘的可逆项 |

## 智能补集

| 节点 | 分支 | 功能叶子 | 代码与测试入口 | 至少核对 |
|---|---|---|---|---|
| FILL-01 | 缺集检测 | 已播日历、分季排序、绝对集号、整季缺口、缺集标签 | [handles/ppeelist_airing.go](../../server/handles/ppeelist_airing.go) · [ppeelist/airing.go](../../internal/ppeelist/airing.go) · [organize/airing.go](../../internal/ppeelist/organize/airing.go) · [series/completion.go](../../internal/ppeelist/media/series/completion.go) · [ppeelist/tvorder.go](../../internal/ppeelist/tvorder.go) | 未播、数据缺失或分组冲突不得误补 |
| FILL-02 | 调度 | 开关、每日额度、按剧暂停、批次限额、重试时间、状态查询 | [manage/Completion.tsx](../../ppeelist-web/src/pages/manage/Completion.tsx) · [api/completion.ts](../../ppeelist-web/src/api/completion.ts) · [handles/ppeelist_completion_api.go](../../server/handles/ppeelist_completion_api.go) · [handles/ppeelist_completion.go](../../server/handles/ppeelist_completion.go) · [organize/completion.go](../../internal/ppeelist/organize/completion.go) · [manage/Completion.test.tsx](../../ppeelist-web/src/pages/manage/Completion.test.tsx) | 停用或手动整理时不自动提交 |
| FILL-03 | 来源 | 作品核验、单集核验、规格筛选、115候选、磁力候选 | [handles/ppeelist_completion_source.go](../../server/handles/ppeelist_completion_source.go) · [series/completion.go](../../internal/ppeelist/media/series/completion.go) · [handles/ppeelist_completion_test.go](../../server/handles/ppeelist_completion_test.go) | 跨剧、混集和无效来源不放行 |
| FILL-04 | 落盘 | 专属暂存、下载观察、稳定确认、文件归位、触发整理、回读验收 | [handles/ppeelist_completion_layout.go](../../server/handles/ppeelist_completion_layout.go) · [handles/ppeelist_completion.go](../../server/handles/ppeelist_completion.go) · [handles/ppeelist_completion_test.go](../../server/handles/ppeelist_completion_test.go) · [organize/completion_test.go](../../internal/ppeelist/organize/completion_test.go) | 目标集存在且本次整理完成才记 verified |
