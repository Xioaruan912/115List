import {
  TextAaIcon,
  ArrowClockwiseIcon, ArrowsLeftRightIcon, CheckSquareIcon, ChecksIcon, CloudArrowDownIcon, DotsThreeIcon, CopyIcon, DownloadSimpleIcon, FolderPlusIcon,
  GearIcon, LinkIcon, MagnetIcon, ShareNetworkIcon, ListChecksIcon, PencilSimpleIcon, TrashIcon, UploadSimpleIcon, XIcon, FolderSimpleIcon,
} from "@phosphor-icons/react";
import { motion, useMotionValue, useReducedMotion, useSpring, useTransform, type MotionValue } from "motion/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation } from "wouter";
import { useDir } from "../hooks/useDir";
import { useLibraryScope } from "../hooks/useLibraryScope";
import { useResourceRoot } from "../hooks/useResourceRoot";
import { useCanHover, useIsMobile } from "../hooks/useMedia";
import * as actions from "../lib/actions";
import { can, isAdmin, isGuest, Perm } from "../lib/perm";
import { useSession } from "../stores/session";
import { activeProfileOf, useProfiles } from "../stores/profiles";
import { readDirectorySelection, useUi } from "../stores/ui";
import { useUploads } from "../stores/uploads";
import { pickFiles } from "./DirectoryView";
import { Menu, type MenuAnchorRect } from "./Menu";
import { MobileNav } from "./MobileNav";
import { NumberRoll } from "./NumberRoll";
import { Ring } from "./Ring";
import { Sheet } from "./Sheet";

/** One dock button. On desktop it swells as the pointer nears, like the macOS dock (scale only). */
function DockButton({ label, onClick, children, mouseX, magnify, active, badge }: {
  label: string;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
  mouseX: MotionValue<number>;
  magnify: boolean;
  active?: boolean;
  badge?: ReactNode;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const distance = useTransform(mouseX, x => {
    const rect = ref.current?.getBoundingClientRect();
    return rect && Number.isFinite(x) ? x - (rect.left + rect.width / 2) : 999;
  });
  const target = useTransform(distance, [-120, 0, 120], [1, magnify ? 1.08 : 1, 1], { clamp: true });
  const scale = useSpring(target, { stiffness: 420, damping: 26, mass: 0.5 });
  const y = useTransform(scale, [1, 1.08], [0, -2]);
  return (
    <motion.button
      ref={ref}
      style={{ scale, y, transformOrigin: "50% 100%" }}
      whileTap={magnify ? { scale: 0.97 } : undefined}
      className={`group/dock relative grid size-11 place-items-center rounded-[14px] transition-colors ${active ? "bg-accent text-accent-ink" : "text-ink hover:bg-[var(--hover)]"}`}
      onClick={onClick}
      aria-label={label}
    >
      {children}
      {badge}
      <span className="pointer-events-none absolute -top-9 left-1/2 -translate-x-1/2 translate-y-1 whitespace-nowrap rounded-lg bg-ink px-2 py-1 text-[12px] font-medium text-bg opacity-0 transition duration-200 group-hover/dock:translate-y-0 group-hover/dock:opacity-100 [@media(hover:none)]:hidden">
        {label}
      </span>
    </motion.button>
  );
}

function UploadsBadge() {
  const jobs = useUploads(state => state.jobs);
  const active = jobs.filter(job => job.state === "running" || job.state === "queued");
  if (!active.length) return null;
  const total = active.reduce((sum, job) => sum + job.size, 0) || 1;
  const sent = active.reduce((sum, job) => sum + job.sent, 0);
  return (
    <span className="pointer-events-none absolute inset-0 grid place-items-center">
      <Ring value={sent / total} size={40} stroke={2} track={false} />
    </span>
  );
}

export function Dock({ path }: { path: string }) {
  const [, navigate] = useLocation();
  const me = useSession(state => state.me);
  const list = useDir(path);
  const scope = useUi(state => state.directorySelection?.dir === path ? state.directorySelection : null);
  const selected = useUi(state => state.directorySelection?.dir === path && state.directorySelection.items && state.selectionDir === path ? state.selected : null);
  const openDialog = useUi(state => state.openDialog);
  const covered = useUi(state => !!(state.viewer || state.palette));
  const setUploads = useUi(state => state.setUploads);
  const uploadsOpen = useUi(state => state.uploads);
  const addUploads = useUploads(state => state.add);
  const mobile = useIsMobile();
  const hover = useCanHover();
  const reduced = useReducedMotion();
  const magnify = hover && !reduced;
  const mouseX = useMotionValue(Number.POSITIVE_INFINITY);
  const [uploadMenu, setUploadMenu] = useState<MenuAnchorRect | null>(null);
  const uploadBtnRef = useRef<HTMLElement | null>(null);
  const [panel, setPanel] = useState<"files" | "selection" | null>(null);
  const activeId = useProfiles(s => s.activeId);
  const profiles = useProfiles(s => s.items);
  const admin = isAdmin(me) && !activeId;
  const isKids = !!activeProfileOf({ activeId, items: profiles })?.kids;
  useEffect(() => { setPanel(null); setUploadMenu(null); }, [path, mobile]);

  const items = scope?.items ?? [];
  const writable = can(me, Perm.Write, list.data?.write);
  // 115 storages take share links straight into the folder.
  const on115 = writable && /115/.test(list.data?.provider ?? "");
  const count = selected?.size ?? 0;
  const chosen = selected ? [...selected].flatMap(name => {
    const item = scope?.byName.get(name);
    return item ? [item] : [];
  }) : [];
  const pickFirst = () => {
    const picked = readDirectorySelection(path, scope);
    const first = picked?.scope.items[0];
    if (first) useUi.getState().select(path, [first.name]);
  };
  const toggleAll = () => {
    const active = readDirectorySelection(path, scope);
    if (!active) return;
    useUi.getState().select(path, active.names.size === active.scope.items.length ? [] : active.scope.byName.keys());
  };
  const withSelection = (run: () => void) => {
    const current = readDirectorySelection(path, scope);
    if (current && current.names.size > 0 && current.names === selected) run();
  };
  useEffect(() => {
    if (!count) setPanel(panel => panel === "selection" ? null : panel);
  }, [count]);
  const library = useLibraryScope();
  const resourceRoot = useResourceRoot();

  const dockContent = (
    <motion.div key="dock" className="flex items-end gap-1"
      initial={false}>
      {resourceRoot.at(path) && (
        <DockButton label="找资源" mouseX={mouseX} magnify={magnify} onClick={() => openDialog({ kind: "resources" })}>
          <MagnetIcon size={20} />
        </DockButton>
      )}
      {writable && (
        <DockButton label="上传" mouseX={mouseX} magnify={magnify}
          onClick={event => {
            uploadBtnRef.current = event.currentTarget;
            if (uploadMenu) { setUploadMenu(null); return; }
            const r = event.currentTarget.getBoundingClientRect();
            setUploadMenu({ top: r.top, bottom: r.bottom, left: r.left, right: r.right });
          }}>
          <UploadSimpleIcon size={20} />
        </DockButton>
      )}
      {writable && (
        <DockButton label="新建文件夹" mouseX={mouseX} magnify={magnify} onClick={() => openDialog({ kind: "mkdir", dir: path })}>
          <FolderPlusIcon size={20} />
        </DockButton>
      )}
      <DockButton label="刷新" mouseX={mouseX} magnify={magnify} onClick={() => void actions.reload(path, true, true)}>
        <ArrowClockwiseIcon size={20} />
      </DockButton>
      {items.length > 0 && (
        <DockButton label="选择" mouseX={mouseX} magnify={magnify} onClick={pickFirst}>
          <CheckSquareIcon size={20} />
        </DockButton>
      )}
      {me && me.role !== 1 && (
        <DockButton label="传输" mouseX={mouseX} magnify={magnify} active={uploadsOpen} onClick={() => setUploads(!uploadsOpen)} badge={<UploadsBadge />}>
          <ListChecksIcon size={20} />
        </DockButton>
      )}
      {admin && (
        <>
          <span className="mx-1 mb-3 h-5 w-px bg-line-strong" />
          <DockButton label="管理" mouseX={mouseX} magnify={magnify} onClick={() => navigate("/@manage")}>
            <GearIcon size={20} />
          </DockButton>
        </>
      )}
    </motion.div>
  );

  const single = chosen.length === 1 ? chosen[0] : null;
  const selectionContent = (
    <motion.div key="selection" className="flex items-center gap-0.5 pl-1 sm:gap-1 sm:pl-2"
      initial={false}>
      <button className="icon-btn" aria-label="取消选择" onClick={() => useUi.getState().clearSelection()}><XIcon size={18} /></button>
      <span className="pr-1 text-[13.5px] font-medium sm:min-w-[4.5rem] sm:pr-2">
        <span className="max-sm:hidden">已选 </span><NumberRoll value={count} className="font-semibold text-accent-text" />
      </span>
      <button className="btn btn-ghost h-10 px-3 text-[13px] max-sm:hidden" onClick={toggleAll}>
        {count === items.length ? "全不选" : "全选"}
      </button>
      <button className="icon-btn size-10 sm:hidden" aria-label={count === items.length ? "全不选" : "全选"} onClick={toggleAll}>
        <ChecksIcon size={19} weight={count === items.length ? "bold" : "regular"} />
      </button>
      <span className="mx-1 h-5 w-px bg-line-strong max-sm:hidden" />
      {single && !single.is_dir && (
        <button className="icon-btn size-10" aria-label="下载" title="下载" onClick={() => withSelection(() => actions.download(path, single))}><DownloadSimpleIcon size={19} /></button>
      )}
      <button className="icon-btn size-10" aria-label="复制链接" title="复制链接" disabled={!chosen.some(item => !item.is_dir)}
        onClick={() => withSelection(() => void actions.copyLinks(path, chosen.filter(item => !item.is_dir)))}><LinkIcon size={19} /></button>
      {can(me, Perm.Share) && (
        <button className="icon-btn size-10" aria-label="分享" title="分享" onClick={() => withSelection(() => openDialog({ kind: "share", dir: path, names: [...(selected ?? [])] }))}><ShareNetworkIcon size={19} /></button>
      )}
      {single && can(me, Perm.Rename) && (
        <button className="icon-btn size-10" aria-label="重命名" title="重命名" onClick={() => withSelection(() => openDialog({ kind: "rename", dir: path, obj: single }))}><PencilSimpleIcon size={19} /></button>
      )}
      {can(me, Perm.Rename) && !isGuest(me) && library.has(path) && actions.tmdbTargets(path, chosen).length > 0 && (
        <button className="icon-btn size-10" aria-label="整理" title="整理"
          onClick={() => withSelection(() => openDialog({ kind: "tmdb-rename", targets: actions.tmdbTargets(path, chosen) }))}><TextAaIcon size={19} /></button>
      )}
      {can(me, Perm.Move) && (
        <button className="icon-btn size-10 max-sm:hidden" aria-label="移动" title="移动到" onClick={() => withSelection(() => openDialog({ kind: "transfer", mode: "move", dir: path, names: [...(selected ?? [])] }))}><ArrowsLeftRightIcon size={19} /></button>
      )}
      {can(me, Perm.Copy) && (
        <button className="icon-btn size-10 max-sm:hidden" aria-label="复制" title="复制到" onClick={() => withSelection(() => openDialog({ kind: "transfer", mode: "copy", dir: path, names: [...(selected ?? [])] }))}><CopyIcon size={19} /></button>
      )}
      <button className="icon-btn size-10 sm:[@media(pointer:fine)]:hidden" aria-label="更多" onClick={event => {
        const r = event.currentTarget.getBoundingClientRect();
        withSelection(() => {
          const target = chosen[0];
          if (target) useUi.getState().openMenu({ x: r.left, y: r.top, dir: path, obj: target });
        });
      }}><DotsThreeIcon size={20} weight="bold" /></button>
      {can(me, Perm.Remove) && (
        <button className="icon-btn size-10 text-danger hover:text-danger" aria-label="删除" title="删除" onClick={() => withSelection(() => openDialog({ kind: "delete", dir: path, names: [...(selected ?? [])] }))}><TrashIcon size={19} /></button>
      )}
    </motion.div>
  );

  const names = [...(selected ?? [])];
  const files = chosen.filter(item => !item.is_dir);
  const targets = can(me, Perm.Rename) && !isGuest(me) && library.has(path) ? actions.tmdbTargets(path, chosen) : [];
  const canTransfer = !!me && me.role !== 1;
  const uploadEntries = [
    { label: "上传文件", icon: <UploadSimpleIcon size={18} />, run: () => pickFiles(upload => addUploads(path, upload)) },
    { label: "上传文件夹", icon: <FolderSimpleIcon size={18} />, run: () => pickFiles(upload => addUploads(path, upload), true) },
    ...(can(me, Perm.Offline) ? [{ label: "离线下载", icon: <CloudArrowDownIcon size={18} />, run: () => openDialog({ kind: "offline", dir: path }) }] : []),
    ...(on115 && !activeId ? [{ label: "转存 115 分享", icon: <LinkIcon size={18} />, run: () => openDialog({ kind: "share115", dir: path }) }] : []),
  ];
  const mobileEntries = panel === "selection" ? [
    ...(single && !single.is_dir ? [{ label: "下载", icon: <DownloadSimpleIcon size={18} />, run: () => actions.download(path, single) }] : []),
    ...(files.length ? [{ label: "复制链接", icon: <LinkIcon size={18} />, run: () => void actions.copyLinks(path, files) }] : []),
    ...(can(me, Perm.Share) ? [{ label: "分享", icon: <ShareNetworkIcon size={18} />, run: () => openDialog({ kind: "share", dir: path, names }) }] : []),
    ...(single && can(me, Perm.Rename) ? [{ label: "重命名", icon: <PencilSimpleIcon size={18} />, run: () => openDialog({ kind: "rename", dir: path, obj: single }) }] : []),
    ...(targets.length ? [{ label: "整理", icon: <TextAaIcon size={18} />, run: () => openDialog({ kind: "tmdb-rename", targets }) }] : []),
    ...(can(me, Perm.Move) ? [{ label: "移动到", icon: <ArrowsLeftRightIcon size={18} />, run: () => openDialog({ kind: "transfer", mode: "move", dir: path, names }) }] : []),
    ...(can(me, Perm.Copy) ? [{ label: "复制到", icon: <CopyIcon size={18} />, run: () => openDialog({ kind: "transfer", mode: "copy", dir: path, names }) }] : []),
    ...(can(me, Perm.Remove) ? [{ label: "删除", icon: <TrashIcon size={18} />, run: () => openDialog({ kind: "delete", dir: path, names }), danger: true }] : []),
  ] : [
    ...(writable ? [...uploadEntries, { label: "新建文件夹", icon: <FolderPlusIcon size={18} />, run: () => openDialog({ kind: "mkdir", dir: path }) }] : []),
    { label: "刷新", icon: <ArrowClockwiseIcon size={18} />, run: () => void actions.reload(path, true, true) },
    ...(items.length ? [{ label: "选择文件", icon: <CheckSquareIcon size={18} />, run: pickFirst }] : []),
    ...(canTransfer ? [{ label: "传输", icon: <ListChecksIcon size={18} />, run: () => setUploads(!uploadsOpen) }] : []),
    ...(!isGuest(me) && !isKids && !activeId && resourceRoot.enabled ? [{ label: "找资源", icon: <MagnetIcon size={18} />, run: () => openDialog({ kind: "resources", base: resourceRoot.folder }) }] : []),
    ...(admin ? [{ label: "管理", icon: <GearIcon size={18} />, run: () => navigate("/@manage") }] : []),
  ];

  if (mobile) return covered ? null : <>
    {count > 0 ? (
      <nav aria-label="文件选择" data-mobile-filebar
        className="glass fixed inset-x-3 bottom-[max(0.5rem,env(safe-area-inset-bottom))] z-30 mx-auto flex min-h-13 max-w-[420px] items-center gap-1 rounded-[18px] px-2 hairline"
        style={{ boxShadow: "var(--shadow-float)" }}>
        <button type="button" className="btn btn-ghost min-h-11 shrink-0 px-2 text-[12px]" onClick={() => useUi.getState().clearSelection()}>取消选择</button>
        <span className="min-w-0 flex-1 truncate text-[12px] tabular" role="status">已选 {count} 项</span>
        <button type="button" className="btn btn-ghost min-h-11 shrink-0 px-2 text-[12px]"
          onClick={toggleAll}>{count === items.length ? "全不选" : "全选"}</button>
        <button type="button" className="btn btn-ghost min-h-11 shrink-0 px-2 text-[12px]" aria-haspopup="dialog" onClick={() => withSelection(() => setPanel("selection"))}>更多</button>
      </nav>
    ) : (
      <MobileNav fileActions={<button type="button" aria-haspopup="dialog"
        onClick={() => setPanel("files")}
        className="relative flex min-h-11 min-w-11 flex-1 flex-col items-center justify-center gap-0.5 rounded-[12px] text-[12px] text-muted active:text-accent-text">
        <DotsThreeIcon size={19} weight="bold" /><span>文件操作</span>
      </button>} />
    )}
    <Sheet open={panel === (count ? "selection" : "files")} title={panel === "selection" ? "已选文件操作" : "文件操作"} onClose={() => setPanel(null)}>
      <div className="grid gap-1">
        {mobileEntries.length === 0 && <p className="py-4 text-muted">当前没有可用的文件操作。</p>}
        {mobileEntries.map(entry => <button key={entry.label} type="button"
          className={`flex min-h-11 items-center gap-3 rounded-[10px] px-2 text-left text-[14px] hover:bg-[var(--hover)] ${"danger" in entry && entry.danger ? "text-danger" : ""}`}
          onClick={() => { setPanel(null); if (panel === "selection") withSelection(entry.run); else entry.run(); }}>{entry.icon}{entry.label}</button>)}
      </div>
    </Sheet>
  </>;

  return (
    <>
      <div aria-label="文件工具" className="pointer-events-none fixed inset-x-0 bottom-0 z-30 hidden justify-center px-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:flex">
        <motion.div
          className="glass pointer-events-auto flex max-w-full items-end overflow-x-auto rounded-[20px] p-1.5 hairline [scrollbar-width:none]"
          style={{ boxShadow: "var(--shadow-float)", borderRadius: 20 }}
          onPointerMove={event => { if (event.pointerType === "mouse") mouseX.set(event.clientX); }}
          onPointerLeave={() => mouseX.set(Number.POSITIVE_INFINITY)}
        >
          {count > 0 ? selectionContent : dockContent}
        </motion.div>
      </div>
      <Menu
        open={!!uploadMenu}
        x={uploadMenu?.left ?? 0}
        y={(uploadMenu?.bottom ?? 0) + 6}
        anchorRect={uploadMenu}
        triggerRef={uploadBtnRef}
        onClose={() => setUploadMenu(null)}
        entries={uploadEntries}
      />
    </>
  );
}
