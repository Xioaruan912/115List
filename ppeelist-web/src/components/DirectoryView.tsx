import { ArrowClockwiseIcon, BroomIcon, FolderPlusIcon, LockIcon, MagnetIcon, SparkleIcon, UploadSimpleIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { animate, motion, useIsPresent, useMotionValue, useScroll, useTransform } from "motion/react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type FormEvent, type MouseEvent, type PointerEvent } from "react";
import { useLocation } from "wouter";
import { dirKey, needsPassword, prefetchDir, rememberPassword, useDir } from "../hooks/useDir";
import { useMediaPosters } from "../media/hooks/useMediaPosters";
import { useResourceRoot } from "../hooks/useResourceRoot";
import { useLibraryScope } from "../hooks/useLibraryScope";
import { organize } from "../api/organize";
import { judged, needsOrganizing } from "../lib/organized";
import { categoryCounts, categoryOf, type Category } from "../api/posters";
import { CategoryFilter } from "./CategoryFilter";
import { RenameNudge } from "./RenameNudge";
import { useViewMode } from "../hooks/useViewMode";
import { hasTitlePanel, SeriesPanel, useTitlePanel } from "./SeriesPanel";
import { useThumbs } from "../hooks/useThumbs";
import { useIsMobile } from "../hooks/useMedia";
import { useWidth } from "../hooks/useSize";
import * as actions from "../lib/actions";
import { captureDirectoryAnchor, makeAnchorLayout, makeDirectoryAnchorStore, resolveDirectoryAnchor, type DirectoryAnchor } from "../lib/directoryAnchor";
import * as flip from "../lib/flip";
import { formatBytes } from "../lib/format";
import { spring } from "../lib/motion";
import { basename, encodePath, join } from "../lib/path";
import { can, isAdmin, isGuest, Perm } from "../lib/perm";
import { sortByPoster, sortObjs } from "../lib/sort";
import type { Obj } from "../lib/types";
import { usePrefs, type SortKey } from "../stores/prefs";
import { useProfiles } from "../stores/profiles";
import { useSession } from "../stores/session";
import { directorySelectionActor, makeDirectorySelectionScope, readDirectorySelection, rectOf, useUi } from "../stores/ui";
import { Readme } from "./Readme";
import { SplitText } from "./SplitText";
import { Cinema } from "./Cinema";
import { FolderTile, GridTile, ListRow, type TileHandlers } from "./Tile";
import { ErrorState } from "./ErrorState";

const EMPTY = new Set<string>();
const PULL = 72;
type FolderScroll = { criteria: string; anchor: DirectoryAnchor };
const scrollPositions = makeDirectoryAnchorStore<FolderScroll>(96);

const SIDECAR_FILE = /\.(?:nfo|srt|ass|ssa|vtt|sub|idx|sup)$/i;
const SIDECAR_ART = /^(?:poster|fanart|clearlogo|logo|banner|landscape|thumb|folder|season\d*-poster|.*-(?:thumb|poster|fanart|clearlogo))\.(?:jpe?g|png|webp)$/i;
function isSidecarFile(obj: Obj): boolean {
  return !obj.is_dir && (SIDECAR_FILE.test(obj.name) || SIDECAR_ART.test(obj.name));
}

/** Where the last folder was opened from, so the next view can zoom out of that point. */
export const navOrigin = { x: 0.5, y: 0.3 };

export function pickFiles(onFiles: (files: { file: File; name: string }[]) => void, directory = false): void {
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = true;
  if (directory) input.webkitdirectory = true;
  input.onchange = () => {
    const files = [...(input.files ?? [])].map(file => ({ file, name: file.webkitRelativePath || file.name }));
    if (files.length) onFiles(files);
  };
  input.click();
}

/** Sorting; rating and year show up in folders TMDB knows something in. */
function SortControl({ path, media }: { path: string; media: boolean }) {
  const sortKey = usePrefs(state => state.sortKey);
  const sortDesc = usePrefs(state => state.sortDesc);
  const setSort = usePrefs(state => state.setSort);
  const options = ([["name", "名称"], ["modified", "时间"], ["size", "大小"], ["rating", "评分"], ["year", "年份"]] as [SortKey, string][])
    .filter(([key]) => media || key === sortKey || (key !== "rating" && key !== "year"));
  return (
    <div className="flex items-center gap-1 text-[13px]" role="group" aria-label="排序">
      {options.map(([key, label]) => {
        const active = key === sortKey;
        return (
          <button
            key={key}
            className={`relative h-8 rounded-lg px-2.5 transition-colors touch:h-10 ${active ? "text-ink" : "text-muted hover:text-ink"}`}
            onClick={() => { flip.capture(); setSort(key); }}
            aria-pressed={active}
          >
            {active && <motion.span layoutId={`sort-${path}`} className="absolute inset-0 rounded-lg bg-[var(--hover)]" transition={spring.snappy} />}
            <span className="relative inline-flex items-center gap-1">
              {label}
              {active && (
                <motion.span animate={{ rotate: sortDesc ? 180 : 0 }} transition={spring.pop} className="inline-block text-[10px]">▲</motion.span>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function PasswordGate({ path, onUnlock }: { path: string; onUnlock: () => void }) {
  const [value, setValue] = useState("");
  const [shake, setShake] = useState(0);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (!value) { setShake(n => n + 1); return; }
    rememberPassword(path, value);
    onUnlock();
  };
  return (
    <motion.form
      onSubmit={submit}
      key={shake}
      animate={shake ? { x: [0, -10, 9, -6, 4, 0] } : undefined}
      transition={{ duration: 0.45 }}
      className="mx-auto mt-10 flex w-full max-w-sm flex-col items-start gap-4 px-5"
    >
      <span className="grid size-12 place-items-center rounded-2xl bg-surface text-accent-text hairline"><LockIcon size={22} weight="duotone" /></span>
      <div>
        <h2 className="text-lg font-semibold tracking-tight">这个文件夹需要密码</h2>
        <p className="mt-1 text-muted">密码不会保存，刷新或重新打开网站后要再输入。</p>
      </div>
      <label className="w-full">
        <span className="label">密码</span>
        <input className="field" type="password" autoFocus value={value} onChange={event => setValue(event.target.value)} />
      </label>
      <button className="btn btn-primary" type="submit">打开</button>
    </motion.form>
  );
}

function Skeleton({ view, cols }: { view: "grid" | "list"; cols: number }) {
  const count = view === "grid" ? Math.max(cols, 2) * 2 : 10;
  return (
    <div className={view === "grid" ? "grid gap-2.5" : "flex flex-col gap-1"} style={view === "grid" ? { gridTemplateColumns: `repeat(${Math.max(cols, 2)}, minmax(0, 1fr))` } : undefined}>
      {Array.from({ length: count }, (_, index) => view === "grid" ? (
        <div key={index} className="enter p-1.5" style={{ "--i": index } as React.CSSProperties}>
          <div className="skeleton aspect-[4/3] rounded-[10px]" />
          <div className="skeleton mt-2.5 h-3.5 w-3/4 rounded" />
          <div className="skeleton mt-1.5 h-3 w-1/3 rounded" />
        </div>
      ) : (
        <div key={index} className="enter flex h-[52px] items-center gap-3 px-3" style={{ "--i": index } as React.CSSProperties}>
          <div className="skeleton size-8 rounded-lg" /><div className="skeleton h-3.5 rounded" style={{ width: `${30 + ((index * 37) % 45)}%` }} />
        </div>
      ))}
    </div>
  );
}

export function DirectoryView({ path }: { path: string }) {
  const present = useIsPresent();
  const query = useDir(path);
  const resourceRoot = useResourceRoot();
  const client = useQueryClient();
  const [, navigate] = useLocation();
  const { view } = useViewMode(path);
  const phoneCols = usePrefs(state => state.phoneCols);
  const sortKey = usePrefs(state => state.sortKey);
  const sortDesc = usePrefs(state => state.sortDesc);
  const me = useSession(state => state.me);
  const profileId = useProfiles(state => state.activeId);
  const siteTitle = useSession(state => state.settings.site_title);
  const selected = useUi(state => state.directorySelection?.dir === path && state.directorySelection.items && state.selectionDir === path ? state.selected : EMPTY);
  const mobile = useIsMobile();

  // Posters are asked for in the listing's own order (their query key follows
  // it), then rating and year reorder what they answered.
  const listed = useMemo(() => sortObjs(query.data?.content ?? [], sortKey, sortDesc), [query.data, sortKey, sortDesc]);
  // The folder as a title (a film, a series): the cinema view leaves out its billboard then.
  const titled = hasTitlePanel(useTitlePanel(path, listed).data);
  const writable = can(me, Perm.Write, query.data?.write);
  const { items: posterMap, blur: posterBlur } = useMediaPosters(path, listed);
  const sorted = useMemo(() => sortKey === "rating" || sortKey === "year" ? sortByPoster(listed, sortKey, sortDesc, posterMap) : listed,
    [listed, sortKey, sortDesc, posterMap]);
  const counts = useMemo(() => categoryCounts(listed.map(item => item.name), posterMap), [listed, posterMap]);
  const [catState, setCatState] = useState<{ path: string; cat: Category | "all" }>({ path, cat: "all" });
  const chosenCat = catState.path === path && counts.some(([cat]) => cat === catState.cat) ? catState.cat : "all";
  const byCategory = useMemo(() => chosenCat === "all" ? sorted : sorted.filter(item => categoryOf(posterMap[item.name]) === chosenCat),
    [sorted, chosenCat, posterMap]);
  // 整理模式 (library folders only): just what 按 TMDB 整理命名 still has to do, and downloads not organized yet.
  const library = useLibraryScope();
  const organizable = library.has(path) && path !== "/" && !profileId && !!me && !isGuest(me) && (isAdmin(me) || (can(me, Perm.Rename) && can(me, Perm.Move)));
  const organizing = usePrefs(state => state.organizing) && organizable;
  const setOrganizing = usePrefs(state => state.setOrganizing);
  const pendingQuery = useQuery({ queryKey: ["organize", me?.id ?? 0, path], queryFn: () => organize.pending(path), enabled: organizable, staleTime: 30_000, retry: false });
  const pending = useMemo(() => new Set(pendingQuery.data?.names ?? []), [pendingQuery.data]);
  const done = useMemo(() => new Set(pendingQuery.data?.done ?? []), [pendingQuery.data]);
  // The names 按 TMDB 整理命名 would give, from the server (same rules), asked once posters have answered.
  const checkNames = useMemo(() => listed.filter(judged), [listed]);
  const wantsQuery = useQuery({
    queryKey: ["organize-check", me?.id ?? 0, path, checkNames.length, Object.keys(posterMap).length],
    queryFn: () => organize.check(path, checkNames.filter(item => item.is_dir).map(item => item.name), checkNames.filter(item => !item.is_dir).map(item => item.name)),
    enabled: organizing && checkNames.length > 0,
    staleTime: 60_000,
    placeholderData: previous => previous,
    retry: false,
  });
  const wants = wantsQuery.data?.wants;
  const [showSidecars, setShowSidecars] = useState(false);
  const sidecarCount = useMemo(
    () => (titled && !organizing ? byCategory.filter(isSidecarFile).length : 0),
    [byCategory, titled, organizing],
  );
  const items = useMemo(() => {
    if (organizing) return byCategory.filter(item => needsOrganizing(item, wants?.[item.name], pending, done));
    if (titled && !showSidecars) return byCategory.filter(item => !isSidecarFile(item));
    return byCategory;
  }, [byCategory, organizing, wants, pending, done, titled, showSidecars]);
  const selectionOwner = useRef(Symbol("directory selection")).current;
  const selectionActor = directorySelectionActor();
  const selectionItems = query.isSuccess && !(organizing && !wants && checkNames.length > 0) ? items : null;
  const selectionScope = useMemo(() => makeDirectorySelectionScope(selectionOwner, path, selectionActor, selectionItems),
    [selectionOwner, path, selectionActor, selectionItems]);
  useLayoutEffect(() => { useUi.getState().publishDirectorySelection(selectionScope); }, [selectionScope]);
  useLayoutEffect(() => () => useUi.getState().releaseDirectorySelection(selectionOwner), [selectionOwner]);
  const suspendSelection = () => useUi.getState().suspendDirectorySelection(selectionOwner);
  const thumbMap = useThumbs(path, items);
  // Videos the drive lists without a picture get the one made for them; only
  // those objects change, so the other tiles keep their memo.
  const withThumbs = useMemo(() => {
    const out = new Map<string, Obj>();
    for (const item of items) if (!item.thumb && thumbMap[item.name]) out.set(item.name, { ...item, thumb: thumbMap[item.name] });
    return out;
  }, [items, thumbMap]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const headerClearance = useRef<HTMLSpanElement>(null);
  const width = useWidth(listRef);
  const [listTop, setListTop] = useState(0);
  const [entering, setEntering] = useState(true);
  const anchor = useRef<string | null>(null);

  useEffect(() => {
    setEntering(true);
    const timer = setTimeout(() => setEntering(false), 1400);
    return () => clearTimeout(timer);
  }, [view]);

  const gap = mobile ? (phoneCols === 4 ? 2 : 4) : 10;
  const minTile = mobile ? 150 : 190;
  const density = (mobile ? phoneCols - 2 : 0) as 0 | 1 | 2;
  const cols = view !== "grid" ? 1 : mobile ? phoneCols : Math.max(2, Math.floor((width + gap) / (minTile + gap)));
  const tileWidth = width ? (width - gap * (cols - 1)) / cols : minTile;
  const pad = density ? 8 : 12;
  const tileHeight = view === "grid" ? Math.round((tileWidth - pad) * 0.75 + pad + [60, 40, 22][density]) : 52;

  // Grid view: folders first (covers made of what is inside), then files as thumbnails. List view: one row per item.
  const rows = useMemo(() => {
    const out: { kind: "folders" | "files"; items: Obj[]; size: number; first: number }[] = [];
    const push = (kind: "folders" | "files", list: Obj[], per: number, height: number, offset: number, tail: number, spacing = gap): void => {
      for (let i = 0; i < list.length; i += per) {
        const last = i + per >= list.length;
        out.push({ kind, items: list.slice(i, i + per), size: height + (last ? tail : spacing), first: offset + i });
      }
    };
    if (view === "cinema") return out;
    if (view === "list") { push("files", items, 1, 52, 0, 0, 0); return out; }
    const folderList = items.filter(item => item.is_dir);
    const fileList = items.filter(item => !item.is_dir);
    push("folders", folderList, cols, tileHeight, 0, fileList.length ? 28 : 0);
    push("files", fileList, cols, tileHeight, folderList.length, gap);
    return out;
  }, [items, view, cols, tileHeight, gap]);

  const anchorLayout = useMemo(() => makeAnchorLayout(rows, tileHeight), [rows, tileHeight]);
  // The rows are fixed from layout geometry, not subsequently measured DOM.
  // Updating this key callback invalidates the virtualizer's sizing cache
  // immediately, even if a resize doesn't change the number of rows.
  const getItemKey = useCallback((index: number) => rows[index]?.items[0]?.name ?? index, [rows]);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getItemKey,
    getScrollElement: () => scrollRef.current,
    estimateSize: index => rows[index]?.size ?? tileHeight,
    overscan: 4,
    scrollMargin: listTop,
    useFlushSync: false,
  });

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const update = (): void => setListTop(list.offsetTop);
    update();
    const observer = new ResizeObserver(update);
    if (list.parentElement) observer.observe(list.parentElement);
    return () => observer.disconnect();
  }, []);

  const scrollKey = JSON.stringify([me?.id, profileId, path]);
  const criteria = JSON.stringify([sortKey, sortDesc, chosenCat, organizing, showSidecars]);
  const geometry = `${view}:${cols}:${tileHeight}:${gap}:${listTop}`;
  const position = useRef<(FolderScroll & { key: string; geometry: string; header: number }) | null>(null);

  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    const list = listRef.current;
    if (!query.isSuccess || !scroll || !list || !width) return;
    // Width and header wrapping can be reported in separate observer batches.
    // Don't save/restore against a list origin that hasn't been committed yet.
    if (list.offsetTop !== listTop) { setListTop(list.offsetTop); return; }
    if (organizing && !wants && checkNames.length > 0) return;

    const header = headerClearance.current?.offsetHeight ?? 68;
    const previous = position.current?.key === scrollKey ? position.current : null;
    const saved = previous ?? scrollPositions.get(scrollKey);
    if (saved && (!previous || previous.geometry !== geometry || previous.header !== header)) {
      // Filtering/sorting is deliberate. Keep the natural numeric scroll, not
      // an identity from the previous result order. A plain layout change or
      // return to a folder can preserve the item, even off screen in the new grid.
      if (!previous || saved.criteria === criteria) {
        const from = saved.criteria === criteria ? saved.anchor : { top: saved.anchor.top };
        const next = resolveDirectoryAnchor(from, anchorLayout, listTop, header,
          scroll.scrollHeight - scroll.clientHeight, scroll.clientHeight);
        if (Math.abs(scroll.scrollTop - next) > 0.5) scroll.scrollTop = next;
      }
    }
    const snapshot = captureDirectoryAnchor(anchorLayout, listTop, scroll.scrollTop, header, scroll.clientHeight);
    position.current = { key: scrollKey, geometry, criteria, header, anchor: snapshot };
    scrollPositions.set(scrollKey, position.current);
  }, [query.isSuccess, scrollKey, criteria, geometry, listTop, width, anchorLayout, organizing, wants, checkNames.length]);

  const rememberScroll = (scroll: HTMLDivElement): void => {
    const active = position.current;
    if (!query.isSuccess || !active || active.key !== scrollKey || active.geometry !== geometry || active.criteria !== criteria) return;
    active.anchor = captureDirectoryAnchor(anchorLayout, listTop, scroll.scrollTop, active.header, scroll.clientHeight);
    scrollPositions.set(scrollKey, active);
  };

  useLayoutEffect(() => { flip.play(); }, [items, cols]);

  // Phones: pinch the grid to change the column count (2 to 4), like a photo library.
  const pinch = useRef<{ distance: number } | null>(null);
  const onTouchStart = (event: React.TouchEvent): void => {
    if (event.touches.length === 2 && view === "grid" && mobile) {
      const [a, b] = [event.touches[0], event.touches[1]];
      pinch.current = { distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) };
    } else if (event.touches.length === 1 && (scrollRef.current?.scrollTop ?? 1) <= 0) {
      pullStart.current = event.touches[0].clientY;
    }
  };
  const onTouchMove = (event: React.TouchEvent): void => {
    if (pinch.current && event.touches.length === 2) {
      const [a, b] = [event.touches[0], event.touches[1]];
      const ratio = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) / pinch.current.distance;
      const current = usePrefs.getState().phoneCols;
      const next = ratio > 1.35 && current > 2 ? current - 1 : ratio < 0.74 && current < 4 ? current + 1 : current;
      if (next !== current) {
        flip.capture();
        usePrefs.getState().setPhoneCols(next as 2 | 3 | 4);
        navigator.vibrate?.(6);
        pinch.current = { distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) };
      }
      return;
    }
    if (pullStart.current !== null && event.touches.length === 1) {
      const dy = event.touches[0].clientY - pullStart.current;
      if ((scrollRef.current?.scrollTop ?? 1) > 0 || dy < 0) { pull.set(0); return; }
      const value = Math.min(140, dy * 0.55);
      if (value >= PULL && pull.get() < PULL) navigator.vibrate?.(8);
      pull.set(value);
    }
  };
  const onTouchEnd = (): void => {
    pinch.current = null;
    if (pullStart.current === null) return;
    pullStart.current = null;
    if (pull.get() >= PULL) {
      setRefreshing(true);
      animate(pull, PULL, spring.snappy);
      void actions.reload(path).finally(() => { setRefreshing(false); animate(pull, 0, spring.soft); });
    } else animate(pull, 0, spring.soft);
  };

  const pull = useMotionValue(0);
  const pullStart = useRef<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const pullOpacity = useTransform(pull, [0, PULL], [0, 1]);
  const pullRotate = useTransform(pull, [0, 140], [0, 300]);
  const pullScale = useTransform(pull, [0, PULL], [0.5, 1]);
  const pullColor = useTransform(pull, v => v >= PULL ? "var(--accent)" : "var(--muted)");
  const pullY = useTransform(pull, [0, 140], [0, 40]);

  // iOS fires its own page-zoom gesture events; the grid pinch replaces that here.
  useEffect(() => {
    const element = scrollRef.current;
    if (!element || !mobile) return;
    const stop = (event: Event): void => event.preventDefault();
    element.addEventListener("gesturestart", stop);
    element.addEventListener("gesturechange", stop);
    return () => { element.removeEventListener("gesturestart", stop); element.removeEventListener("gesturechange", stop); };
  }, [mobile]);

  const { scrollY } = useScroll({ container: scrollRef });
  const titleScale = useTransform(scrollY, [0, 140], [1, 0.9]);
  const titleOpacity = useTransform(scrollY, [0, 140], [1, 0.25]);
  const titleY = useTransform(scrollY, [0, 140], [0, 24]);

  const selecting = selected.size > 0;
  const draggedSelection = useRef<typeof selectionScope | null>(null);

  const handlers: TileHandlers = useMemo(() => {
    const ui = useUi.getState;
    const range = (obj: Obj, event: MouseEvent<HTMLElement>, names: ReadonlySet<string>): boolean => {
      if (!event.shiftKey || anchor.current === null || !names.has(anchor.current)) return false;
      const start = items.findIndex(item => item.name === anchor.current);
      const end = items.findIndex(item => item.name === obj.name);
      if (start < 0 || end < 0) return false;
      const from = Math.min(start, end), to = Math.max(start, end);
      ui().select(path, [...names, ...items.slice(from, to + 1).map(item => item.name)]);
      return true;
    };
    return {
      canDrag: !mobile && can(me, Perm.Move),
      onActivate(obj: Obj, event: MouseEvent<HTMLElement>, element: HTMLElement) {
        const current = readDirectorySelection(path, selectionScope);
        if (!current?.scope.byName.has(obj.name)) return;
        if (range(obj, event, current.names)) return;
        if (event.metaKey || event.ctrlKey || current.names.size > 0) {
          anchor.current = obj.name;
          ui().toggle(path, obj.name);
          return;
        }
        if (obj.is_dir) {
          const rect = element.getBoundingClientRect();
          navOrigin.x = (rect.left + rect.width / 2) / window.innerWidth;
          navOrigin.y = (rect.top + rect.height / 2) / window.innerHeight;
          navigate(encodePath(join(path, obj.name)));
        } else {
          ui().openViewer(path, obj.name, rectOf(element.querySelector("[data-thumb]") ?? element));
        }
      },
      onToggle(obj: Obj, event: MouseEvent<HTMLElement>) {
        const current = readDirectorySelection(path, selectionScope);
        if (!current?.scope.byName.has(obj.name)) return;
        if (range(obj, event, current.names)) return;
        anchor.current = obj.name;
        ui().toggle(path, obj.name);
      },
      onMenu(obj: Obj, x: number, y: number) {
        if (readDirectorySelection(path, selectionScope)?.scope.byName.has(obj.name)) ui().openMenu({ x, y, dir: path, obj });
      },
      onLongPress(obj: Obj, x: number, y: number) {
        // Touch: a long press starts selecting (like a photo library); once selecting, it opens the menu.
        const current = readDirectorySelection(path, selectionScope);
        if (!current?.scope.byName.has(obj.name)) return;
        if (current.names.size === 0) { anchor.current = obj.name; ui().toggle(path, obj.name); }
        else ui().openMenu({ x, y, dir: path, obj });
      },
      onHoverFolder(obj: Obj) {
        if (mobile) return;
        const target = join(path, obj.name);
        const timer = setTimeout(() => prefetchDir(client, target), 220);
        const cancel = (): void => clearTimeout(timer);
        document.addEventListener("pointermove", function check(event) {
          const over = (event.target as Element | null)?.closest?.("[data-name]");
          if (over?.getAttribute("data-name") !== obj.name) { cancel(); document.removeEventListener("pointermove", check); }
        });
      },
      onDragStart(obj: Obj, event: DragEvent<HTMLElement>) {
        const current = readDirectorySelection(path, selectionScope);
        if (!current?.scope.byName.has(obj.name)) { event.preventDefault(); return; }
        const names = current.names.has(obj.name) ? [...current.names] : [obj.name];
        draggedSelection.current = selectionScope;
        window.addEventListener("dragend", () => { draggedSelection.current = null; }, { once: true });
        event.dataTransfer.setData("application/x-tgvio", JSON.stringify({ dir: path, names }));
        event.dataTransfer.effectAllowed = "move";
        const ghost = document.createElement("div");
        ghost.textContent = names.length === 1 ? names[0] : `${names.length} 项`;
        ghost.style.cssText = "position:fixed;top:-100px;left:0;padding:6px 12px;border-radius:999px;font:500 13px var(--font-sans);background:var(--accent);color:var(--accent-ink);max-width:240px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis";
        document.body.append(ghost);
        event.dataTransfer.setDragImage(ghost, 16, 16);
        setTimeout(() => ghost.remove(), 0);
      },
      onDropInto(folder: Obj, event: DragEvent<HTMLElement>) {
        event.preventDefault();
        const raw = event.dataTransfer.getData("application/x-tgvio");
        if (!raw || draggedSelection.current !== selectionScope) return;
        draggedSelection.current = null;
        const current = readDirectorySelection(path, selectionScope);
        const data = JSON.parse(raw) as { dir: string; names: string[] };
        if (!current?.scope.byName.has(folder.name) || data.dir !== path || !data.names.every(name => current.scope.byName.has(name))) return;
        const names = data.names.filter(name => name !== folder.name);
        if (names.length) void actions.transfer("move", path, join(path, folder.name), names);
      },
    };
  }, [items, path, mobile, me, client, navigate, selectionScope]);

  // Rubber-band selection on empty space (mouse only).
  const marquee = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; base: Set<string>; moved: boolean; frame: number } | null>(null);
  const onPointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "mouse" || event.button !== 0) return;
    if ((event.target as Element).closest(".tile, [data-name], button, a, input, textarea, form, .prose-ink")) return;
    const current = readDirectorySelection(path, selectionScope);
    if (!current) return;
    drag.current = { x: event.clientX, y: event.clientY, base: event.shiftKey || event.metaKey || event.ctrlKey ? new Set(current.names) : new Set(), moved: false, frame: 0 };
    event.currentTarget.setPointerCapture(event.pointerId);
  }, [path, selectionScope]);
  const onPointerMove = useCallback((event: PointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    const box = marquee.current;
    if (!state || !box) return;
    const x = Math.min(state.x, event.clientX);
    const y = Math.min(state.y, event.clientY);
    const w = Math.abs(event.clientX - state.x);
    const h = Math.abs(event.clientY - state.y);
    if (!state.moved && w + h < 6) return;
    state.moved = true;
    box.style.display = "block";
    box.style.transform = `translate(${x}px, ${y}px)`;
    box.style.width = `${w}px`;
    box.style.height = `${h}px`;
    cancelAnimationFrame(state.frame);
    state.frame = requestAnimationFrame(() => {
      if (!readDirectorySelection(path, selectionScope)) return;
      const hit = new Set(state.base);
      for (const element of scrollRef.current?.querySelectorAll<HTMLElement>("[data-flip]") ?? []) {
        const r = element.getBoundingClientRect();
        if (r.right > x && r.left < x + w && r.bottom > y && r.top < y + h) hit.add(element.dataset.flip!);
      }
      useUi.getState().select(path, hit);
    });
  }, [path, selectionScope]);
  const onPointerUp = useCallback(() => {
    const state = drag.current;
    drag.current = null;
    if (marquee.current) marquee.current.style.display = "none";
    if (state && !state.moved && readDirectorySelection(path, selectionScope)) useUi.getState().clearSelection();
  }, [path, selectionScope]);

  const folders = items.filter(item => item.is_dir).length;
  const files = items.length - folders;
  const bytes = items.reduce((sum, item) => sum + (item.is_dir ? 0 : item.size), 0);
  const title = path === "/" ? siteTitle || "OpenList" : basename(path);

  const upload = (): void => pickFiles(files => void import("../stores/uploads").then(({ useUploads }) => useUploads.getState().add(path, files)));

  let body: React.ReactNode;
  if (query.isPending) {
    body = <Skeleton view={view === "list" ? "list" : "grid"} cols={cols} />;
  } else if (query.isError && needsPassword(query.error)) {
    body = <PasswordGate path={path} onUnlock={() => void client.resetQueries({ queryKey: dirKey(path) })} />;
  } else if (query.isError) {
    body = <ErrorState className="mt-8" error={query.error} onRetry={() => actions.reload(path)} />;
  } else if (organizing && (pendingQuery.isPending || (checkNames.length > 0 && !wants))) {
    body = <p className="mt-6 flex items-center gap-2 text-muted enter"><span className="loader-bars scale-50" aria-hidden><i /><i /><i /><i /></span>正在检查哪些还没整理好…</p>;
  } else if (items.length === 0 && organizing && listed.length > 0) {
    body = (
      <div className="mt-6 flex flex-col items-start gap-3 enter">
        <p className="flex items-center gap-2 text-[15px]"><SparkleIcon size={18} weight="fill" className="text-accent-text" />这里都整理好了</p>
        <button className="btn btn-line" onClick={() => { suspendSelection(); setOrganizing(false); }}>退出整理模式</button>
      </div>
    );
  } else if (items.length === 0) {
    body = (
      <div className="mt-6 flex flex-col items-start gap-4 enter">
        <p className="text-muted">这个文件夹是空的。{writable ? "把文件拖进窗口，或者：" : ""}</p>
        {writable && (
          <div className="flex gap-2">
            <button className="btn btn-primary" onClick={upload}><UploadSimpleIcon size={16} />上传文件</button>
            <button className="btn btn-line" onClick={() => useUi.getState().openDialog({ kind: "mkdir", dir: path })}><FolderPlusIcon size={16} />新建文件夹</button>
          </div>
        )}
      </div>
    );
  } else if (view === "cinema") {
    body = <Cinema key={path} dir={path} items={items} handlers={handlers} posters={posterMap} billboard={!titled} />;
  } else {
    body = (
      <div key={view} className="relative w-full" style={{ height: virtualizer.getTotalSize(), overflowAnchor: "none" }}>
        {virtualizer.getVirtualItems().map(virtual => {
          const row = rows[virtual.index];
          const Item = view === "list" ? ListRow : row.kind === "folders" ? FolderTile : GridTile;
          const per = view === "list" ? 1 : cols;
          return (
            <div
              key={virtual.key}
              className={view === "grid" ? "absolute inset-x-0 top-0 grid" : "absolute inset-x-0 top-0"}
              style={{
                transform: `translateY(${virtual.start - listTop}px)`,
                height: view === "list" ? 52 : tileHeight,
                gridTemplateColumns: view === "grid" ? `repeat(${per}, minmax(0, 1fr))` : undefined,
                columnGap: gap,
              }}
            >
              {row.items.map((obj, offset) => (
                <Item
                  key={obj.name}
                  density={density}
                  dir={path}
                  poster={posterMap[obj.name]}
                  obj={withThumbs.get(obj.name) ?? obj}
                  index={virtual.index * Math.min(per, 4) + offset}
                  selected={selected.has(obj.name)}
                  selecting={selecting}
                  entering={entering}
                  handlers={handlers}
                />
              ))}
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div
      ref={scrollRef}
      data-view={present ? "active" : "leaving"}
      data-poster-blur={posterBlur ? "" : undefined}
      className="absolute inset-0 overflow-y-auto overflow-x-hidden overscroll-contain"
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onTouchCancel={onTouchEnd}
      style={{ pointerEvents: present ? undefined : "none", touchAction: mobile ? "pan-x pan-y" : undefined }}
      onScroll={event => rememberScroll(event.currentTarget)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
    >
      <span ref={headerClearance} className="pointer-events-none invisible absolute left-0 top-0 h-[calc(env(safe-area-inset-top)+68px)] w-0" aria-hidden />
      {mobile && (
        <div className="pointer-events-none sticky top-0 z-10 h-0">
          <motion.div className="absolute left-1/2 top-[calc(env(safe-area-inset-top)+64px)] -ml-4 grid size-8 place-items-center rounded-full bg-raised hairline"
            style={{ opacity: pullOpacity, scale: pullScale, y: pullY, boxShadow: "var(--shadow-lift)" }}>
            <motion.span className={refreshing ? "spin block" : "block"} style={{ rotate: refreshing ? undefined : pullRotate, color: pullColor }}>
              <ArrowClockwiseIcon size={16} weight="bold" />
            </motion.span>
          </motion.div>
        </div>
      )}
      <div className="mx-auto w-full max-w-[1400px] px-3 pt-[calc(env(safe-area-inset-top)+68px)] sm:px-8 sm:pt-[96px]">
        <motion.header style={{ scale: titleScale, opacity: titleOpacity, y: titleY, transformOrigin: "0% 100%" }} className="px-2 pb-5 sm:px-0">
          <div className="flex items-end justify-between gap-4">
            <h1 className="min-w-0 text-[clamp(30px,5.4vw,56px)] font-semibold leading-[1.06] tracking-[-0.04em] break-words">
              <SplitText key={title} text={title} />
            </h1>
            {resourceRoot.at(path) && (
              <button className="btn btn-primary mb-1 h-10 shrink-0 px-4" onClick={() => useUi.getState().openDialog({ kind: "resources" })}>
                <MagnetIcon size={16} />找资源
              </button>
            )}
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
            <p className="text-[13px] text-muted tabular enter" style={{ "--i": 6 } as React.CSSProperties}>
              {query.data ? (
                <>
                  {folders > 0 && <span className="mr-4">{folders} 个文件夹</span>}
                  {files > 0 && <span className="mr-4">{files} 个文件</span>}
                  {bytes > 0 && <span>{formatBytes(bytes)}</span>}
                </>
              ) : " "}
            </p>
            <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
              {counts.length > 1 && <CategoryFilter path={path} counts={counts} total={listed.length} value={chosenCat} onChange={cat => { if (cat !== chosenCat) { suspendSelection(); setCatState({ path, cat }); } }} />}
              {listed.length > 1 && <SortControl path={path} media={Object.keys(posterMap).length > 0} />}
              {organizable && listed.length > 0 && (
                <button aria-pressed={organizing} onClick={() => { flip.capture(); suspendSelection(); setOrganizing(!organizing); }}
                  className={`inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[13.5px] transition-colors touch:h-10 ${organizing ? "bg-accent text-accent-ink font-medium" : "text-muted hairline hover:text-ink"}`}>
                  <BroomIcon size={15} />整理模式{organizing && query.data ? <span className="tabular opacity-75">{items.length}</span> : null}
                </button>
              )}
              {sidecarCount > 0 && (
                <button type="button" aria-pressed={showSidecars} onClick={() => { suspendSelection(); setShowSidecars(s => !s); }}
                  className={`inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[13.5px] transition-colors touch:h-10 ${showSidecars ? "bg-surface text-ink hairline" : "text-muted hairline hover:text-ink"}`}>
                  {showSidecars ? "隐藏附属" : `附属文件 ${sidecarCount}`}
                </button>
              )}
            </div>
          </div>
        </motion.header>
        {query.data && !organizing && <RenameNudge path={path} items={listed} />}
        {organizing && items.length > 0 && can(me, Perm.Rename) && (
          <div className="mb-6 flex flex-wrap items-center gap-3 rounded-[14px] bg-accent-soft px-4 py-3" style={{ boxShadow: "inset 0 0 0 1px color-mix(in srgb, var(--accent) 40%, transparent)" }}>
            <BroomIcon size={18} weight="fill" className="shrink-0 text-accent-text" />
            <p className="min-w-0 flex-1 text-[13.5px]">还有 {items.length} 项没整理好：名字不规范、没对上 TMDB，或者下载完还没整理。</p>
            <button className="btn btn-primary h-9 px-3.5 text-[13px]" onClick={() => useUi.getState().openDialog({ kind: "tmdb-rename", targets: actions.tmdbTargets(path, items) })}>整理全部 {items.length} 项</button>
          </div>
        )}
        {query.data && <SeriesPanel path={path} items={listed} />}
        <div ref={listRef}>{body}</div>
      </div>
      {query.data && <Readme dir={path} readme={query.data.readme} items={items} />}
      <div className="h-36" aria-hidden />
      <div ref={marquee} className="pointer-events-none fixed left-0 top-0 z-40 hidden rounded-md border border-accent bg-accent-soft" />
    </div>
  );
}
