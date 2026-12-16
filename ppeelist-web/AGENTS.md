# ppeelist-web 前端规范

本目录为 `ppeelist` 自研前端（React + Vite + Tailwind v4 + Motion），构建产物经 `ppeelist/prepare-web.sh` 嵌入 Go 二进制。

## 硬性约定

- **存储键前缀**：新写入的 `localStorage` / `sessionStorage` 键一律使用 `ppeelist:` 前缀；读取入口已接入 [storageCompat.ts](src/lib/storageCompat.ts) 自动迁移旧 `tgvio-web:*` 键并清理旧键，禁止再新增 `tgvio-web:` 键名。
- **接口路径**：所有新请求使用 `/api/ppeelist/...`、`/api/admin/ppeelist/...` 与 `/ppeelist/...`（兼容别名由后端路由统一承载）。
- **设计系统与文案**：近黑底 `#0c0c0d` + 单一酸橙绿 `--accent: #c4ec5c`；图标统一使用 Phosphor（`XxxIcon`）；界面与日志前缀（`[ppeelist]`）用简洁中文，禁止 emoji 与英文破折号（em dash）。
- **视觉与动效流程**：涉及新页面、组件重构或视觉打磨时遵守 [前端规范](../docs/frontend-workflow.md)，并在真实浏览器检查桌面 `1440px` 与手机 `390px` 渲染结果。
- **播放器隔离**：任何播放器改动须先阅读 [播放器 AGENTS.md](src/player/AGENTS.md)。
- **影视库隔离**：改 `Library`、`CinemaDetailSheet`、`CinemaEpisodes`、`DirectoryView`、`PosterSettings` 或播放联动时读[影视库规范](src/media/AGENTS.md)。播放器和影视库交界同时读两份子规范。
- **样式隔离**：单设备或单空间样式限定在对应根节点。屏宽不能替代设备识别，普通与私密不能仅靠 CSS 区分数据权限。

## 交付检查

```sh
npm run check
```
