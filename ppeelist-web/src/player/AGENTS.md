# ppeelist 播放器工作区规范

`ppeelist-web/src/player/` 按 **设备工作区** 与 **媒体空间** 双轴隔离，禁止跨区耦合。

## 目录结构

- `shared/`：公共播放内核与基础组件（`device.ts`、`types.ts`、`useMediaCore.tsx`、`Overlays.tsx`、`Menus.tsx`、`DeviceWorkspaceRouter.tsx`）以及触控专用辅助（`useTouchBrightness.ts`、`TouchStage.tsx`）。
- `devices/pc/`：桌面端工作区（`PcPlayerWorkspace.tsx`、`PcTransportBar.tsx`、`PcStage.tsx`、`PcContextMenu.tsx`、`PcStatsOverlay.tsx`、`PcShortcutsModal.tsx`、`PcVolumeHud.tsx`、`usePcAudioBoost.ts`、`usePcShortcuts.ts`）。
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
