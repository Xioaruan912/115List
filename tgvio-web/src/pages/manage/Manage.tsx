import { ArrowLeftIcon, CaretDownIcon } from "@phosphor-icons/react";
import { lazy, Suspense, useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { Dialogs } from "../../components/Dialogs";
import { Sheet } from "../../components/Sheet";
import { ThemeButton } from "../../components/TopBar";
import { useIsMobile } from "../../hooks/useMedia";
import { useSession } from "../../stores/session";

const PAGES = [
  ["", "概览", lazy(() => import("./Overview"))],
  ["inbox", "入库收件箱", lazy(() => import("./Inbox"))],
  ["storages", "存储", lazy(() => import("./Storages"))],
  ["users", "用户", lazy(() => import("./Users"))],
  ["metas", "元信息", lazy(() => import("./Metas"))],
  ["settings", "设置", lazy(() => import("./Settings"))],
  ["trakt", "Trakt", lazy(() => import("./Trakt"))],
  ["follow", "追番", lazy(() => import("./Follow"))],
  ["tasks", "任务", lazy(() => import("./Tasks"))],
] as const;

export default function Manage() {
  const [location] = useLocation();
  const title = useSession(state => state.settings.site_title) || "OpenList";
  const slug = location.replace(/^\/@manage\/?/, "").split("/")[0];
  const index = Math.max(0, PAGES.findIndex(([key]) => key === slug));
  const mobile = useIsMobile();
  const [navigationOpen, setNavigationOpen] = useState(false);
  useEffect(() => { setNavigationOpen(false); }, [location, mobile]);
  useEffect(() => { document.title = `${PAGES[index][1]} - 管理 - ${title}`; }, [index, title]);
  const Page = PAGES[index][2];

  return (
    <div className="min-h-dvh">
      <header className="glass sticky top-0 z-20 border-b border-line pt-[env(safe-area-inset-top)]">
        <div className="mx-auto flex h-[60px] max-w-[1200px] items-center gap-3 px-3 sm:px-8">
          <Link href="/" className="btn btn-ghost -ml-2 px-2.5" aria-label="返回文件"><ArrowLeftIcon size={17} /><span>文件</span></Link>
          {mobile ? <div className="flex min-w-0 flex-1">
            <button type="button" className="btn btn-line min-h-11 min-w-0 gap-2 px-3" aria-haspopup="dialog" aria-expanded={navigationOpen}
              onClick={() => setNavigationOpen(true)}>
              <span className="truncate">管理 · {PAGES[index][1]}</span><CaretDownIcon size={14} className="shrink-0" aria-hidden />
            </button>
          </div> : <nav className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto" aria-label="管理">
            {PAGES.map(([key, label], i) => (
              <Link key={key} href={key ? `/@manage/${key}` : "/@manage"}
                className={`relative h-9 shrink-0 rounded-[10px] px-3 py-2 touch:h-11 text-[13.5px] transition-colors ${i === index ? "text-ink" : "text-muted hover:text-ink"}`}
                aria-current={i === index ? "page" : undefined}>
                {i === index && <span className="absolute inset-0 rounded-[10px] bg-[var(--hover)]" />}
                {i === index && <span className="absolute inset-x-3 bottom-0.5 h-[2px] rounded-full bg-accent" />}
                <span className="relative">{label}</span>
              </Link>
            ))}
          </nav>}
          <ThemeButton />
        </div>
      </header>
      <main className="mx-auto max-w-[1200px] px-4 pb-24 pt-8 sm:px-8">
        <Suspense key={index} fallback={<div className="space-y-3">{[0, 1, 2].map(i => <div key={i} className="skeleton h-16 rounded-[var(--radius-tile)]" />)}</div>}>
          <Page />
        </Suspense>
      </main>
      <Sheet open={mobile && navigationOpen} title="管理栏目" onClose={() => setNavigationOpen(false)}>
        <nav aria-label="管理" className="grid gap-1">
          {PAGES.map(([key, label], i) => (
            <Link key={key} href={key ? `/@manage/${key}` : "/@manage"} aria-current={i === index ? "page" : undefined}
              className={`flex min-h-11 items-center rounded-[10px] px-3 text-[14px] hover:bg-[var(--hover)] ${i === index ? "bg-accent-soft font-medium text-accent-text" : "text-ink"}`}
              onClick={() => setNavigationOpen(false)}>{label}</Link>
          ))}
        </nav>
      </Sheet>
      <Dialogs />
    </div>
  );
}
