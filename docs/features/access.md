# 账户与工作台

[功能总树](../../FEATURES.md) · [协作告知](../../AI-COLLAB.md) · 每个顿号分隔的动作都是可单独派工的叶子。

> 页面从 App 分派。目录入口是普通路径，登录、分享和后台各自处理跳转。标记为服务端的能力并不表示自研页面有同名按钮。


## 访问与身份

| 节点 | 分支 | 功能叶子 | 代码与测试入口 | 至少核对 |
|---|---|---|---|---|
| AUTH-01 | 启动 | 首次初始化、公开设置、路由回退、登录后返回 | [main.tsx](../../ppeelist-web/src/main.tsx) · [App.tsx](../../ppeelist-web/src/App.tsx) · [Login.tsx](../../ppeelist-web/src/pages/Login.tsx) · [lib/config.ts](../../ppeelist-web/src/lib/config.ts) · [lib/types.ts](../../ppeelist-web/src/lib/types.ts) · [api/auth.ts](../../ppeelist-web/src/api/auth.ts) · [handles/setup.go](../../server/handles/setup.go) | 全新实例与已配置实例分开验证 |
| AUTH-02 | 登录 | 账号密码、哈希登录、两步验证、登出、过期重登 | [Login.tsx](../../ppeelist-web/src/pages/Login.tsx) · [api/auth.ts](../../ppeelist-web/src/api/auth.ts) · [stores/session.ts](../../ppeelist-web/src/stores/session.ts) · [handles/auth.go](../../server/handles/auth.go) · [internal/authn/](../../internal/authn) | 失败后无有效新会话 |
| AUTH-03 | 联合登录 | SSO发起、回调、取令牌、LDAP认证 | [handles/ssologin.go](../../server/handles/ssologin.go) · [handles/ldap_login.go](../../server/handles/ldap_login.go) · [handles/ssologin_origin_test.go](../../server/handles/ssologin_origin_test.go) | 回跳来源合法 |
| AUTH-04 | 身份凭据 | WebAuthn注册、凭据登录、移除凭据、SSH公钥管理 | [handles/webauthn.go](../../server/handles/webauthn.go) · [handles/sshkey.go](../../server/handles/sshkey.go) · [sshkey.go](../../internal/op/sshkey.go) | 只能管理授权账号 |
| AUTH-05 | 会话设备 | 当前账号、更新信息、列出设备、撤销设备 | [Devices.tsx](../../ppeelist-web/src/components/Devices.tsx) · [api/devices.ts](../../ppeelist-web/src/api/devices.ts) · [handles/ppeelist_devices.go](../../server/handles/ppeelist_devices.go) · [handles/user.go](../../server/handles/user.go) · [ppeelist_sessions.go](../../server/common/ppeelist_sessions.go) | 撤销后旧令牌无效 |
| AUTH-06 | 观影档案 | 新建档案、编辑档案、删除档案、切换档案、解锁主档案、限制目录 | [Profiles.tsx](../../ppeelist-web/src/components/Profiles.tsx) · [stores/profiles.ts](../../ppeelist-web/src/stores/profiles.ts) · [api/profiles.ts](../../ppeelist-web/src/api/profiles.ts) · [handles/ppeelist_profiles.go](../../server/handles/ppeelist_profiles.go) · [ppeelist/profiles.go](../../internal/ppeelist/profiles.go) | 子档案不可进私密空间 |
| AUTH-07 | 权限链 | 请求鉴权、目录密码、档案过滤、路径转换、只读控制 | [lib/api.ts](../../ppeelist-web/src/lib/api.ts) · [lib/perm.ts](../../ppeelist-web/src/lib/perm.ts) · [lib/path.ts](../../ppeelist-web/src/lib/path.ts) · [auth.go](../../server/middlewares/auth.go) · [check.go](../../server/middlewares/check.go) · [profile_policy_test.go](../../server/middlewares/profile_policy_test.go) · [ppeelist/paths.go](../../internal/ppeelist/paths.go) · [ppeelist_roots.go](../../internal/model/ppeelist_roots.go) | 匿名与受限档案均不能越界 |

## 导航与反馈

| 节点 | 分支 | 功能叶子 | 代码与测试入口 | 至少核对 |
|---|---|---|---|---|
| UI-01 | 工作台 | 顶部导航、移动导航、底部操作、固定入口、隐藏入口手势 | [TopBar.tsx](../../ppeelist-web/src/components/TopBar.tsx) · [MobileNav.tsx](../../ppeelist-web/src/components/MobileNav.tsx) · [Dock.tsx](../../ppeelist-web/src/components/Dock.tsx) · [stores/pins.ts](../../ppeelist-web/src/stores/pins.ts) · [hooks/useStealthTrigger.ts](../../ppeelist-web/src/hooks/useStealthTrigger.ts) | 键盘与触控入口一致 |
| UI-02 | 命令面板 | 快捷命令、路径定位、跨目录检索、状态反馈 | [Palette.tsx](../../ppeelist-web/src/components/Palette.tsx) · [handles/ppeelist_search.go](../../server/handles/ppeelist_search.go) · [handles/search.go](../../server/handles/search.go) | 无结果与拒绝访问可区分 |
| UI-03 | 主题与偏好 | 主题、品牌标记、视图记忆、旧键迁移、精简模式 | [theme.ts](../../ppeelist-web/src/components/theme.ts) · [Mark.tsx](../../ppeelist-web/src/components/Mark.tsx) · [lib/brand.ts](../../ppeelist-web/src/lib/brand.ts) · [lib/lite.ts](../../ppeelist-web/src/lib/lite.ts) · [stores/prefs.ts](../../ppeelist-web/src/stores/prefs.ts) · [lib/storageCompat.ts](../../ppeelist-web/src/lib/storageCompat.ts) · [ppeelist/brand.go](../../internal/ppeelist/brand.go) · [ppeelist/brand_png.go](../../internal/ppeelist/brand_png.go) | 旧偏好可恢复 |
| UI-04 | 交互层 | 对话框、抽屉、菜单、选择器、焦点恢复 | [Dialogs.tsx](../../ppeelist-web/src/components/Dialogs.tsx) · [Sheet.tsx](../../ppeelist-web/src/components/Sheet.tsx) · [Menu.tsx](../../ppeelist-web/src/components/Menu.tsx) · [Select.tsx](../../ppeelist-web/src/components/Select.tsx) · [stores/ui.ts](../../ppeelist-web/src/stores/ui.ts) · [lib/overlayFocus.ts](../../ppeelist-web/src/lib/overlayFocus.ts) | Esc仅关闭顶层 |
| UI-05 | 运行反馈 | 网络提示、错误恢复、通知提示、请求缓存 | [ErrorState.tsx](../../ppeelist-web/src/components/ErrorState.tsx) · [NetworkBanner.tsx](../../ppeelist-web/src/components/NetworkBanner.tsx) · [Toaster.tsx](../../ppeelist-web/src/components/Toaster.tsx) · [stores/toast.ts](../../ppeelist-web/src/stores/toast.ts) · [lib/errors.ts](../../ppeelist-web/src/lib/errors.ts) · [lib/query.ts](../../ppeelist-web/src/lib/query.ts) | 离线后重连不重复提交 |
| UI-06 | 共享表现 | 断点、尺寸观测、过渡、数字滚动、文本分段、进度环 | [hooks/useMedia.ts](../../ppeelist-web/src/hooks/useMedia.ts) · [hooks/useSize.ts](../../ppeelist-web/src/hooks/useSize.ts) · [lib/motion.ts](../../ppeelist-web/src/lib/motion.ts) · [lib/flip.ts](../../ppeelist-web/src/lib/flip.ts) · [NumberRoll.tsx](../../ppeelist-web/src/components/NumberRoll.tsx) · [SplitText.tsx](../../ppeelist-web/src/components/SplitText.tsx) · [Ring.tsx](../../ppeelist-web/src/components/Ring.tsx) · [index.css](../../ppeelist-web/src/styles/index.css) | 触控尺寸和减少动效偏好 |
