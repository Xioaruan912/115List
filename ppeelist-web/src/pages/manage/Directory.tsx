import {
  ArrowRightIcon,
  ArrowsLeftRightIcon,
  CloudArrowDownIcon,
  DesktopIcon,
  FilmSlateIcon,
  FileMagnifyingGlassIcon,
  GlobeIcon,
  HardDrivesIcon,
  KeyIcon,
  LockKeyIcon,
  MagnifyingGlassIcon,
  PaintBrushIcon,
  PlayCircleIcon,
  PlugsConnectedIcon,
  SlidersHorizontalIcon,
  StackIcon,
  SubtitlesIcon,
  UsersThreeIcon,
  XIcon,
  type Icon,
} from "@phosphor-icons/react";
import { useState } from "react";
import { Link } from "wouter";
import { settingTerms } from "./settingNames";

type Entry = { id: number; path: string; label: string; icon: Icon; terms: string };
const sections: { title: string; items: Entry[] }[] = [
  {
    title: "媒体服务",
    items: [
      {
        id: 100,
        path: "library",
        label: "影视库",
        icon: FilmSlateIcon,
        terms: "生效目录 电影 剧集 海报 语言 TMDB 令牌 缓存 未匹配 STRM 导出",
      },
      {
        id: 102,
        path: "private",
        label: "扩展库",
        icon: LockKeyIcon,
        terms: "扩展媒体库 私密 隐私 隐身 访问密码 长视频 短视频 刮削 目录 账号 JavDB 代理 MetaTube",
      },
      {
        id: 103,
        path: "playback",
        label: "字幕、弹幕与通知",
        icon: SubtitlesIcon,
        terms: "射手网 令牌 在线字幕 自动匹配 弹弹play 消息推送 通知 Bark Telegram 飞书 钉钉 Webhook",
      },
      {
        id: 104,
        path: "resources",
        label: "资源搜索",
        icon: FileMagnifyingGlassIcon,
        terms: "找资源 搜索源 盘搜 115 磁力 默认保存位置",
      },
    ],
  },
  {
    title: "站点与外观",
    items: [
      {
        id: 1,
        path: "site",
        label: "站点",
        icon: GlobeIcon,
        terms: "标题 公告 分页 默认页大小 搜索引擎",
      },
      {
        id: 2,
        path: "style",
        label: "样式",
        icon: PaintBrushIcon,
        terms: "外观 主题 图标 Logo favicon 主色 自定义 head body",
      },
      { id: 3, path: "preview", label: "预览", icon: PlayCircleIcon, terms: "视频 音频 图片 文本 自动播放 格式 外部预览 嵌入 分享 压缩包" },
      {
        id: 4,
        path: "global",
        label: "全局",
        icon: SlidersHorizontalIcon,
        terms: "直链 签名 代理 隐藏 文件名 OCR 上传",
      },
    ],
  },
  {
    title: "登录与认证",
    items: [
      { id: 101, path: "login", label: "登录与设备", icon: DesktopIcon, terms: "登录 会话 有效期 设备 安全" },
      { id: 7, path: "sso", label: "单点登录", icon: KeyIcon, terms: "SSO OAuth OIDC 客户端 默认目录 权限 回调 密钥" },
      { id: 8, path: "ldap", label: "LDAP", icon: UsersThreeIcon, terms: "目录服务 身份认证 用户 默认目录 权限 搜索过滤 密码" },
    ],
  },
  {
    title: "文件与传输",
    items: [
      { id: 11, path: "traffic", label: "流量", icon: ArrowsLeftRightIcon, terms: "限速 带宽 传输" },
      { id: 6, path: "index", label: "索引", icon: StackIcon, terms: "文件搜索 深度 忽略路径 自动更新 忽略目录" },
      { id: 5, path: "offline", label: "离线下载", icon: CloudArrowDownIcon, terms: "下载器 aria2 qBittorrent" },
      { id: 9, path: "s3", label: "S3", icon: HardDrivesIcon, terms: "对象存储" },
      { id: 10, path: "ftp", label: "FTP", icon: PlugsConnectedIcon, terms: "服务端口 文件传输 SFTP TLS 被动模式" },
    ],
  },
];
export const settingsEntries = sections.flatMap((s) => s.items);
export function settingsPath(path: string) {
  return "/@manage/settings/" + path;
}
export function SettingSearch({
  query,
  setQuery,
  label,
  placeholder,
}: {
  query: string;
  setQuery: (q: string) => void;
  label: string;
  placeholder: string;
}) {
  return (
    <div className="manage-search">
      <MagnifyingGlassIcon size={19} aria-hidden />
      <input
        type="search"
        aria-label={label}
        placeholder={placeholder}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && query) {
            e.stopPropagation();
            setQuery("");
          }
        }}
      />
      {query && (
        <button type="button" aria-label="清除搜索" onClick={() => setQuery("")}>
          <XIcon size={16} />
        </button>
      )}
    </div>
  );
}
export function Directory({
  drafts,
  compact = false,
  onChoose,
  active,
}: {
  onChoose?: () => void;
  active?: number;
  drafts: Record<number, Record<string, unknown>>;
  compact?: boolean;
}) {
  const [query, setQuery] = useState("");
  const term = query.trim().toLowerCase();
  const groups = sections
    .map((section) => ({
      ...section,
      items: section.items.filter((item) =>
        [section.title, item.label, item.terms, item.path, settingTerms(item.id)].join(" ").toLowerCase().includes(term),
      ),
    }))
    .filter((s) => s.items.length);
  return (
    <div className={compact ? "manage-directory compact" : "manage-directory"}>
      <div className="manage-directory-head">
        {!compact && <h2 className="text-[27px] font-semibold tracking-tight">设置</h2>}
        <SettingSearch
          query={query}
          setQuery={setQuery}
          label="搜索设置分类"
          placeholder="搜索设置，如字幕、令牌"
        />
      </div>
      <div className="manage-categories">
        {groups.map(({ title, items }) => (
          <section key={title}>
            <h3>{title}</h3>
            {items.map(({ path, label, icon: Glyph, id }) => (
              <Link
                key={path}
                href={settingsPath(path)}
                onClick={onChoose}
                aria-current={active === id ? "page" : undefined}
              >
                <Glyph size={20} aria-hidden />
                <span>{label}</span>
                {Object.keys(drafts[id] ?? {}).length > 0 && (
                  <span className="text-sm text-accent-text">未保存</span>
                )}
                <ArrowRightIcon className="ml-auto" size={16} aria-hidden />
              </Link>
            ))}
          </section>
        ))}
      </div>
      {!groups.length && (
        <div role="status" className="py-12 text-center text-muted">
          没有匹配的分类
          <button type="button" className="btn btn-line ml-3" onClick={() => setQuery("")}>
            显示全部
          </button>
        </div>
      )}
    </div>
  );
}
