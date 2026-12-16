# ppeelist 播放器工作区规范

`ppeelist-web/src/player/` 按 **设备工作区** 与 **媒体空间** 双轴隔离，禁止跨区耦合。

## 目录结构

- `shared/`：公共播放内核与基础组件（`device.ts`、`useKeyboardShortcuts.ts`、`types.ts`、`useMediaCore.tsx`、`Overlays.tsx`、`Menus.tsx`、`DeviceWorkspaceRouter.tsx`）以及触控专用辅助（`useTouchBrightness.ts`、`TouchStage.tsx`）。
- `devices/pc/`：桌面端工作区（`PcPlayerWorkspace.tsx`、`PcTransportBar.tsx`、`PcStage.tsx`、`PcContextMenu.tsx`、`PcStatsOverlay.tsx`、`PcShortcutsModal.tsx`、`PcVolumeHud.tsx`、`usePcAudioBoost.ts`）。
- `devices/ipad/`：平板端触控工作区（`IpadPlayerWorkspace.tsx`、`IpadTransportBar.tsx`）。
- `devices/phone/`：手机端工作区（`PhonePlayerWorkspace.tsx`、`PhoneTransportBar.tsx`、`usePhoneOrientation.ts`）。
- `spaces/ordinary/`：普通影视库 / 文件 / 分享播放空间（`OrdinaryVideoPlayer.tsx`、`useOrdinaryDanmaku.ts`）。
- `spaces/private-long/`：私密长视频空间（`PrivateLongVideoPlayer.tsx`）。
- `spaces/private-short/`：私密短视频空间（`PrivateShortsPlayer.tsx`）。

## 不可突破的隔离红线

1. **PC 端严禁亮度控制**：`devices/pc/` 禁止导入 `useTouchBrightness`、`TouchStage` 或 `BrightnessHud`，禁止在 `<video>` 上设置 `filter: brightness(...)`，禁止在工具菜单或队列抽屉渲染亮度开关/滑块；Windows 触屏本（`(hover: hover) and (pointer: fine)`）必须归入 `pc`。
2. **亮度手势仅限 iPad 与手机**：左侧竖滑调节亮度（右侧禁止音量滑动）仅允许在 `devices/ipad/`、`devices/phone/` 以及 `PrivateShortsPlayer`（`device !== "pc"`）启用。iPadOS 桌面模式 UA（`Macintosh` 且 `maxTouchPoints > 1`）归入 `ipad`。
3. **空间路由边界**：[VideoPlayer.tsx](../components/VideoPlayer.tsx) 只做 `PrivateLongVideoPlayer` 与 `OrdinaryVideoPlayer` 的路由分发；[ShortsFeed.tsx](../components/ShortsFeed.tsx) 只保留 `PrivateShortsPlayer` 的兼容重导出；手机自动横屏仅限 `ordinary` 空间非竖屏视频。
4. **桌面小窗边界**：[MiniVideoPlayer.tsx](../components/MiniVideoPlayer.tsx) 仅限桌面端 `ordinary` 且非私密/非密码受限视频，进入 `/@private`、锁屏或登出时必须自动销毁。
5. **回归测试**：修改任意工作区后必须保证 `src/player/playerWorkspaces.test.tsx`、`src/player/pcPlayerFeatures.test.tsx` 与 `src/components/VideoPlayer.test.tsx` 全部通过。

## 跨区协作

- 长视频先按空间分发，再由 `shared/DeviceWorkspaceRouter.tsx` 选择设备。设备只消费 `SpaceAdapter`，不得导入其他设备或任意空间的实现。PC 与 iPad 键盘共用 `shared/useKeyboardShortcuts.ts`，设备差异由调用方传入。
- 手机私密专用能力放在 `devices/phone/private/`，入口按设备及私密状态启用。短视频独立分发，禁止把手机私密手势或偏好带入普通、PC 或 iPad。仅普通空间通过 `media/services/` 调用普通影视服务。
- [依赖检查](../architecture.test.ts) 覆盖入口和直接导入。改动共享内核还要回归三类设备、普通与私密、长短视频切换。手机私密策略同时跑 `devices/phone/private/policy.test.ts`。
