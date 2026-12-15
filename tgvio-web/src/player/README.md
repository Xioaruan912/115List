# Player Workspaces (`src/player/`)

The video player is isolated along two orthogonal axes: **device workspace** and **media space**.

## Directory Layout

- `shared/`: Core playback engine and reusable UI primitives (`device.ts`, `types.ts`, `useMediaCore.tsx`, `Overlays.tsx`, `Menus.tsx`, `DeviceWorkspaceRouter.tsx`). Touch-only helpers (`useTouchBrightness.ts`, `TouchStage.tsx`) live here too, but **must never** be imported by `devices/pc/`.
- `devices/pc/`: Desktop/laptop workspace (`PcPlayerWorkspace.tsx`, `PcTransportBar.tsx`, `PcStage.tsx`, `usePcShortcuts.ts`). Zero brightness state, zero `<video style={{ filter: brightness(...) }}>`, zero touch brightness gestures, and zero brightness toggles in menus or queue drawers.
- `devices/ipad/`: Tablet touch workspace (`IpadPlayerWorkspace.tsx`, `IpadTransportBar.tsx`) with tap-only popovers, keyboard shortcuts for external keyboards, left-edge vertical brightness gesture, and `±5s` double-tap seek.
- `devices/phone/`: Phone workspace (`PhonePlayerWorkspace.tsx`, `PhoneTransportBar.tsx`, `usePhoneOrientation.ts`) with CSS landscape rotation (ordinary space only), bottom sheets in portrait, and left-edge vertical brightness gesture.
- `spaces/ordinary/`: Ordinary library, file browser, and share-link playback (`OrdinaryVideoPlayer.tsx`, `useOrdinaryDanmaku.ts`), with progress persistence, intro/outro learning, subtitle track memory, and danmaku integration.
- `spaces/private-long/`: Private cinema and adult-path long-form playback (`PrivateLongVideoPlayer.tsx`), with `:private` scopes, incognito mode, private bookmarks, `MovieQueue` drawer, and privacy curtain.
- `spaces/private-short/`: Private vertical short-video feed (`PrivateShortsPlayer.tsx`), gating touch brightness on `device !== "pc"`.

## Isolation Rules

1. `devices/pc/` must never import `useTouchBrightness`, `TouchStage`, or `BrightnessHud`.
2. `spaces/*` implement `SpaceAdapter` and route to devices exclusively through `DeviceWorkspaceRouter`.
3. `src/components/VideoPlayer.tsx` is only a thin space router between `OrdinaryVideoPlayer` and `PrivateLongVideoPlayer`.
