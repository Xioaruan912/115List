# 文件与传输

[功能总树](../../FEATURES.md) · [协作告知](../../AI-COLLAB.md) · 每个顿号分隔的动作都是可单独派工的叶子。

> 文件播放跳转至影视库 → 播放器。仅文件预览外壳、下载与队列属于本域。


## 文件浏览

| 节点 | 分支 | 功能叶子 | 代码与测试入口 | 至少核对 |
|---|---|---|---|---|
| FS-01 | 目录 | 进入、返回、面包屑、预取、滚动恢复、目录口令 | [Browser.tsx](../../ppeelist-web/src/pages/Browser.tsx) · [Stage.tsx](../../ppeelist-web/src/components/Stage.tsx) · [DirectoryView.tsx](../../ppeelist-web/src/components/DirectoryView.tsx) · [hooks/useDir.ts](../../ppeelist-web/src/hooks/useDir.ts) · [lib/directoryAnchor.ts](../../ppeelist-web/src/lib/directoryAnchor.ts) · [handles/fsread.go](../../server/handles/fsread.go) · [list.go](../../internal/fs/list.go) | 预取不重复列目录 |
| FS-02 | 显示 | 网格、列表、排序、图标、视图记忆 | [Tile.tsx](../../ppeelist-web/src/components/Tile.tsx) · [KindIcon.tsx](../../ppeelist-web/src/components/KindIcon.tsx) · [hooks/useViewMode.ts](../../ppeelist-web/src/hooks/useViewMode.ts) · [lib/sort.ts](../../ppeelist-web/src/lib/sort.ts) · [lib/kind.ts](../../ppeelist-web/src/lib/kind.ts) · [lib/format.ts](../../ppeelist-web/src/lib/format.ts) | 选中文件在刷新后不串位 |
| FS-03 | 封面 | 懒加载、文件夹封面、视频缩略图、缓存回退 | [hooks/useCover.ts](../../ppeelist-web/src/hooks/useCover.ts) · [hooks/useThumbs.ts](../../ppeelist-web/src/hooks/useThumbs.ts) · [handles/ppeelist_thumb.go](../../server/handles/ppeelist_thumb.go) · [ppeelist/thumbs.go](../../internal/ppeelist/thumbs.go) | 仅可见项请求 |
| FS-04 | 文件搜索 | 搜索范围、索引检索、目录选择、跳转目标 | [Palette.tsx](../../ppeelist-web/src/components/Palette.tsx) · [api/fs.ts](../../ppeelist-web/src/api/fs.ts) · [handles/search.go](../../server/handles/search.go) · [internal/search/](../../internal/search) · [search.go](../../server/middlewares/search.go) | 受限目录不可见 |
| FS-05 | 预览 | 图片缩放、前后切换、Markdown阅读、目录说明、压缩包浏览、ISO入口 | [Viewer.tsx](../../ppeelist-web/src/components/Viewer.tsx) · [Readme.tsx](../../ppeelist-web/src/components/Readme.tsx) · [Markdown.tsx](../../ppeelist-web/src/components/Markdown.tsx) · [ArchiveView.tsx](../../ppeelist-web/src/components/ArchiveView.tsx) · [handles/archive.go](../../server/handles/archive.go) · [internal/archive/](../../internal/archive) | 不支持的类型有退路 |
| FS-06 | 音频 | 播放暂停、切歌、最小化、恢复、关闭 | [Viewer.tsx](../../ppeelist-web/src/components/Viewer.tsx) · [MiniAudioPlayer.tsx](../../ppeelist-web/src/components/MiniAudioPlayer.tsx) · [stores/audio.ts](../../ppeelist-web/src/stores/audio.ts) · [hooks/useMediaSession.ts](../../ppeelist-web/src/hooks/useMediaSession.ts) | 切换媒体后不叠音 |

## 文件操作

| 节点 | 分支 | 功能叶子 | 代码与测试入口 | 至少核对 |
|---|---|---|---|---|
| FS-10 | 选择 | 单选、多选、范围选择、全选、撤销选择、右键菜单 | [ContextMenu.tsx](../../ppeelist-web/src/components/ContextMenu.tsx) · [stores/ui.ts](../../ppeelist-web/src/stores/ui.ts) · [lib/actions.ts](../../ppeelist-web/src/lib/actions.ts) | 换目录或档案清空选择 |
| FS-11 | 编辑 | 新建目录、改名、批量改名、正则替换、属性 | [Dialogs.tsx](../../ppeelist-web/src/components/Dialogs.tsx) · [lib/actions.ts](../../ppeelist-web/src/lib/actions.ts) · [handles/fsmanage.go](../../server/handles/fsmanage.go) · [handles/fsbatch.go](../../server/handles/fsbatch.go) | 重名不覆盖，权限不足无写入 |
| FS-12 | 移动复制 | 目标目录、递归移动、排队复制、冲突处理、进度回执 | [lib/directoryCopyStatus.ts](../../ppeelist-web/src/lib/directoryCopyStatus.ts) · [lib/transferDestination.ts](../../ppeelist-web/src/lib/transferDestination.ts) · [handles/fs_transfer_receipt.go](../../server/handles/fs_transfer_receipt.go) · [copy_move.go](../../internal/fs/copy_move.go) · [queued_file_copy.go](../../internal/fs/queued_file_copy.go) · [transfer_conflict.go](../../internal/op/transfer_conflict.go) | 冲突保留源文件 |
| FS-13 | 删除 | 移除、空目录清理、撤销、回收站衔接 | [lib/undo.ts](../../ppeelist-web/src/lib/undo.ts) · [lib/operationResults.ts](../../ppeelist-web/src/lib/operationResults.ts) · [ppeelist_remove.go](../../internal/fs/ppeelist_remove.go) · [ppeelist_remove.go](../../internal/op/ppeelist_remove.go) | 没有权限不执行删除 |
| FS-14 | 链接 | 复制地址、文件下载、代理下载、签名校验、Range读取 | [lib/links.ts](../../ppeelist-web/src/lib/links.ts) · [handles/down.go](../../server/handles/down.go) · [link.go](../../internal/fs/link.go) · [link_lifecycle.go](../../internal/op/link_lifecycle.go) · [internal/sign/](../../internal/sign) · [down.go](../../server/middlewares/down.go) | 失效链接被拒绝，拖动可续读 |

## 传输

| 节点 | 分支 | 功能叶子 | 代码与测试入口 | 至少核对 |
|---|---|---|---|---|
| TX-01 | 上传 | 拖放、选择文件、表单上传、直传、上传后刷新 | [DropZone.tsx](../../ppeelist-web/src/components/DropZone.tsx) · [lib/upload.ts](../../ppeelist-web/src/lib/upload.ts) · [stores/uploads.ts](../../ppeelist-web/src/stores/uploads.ts) · [uploads.test.ts](../../ppeelist-web/src/stores/uploads.test.ts) · [lib/uploadRefresh.ts](../../ppeelist-web/src/lib/uploadRefresh.ts) · [handles/fsup.go](../../server/handles/fsup.go) · [handles/direct_upload.go](../../server/handles/direct_upload.go) · [fsup.go](../../server/middlewares/fsup.go) · [115/driver.go](../../drivers/115/driver.go) · [115/upload_init.go](../../drivers/115/upload_init.go) · [115/upload_init_test.go](../../drivers/115/upload_init_test.go) · [115/util.go](../../drivers/115/util.go) · [115/util_test.go](../../drivers/115/util_test.go) | 关闭传输面板或切换目录后，仍按本次会话的任务 ID 确认成功并刷新原目录。失败、任务丢失或切换档案不能误报成功。网页和 WebDAV 上传共用 115 初始化，完整交给 SDK 处理 156、540 字节响应，错误页、无效结果不入后续上传，日志不含响应正文。回执不确定时只读核对完整目录、文件名、大小及 SHA-1，同名冲突或未确认不得报成功或重发写请求 |
| TX-02 | 分片 | 初始化、传块、查进度、合并、取消 | [lib/upload.ts](../../ppeelist-web/src/lib/upload.ts) · [handles/multipart.go](../../server/handles/multipart.go) · [internal/multipart/](../../internal/multipart) | 断点重试不重复写块 |
| TX-03 | 暂存 | 上传清单、恢复、完成、放弃、重启续传 | [handles/ppeelist_staged.go](../../server/handles/ppeelist_staged.go) · [handles/ppeelist_staged_test.go](../../server/handles/ppeelist_staged_test.go) · [115/ppeelist_resume.go](../../drivers/115/ppeelist_resume.go) | 重启保留未完成分块 |
| TX-04 | 面板 | 排队、取消、重试、批处理、定位任务、回执历史 | [Transfers.tsx](../../ppeelist-web/src/components/Transfers.tsx) · [lib/taskName.ts](../../ppeelist-web/src/lib/taskName.ts) · [lib/transferPanelPolicy.ts](../../ppeelist-web/src/lib/transferPanelPolicy.ts) · [lib/transferTaskLink.ts](../../ppeelist-web/src/lib/transferTaskLink.ts) · [lib/transferReceiptHistory.ts](../../ppeelist-web/src/lib/transferReceiptHistory.ts) · [lib/transferReceiptScope.ts](../../ppeelist-web/src/lib/transferReceiptScope.ts) · [handles/task.go](../../server/handles/task.go) | 档案间回执隔离。回执丢失标为未确认，允许用户重选，不自动重传。 |
| TX-05 | 内容校验 | 传输目标比对、冲突提示、结果确认 | [TransferContentCheck.tsx](../../ppeelist-web/src/components/TransferContentCheck.tsx) · [lib/transferContentCheck.ts](../../ppeelist-web/src/lib/transferContentCheck.ts) · [handles/fs_transfer_conflict_test.go](../../server/handles/fs_transfer_conflict_test.go) | 比较依据不足不能删源 |
| TX-06 | 离线 | 磁力解析、种子解析、上传种子、生成种子、秒传、提交下载、重复任务哈希复用与陈旧重提、完成转存 | [lib/magnets.ts](../../ppeelist-web/src/lib/magnets.ts) · [handles/torrent.go](../../server/handles/torrent.go) · [handles/offline_download.go](../../server/handles/offline_download.go) · [115/ppeelist_offline.go](../../drivers/115/ppeelist_offline.go) · [115/ppeelist_offline_test.go](../../drivers/115/ppeelist_offline_test.go) · [internal/offline_download/](../../internal/offline_download) · [pkg/torrent/](../../pkg/torrent) | 10008跨页定位同目录已完成或活动任务复用，异目录活动任务报错且不删活动下载，仅确认陈旧或失败才移除队列记录并保留文件，重提失败返回错误，转存成功才通知整理 |
| TX-07 | 解压 | 归档元信息、列内部路径、内容下载、解压入盘 | [ArchiveView.tsx](../../ppeelist-web/src/components/ArchiveView.tsx) · [handles/archive.go](../../server/handles/archive.go) · [archive.go](../../internal/fs/archive.go) · [archive.go](../../internal/op/archive.go) | 受限路径不暴露内部成员 |
| TX-08 | 任务引擎 | 上传、复制、移动、离线下载、离线转存、解压下载、解压上传 | [handles/task.go](../../server/handles/task.go) · [internal/task/](../../internal/task) · [internal/task_group/](../../internal/task_group) · [task.go](../../internal/bootstrap/task.go) · [pkg/task/](../../pkg/task) | 普通与管理任务可见范围不同 |
