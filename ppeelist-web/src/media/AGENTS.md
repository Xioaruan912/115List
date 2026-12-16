# ppeelist-web/src/media 影视库前端模块规范

本目录按**媒体类型 × 内容层级 × 公共能力**组织普通影视库前端展示与业务服务，与 `src/player/` 播放器工作区互相独立。

## 隔离与复用边界

1. `shared/`（`Artwork`、`Rating`、`EpisodePicker`、`PlaybackOptions`、`VersionList`）只负责纯展示与无类型偏见的交互契约，**严禁在公共组件内部猜测媒体类型或硬编码集数/期数解析**。
2. `movie/`、`series/`、`variety/`、`anime/`、`documentary/`、`collection/` 各自独立维护详情视图与类型专属控件，禁止彼此交叉依赖或形成循环引用。
3. 播放入口、字幕搜索、弹幕匹配与观看进度通过 `services/` 暴露统一接口，由各媒体类型模块传入自身构造的参数与身份键。
4. 新增或重构页面、组件时遵守 [前端规范](../../docs/frontend-workflow.md)，保持近黑底 `#0c0c0d` + 单一强调色 `--accent: #c4ec5c` 与 Phosphor 图标，禁止 emoji 与英文破折号。
5. 私密空间（`/@private`）与分享页（`SharePanelProvider`）边界保持独立，不泄露私密记录到普通片库缓存。

## 运行入口

- 合集走 `collection/CollectionDetail`，单项走 `MediaDetail`，详情外壳保留播放与通用操作。新增类型同时注册视图、能力与真实入口测试。
- 影片和剧集的形态决定版本或选集。动漫、纪录片均可使用两种形态，综艺另有按月选期。共享组件只接收明确传入的单位、角色和路径。
