import {
  ArrowRightIcon, ChartBarIcon, ClockCounterClockwiseIcon, CloudArrowDownIcon, FilmReelIcon, FolderIcon, LinkIcon, DesktopIcon, EyeIcon, EyeSlashIcon, FolderPlusIcon, GaugeIcon, GearIcon, HardDrivesIcon,
  ListBulletsIcon, ListChecksIcon, MagnifyingGlassIcon, MoonIcon, PushPinIcon, SignOutIcon, SquaresFourIcon, SunIcon, TelevisionSimpleIcon, UploadSimpleIcon, UsersIcon,
} from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLocation } from "wouter";
import { isAdultPath } from "../api/adult";
import { search, siteSearch } from "../api/fs";
import { posterSrc } from "../api/posters";
import { libraryQuery } from "../lib/librarySync";
import { passwordFor, useDir } from "../hooks/useDir";
import { kindOf } from "../lib/kind";
import { spring } from "../lib/motion";
import { useOverlayFocus } from "../lib/overlayFocus";
import { basename, encodePath, join, parent } from "../lib/path";
import { can, isAdmin, isGuest, Perm } from "../lib/perm";
import { usePins } from "../stores/pins";
import { usePrefs } from "../stores/prefs";
import { useProfiles } from "../stores/profiles";
import { useSession } from "../stores/session";
import { useUi } from "../stores/ui";
import { useUploads } from "../stores/uploads";
import { pickFiles } from "./DirectoryView";
import { KindIcon } from "./KindIcon";
import { switchTheme } from "./theme";

interface Entry {
  id: string;
  section: string;
  label: string;
  detail?: string;
  icon: ReactNode;
  run: () => void;
}

function useDebounced<T>(value: T, ms: number): T {
  const [state, setState] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setState(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return state;
}

/** Fuzzy-ish match per whitespace token: every token's characters appear in order. Contiguous, early hits score higher. */
function tokenScore(t: string, q: string): number {
  const direct = t.indexOf(q);
  if (direct >= 0) return 1000 - direct;
  let position = -1;
  let gaps = 0;
  for (const char of q) {
    const next = t.indexOf(char, position + 1);
    if (next < 0) return -1;
    gaps += next - position - 1;
    position = next;
  }
  return 500 - gaps;
}

export function score(text: string, query: string): number {
  const t = text.toLowerCase();
  let total = 0;
  for (const token of query.toLowerCase().split(/\s+/).filter(Boolean)) {
    const s = tokenScore(t, token);
    if (s < 0) return -1;
    total += s;
  }
  return total;
}

function PaletteBody({ path }: { path: string }) {
  const [, navigate] = useLocation();
  const setPalette = useUi(state => state.setPalette);
  const me = useSession(state => state.me);
  const settings = useSession(state => state.settings);
  const list = useDir(path);
  const pinned = usePins(state => state.pinned);
  const recent = usePins(state => state.recent);
  const view = usePrefs(state => state.view);
  const blur = usePrefs(state => state.blur);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const present = useIsPresent();
  const panel = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useOverlayFocus({
    layer: panel, present, initial: "input", loop: true, restoreCurrentViewAfterNavigation: true,
    // TopBar replaces its search button with a layout placeholder while we
    // are open. Use the re-mounted trigger if the original element is gone.
    fallback: () => document.querySelector<HTMLElement>('#root header button[aria-label="搜索"]'),
    canTakeFocus: () => {
      const ui = useUi.getState();
      const profiles = useProfiles.getState();
      return ui.palette && !(ui.dialog || ui.viewer || profiles.switcherOpen || profiles.managerOpen);
    },
    canReturn: () => {
      const ui = useUi.getState();
      const profiles = useProfiles.getState();
      return !(ui.palette || ui.dialog || ui.viewer || ui.menu || ui.uploads || ui.tasks || profiles.switcherOpen || profiles.managerOpen);
    },
  });
  const term = query.trim();
  const debounced = useDebounced(term, 320);
  const indexed = !!settings.search_index && settings.search_index !== "none";

  const profileId = useProfiles(state => state.activeId);
  const cinemaLib = useQuery({
    queryKey: ["library", me?.id, profileId],
    queryFn: libraryQuery,
    enabled: !isGuest(me),
    staleTime: 5 * 60_000,
    retry: false,
  });

  const currentTerm = term === debounced;
  const canSearchIndex = indexed && term.length >= 2;
  const canSearchSite = !indexed && !isGuest(me) && !!term;
  const remote = useQuery({
    queryKey: ["search", me?.id, profileId, path, debounced],
    queryFn: () => search(path, debounced, 0, 40, passwordFor(path)),
    enabled: currentTerm && canSearchIndex,
    staleTime: 30_000,
    retry: false,
  });
  // Without OpenList's index (115 would have to be crawled): names of folders
  // already opened, and TMDB titles, from the server.
  const site = useQuery({
    queryKey: ["site-search", me?.id, profileId, debounced],
    queryFn: () => siteSearch(debounced),
    enabled: currentTerm && canSearchSite,
    staleTime: 30_000,
    retry: false,
  });

  const indexData = currentTerm && canSearchIndex ? remote.data : undefined;
  const siteData = currentTerm && canSearchSite ? site.data : undefined;
  const relevant = term ? [list, ...(!isGuest(me) ? [cinemaLib] : []), ...(currentTerm && canSearchIndex ? [remote] : []), ...(currentTerm && canSearchSite ? [site] : [])] : [];
  const searching = (!!term && !currentTerm && (canSearchIndex || canSearchSite)) || relevant.some(result => result.isPending && !result.isPaused);
  const unavailable = relevant.filter(result => result.isError || result.isPaused);
  const retry = () => {
    if (list.isError || list.isPaused) void list.refetch();
    if (!isGuest(me) && (cinemaLib.isError || cinemaLib.isPaused)) void cinemaLib.refetch();
    if (currentTerm && canSearchIndex && (remote.isError || remote.isPaused)) void remote.refetch();
    if (currentTerm && canSearchSite && (site.isError || site.isPaused)) void site.refetch();
  };
  const close = (): void => setPalette(false);

  const entries = useMemo<Entry[]>(() => {
    const q = query.trim();
    const out: Entry[] = [];
    const items = list.data?.content ?? [];
    const local = q
      ? items.map(item => ({ item, s: score(item.name, q) })).filter(hit => hit.s >= 0).sort((a, b) => b.s - a.s).slice(0, 8).map(hit => hit.item)
      : [];
    for (const item of local) {
      out.push({
        id: `local:${item.name}`,
        section: "当前文件夹",
        label: item.name,
        icon: <KindIcon kind={kindOf(item)} size={16} weight={item.is_dir ? "duotone" : "regular"} />,
        run: () => {
          close();
          if (item.is_dir) navigate(encodePath(join(path, item.name)));
          else useUi.getState().openViewer(path, item.name, null);
        },
      });
    }
    // Instant client-side search across Cinema Poster Library
    if (q && cinemaLib.data?.items?.length) {
      const libHits = cinemaLib.data.items
        .map(it => ({ it, s: score(`${it.title} ${it.original ?? ""} ${basename(it.path)}`, q) }))
        .filter(h => h.s >= 0)
        .sort((a, b) => b.s - a.s)
        .slice(0, 8);
      for (const { it } of libHits) {
        out.push({
          id: `lib:${it.path}`,
          section: "影视片库",
          label: `${it.title}${it.year ? ` (${it.year})` : ""}`,
          detail: it.path,
          icon: it.poster
            ? <img src={posterSrc(it.poster, "w185")} alt="" className="h-[22px] w-[15px] rounded-[3px] object-cover" />
            : <FilmReelIcon size={16} />,
          run: () => {
            close();
            if (it.file) {
              const dir = parent(it.path);
              navigate(encodePath(dir));
              useUi.getState().openViewer(dir, basename(it.path), null);
            } else {
              navigate(encodePath(it.path));
            }
          },
        });
      }
    }
    // Pinned & Recent folders (never surface private or locked directories)
    const visiblePins = pinned.filter(p => !isAdultPath(p));
    const matchedPins = q
      ? visiblePins.filter(p => score(p, q) >= 0)
      : visiblePins;
    for (const p of matchedPins) {
      out.push({
        id: `pin:${p}`,
        section: "置顶目录",
        label: basename(p) || p,
        detail: p,
        icon: <PushPinIcon size={15} weight="fill" className="text-accent-text" />,
        run: () => { close(); navigate(encodePath(p)); },
      });
    }
    const recentFiltered = recent
      .filter(p => p !== path && !visiblePins.includes(p) && !isAdultPath(p) && (!q || score(p, q) >= 0))
      .slice(0, q ? 4 : 5);
    for (const p of recentFiltered) {
      out.push({
        id: `recent:${p}`,
        section: "最近目录",
        label: basename(p) || p,
        detail: p,
        icon: <ClockCounterClockwiseIcon size={15} />,
        run: () => { close(); navigate(encodePath(p)); },
      });
    }
    for (const hit of siteData?.items ?? []) {
      const full = join(hit.parent, hit.name);
      out.push({
        id: `site:${full}`,
        section: "全站搜索",
        label: hit.poster ? `${hit.poster.title}${hit.poster.year ? ` (${hit.poster.year})` : ""}` : hit.name,
        detail: hit.poster ? full : hit.parent,
        icon: hit.poster?.poster
          ? <img src={posterSrc(hit.poster.poster, "w185")} alt="" className="h-[22px] w-[15px] rounded-[3px] object-cover" />
          : <KindIcon kind={kindOf({ name: hit.name, is_dir: hit.is_dir, type: 0 })} size={16} weight={hit.is_dir ? "duotone" : "regular"} />,
        run: () => {
          close();
          if (hit.is_dir) navigate(encodePath(full));
          else { navigate(encodePath(hit.parent)); useUi.getState().openViewer(hit.parent, hit.name, null); }
        },
      });
    }
    for (const node of indexData?.content ?? []) {
      const full = join(node.parent, node.name);
      out.push({
        id: `remote:${full}`,
        section: "全局搜索",
        label: node.name,
        detail: node.parent,
        icon: <KindIcon kind={kindOf(node)} size={16} weight={node.is_dir ? "duotone" : "regular"} />,
        run: () => {
          close();
          if (node.is_dir) navigate(encodePath(full));
          else { navigate(encodePath(node.parent)); useUi.getState().openViewer(node.parent, node.name, null); }
        },
      });
    }
    const writable = can(me, Perm.Write, list.data?.write);
    const commands: Omit<Entry, "section">[] = [
      ...(writable ? [
        { id: "mkdir", label: "新建文件夹", icon: <FolderPlusIcon size={16} />, run: () => useUi.getState().openDialog({ kind: "mkdir", dir: path }) },
        { id: "upload", label: "上传文件", icon: <UploadSimpleIcon size={16} />, run: () => { close(); pickFiles(files => useUploads.getState().add(path, files)); } },
      ] : []),
      ...(can(me, Perm.Offline) ? [{ id: "offline", label: "离线下载", icon: <CloudArrowDownIcon size={16} />, run: () => useUi.getState().openDialog({ kind: "offline", dir: path }) }] : []),
      ...(writable && !profileId && /115/.test(list.data?.provider ?? "") ? [{ id: "share115", label: "转存 115 分享", icon: <LinkIcon size={16} />, run: () => useUi.getState().openDialog({ kind: "share115", dir: path }) }] : []),
      ...(path !== "/" ? [{
        id: "pin-dir",
        label: pinned.includes(path) ? "取消置顶当前目录" : "置顶当前目录",
        icon: <PushPinIcon size={16} weight={pinned.includes(path) ? "fill" : "regular"} />,
        run: () => { usePins.getState().togglePin(path); close(); },
      }] : []),
      { id: "switch-profile", label: "切换观影档案", icon: <UsersIcon size={16} />, run: () => { close(); useProfiles.getState().openSwitcher(); } },
      { id: "manage-profile", label: "管理观影档案", icon: <GearIcon size={16} />, run: () => { close(); useProfiles.getState().openManager(); } },
      { id: "go-library", label: "打开影视片库", icon: <FilmReelIcon size={16} />, run: () => { close(); navigate("/@library"); } },
      { id: "go-insights", label: "观影足迹与空间洞察", icon: <ChartBarIcon size={16} />, run: () => { close(); navigate("/@library?panel=insights"); } },
      { id: "go-strm", label: "STRM 媒体库与虚拟挂载", icon: <TelevisionSimpleIcon size={16} />, run: () => { close(); navigate("/@library?panel=strm"); } },
      { id: "go-root", label: "返回网盘根目录", icon: <FolderIcon size={16} />, run: () => { close(); navigate("/"); } },
      { id: "view", label: view === "grid" ? "切换到列表视图" : "切换到网格视图", icon: view === "grid" ? <ListBulletsIcon size={16} /> : <SquaresFourIcon size={16} />, run: () => { usePrefs.getState().setView(view === "grid" ? "list" : "grid"); close(); } },
      { id: "blur", label: blur ? "显示封面" : "模糊封面", icon: blur ? <EyeIcon size={16} /> : <EyeSlashIcon size={16} />, run: () => { usePrefs.getState().setBlur(!blur); close(); } },
      { id: "dark", label: "深色主题", icon: <MoonIcon size={16} />, run: () => { close(); switchTheme("dark"); } },
      { id: "light", label: "浅色主题", icon: <SunIcon size={16} />, run: () => { close(); switchTheme("light"); } },
      { id: "system", label: "跟随系统主题", icon: <DesktopIcon size={16} />, run: () => { close(); switchTheme("system"); } },
      { id: "transfers", label: "传输与任务", icon: <ListChecksIcon size={16} />, run: () => { close(); useUi.getState().setUploads(true); } },
      ...(isAdmin(me) ? [
        { id: "m-overview", label: "管理：概览", icon: <GaugeIcon size={16} />, run: () => { close(); navigate("/@manage"); } },
        { id: "m-storages", label: "管理：存储", icon: <HardDrivesIcon size={16} />, run: () => { close(); navigate("/@manage/storages"); } },
        { id: "m-users", label: "管理：用户", icon: <UsersIcon size={16} />, run: () => { close(); navigate("/@manage/users"); } },
        { id: "m-settings", label: "管理：设置", icon: <GearIcon size={16} />, run: () => { close(); navigate("/@manage/settings"); } },
      ] : []),
      { id: "logout", label: "退出登录", icon: <SignOutIcon size={16} />, run: () => { close(); void useSession.getState().signOut(); } },
    ];
    const matched = q ? commands.map(command => ({ command, s: score(command.label, q) })).filter(hit => hit.s >= 0).sort((a, b) => b.s - a.s).map(hit => hit.command) : commands;
    if (!profileId && (q === "//" || q === "@space" || q === "/@space" || q === "/@private")) {
      out.unshift({ id: "go-space", section: "跳转", label: "打开扩展空间", icon: <FolderIcon size={16} />, run: () => { close(); navigate("/@space"); } });
    } else if (q.startsWith("/") && !q.includes(" ")) {
      out.unshift({ id: "goto", section: "跳转", label: `打开 ${q}`, icon: <ArrowRightIcon size={16} />, run: () => { close(); navigate(encodePath(q)); } });
    }
    out.push(...matched.map(command => ({ ...command, section: "命令" })));
    return out;
  }, [query, list.data, indexData, siteData, cinemaLib.data, pinned, recent, me, path, view, blur, navigate, profileId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { setActive(0); }, [query]);
  useEffect(() => {
    if (!present) return;
    const onEsc = (event: KeyboardEvent): void => {
      const ui = useUi.getState();
      if (event.key === "Escape" && !event.isComposing && ui.palette && !ui.dialog && !ui.viewer) {
        event.preventDefault();
        event.stopImmediatePropagation();
        setPalette(false);
      }
    };
    window.addEventListener("keydown", onEsc, true);
    return () => window.removeEventListener("keydown", onEsc, true);
  }, [present, setPalette]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const onKey = (event: React.KeyboardEvent): void => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") { event.preventDefault(); setActive(index => Math.min(entries.length - 1, index + 1)); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setActive(index => Math.max(0, index - 1)); }
    else if (event.key === "Enter" && event.target instanceof HTMLInputElement) { event.preventDefault(); entries[active]?.run(); }
  };

  let lastSection = "";
  return (
    <div className="fixed inset-0 z-50 flex justify-center px-3 pt-[max(12px,env(safe-area-inset-top))] sm:pt-[12vh]">
      <motion.div className="absolute inset-0 bg-scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={close} />
      <motion.div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label="搜索文件和命令"
        tabIndex={-1}
        layoutId="palette"
        transition={spring.sheet}
        className="relative flex h-fit max-h-[min(560px,80dvh)] w-full max-w-[620px] flex-col overflow-hidden bg-raised hairline"
        style={{ borderRadius: 18, boxShadow: "var(--shadow-float)" }}
        onKeyDown={onKey}
      >
        <motion.div className="flex items-center gap-3 border-b border-line px-4" initial={{ opacity: 0 }} animate={{ opacity: 1, transition: { delay: 0.08 } }}>
          <MagnifyingGlassIcon size={18} className="shrink-0 text-muted" />
          <input
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder="搜索文件、片名，或输入命令"
            className="h-14 min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-faint"
            aria-label="搜索"
          />
          {(searching || relevant.some(result => result.isFetching)) && <span aria-hidden className="spin size-4 rounded-full border-2 border-line-strong border-t-accent" />}
          <kbd className="rounded-md px-1.5 py-0.5 font-mono text-[11px] text-faint hairline">Esc</kbd>
        </motion.div>
        <div ref={listRef} className="min-h-0 overflow-y-auto p-2" role="listbox">
          {searching ? <p className="px-3 py-3 text-center text-muted" role="status">正在搜索…</p> : unavailable.length ? (
            <div className="px-3 py-3 text-center text-muted">
              <p role="status">部分搜索未完成，请重试</p>
              <button type="button" className="btn btn-line mt-1 h-8" onClick={retry}>重试搜索</button>
            </div>
          ) : entries.length === 0 && (
            <p className="px-3 py-8 text-center text-muted" role="status">
              {indexed && term.length === 1 ? "全局搜索至少需要 2 个字符；当前范围没有匹配" : "没有匹配的结果"}
            </p>
          )}
          {entries.map((entry, index) => {
            const heading = entry.section !== lastSection ? entry.section : null;
            lastSection = entry.section;
            return (
              <div key={entry.id}>
                {heading && <p className="px-3 pb-1 pt-3 text-[12px] font-medium text-faint first:pt-1">{heading}</p>}
                <button
                  data-index={index}
                  role="option"
                  aria-selected={index === active}
                  className="relative flex h-11 w-full items-center gap-3 rounded-xl px-3 text-left"
                  onPointerMove={() => setActive(index)}
                  onClick={entry.run}
                >
                  {index === active && <motion.span layoutId="palette-hl" className="absolute inset-0 rounded-xl bg-[var(--hover)]" transition={spring.snappy} />}
                  {index === active && <motion.span layoutId="palette-bar" className="absolute left-0 top-2.5 h-6 w-[3px] rounded-full bg-accent" transition={spring.snappy} />}
                  <span className="relative shrink-0 text-muted">{entry.icon}</span>
                  <span className="relative min-w-0 flex-1 truncate">{entry.label}</span>
                  {entry.detail && <span className="relative max-w-[45%] truncate text-[12px] text-faint">{entry.detail}</span>}
                </button>
              </div>
            );
          })}
          {siteData && (
            <p className="px-3 pb-1 pt-3 text-[11.5px] text-faint tabular">全站搜索覆盖打开过的 {siteData.folders} 个文件夹和 TMDB 片名；没打开过的文件夹，进去一次就能搜到</p>
          )}
        </div>
      </motion.div>
    </div>
  );
}

export function Palette({ path }: { path: string }) {
  const open = useUi(state => state.palette);
  return createPortal(<AnimatePresence>{open && <PaletteBody key="palette" path={path} />}</AnimatePresence>, document.body);
}
