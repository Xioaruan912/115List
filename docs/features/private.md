# 私密空间

[功能总树](../../FEATURES.md) · [协作告知](../../AI-COLLAB.md) · 每个顿号分隔的动作都是可单独派工的叶子。

> /@private 与 /@space 是同一入口。仅用合成媒体和隔离服务，不记录真实私密路径。私密长视频与普通播放器共享部分内核，短视频使用独立播放链。


## 访问与隐私

| 节点 | 分支 | 功能叶子 | 代码与测试入口 | 至少核对 |
|---|---|---|---|---|
| PRIV-01 | 门禁 | 隐藏入口、状态检查、口令解锁、主动上锁、凭据失效 | [AdultLibrary.tsx](../../ppeelist-web/src/pages/AdultLibrary.tsx) · [hooks/useStealthTrigger.ts](../../ppeelist-web/src/hooks/useStealthTrigger.ts) · [api/adult.ts](../../ppeelist-web/src/api/adult.ts) · [handles/ppeelist_adult.go](../../server/handles/ppeelist_adult.go) · [ppeelist/adult.go](../../internal/ppeelist/adult.go) · [vault.css](../../ppeelist-web/src/styles/vault.css) | 子档案与未解锁会话拒绝访问 |
| PRIV-02 | 手机隐私 | 退后台遮罩、恢复确认、隐藏退出、无痕、手持方向、静音启动、记住静音、双指退出 | [Session.tsx](../../ppeelist-web/src/player/devices/phone/private/Session.tsx) · [policy.ts](../../ppeelist-web/src/player/devices/phone/private/policy.ts) · [policy.test.ts](../../ppeelist-web/src/player/devices/phone/private/policy.test.ts) | 无痕退出不保留历史，桌面不继承 |
| PRIV-03 | 播放记录 | 断点、清除历史、独立书签、会话切换、写入取消 | [lib/privatePlayback.ts](../../ppeelist-web/src/lib/privatePlayback.ts) · [api/adult.ts](../../ppeelist-web/src/api/adult.ts) · [handles/ppeelist_adult.go](../../server/handles/ppeelist_adult.go) · [ppeelist/adult_extra.go](../../internal/ppeelist/adult_extra.go) | 不进普通继续观看、外部弹幕或共享记录 |

## 长视频

| 节点 | 分支 | 功能叶子 | 代码与测试入口 | 至少核对 |
|---|---|---|---|---|
| LONG-01 | 片库 | 目录扫描、筛选、分类、文件夹、收藏、作品详情 | [AdultLibrary.tsx](../../ppeelist-web/src/pages/AdultLibrary.tsx) · [AdultSheets.tsx](../../ppeelist-web/src/components/AdultSheets.tsx) · [api/adult.ts](../../ppeelist-web/src/api/adult.ts) · [handles/ppeelist_adult.go](../../server/handles/ppeelist_adult.go) · [ppeelist/adult.go](../../internal/ppeelist/adult.go) | 结果不进入普通索引 |
| LONG-02 | 匹配 | 编号识别、搜索、手动指定、补全、服务商回退、反向搜图 | [ppeelist/adult_providers.go](../../internal/ppeelist/adult_providers.go) · [ppeelist/adult_javdb.go](../../internal/ppeelist/adult_javdb.go) · [ppeelist/adult_javdb_app.go](../../internal/ppeelist/adult_javdb_app.go) · [ppeelist/adult_javdb_route.go](../../internal/ppeelist/adult_javdb_route.go) · [ppeelist/adult_reverse_search.go](../../internal/ppeelist/adult_reverse_search.go) · [handles/ppeelist_adult.go](../../server/handles/ppeelist_adult.go) | 未同意不外发图片 |
| LONG-03 | 发现 | 演员列表、演员资料、作品、头像、关注、评论、愿望单、发现推荐 | [AdultSheets.tsx](../../ppeelist-web/src/components/AdultSheets.tsx) · [ppeelist/adult_actors.go](../../internal/ppeelist/adult_actors.go) · [ppeelist/adult_wishlist.go](../../internal/ppeelist/adult_wishlist.go) · [ppeelist/adult_extra.go](../../internal/ppeelist/adult_extra.go) · [handles/ppeelist_adult.go](../../server/handles/ppeelist_adult.go) | 受保护图片只在授权会话加载 |
| LONG-04 | 管理 | 找资源、改名预览、改名执行、整理计划、整理执行、重复检查、删除 | [AdultSheets.tsx](../../ppeelist-web/src/components/AdultSheets.tsx) · [api/adult.ts](../../ppeelist-web/src/api/adult.ts) · [handles/ppeelist_adult.go](../../server/handles/ppeelist_adult.go) · [ppeelist/adult.go](../../internal/ppeelist/adult.go) | 确认范围只含私密目标 |
| LONG-05 | 播放 | 播放列表、上一部、切换视频、连播、场景预览、画面分镜、手机精细定位 | [AdultLibrary.tsx](../../ppeelist-web/src/pages/AdultLibrary.tsx) · [PrivateCinema.tsx](../../ppeelist-web/src/components/PrivateCinema.tsx) · [PrivateLongVideoPlayer.tsx](../../ppeelist-web/src/player/spaces/private-long/PrivateLongVideoPlayer.tsx) · [SceneStrip.tsx](../../ppeelist-web/src/components/SceneStrip.tsx) · [LongControls.tsx](../../ppeelist-web/src/player/devices/phone/private/LongControls.tsx) · [handles/ppeelist_adult.go](../../server/handles/ppeelist_adult.go) | 锁屏和切片后及时释放旧流 |
| LONG-06 | 字幕 | 独立搜索、预览、保存、播放选轨 | [AdultSheets.tsx](../../ppeelist-web/src/components/AdultSheets.tsx) · [api/adult.ts](../../ppeelist-web/src/api/adult.ts) · [ppeelist/adult_subtitles.go](../../internal/ppeelist/adult_subtitles.go) · [handles/ppeelist_adult.go](../../server/handles/ppeelist_adult.go) · [PrivateLongVideoPlayer.tsx](../../ppeelist-web/src/player/spaces/private-long/PrivateLongVideoPlayer.tsx) | 禁止复用普通搜索缓存 |
| LONG-07 | 外放 | MPV链接、STRM导出、播放授权、字幕授权、令牌轮换 | [handles/ppeelist_adult_strm.go](../../server/handles/ppeelist_adult_strm.go) · [handles/ppeelist_adult_strm_test.go](../../server/handles/ppeelist_adult_strm_test.go) · [api/adult.ts](../../ppeelist-web/src/api/adult.ts) | 过期凭据不可访问 |

## 短视频

| 节点 | 分支 | 功能叶子 | 代码与测试入口 | 至少核对 |
|---|---|---|---|---|
| SHORT-01 | 索引 | 扫描、列表、缩略图、预热、方向、批次归组 | [ShortsSection.tsx](../../ppeelist-web/src/components/ShortsSection.tsx) · [api/shorts.ts](../../ppeelist-web/src/api/shorts.ts) · [handles/ppeelist_shorts.go](../../server/handles/ppeelist_shorts.go) · [ppeelist/shorts.go](../../internal/ppeelist/shorts.go) | 重复扫描不重复收录 |
| SHORT-02 | 发现 | 标签筛选、日期筛选、收藏夹、去重预览、批量操作、移除确认 | [ShortTools.tsx](../../ppeelist-web/src/components/ShortTools.tsx) · [ShortsSection.tsx](../../ppeelist-web/src/components/ShortsSection.tsx) · [handles/ppeelist_shorts_batch_test.go](../../server/handles/ppeelist_shorts_batch_test.go) · [ppeelist/shorts_folder_test.go](../../internal/ppeelist/shorts_folder_test.go) | 受限或未处理项单独报告 |
| SHORT-03 | 播放 | 启播、暂停、单条循环、连续播放、上下切换、失败重试、观看标记 | [ShortsFeed.tsx](../../ppeelist-web/src/components/ShortsFeed.tsx) · [PrivateShortsPlayer.tsx](../../ppeelist-web/src/player/spaces/private-short/PrivateShortsPlayer.tsx) · [lib/shortsPlayback.ts](../../ppeelist-web/src/lib/shortsPlayback.ts) · [handles/ppeelist_shorts.go](../../server/handles/ppeelist_shorts.go) · [handles/ppeelist_shorts_play_policy_test.go](../../server/handles/ppeelist_shorts_play_policy_test.go) | 切换后只保留当前声音 |
| SHORT-04 | 缓冲 | 邻片预热、原画、转码、切清晰度、省流、后台暂停 | [lib/shortStandby.ts](../../ppeelist-web/src/lib/shortStandby.ts) · [lib/hlsPrewarm.ts](../../ppeelist-web/src/lib/hlsPrewarm.ts) · [PrivateShortsPlayer.tsx](../../ppeelist-web/src/player/spaces/private-short/PrivateShortsPlayer.tsx) · [ShortPreview.tsx](../../ppeelist-web/src/components/ShortPreview.tsx) | 省流不自动加载原画 |
| SHORT-05 | 手势 | 上下滑动、水平定位、长按倍速、双击、缩放裁边、手动缩放、左侧亮度、清屏、防误触、横屏 | [PrivateShortsPlayer.tsx](../../ppeelist-web/src/player/spaces/private-short/PrivateShortsPlayer.tsx) · [lib/shortSwipe.ts](../../ppeelist-web/src/lib/shortSwipe.ts) · [useShortZoom.ts](../../ppeelist-web/src/player/devices/phone/private/useShortZoom.ts) · [lib/shortSwipe.test.ts](../../ppeelist-web/src/lib/shortSwipe.test.ts) | 纵滑不触发音量，手势取消要复位 |
| SHORT-06 | 队列 | 切换、上移、下移、移出、撤销、合集、关闭后续播 | [ShortQueue.tsx](../../ppeelist-web/src/components/ShortQueue.tsx) · [PrivateShortsPlayer.tsx](../../ppeelist-web/src/player/spaces/private-short/PrivateShortsPlayer.tsx) · [policy.ts](../../ppeelist-web/src/player/devices/phone/private/policy.ts) | 暂停打开队列再关闭仍暂停 |
| SHORT-07 | 反馈 | 收藏、取消收藏、打标签、不感兴趣、减少同类、偏好记忆、单条删除 | [PrivateShortsPlayer.tsx](../../ppeelist-web/src/player/spaces/private-short/PrivateShortsPlayer.tsx) · [api/shorts.ts](../../ppeelist-web/src/api/shorts.ts) · [handles/ppeelist_shorts.go](../../server/handles/ppeelist_shorts.go) · [ShortsFeed.test.tsx](../../ppeelist-web/src/components/ShortsFeed.test.tsx) | 失败回滚，删除二次确认 |
| SHORT-08 | 手机偏好 | 双击收藏、双击暂停、双击快进快退、关闭双击、长按倍速档位、智能裁黑边 | [Session.tsx](../../ppeelist-web/src/player/devices/phone/private/Session.tsx) · [policy.ts](../../ppeelist-web/src/player/devices/phone/private/policy.ts) · [PrivateShortsPlayer.tsx](../../ppeelist-web/src/player/spaces/private-short/PrivateShortsPlayer.tsx) | 偏好仅作用于手机私密会话 |
