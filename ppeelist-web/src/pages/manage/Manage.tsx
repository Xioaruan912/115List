import {
  ArrowLeftIcon,
  BellRingingIcon,
  CaretRightIcon,
  GearSixIcon,
  HardDrivesIcon,
  TrayIcon,
  ListChecksIcon,
  ListIcon,
  SquaresFourIcon,
  TagIcon,
  UsersIcon,
  VideoCameraIcon,
} from "@phosphor-icons/react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { Dialogs } from "../../components/Dialogs";
import { Sheet } from "../../components/Sheet";
import { ThemeButton } from "../../components/TopBar";
import { useMedia } from "../../hooks/useMedia";
import { useSession } from "../../stores/session";
import "./manage.css";

const pages = [
  ["", "概览", SquaresFourIcon, lazy(() => import("./Overview"))],
  ["tasks", "任务", ListChecksIcon, lazy(() => import("./Tasks"))],
  ["inbox", "入库收件箱", TrayIcon, lazy(() => import("./Inbox"))],
  ["follow", "追番", BellRingingIcon, lazy(() => import("./Follow"))],
  ["trakt", "Trakt", VideoCameraIcon, lazy(() => import("./Trakt"))],
  ["storages", "存储", HardDrivesIcon, lazy(() => import("./Storages"))],
  ["users", "用户", UsersIcon, lazy(() => import("./Users"))],
  ["metas", "元信息", TagIcon, lazy(() => import("./Metas"))],
  ["settings", "设置", GearSixIcon, lazy(() => import("./Settings"))],
] as const;
const sections = [
  ["工作台", ["", "tasks"]],
  ["媒体", ["inbox", "follow", "trakt"]],
  ["系统", ["storages", "users", "metas", "settings"]],
] as const;

function Menu({ active, close }: { active: string; close: () => void }) {
  return (
    <nav aria-label="管理" className="manage-menu">
      {sections.map(([title, keys]) => (
        <section key={title}>
          <h2>{title}</h2>
          {keys.map((key) => {
            const [, label, Glyph] = pages.find((p) => p[0] === key)!;
            return (
              <Link
                key={key}
                href={key ? `/@manage/${key}` : "/@manage"}
                onClick={close}
                aria-current={active === key ? "page" : undefined}
              >
                <Glyph size={20} weight={active === key ? "fill" : "regular"} aria-hidden />
                {label}
              </Link>
            );
          })}
        </section>
      ))}
    </nav>
  );
}

export default function Manage() {
  const [location] = useLocation();
  const title = useSession((state) => state.settings.site_title) || "OpenList";
  const slug = location.replace(/^\/@manage\/?/, "").split("/")[0];
  const [active, label, , Page] = pages.find((p) => p[0] === slug) ?? pages[0];
  const compact = useMedia("(max-width: 959px)");
  const [open, setOpen] = useState(false);
  const main = useRef<HTMLElement>(null);
  useEffect(() => {
    setOpen(false);
    window.scrollTo(0, 0);
    main.current?.focus({ preventScroll: true });
  }, [location]);
  useEffect(() => {
    if (!compact) setOpen(false);
  }, [compact]);
  useEffect(() => {
    document.title = `${label} - 管理 - ${title}`;
  }, [label, title]);
  const home = (
    <Link href="/" className="btn btn-ghost px-2" aria-label="返回文件">
      <ArrowLeftIcon size={18} />
      文件
    </Link>
  );
  return (
    <div className="manage-shell">
      {compact ? (
        <header className="manage-mobile glass">
          <button
            type="button"
            className="btn btn-ghost min-w-0 px-2"
            aria-label="管理栏目"
            aria-expanded={open}
            aria-haspopup="dialog"
            onClick={() => setOpen(true)}
          >
            <ListIcon size={22} />
            <span>管理</span>
            <CaretRightIcon size={14} className="text-muted" />
            <span className="truncate">{label}</span>
          </button>
          <div className="flex shrink-0 items-center gap-1">
            {home}
            <ThemeButton />
          </div>
        </header>
      ) : (
        <aside className="manage-rail">
          <div className="manage-brand">
            <span>
              <SquaresFourIcon size={21} weight="fill" />
            </span>
            管理中心
          </div>
          <Menu active={active} close={() => setOpen(false)} />
          <div className="mt-auto flex items-center justify-between border-t border-line pt-3">
            {home}
            <ThemeButton />
          </div>
        </aside>
      )}
      <main ref={main} tabIndex={-1} className="manage-main">
        <Suspense
          key={active}
          fallback={<div className="skeleton h-28 rounded-2xl" role="status" aria-label="加载中" />}
        >
          <Page />
        </Suspense>
      </main>
      <Sheet open={compact && open} title="管理栏目" onClose={() => setOpen(false)}>
        <Menu active={active} close={() => setOpen(false)} />
      </Sheet>
      <Dialogs />
    </div>
  );
}
