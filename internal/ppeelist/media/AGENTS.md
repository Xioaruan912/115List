# internal/ppeelist/media 影视库识别与隔离规范

本目录采用**媒体类型 × 内容层级 × 公共能力**三维隔离架构，负责 `ppeelist` 普通影视库的分类、元数据匹配、缓存索引、封面决策与整理策略。

## 硬性隔离边界（十二条约束）

1. `movie` 模块禁止直接实现电视剧集数解析。
2. `series` 模块禁止调用 `movie` 命名策略处理单集。
3. `variety` 模块允许复用 `core` 基础契约，但拥有独立的日期/期数解析与匹配策略。
4. 公共辅助模块与前端共享组件不承担媒体类型识别。
5. 所有识别入口统一经过 `media/classifier`，禁止在业务接口层散落各自的黑名单或特判正则。
6. 禁止多个模块分别维护相同的集数、季号、期数或附属目录正则，唯一词表与特征提取位于 `media/classifier/evidence.go` 与 `media/classifier/auxiliary.go`。
7. 禁止 `movie`、`series`、`variety`、`anime`、`documentary`、`collection` 之间形成循环依赖。
8. 私密影视库（`/@private` 与 `adultStore`）保持现有独立数据目录与鉴权边界，禁止混入普通影视库索引。
9. 保持前端播放器设备与空间隔离结构（`ppeelist-web/src/player/`）不受影响。
10. 禁止为了迁移清空全部海报缓存；所有升级须先自动备份，保留全部 `Manual` 手动选择并支持回退。
11. 保留现有 `/api/ppeelist/...` 与 `/api/tgvio/...` 接口兼容、115 零额外列目录纪律与 TMDB `4 req/s` 限速。
12. 新增媒体类型或策略分支必须提供独立单元测试样例。

## 运行入口与回归

- 六类策略不得直接互引。跨类型组合由 `service/` 及上层入口负责，分类、索引、数据源等公共包不能反向依赖策略。电影与剧集分别走 `../rename_movie.go`、`../rename_series.go`，字幕跟随与重名冲突共用 `../rename.go`。
- `media_index.json` 按空间、真实父目录和名称定位。无路径的旧记录只在唯一确认后绑定。忽略、手动指定与角色修正优先于异步结果，改名、移动、重启后保留。升级校正规则须更新版本与迁移回归。
- 单集、附属资源、分类目录不作为独立作品报未匹配。自动整理先验证作品归属，不能只靠季号合并原剧、衍生剧或同名翻拍。不能确定时保留原位。
- 运行 `go test ./internal/ppeelist/media/... ./internal/ppeelist ./server/handles`，同时覆盖[包依赖](architecture_test.go)与[跨层回归](../media_flow_test.go)。涉及并发写入时增加 `go test -race ./internal/ppeelist/... -run 'TestMediaFlow|TestIndexIsolation'`。
