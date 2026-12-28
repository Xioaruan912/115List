# 115List 功能树

按用户想改变的动作定位任务。点击分册进入下一层，每行展开为多个独立动作。例如 `SUB-04/对齐此刻` 只处理台词校准。设备、媒体类别和目录权限另记，不用为每个终端复制整棵树。

| 根分支 | 下级分支 | 运行入口 |
|---|---|---|
| [账户与工作台](docs/features/access.md) | 访问与身份、导航与反馈 | [App](ppeelist-web/src/App.tsx) · `/@login` |
| [文件与传输](docs/features/files.md) | 文件浏览、文件操作、传输 | [Browser](ppeelist-web/src/pages/Browser.tsx) · 普通路径 |
| [影视库](docs/features/library.md) | 浏览与详情、类型与层级 | [Library](ppeelist-web/src/pages/Library.tsx) · `/@library` |
| ↳ [播放器](docs/features/player.md) | [播放](docs/features/player.md#播放)、[字幕](docs/features/player.md#字幕)、[弹幕](docs/features/player.md#弹幕)、[设备操作](docs/features/player.md#设备操作) | [VideoPlayer](ppeelist-web/src/components/VideoPlayer.tsx) · 目录、详情与分享复用 |
| [资源与入库](docs/features/intake.md) | 找资源、自动整理、智能补集 | [找资源](ppeelist-web/src/components/ResourceFinder.tsx) · [后台调度](server/handles/ppeelist_autoorganize.go) |
| [私密空间](docs/features/private.md) | 访问与隐私、长视频、短视频 | [AdultLibrary](ppeelist-web/src/pages/AdultLibrary.tsx) · `/@private` 与 `/@space` |
| [分享与管理](docs/features/manage.md) | 分享、管理工作台、设置 | [SharePage](ppeelist-web/src/pages/SharePage.tsx) · `/@s/<id>` · [Manage](ppeelist-web/src/pages/manage/Manage.tsx) · `/@manage` |
| [平台与交付](docs/features/platform.md) | 应用底座、开发与发布 | [命令行](cmd/root.go) · [HTTP](server/router.go) · [构建](ppeelist/build.sh) |

## 怎样派工

```text
影视库
├─ 浏览与详情 → 文件选择 → 重新读取                   LIB-06/重新读取
├─ 类型与层级 → 剧集 → 季目录继承                     TYPE-02/季目录继承
└─ 播放器
   ├─ 播放 → 播放源 → 切清晰度                       PLAY-03/切清晰度
   ├─ 字幕 → 样式 → 半透明底衬                       SUB-03/半透明底衬
   ├─ 弹幕 → 展示 → 字幕避让                         DM-02/字幕避让
   └─ 设备操作 → PC小窗 → 返回大屏                   DEV-02/返回大屏
```

- **任务**　`SUB-03/半透明底衬`，限定 `ipad × ordinary`、剧集 × 单集。复现亮背景白字，验证底衬和暂停控件，回归手机字幕和关闭底衬。不顺带改弹幕匹配。
- **跨域**　“整理后看不到新一集”先看 `LIB-03/增量变更`，核对 `ORG-05/季集身份`、`LIB-06/重新读取`。只有查明问题在补集落盘后才扩至 `FILL-04/回读验收`。写明主叶子、关联叶子和排除项。
- **共享层**　从发起入口向内追踪。普通、分享、私密可使用同一基础能力，不共享授权、写入或历史。一次修改触及多个叶子时逐个记录验证结果。

## 查找与回溯

在仓库根运行以下命令。分册是唯一清单，入口链接用于定位，验收栏是最低行为检查，完整回归仍按[开发准则](AGENTS.md)执行。

```sh
python3 ppeelist/features.py tree
python3 ppeelist/features.py tree 影视库/播放器/字幕
python3 ppeelist/features.py find 字幕
python3 ppeelist/features.py find SUB-04/对齐此刻
python3 ppeelist/features.py find 影视库/播放器/弹幕
python3 ppeelist/features.py find ppeelist-web/src/player/shared/useMediaCore.tsx
python3 ppeelist/features.py board
python3 ppeelist/features.py check
```

| 架构层 | 追踪方法 |
|---|---|
| 交互 | 页面 → 组件或领域工作区 → [hooks](ppeelist-web/src/hooks) / [stores](ppeelist-web/src/stores) → [api](ppeelist-web/src/api)。样式从对应页面的导入追踪。 |
| HTTP | [router.go](server/router.go) → [鉴权](server/middlewares/auth.go) → [handles](server/handles)。自研接口保留 `/ppeelist` 和 `/tgvio` 两套前缀，任务另见 [SetupTaskRoute](server/handles/task.go)。 |
| 数据 | [领域逻辑](internal/ppeelist) → [媒体索引](internal/ppeelist/media/repository) 或 [整理状态](internal/ppeelist/organize.go)。文件动作走 [fs](internal/fs) → [op](internal/op) → [驱动](drivers/all.go)。禁止从页面绕过服务端校验。 |
| 异步 | [启动入口](server/router.go) 只启动一次整理、暂存恢复和短片预热。补集和日历在整理入口启动，文件传输任务另由 [bootstrap](internal/bootstrap/task.go) 初始化。 |
| 发布 | [检查工作流](.github/workflows/checks.yml) → [构建](ppeelist/build.sh) → [隔离烟测](ppeelist/smoke_candidate.py) → [生产核对](docs/ppeelist-release-checklist.md)。 |

## 维护规则

分册标题是根路径，二级标题是下级分支。表格的节点编号固定，分支名后每个顿号分隔的动作都是一个可认领叶子。用 `编号/动作` 引用，禁止只写组件名。新增行为先在最接近的分支补叶子，独立职责另分配新编号。不要复用已删除编号。改名、拆分、废弃时在[协作告知](AI-COLLAB.md)约定的日志写明旧路径和去向，保留历史引用。修改文件位置、接口或验收行为时同步更新分册链接。

检查器核对编号、路径、本地文件链接与已纳入 Git 的自研源码。覆盖范围为前端 src、internal/ppeelist、server/handles 以及 ppeelist 命名的 Go 扩展等，排除测试和类型声明。OpenList 通用驱动、依赖、协议和构建工具按职责导航，具体驱动名和操作由任务补充。文件被索引不代表行为测试已通过。测试证据记到任务日志，不在树中写易过期的“已完成”。

提交前用 `python3 -B ppeelist/features.py board` 查同一动作的并行认领与待复查版本，再用 `python3 -B ppeelist/features.py gate` 核对已暂存文件和送审记录。见[协作规则](AI-COLLAB.md)与[工具入口](docs/features/platform.md)。
