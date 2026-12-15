# 115List 前端与展示页规范

[返回项目规范](../AGENTS.md) · [前端 AGENTS.md](../ppeelist-web/AGENTS.md) · [前端代码地图](../ppeelist-web/README.md) · [构建与部署](../ppeelist/README.md)

## 工作流

### 常规前端开发（Global AI Frontend Design Workflow）

涉及**新页面、新组件、UI 改版或视觉打磨**时，按以下 4 阶段依次执行（纯后端/业务逻辑改动跳过）：

1. **Phase 1：设计研究（`ui-ux-pro-max`）**
   - 分析产品场景与用户目标，**优先沿用本项目既有视觉系统（见下方产品与视觉契约）**，绝不另起一套互相冲突的 Design System。
   - 按需查询本地设计智能补充排版、色彩与交互规范。
2. **Phase 2：视觉设计与实现（`frontend-design`）**
   - 用排版与留白区分信息层级，避免模板化布局、紫蓝渐变、嵌套卡片和无意义装饰。
   - 补齐全部交互态：`hover`、`focus-visible`、`active`、`disabled`、`loading`、`empty`、`error`。
3. **Phase 3：真实浏览器视觉验收（绝不凭代码臆测）**
   - 在真实浏览器（Playwright / Chromium / `/browser`）打开实际渲染页面。
   - 同时检查 **桌面端（`1440px`）** 与 **移动端（`390px`）** 截图，核验布局平衡、断行溢出、对比度、深浅主题与交互反馈。
4. **Phase 4：设计评审与打磨（`impeccable`）**
   - 依次执行 `critique`（启发式评审）、`polish`（排版/间距/对齐细节）与 `audit`（可访问性、键盘焦点、响应式）。
   - 每轮修改后重新截图验证，默认至少完成 **2 轮** 基于证据的视觉打磨；确实已无问题时停止，不做多余改动。

### 展示页、落地页与 README 动效工作流（苹果工作流 / Apple-style Cinematic Frontend Workflow）

涉及**产品展示页、创意落地页、品牌横幅、动效 README 或滚动叙事体验**时，按任务体量分级执行：

- **Light（轻量级）**：局部视觉或微交互打磨，直接走精简设计 + 真实浏览器 `1440px` / `390px` 验收 + `impeccable` 打磨。
- **Standard（标准级）**：常规展示页、动效 README / SVG 视觉重塑：资产审计 → 视觉与动效设计 → Hero 优先实现 → 真实浏览器深浅主题与双端验收 → 2 轮精修。
- **Cinematic（电影级）**：多场景滚动叙事页：完整 6 阶段（视觉研究 → 艺术/资产方向与 2–3 真实原型对比 → 强制滚动分镜 → Hero First GSAP + ScrollTrigger 工程实现 → 实测性能与多进度点 QA → 跨阶段根因回溯评审）。
- **核心原则**：
  - 动效服务于空间关系与理解，而不是堆叠装饰；必须支持 `prefers-reduced-motion: reduce`。
  - 实验室指标标注为 **Lab**，不得把合成测试当成真实用户数据或编造通过结论。

---

## 产品与视觉契约

本仓库嵌入自研前端 `ppeelist-web/`（React + Vite + Tailwind v4 + Motion），不依赖官方 OpenList-Frontend。

### 定位与视觉系统

- **产品定位**：面向普通用户的私人影院与网盘（短视频、电影、剧集、图片），桌面与 iPhone / iPad 同样顺手。内容（封面与海报）是主角，界面退后。
- **色彩**：近黑底 `#0c0c0d`（浅色模式冷灰底）+ 唯一强调色 **酸橙绿 `--accent: #c4ec5c`**（`--accent-ink: #11140b`）。强调色仅用于焦点、进度、主按钮与选中；危险操作用 `--danger`。禁止紫蓝渐变、外发光、渐变大字。
- **层次与组件**：靠字号、字重、留白和 1px 发丝线（`hairline`）建立层次，少用厚重阴影；浮层（Dock、菜单、面板）使用 `glass` 与 `--shadow-float`。
- **字体与圆角**：Geist / Geist Mono（自托管），数字用 `tabular`，大标题紧字距 `-0.04em`。圆角固定三档：控件 `10`、卡片 `14`、面板 `22`，胶囊仅用于开关与徽标。
- **图标与文案**：图标统一使用 Phosphor（`XxxIcon`），不手画杂乱 SVG；界面文字用简洁中文，**不用 emoji，不用英文破折号（em dash）**。
- **隐私与主题**：深浅主题跟随系统，登录页固定深色（`.theme-dark`）且登录前不展示任何网盘内容；片库封面默认模糊（悬停或长按显示），官方 TMDB 公开海报不模糊。

### 动效与交互契约

- 动效表达空间关系（推进/拉远 `Stage`、原位放大 `Viewer`、重排 `lib/flip.ts`、Dock 变形），优先弹簧（`lib/motion.ts`），仅动画 `transform` 和 `opacity`。
- 大列表使用虚拟滚动（`@tanstack/react-virtual`，`useFlushSync: false`），连续手势值用 motion value，不进 React state，不监听 `window.scroll`。
- `prefers-reduced-motion` 下所有动效平稳降级，功能不受影响。
- 错误统一经 `ppeelist-web/src/lib/errors.ts` 翻译为自然中文原因 + 下一步建议，不直接把原始英文/路径暴露给普通用户（仅保留「复制详情」）。
- 操作采用乐观更新：先更新本地缓存让界面即时响应，再后台向服务器校准，失败时回滚并提示。

### 播放器回归检查

- 触屏默认全屏仅用于普通影视库的非竖屏视频。手机竖持时检查横屏舞台、手势方向与字幕避让，iPad 检查底栏和弹层。
- 播放器按 `ppeelist-web/src/player/{shared,devices,spaces}` 工作区隔离（见 [播放器 AGENTS.md](../ppeelist-web/src/player/AGENTS.md)）。左侧竖滑调亮度仅限 iPad 与手机工作区，右侧竖滑不调音量；PC 工作区严禁亮度状态、滤镜、触控亮度手势与菜单亮度项。短视频上下滑动切片，连续滑动后画面、声音和进度应指向同一条。长视频左右双击快退或快进 5 秒。
- 用合成媒体检查私密模式、无痕进度与锁屏脱敏。模拟触控和真机结果分开报告。
