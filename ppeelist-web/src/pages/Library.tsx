import { beginListWrite, profileListKey } from "../media/services/profileLists";
import { PosterGrid } from "../components/PosterGrid";
import { useLibraryChanges } from "../hooks/useLibraryChanges";
import { LibraryUpdates, useUpdateHistory } from "../components/LibraryUpdates";
import { SlidersHorizontalIcon } from "@phosphor-icons/react";
import { LibrarySpotlight } from "../components/LibrarySpotlight";
import "../styles/library.css";
import { libraryQuery, syncLibrary } from "../lib/librarySync";
import { ArrowsClockwiseIcon, ArrowLeftIcon, ArrowSquareOutIcon, ArrowUpRightIcon, ArrowUUpLeftIcon, BookmarkSimpleIcon, BroadcastIcon, BroomIcon, CaretDownIcon, CaretUpIcon, ChartBarIcon, CheckCircleIcon, CheckIcon, DiscIcon, FilmSlateIcon, FolderOpenIcon, FunnelIcon, MagnetIcon, MagnifyingGlassIcon, PlusIcon, ShareNetworkIcon, ShuffleIcon, StackIcon, StarIcon, SubtitlesIcon, TelevisionSimpleIcon, TextAaIcon, TrashIcon, WarningCircleIcon, XIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { lazy, memo, Suspense, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useLocation } from "wouter";
import { adult, isAdultPath } from "../api/adult";
import * as fs from "../api/fs";
import { libraryExtra, type LibraryList } from "../api/libraryExtra";
import { categoryCounts, categoryOf, genreCounts, libraryNews, posterSrc, studioCounts, type Category, type LibraryItem, type NewsItem } from "../api/posters";
import { resolveMediaKind } from "../media/core/types";
import { resolveArtwork } from "../media/hooks/useMediaArtwork";
import { Artwork } from "../media/shared/Artwork";
import { libraryDuplicates, relocateLibraryItem, consolidateLibrary, watchlist, type ConsolidateItem, type LibraryDupCopy, type LibraryDupGroup, type MisplacedItem, type MissingEpisodeGap, type RadarSpec, type WatchlistItem } from "../api/watchlist";
import { CategoryFilter } from "../components/CategoryFilter";
import { CinemaDetailSheet, type CinemaTarget } from "../components/CinemaDetailSheet";
import { ErrorState } from "../components/ErrorState";
import { AddToListSheet, ShareListSheet } from "../components/LibraryListSheets";
import { LibraryInsightsSheet } from "../components/LibraryInsightsSheet";
import { LibraryStrmSheet } from "../components/LibraryStrmSheet";
import { Mark } from "../components/Mark";
import { Menu, type MenuEntry } from "../components/Menu";
import { Select } from "../components/Select";
import { Dialogs } from "../components/Dialogs";
import { cnNumeral, Strip } from "../components/SeriesPanel";
import { Sheet } from "../components/Sheet";
import { useLibraryScope } from "../hooks/useLibraryScope";
import { passwordFor } from "../hooks/useDir";
import { useResourceRoot } from "../hooks/useResourceRoot";
import { useStealthTrigger } from "../hooks/useStealthTrigger";
import { formatBytes } from "../lib/format";
import { can, hasBit, isAdmin, isGuest, Perm } from "../lib/perm";
import { spring } from "../lib/motion";
import { basename, encodePath, parent } from "../lib/path";
import { clearProgress, continueGroupKey, dedupeContinueEntries, extractEpisodeLabel, formatClock, markPathsWatched, recentCompletedSeriesEntries, recentProgress, subscribeProgress, watched, watchStatusMap, type WatchStatus } from "../lib/progress";
import { toast, useToasts } from "../stores/toast";
import { usePrefs } from "../stores/prefs";
import { activeProfileOf, useProfiles } from "../stores/profiles";
import { useSession } from "../stores/session";
import { useUi } from "../stores/ui";
import { ProfileChip } from "../components/Profiles";

/**
 * 片库: every film and series TMDB recognised, from all folders at once, read
 * from the poster store (no drive request). Search by title, narrow by
 * category, sort by when it arrived, rating, year or name; a folder opens in
 * the browser, a video file opens in the player.
 */

type LibrarySort = "recent" | "rating" | "year" | "title";
const SORTS: [LibrarySort, string][] = [["recent", "最近添加"], ["rating", "评分"], ["year", "年份"], ["title", "名称"]];
const collator = new Intl.Collator(["zh-CN", "en"], { numeric: true, sensitivity: "base" });

function sortItems(items: LibraryItem[], key: LibrarySort): LibraryItem[] {
  const out = [...items];
  if (key === "rating") out.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0) || (b.year ?? 0) - (a.year ?? 0));
  else if (key === "year") out.sort((a, b) => (b.year ?? 0) - (a.year ?? 0) || (b.rating ?? 0) - (a.rating ?? 0));
  else if (key === "title") out.sort((a, b) => collator.compare(a.title, b.title));
  else out.sort((a, b) => b.at - a.at);
  return out;
}

function matches(item: LibraryItem, query: string): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  return (
    item.title.toLowerCase().includes(q) ||
    (item.original ?? "").toLowerCase().includes(q) ||
    basename(item.path).toLowerCase().includes(q) ||
    (item.collection_name ?? "").toLowerCase().includes(q) ||
    (item.studios ?? []).some(s => s.toLowerCase().includes(q)) ||
    (item.people ?? []).some(p => p.toLowerCase().includes(q)) ||
    (item.aliases ?? []).some(a => a.toLowerCase().includes(q))
  );
}

function useProgressTick(): number {
  return useSyncExternalStore(subscribeProgress, () => tick);
}
let tick = 0;
subscribeProgress(() => { tick++; });

const Card = memo(function Card({ item, index, watchInfo, onPrewarm, onOpen, onContextMenu }: {
  item: LibraryItem;
  index: number;
  watchInfo?: { status: WatchStatus; ratio: number };
  onPrewarm?: (item: LibraryItem) => void;
  onOpen: (item: LibraryItem, element: HTMLElement) => void;
  onContextMenu?: (item: LibraryItem, event: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  const reduce = useReducedMotion();
  const seen = watchInfo ? watchInfo.ratio : (item.file ? watched(item.path) : 0);
  const done = watchInfo ? watchInfo.status === "done" : seen >= 1;
  return (
    <motion.button type="button" className="tile group/card text-left" onPointerDown={() => onPrewarm?.(item)} onClick={event => onOpen(item, event.currentTarget)}
      onContextMenu={event => {
        if (!onContextMenu) return;
        event.preventDefault();
        onContextMenu(item, event);
      }}
      layout={!reduce && index < 48 ? "position" : undefined}
      initial={reduce || index >= 24 ? false : { opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ ...spring.snappy, delay: Math.min(index, 10) * 0.016, layout: spring.snappy }}>
      <div className="relative aspect-[2/3] overflow-hidden rounded-[12px] bg-surface transition-transform duration-300 ease-[var(--ease-expo)] [@media(hover:hover)]:group-hover/card:-translate-y-1"
        style={{ boxShadow: "inset 0 0 0 1px var(--line), var(--shadow-lift)" }}>
        {(() => {
          const mediaKind = resolveMediaKind(item);
          const art = resolveArtwork({
            mediaKind,
            role: "work",
            manualPoster: item.manual ? item.poster : undefined,
            moviePoster: mediaKind === "movie" || mediaKind === "documentary" ? item.poster : undefined,
            seriesPoster: mediaKind !== "movie" ? item.poster : undefined,
          });
          return art.src
            ? <Artwork decision={art} className="thumb absolute inset-0 size-full" />
            : <span className="absolute inset-0 grid place-items-center text-faint"><FilmSlateIcon size={32} /></span>;
        })()}
        {done && (
          <span className="absolute right-2 bottom-2 inline-flex items-center gap-1 rounded-full bg-black/75 py-0.5 pl-2 pr-2.5 text-[12px] font-medium text-white backdrop-blur-md">
            <CheckIcon size={12} weight="bold" className="text-accent" /><span className="max-sm:sr-only">已看完</span>
          </span>
        )}
        {item.seasons ? (
          <span className="absolute left-2 top-2 rounded-full bg-black/65 px-2.5 py-0.5 text-[12px] font-medium text-white backdrop-blur-md tabular">{item.seasons} 季</span>
        ) : item.iso ? (
          <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-full bg-black/65 px-2.5 py-0.5 font-mono text-[12px] font-medium text-white backdrop-blur-md">
            <DiscIcon size={12} className="text-accent" />ISO
          </span>
        ) : item.uhd ? (
          <span className="absolute left-2 top-2 rounded-full bg-black/65 px-2 py-0.5 font-mono text-[11px] font-semibold text-accent backdrop-blur-md">4K</span>
        ) : null}
        {!done && seen > 0 && (
          <span className="absolute inset-x-2 bottom-2 h-[3px] overflow-hidden rounded-full bg-black/40">
            <span className="block h-full origin-left rounded-full bg-accent" style={{ transform: `scaleX(${seen})` }} />
          </span>
        )}
      </div>
      <p className="mt-2 h-[40px] line-clamp-2 px-0.5 text-[14.5px] font-medium leading-snug" title={item.path}>{item.title}</p>
      <p className="mt-0.5 flex items-center gap-2 px-0.5 text-[13px] text-muted tabular">
        {item.year ? <span>{item.year}</span> : null}
        {item.rating ? <span className="inline-flex items-center gap-0.5"><StarIcon size={11} weight="fill" className="text-accent-text" />{item.rating.toFixed(1)}</span> : null}
      </p>
    </motion.button>
  );
});

/** A series' folder or TMDB collection folded into one card (哈利·波特, 潜伏). */
interface Shelf { key: string; name: string; dir?: string; members: LibraryItem[] }

function matchesShelfName(shelf: Shelf, query: string): boolean {
  if (shelf.name.toLowerCase().includes(query)) return true;
  return shelf.key.startsWith("col:") &&
    shelf.members.some(item => item.collection_name?.toLowerCase().includes(query));
}

/** Where a film sits: the folder holding its folder (or its file). */
function ownerOf(item: LibraryItem): string {
  return parent(item.file ? parent(item.path) : item.path);
}

const ShelfCard = memo(function ShelfCard({ shelf, index, onOpen }: { shelf: Shelf; index: number; onOpen: (shelf: Shelf) => void }) {
  const reduce = useReducedMotion();
  const cover = [...shelf.members].sort((a, b) => (a.year ?? 9999) - (b.year ?? 9999))[0];
  return (
    <motion.button type="button" className="tile group/card text-left" onClick={() => onOpen(shelf)}
      layout={!reduce && index < 48 ? "position" : undefined}
      initial={reduce || index >= 24 ? false : { opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ ...spring.snappy, delay: Math.min(index, 10) * 0.016, layout: spring.snappy }}>
      <div className="relative aspect-[2/3]">
        {/* A stack of the series' films: two cards behind the first one fan out on hover. */}
        <span className="absolute inset-0 rounded-[12px] bg-surface transition-transform duration-300 ease-[var(--ease-expo)] [transform:translate(6px,-6px)_rotate(3deg)] [@media(hover:hover)]:group-hover/card:[transform:translate(10px,-10px)_rotate(5deg)]"
          style={{ boxShadow: "inset 0 0 0 1px var(--line)" }} />
        <span className="absolute inset-0 rounded-[12px] bg-surface transition-transform duration-300 ease-[var(--ease-expo)] [transform:translate(3px,-3px)_rotate(1.5deg)] [@media(hover:hover)]:group-hover/card:[transform:translate(5px,-5px)_rotate(2.5deg)]"
          style={{ boxShadow: "inset 0 0 0 1px var(--line)" }} />
        <div className="absolute inset-0 overflow-hidden rounded-[12px] bg-surface transition-transform duration-300 ease-[var(--ease-expo)] [@media(hover:hover)]:group-hover/card:-translate-y-1"
          style={{ boxShadow: "inset 0 0 0 1px var(--line), var(--shadow-lift)" }}>
          {cover?.poster
            ? <img src={posterSrc(cover.poster, "w342")} alt="" loading="lazy" decoding="async" className="thumb absolute inset-0 size-full object-cover" />
            : <span className="absolute inset-0 grid place-items-center text-faint"><StackIcon size={32} /></span>}
          <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-full bg-black/65 px-2.5 py-0.5 text-[12px] font-medium text-white backdrop-blur-md tabular">
            <StackIcon size={12} weight="bold" />{shelf.members.length} 部
          </span>
        </div>
      </div>
      <p className="mt-2 h-[40px] line-clamp-2 px-0.5 text-[14.5px] font-medium leading-snug" title={shelf.dir ?? shelf.name}>{shelf.name}</p>
      <p className="mt-0.5 px-0.5 text-[13px] text-muted tabular">
        {[...new Set(shelf.members.map(member => member.year).filter(Boolean))].sort().filter((_, i, all) => i === 0 || i === all.length - 1).join(" - ")}
      </p>
    </motion.button>
  );
});

const NEWS_DISMISSED = "ppeelist:news-dismissed";
const SHELVES_KEY = "ppeelist:library-shelves";
interface ShelfState { recent: boolean; news: boolean }
function loadShelfState(): ShelfState {
  try {
    const raw = JSON.parse(localStorage.getItem(SHELVES_KEY) ?? "{}") as Partial<ShelfState>;
    return { recent: raw.recent === true, news: raw.news === true };
  } catch {
    return { recent: false, news: false };
  }
}
const newsKey = (item: NewsItem): string => [item.kind, item.id, item.season ?? "", item.episode ?? "", item.date ?? "", item.missing?.length ?? ""].join(":");

function useActiveNews(enabled: boolean, userId?: number, activeProfileId?: string) {
  const news = useQuery({
    queryKey: ["library-news", userId, activeProfileId],
    queryFn: libraryNews,
    enabled,
    staleTime: 10 * 60_000,
    refetchInterval: query => (enabled && query.state.data?.computing ? 20_000 : false),
  });
  const [dismissed, setDismissed] = useState<Set<string>>(() => {
    try { return new Set(JSON.parse(localStorage.getItem(NEWS_DISMISSED) ?? "[]") as string[]); } catch { return new Set(); }
  });
  const items = useMemo(() => (enabled ? (news.data?.items ?? []).filter(item => !dismissed.has(newsKey(item))) : []), [enabled, news.data, dismissed]);
  const dismiss = (item: NewsItem): void => {
    const next = new Set(dismissed).add(newsKey(item));
    setDismissed(next);
    localStorage.setItem(NEWS_DISMISSED, JSON.stringify([...next].slice(-400)));
  };
  return { items, dismiss };
}

function day(date?: string): string {
  if (!date) return "";
  const [, m, d] = date.split("-").map(Number);
  return `${m} 月 ${d} 日`;
}

function newsLine(item: NewsItem): { head: string; tail: string } {
  switch (item.kind) {
    case "season": return { head: `第${cnNumeral(item.season ?? 0)}季已播出`, tail: `${day(item.date)}开播` };
    case "episode": return { head: `第${cnNumeral(item.season ?? 0)}季第 ${item.episode} 集`, tail: `${day(item.date)}更新${item.name && !/^第\s*\d+\s*集$/.test(item.name) ? ` · ${item.name}` : ""}` };
    case "upcoming": return item.season
      ? { head: `第${cnNumeral(item.season)}季即将开播`, tail: day(item.date) }
      : { head: `《${item.name}》即将上映`, tail: day(item.date) };
    case "gap": {
      const list = item.missing ?? [];
      return { head: `还差 ${list.length} 季`, tail: list.slice(0, 4).join("、") + (list.length > 4 ? " 等" : "") };
    }
    default: {
      const list = item.missing ?? [];
      return { head: `系列里还差 ${list.length} 部`, tail: list.slice(0, 2).join("、") + (list.length > 2 ? " 等" : "") };
    }
  }
}

/**
 * 追剧与新片: new seasons and episodes of the series here, films of the
 * series here that are out or coming. Each can be put away (remembered on this device).
 */
function NewsRow({ items, onDismiss, onOpen, onCollapse }: { items: NewsItem[]; onDismiss: (item: NewsItem) => void; onOpen: (dir: string) => void; onCollapse: () => void }) {
  const resourceRoot = useResourceRoot();
  if (!items.length) return null;
  // Where a download goes: the season's folder, a new season's folder in the series, or the series' folder.
  const find = (item: NewsItem): void => {
    const base = item.dir || resourceRoot.folder;
    if (item.kind === "episode" && item.into) useUi.getState().openDialog({ kind: "resources", query: item.query, base: parent(item.into), folder: basename(item.into) });
    else if (item.kind === "gap" && item.dir && item.seasons?.length) useUi.getState().openDialog({ kind: "resources", query: item.query, base: item.dir, folder: `${item.title} 第${cnNumeral(item.seasons[0])}季` });
    else if (item.season && item.dir) useUi.getState().openDialog({ kind: "resources", query: item.query, base: item.dir, folder: `${item.title} 第${cnNumeral(item.season)}季${item.date ? ` (${item.date.slice(0, 4)})` : ""}` });
    else useUi.getState().openDialog({ kind: "resources", query: item.kind === "missing" ? item.missing?.[0]?.replace(/ \(\d{4}\)$/, "") ?? item.query : item.query, base });
  };
  return (
    <section className="mt-6" aria-label="追剧与新片">
      <div className="mb-3 flex items-center justify-between gap-2 px-2 sm:px-0">
        <div className="flex items-baseline gap-2">
          <h2 className="text-[18px] font-semibold tracking-tight">追剧与新片</h2>
          <span className="text-[12.5px] text-faint tabular">{items.length} 条</span>
        </div>
        <button type="button" onClick={onCollapse} className="inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-[12.5px] text-muted transition-colors hover:bg-[var(--hover)] hover:text-ink">
          收起<CaretUpIcon size={13} />
        </button>
      </div>
      <Strip className="-mx-3 flex snap-x scroll-px-3 gap-3 overflow-x-auto px-3 pb-2 [scrollbar-width:none] sm:-mx-8 sm:scroll-px-8 sm:px-8">
        {items.slice(0, 30).map((item, index) => {
          const line = newsLine(item);
          return (
            <motion.div key={newsKey(item)} className="group/news relative flex w-[min(82vw,330px)] shrink-0 snap-start gap-3 rounded-[14px] bg-surface p-3 hairline"
              initial={{ opacity: 0, x: 30 }} animate={{ opacity: 1, x: 0 }} transition={{ ...spring.soft, delay: Math.min(index, 8) * 0.04 }}>
              <button type="button" className="relative aspect-[2/3] w-[68px] shrink-0 overflow-hidden rounded-[10px] bg-[var(--hover)]" aria-label={`打开「${item.title}」`}
                disabled={!item.dir} onClick={() => item.dir && onOpen(item.dir)}>
                {item.poster ? <img src={posterSrc(item.poster, "w185")} alt="" loading="lazy" className="thumb size-full object-cover" />
                  : <span className="grid size-full place-items-center text-faint"><FilmSlateIcon size={22} /></span>}
              </button>
              <div className="flex min-w-0 flex-1 flex-col">
                <p className="truncate pr-6 text-[14.5px] font-medium">{item.title}</p>
                <p className={`mt-0.5 truncate text-[13px] ${item.kind === "season" || item.kind === "episode" ? "text-accent-text" : "text-muted"}`}>{line.head}</p>
                {resourceRoot.enabled && item.kind !== "upcoming" && (
                  <button className="btn btn-line mt-auto h-9 self-start px-3 text-[13px]" onClick={() => find(item)}><MagnetIcon size={14} />找资源</button>
                )}
              </div>
              <button aria-label="不再提示" title="不再提示" onClick={() => onDismiss(item)}
                className="absolute right-1.5 top-1.5 grid size-7 place-items-center rounded-full text-faint transition-colors hover:bg-[var(--hover)] hover:text-ink">
                <XIcon size={13} />
              </button>
            </motion.div>
          );
        })}
      </Strip>
    </section>
  );
}

const GROUP_KEY = "ppeelist:library-group";

// What the library page was showing (filter, sort, search, an open series,
// where it was scrolled to), kept for this tab: back from a folder or a film,
// it shows the same again.
type StatusFilter = "all" | WatchStatus;
type RegionFilter = "all" | "华语" | "欧美" | "日韩" | "其他";
type DecadeFilter = "all" | "2020s" | "2010s" | "2000s" | "classic";
type SpecFilter = "all" | "4k" | "dvhdr" | "remux" | "iso";
type DurationFilter = "all" | "short" | "medium" | "epic";
type AiringFilter = "all" | "ended" | "returning" | "miniseries";
type CompletenessFilter = "all" | "complete" | "incomplete";
const STATUS_OPTIONS: [StatusFilter, string][] = [["all", "全部"], ["unwatched", "未看"], ["watching", "观看中"], ["done", "已看完"]];
const REGION_OPTIONS: [RegionFilter, string][] = [["all", "全部地区"], ["华语", "华语"], ["欧美", "欧美"], ["日韩", "日韩"], ["其他", "其他"]];
const DECADE_OPTIONS: [DecadeFilter, string][] = [["all", "全部年代"], ["2020s", "2020后"], ["2010s", "2010s"], ["2000s", "2000s"], ["classic", "2000前"]];
const SPEC_OPTIONS: [SpecFilter, string][] = [["all", "全部规格"], ["4k", "4K"], ["dvhdr", "杜比视界 / HDR"], ["remux", "REMUX"], ["iso", "原盘 ISO"]];
const DURATION_OPTIONS: [DurationFilter, string][] = [["all", "全部时长"], ["short", "100 分钟内"], ["medium", "100 至 130 分钟"], ["epic", "130 分钟以上"]];
const AIRING_OPTIONS: [AiringFilter, string][] = [["all", "全部状态"], ["ended", "已完结"], ["returning", "连载中"], ["miniseries", "限定剧"]];
const COMPLETENESS_OPTIONS: [CompletenessFilter, string][] = [["all", "全部"], ["complete", "已播齐全"], ["incomplete", "有缺集待补"]];

const VIEW_KEY = "ppeelist:library-view";
interface LibraryView {
  search: string;
  sort: LibrarySort;
  cat: Category | "all";
  genre: string;
  studio: string;
  status: StatusFilter;
  region: RegionFilter;
  decade: DecadeFilter;
  spec: SpecFilter;
  duration: DurationFilter;
  airing: AiringFilter;
  completeness: CompletenessFilter;
  listId: string;
  shelfDir: string | null;
  scroll: number;

}
function savedView(key: string): Partial<LibraryView> {
  try { return JSON.parse(sessionStorage.getItem(key) ?? "{}") as Partial<LibraryView>; } catch { return {}; }
}

// A video opened from the library plays over it (the page stays as it was).
const Viewer = lazy(() => import("../components/Viewer").then(m => ({ default: m.Viewer })));

const CONTINUE_COMPLETED_DISMISSED = "ppeelist:continue-completed-dismissed";
function loadDismissedCompleted(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(CONTINUE_COMPLETED_DISMISSED) ?? "[]") as string[]); } catch { return new Set(); }
}

/**
 * 继续观看 across every folder: the videos started and not finished (on any
 * device, the progress is synced), each under its film's or series' art.
 */
function ContinueRow({ items, scopePaths, watchMap, onPlay, onOpenItem }: {
  items: LibraryItem[];
  scopePaths: string[];
  watchMap: Map<string, { status: WatchStatus; ratio: number }>;
  onPlay: (path: string) => void;
  onOpenItem: (item: LibraryItem) => void;
}) {
  useProgressTick();
  const [dismissedCompleted, setDismissedCompleted] = useState<Set<string>>(loadDismissedCompleted);
  const findOwner = (path: string): LibraryItem | undefined => {
    let owner: LibraryItem | undefined;
    let depth = -1;
    for (const item of items) {
      for (const place of item.places ?? [item.path]) {
        if ((place === path || path.startsWith(place + "/")) && place.length > depth) { owner = item; depth = place.length; }
      }
    }
    return owner;
  };
  const midRows = recentProgress(200).flatMap(({ path, progress }) => {
    if (isAdultPath(path)) return [];
    const owner = findOwner(path);
    const inScope = scopePaths.length > 0 && scopePaths.some(r => path === r || path.startsWith(r === "/" ? "/" : r + "/"));
    if (!owner && !inScope) return [];
    const episode = extractEpisodeLabel(basename(path));
    return [{ path, progress, owner, episode, completed: false, groupKey: continueGroupKey(path, owner) }];
  });
  const completedTvRows = recentCompletedSeriesEntries(40).flatMap(({ path, progress }) => {
    if (isAdultPath(path)) return [];
    const owner = findOwner(path);
    if (!owner || owner.kind !== "tv") return [];
    if (watchMap.get(owner.path)?.status !== "watching") return [];
    if (dismissedCompleted.has(owner.path)) return [];
    const episode = extractEpisodeLabel(basename(path));
    return [{ path, progress, owner, episode, completed: true, groupKey: continueGroupKey(path, owner) }];
  });
  const rawRows = [...midRows, ...completedTvRows].sort((a, b) => b.progress.at - a.progress.at);
  const rows = dedupeContinueEntries(rawRows).slice(0, 16);
  if (!rows.length) return null;
  const clear = (paths: string[], title: string, ownerPath?: string, completed?: boolean): void => {
    if (completed && ownerPath) {
      const next = new Set(dismissedCompleted).add(ownerPath);
      setDismissedCompleted(next);
      try { localStorage.setItem(CONTINUE_COMPLETED_DISMISSED, JSON.stringify([...next].slice(-200))); } catch { /* ignore */ }
      return;
    }
    const undo = clearProgress(paths);
    useToasts.getState().push({ tone: "info", title, action: { label: "撤销", run: undo } }, 6000);
  };
  const markWatched = (paths: string[], title: string): void => {
    const undo = markPathsWatched(paths);
    useToasts.getState().push({ tone: "success", title, action: { label: "撤销", run: undo } }, 6000);
  };
  return (
    <section className="mt-8">
      <div className="mb-3 flex items-center justify-between px-2 sm:px-0">
        <h2 className="text-[17px] font-semibold tracking-tight">继续观看</h2>
        <button className="rounded-lg px-2.5 py-1 text-[13px] text-muted hover:bg-[var(--hover)] hover:text-ink" onClick={() => clear(rows.filter(r => !r.completed).flatMap(row => row.allPaths), "已清空继续观看")}>清空</button>
      </div>
      <Strip className="-mx-3 flex snap-x gap-3 overflow-x-auto px-3 pb-2 [scrollbar-width:none] sm:-mx-8 sm:px-8">
        {rows.map(({ path, allPaths, progress, owner, episode, completed }, index) => {
          const art = owner?.backdrop || owner?.poster;
          return (
            <motion.div key={path} role="button" tabIndex={0} className="tile group/cont relative w-[min(72vw,300px)] shrink-0 cursor-pointer snap-start text-left" onClick={() => (completed && owner ? onOpenItem(owner) : onPlay(path))}
              onKeyDown={event => { if (event.key === "Enter") { if (completed && owner) onOpenItem(owner); else onPlay(path); } }}
              initial={{ opacity: 0, x: 30 }} animate={{ opacity: 1, x: 0 }} transition={{ ...spring.soft, delay: index * 0.04 }}>
              <div className="absolute right-2 top-2 z-[1] flex items-center gap-1 opacity-0 transition-opacity group-hover/cont:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100">
                {!completed && (
                  <button type="button" aria-label="标为已看" title="标为已看"
                    className="grid size-7 place-items-center rounded-full bg-black/55 text-white backdrop-blur-md transition-colors hover:bg-accent hover:text-accent-ink focus-visible:opacity-100"
                    onClick={event => { event.stopPropagation(); markWatched(allPaths, `已将「${owner?.title ?? basename(path)}」标为已看`); }}>
                    <CheckIcon size={13} weight="bold" />
                  </button>
                )}
                <button type="button" aria-label="从继续观看里移除" title="移除"
                  className="grid size-7 place-items-center rounded-full bg-black/55 text-white backdrop-blur-md transition-colors hover:bg-black/75 focus-visible:opacity-100"
                  onClick={event => { event.stopPropagation(); clear(allPaths, `已移除「${owner?.title ?? basename(path)}」`, owner?.path, completed); }}>
                  <XIcon size={13} weight="bold" />
                </button>
              </div>
              <div className="relative aspect-video overflow-hidden rounded-[12px] bg-surface" style={{ boxShadow: "inset 0 0 0 1px var(--line)" }}>
                {art ? <img src={posterSrc(art, owner?.backdrop ? "w780" : "w342")} alt="" loading="lazy" className="thumb size-full object-cover transition-transform duration-700 ease-[var(--ease-expo)] [@media(hover:hover)]:group-hover/cont:scale-105" />
                  : <span className="grid size-full place-items-center text-faint"><FilmSlateIcon size={28} /></span>}
                <span className="absolute inset-x-0 bottom-0 h-1 bg-black/45">
                  <span className="block h-full origin-left bg-accent" style={{ transform: `scaleX(${completed ? 1 : Math.min(1, progress.time / progress.duration)})` }} />
                </span>
              </div>
              <p className="mt-2 truncate text-[13px] font-medium">{owner?.title ?? basename(path)}{episode && <span className="ml-1.5 font-mono text-[12px] text-muted">{episode}</span>}</p>
              <p className="text-[12px] text-muted tabular">
                {completed
                  ? `已看完 ${episode || "上一集"} · 继续追下一集`
                  : progress.approx
                    ? `${progress.via ? `外部在看 · ${progress.via}` : "外部在看"}${progress.time > 120 && progress.duration > progress.time ? ` · 约剩 ${formatClock(progress.duration - progress.time)}` : ""}`
                    : `还剩 ${formatClock(progress.duration - progress.time)}${progress.via ? ` · ${progress.via}` : ""}`}
              </p>
            </motion.div>
          );
        })}
      </Strip>
    </section>
  );
}

/** 刚入库: horizontal shelf of the 14 most recently added films & series. */
function RecentRow({ items, onPrewarm, onOpen, onCollapse }: { items: LibraryItem[]; onPrewarm?: (item: LibraryItem) => void; onOpen: (item: LibraryItem) => void; onCollapse: () => void }) {
  const newest = useMemo(() => [...items].sort((a, b) => b.at - a.at).slice(0, 14), [items]);
  if (!newest.length) return null;
  const weekAgo = Math.floor(Date.now() / 1000) - 7 * 86400;
  return (
    <section className="mt-6" aria-label="刚入库">
      <div className="mb-3 flex items-center justify-between gap-2 px-2 sm:px-0">
        <div className="flex items-baseline gap-2">
          <h2 className="text-[18px] font-semibold tracking-tight">刚入库</h2>
          <span className="text-[12.5px] text-faint tabular">最近 {newest.length} 部</span>
        </div>
        <button type="button" onClick={onCollapse} className="inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-[12.5px] text-muted transition-colors hover:bg-[var(--hover)] hover:text-ink">
          收起<CaretUpIcon size={13} />
        </button>
      </div>
      <Strip className="-mx-3 flex snap-x scroll-px-3 gap-3 overflow-x-auto px-3 pb-2 [scrollbar-width:none] sm:-mx-8 sm:scroll-px-8 sm:px-8">
        {newest.map((item, index) => (
          <motion.button key={item.path} type="button" onPointerDown={() => onPrewarm?.(item)} onClick={() => onOpen(item)}
            className="tile group/rec w-[132px] shrink-0 snap-start text-left sm:w-[144px]"
            initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} transition={{ ...spring.soft, delay: Math.min(index, 8) * 0.03 }}>
            <div className="relative aspect-[2/3] overflow-hidden rounded-[12px] bg-surface transition-transform duration-300 ease-[var(--ease-expo)] [@media(hover:hover)]:group-hover/rec:-translate-y-1"
              style={{ boxShadow: "inset 0 0 0 1px var(--line), var(--shadow-lift)" }}>
              {item.poster
                ? <img src={posterSrc(item.poster, "w342")} alt="" loading="lazy" decoding="async" className="thumb absolute inset-0 size-full object-cover" />
                : <span className="absolute inset-0 grid place-items-center text-faint"><FilmSlateIcon size={28} /></span>}
              {item.at >= weekAgo && (
                <span className="absolute left-2 top-2 rounded-full bg-accent px-2 py-0.5 text-[12px] font-semibold text-accent-ink">新</span>
              )}
              {item.rating ? (
                <span className="absolute bottom-2 right-2 inline-flex items-center gap-0.5 rounded-full bg-black/65 px-2 py-0.5 font-mono text-[12px] text-white backdrop-blur-md tabular">
                  <StarIcon size={10} weight="fill" className="text-accent" />{item.rating.toFixed(1)}
                </span>
              ) : null}
            </div>
            <p className="mt-2 line-clamp-1 px-0.5 text-[14px] font-medium">{item.title}</p>
            <p className="px-0.5 text-[13px] text-muted tabular">{item.year || ""}</p>
          </motion.button>
        ))}
      </Strip>
    </section>
  );
}

const RADAR_SPEC_LABELS: Record<RadarSpec, string> = {
  any: "高清",
  "4k": "4K",
  "4k_cnsub": "4K 中字",
};

const MEDIA_FILE_EXT_RE = /\.(?:mp4|mkv|avi|mov|wmv|flv|webm|ts|m2ts|m4v|mpg|mpeg|rmvb|iso)$/i;

/** 想看清单: cross-device watchlist with automated release / 4K upgrade radar. */
function WatchlistRow({
  allItems,
  activeProfileId,
  onOpenDetail,
  onOpenDir,
}: {
  allItems: LibraryItem[];
  activeProfileId: string;
  onOpenDetail: (item: LibraryItem) => void;
  onOpenDir: (dir: string) => void;
}) {
  const client = useQueryClient();
  const resourceRoot = useResourceRoot();
  const me = useSession(state => state.me);
  const query = useQuery({ queryKey: profileListKey("watchlist", me?.id, activeProfileId), queryFn: watchlist.list, staleTime: 60_000, retry: false });
  const [checkingRadar, setCheckingRadar] = useState(false);
  const [busyKey, setBusyKey] = useState("");
  const items: WatchlistItem[] = query.data?.items ?? [];
  if (!items.length) return null;
  const ownedCount = items.filter(i => i.in_library).length;
  const watchingCount = items.filter(i => i.auto_grab).length;
  const canRadar = !isGuest(me) && !activeProfileId && (can(me, Perm.Write) || can(me, Perm.Offline));

  const findOwnedItem = (item: WatchlistItem): LibraryItem | undefined =>
    allItems.find(it => it.kind === item.kind && it.id === item.id)
    ?? (item.library_path ? allItems.find(it => it.path === item.library_path || (it.places ?? []).includes(item.library_path!)) : undefined);

  const openOwned = (item: WatchlistItem, owned?: LibraryItem): void => {
    if (owned) {
      onOpenDetail(owned);
      return;
    }
    if (!item.library_path) return;
    const safeDir = MEDIA_FILE_EXT_RE.test(item.library_path) ? parent(item.library_path) : item.library_path;
    onOpenDir(safeDir || "/");
  };

  const removeOne = async (item: WatchlistItem): Promise<void> => {
    try {
      const applyResult = beginListWrite(client, profileListKey("watchlist", me?.id, activeProfileId));
      const res = await watchlist.remove(item.key);
      if (!applyResult(res)) return;
      toast.info("已移出想看清单", item.title);
    } catch (e) { toast.error("操作失败", e); }
  };
  const clearOwned = async (): Promise<void> => {
    try {
      const applyResult = beginListWrite(client, profileListKey("watchlist", me?.id, activeProfileId));
      const res = await watchlist.clearOwned();
      if (!applyResult(res)) return;
      toast.success(`已清理 ${ownedCount} 部已入库影片`);
    } catch (e) { toast.error("操作失败", e); }
  };
  const cycleRadar = async (item: WatchlistItem): Promise<void> => {
    if (!canRadar || busyKey === item.key) return;
    setBusyKey(item.key);
    const order: (RadarSpec | null)[] = ["any", "4k", "4k_cnsub", null];
    const currentIdx = item.auto_grab ? order.indexOf(item.target_spec ?? "any") : -1;
    const next = order[(currentIdx + 1) % order.length];
    try {
      const applyResult = beginListWrite(client, profileListKey("watchlist", me?.id, activeProfileId));
      const res = await watchlist.setRadar({
        key: item.key,
        auto_grab: next !== null,
        target_spec: next ?? undefined,
      });
      if (!applyResult(res)) return;
      toast.success(next ? `已开启自动蹲守（${RADAR_SPEC_LABELS[next]}）` : "已关闭自动蹲守", item.title);
    } catch (e) {
      toast.error("设置蹲守失败", e);
    } finally {
      setBusyKey("");
    }
  };
  const checkRadarNow = async (): Promise<void> => {
    if (checkingRadar) return;
    setCheckingRadar(true);
    try {
      const applyResult = beginListWrite(client, profileListKey("watchlist", me?.id, activeProfileId));
      const res = await watchlist.checkNow();
      if (!applyResult({ items: res.items })) return;
      const n = res.grabbed?.length ?? 0;
      if (n > 0) toast.success(`蹲守命中 ${n} 部资源`, res.grabbed!.join("；"));
      else toast.info("巡检完成", "暂未发现符合规格的新资源");
    } catch (e) {
      toast.error("巡检失败", e);
    } finally {
      setCheckingRadar(false);
    }
  };

  return (
    <section className="mt-8">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 px-2 sm:px-0">
        <div className="flex items-baseline gap-2">
          <h2 className="inline-flex items-center gap-1.5 text-[17px] font-semibold tracking-tight">
            <BookmarkSimpleIcon size={17} weight="fill" className="text-accent-text" />想看清单
          </h2>
          <span className="text-[12px] text-faint tabular">{items.length} 部</span>
          {watchingCount > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-text tabular">
              <BroadcastIcon size={11} />蹲守 {watchingCount}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {canRadar && watchingCount > 0 && (
            <button type="button" disabled={checkingRadar} className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[12.5px] text-muted hover:bg-[var(--hover)] hover:text-ink disabled:opacity-50" onClick={() => void checkRadarNow()}>
              <ArrowsClockwiseIcon size={13} className={checkingRadar ? "spin" : ""} />
              <span>{checkingRadar ? "巡检中…" : "立即巡检"}</span>
            </button>
          )}
          {ownedCount > 0 && (
            <button type="button" className="rounded-lg px-2.5 py-1 text-[12.5px] text-accent-text hover:bg-[var(--hover)]" onClick={() => void clearOwned()}>
              清理已入库 ({ownedCount})
            </button>
          )}
        </div>
      </div>
      <Strip className="-mx-3 flex snap-x scroll-px-3 gap-3 overflow-x-auto px-3 pb-2 [scrollbar-width:none] sm:-mx-8 sm:scroll-px-8 sm:px-8">
        {items.map((item, index) => {
          const owned = item.in_library ? findOwnedItem(item) : undefined;
          const canOpenOwned = item.in_library && (!!owned || !!item.library_path);
          return (
          <motion.div key={item.key}
            className="group/wl relative flex w-[min(82vw,310px)] shrink-0 snap-start gap-3 rounded-[14px] bg-surface p-2.5 hairline"
            initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} transition={{ ...spring.soft, delay: Math.min(index, 8) * 0.03 }}>
            <button
              type="button"
              disabled={!canOpenOwned}
              aria-label={canOpenOwned ? `查看「${item.title}」` : undefined}
              onClick={() => canOpenOwned && openOwned(item, owned)}
              className="relative aspect-[2/3] w-[62px] shrink-0 overflow-hidden rounded-[9px] bg-[var(--hover)] disabled:cursor-default"
            >
              {item.poster
                ? <img src={posterSrc(item.poster, "w185")} alt="" loading="lazy" className="thumb size-full object-cover" />
                : <span className="grid size-full place-items-center text-faint"><FilmSlateIcon size={20} /></span>}
              {item.in_library && (
                <span className="absolute inset-x-1 bottom-1 rounded bg-accent px-1 py-px text-center text-[10px] font-semibold text-accent-ink">已入库</span>
              )}
            </button>
            <div className="flex min-w-0 flex-1 flex-col">
              <p className="truncate pr-6 text-[13.5px] font-medium">{item.title}</p>
              <p className="mt-0.5 flex items-center gap-1.5 text-[12px] text-muted tabular">
                {item.year ? <span>{item.year}</span> : null}
                <span>{item.kind === "tv" ? "剧集" : "电影"}</span>
                {item.rating ? <span className="inline-flex items-center gap-0.5"><StarIcon size={10} weight="fill" className="text-accent-text" />{item.rating.toFixed(1)}</span> : null}
              </p>
              {item.radar_state === "grabbed" && item.grabbed_title ? (
                <p className="mt-1 truncate text-[11px] text-accent-text" title={item.grabbed_title}>已命中：{item.grabbed_title}</p>
              ) : item.radar_state === "error" && item.last_error ? (
                <p className="mt-1 truncate text-[11px] text-danger" title={item.last_error}>{item.last_error}</p>
              ) : null}
              <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-2">
                {canOpenOwned ? (
                  <button type="button" className="btn btn-line h-8 px-2.5 text-[12px] text-accent-text" onClick={() => openOwned(item, owned)}>
                    <CheckCircleIcon size={14} weight="fill" />{owned ? "查看详情" : "打开片库"}
                  </button>
                ) : resourceRoot.enabled ? (
                  <button type="button" className="btn btn-line h-8 px-2.5 text-[12px]" onClick={() => useUi.getState().openDialog({
                    kind: "resources",
                    query: item.title,
                    base: resourceRoot.folder,
                  })}>
                    <MagnetIcon size={14} />找资源
                  </button>
                ) : null}
                {canRadar && (
                  <button
                    type="button"
                    disabled={busyKey === item.key}
                    onClick={() => void cycleRadar(item)}
                    title="点击切换蹲守规格：高清 / 4K / 4K 中字 / 关闭"
                    className={`inline-flex h-8 items-center gap-1 rounded-[9px] px-2 text-[11.5px] font-medium transition-colors ${item.auto_grab ? "bg-accent-soft text-accent-text" : "text-muted hover:bg-[var(--hover)] hover:text-ink"}`}
                  >
                    <BroadcastIcon size={13} />
                    <span>{item.auto_grab ? `蹲守 ${RADAR_SPEC_LABELS[item.target_spec ?? "any"]}` : "蹲守"}</span>
                  </button>
                )}
              </div>
            </div>
            <button type="button" aria-label={`移出想看 ${item.title}`} title="移出想看" onClick={() => void removeOne(item)}
              className="absolute right-1.5 top-1.5 grid size-7 place-items-center rounded-full text-faint transition-colors hover:bg-[var(--hover)] hover:text-ink">
              <XIcon size={13} />
            </button>
          </motion.div>
          );
        })}
      </Strip>
    </section>
  );
}

/** 片库体检与目录规整弹窗 */
interface AuditSource {
  name: string; skipped?: boolean; paused: boolean; pending: boolean; refreshing: boolean; failed: boolean; hasData: boolean; incomplete?: boolean; retry: () => void;
}
function LibraryDuplicatesSheet({ open, groups, misplaced, missingGaps, consolidateItems, canFind, checks, onClose, onOpenDir, onDeleted }: {
  open: boolean;
  groups: LibraryDupGroup[];
  misplaced: MisplacedItem[];
  missingGaps: MissingEpisodeGap[];
  consolidateItems: ConsolidateItem[];
  canFind: boolean;
  checks: [AuditSource, AuditSource];
  onClose: () => void;
  onOpenDir: (dir: string) => void;
  onDeleted: () => void;
}) {
  const [confirmPath, setConfirmPath] = useState("");
  const [busyPath, setBusyPath] = useState("");
  const [movingPath, setMovingPath] = useState("");
  const [consolidating, setConsolidating] = useState(false);
  const [confirmConsolidate, setConfirmConsolidate] = useState(false);
  useEffect(() => { if (!open) { setConfirmConsolidate(false); setConfirmPath(""); } }, [open]);

  const removeCopy = async (copy: LibraryDupCopy): Promise<void> => {
    setBusyPath(copy.path);
    try {
      await fs.remove(copy.dir, [copy.name]);
      toast.success("已删除此版本", copy.name);
      setConfirmPath("");
      onDeleted();
    } catch (e) {
      toast.error("删除失败", e);
    } finally {
      setBusyPath("");
    }
  };

  const relocate = async (m: MisplacedItem): Promise<void> => {
    setMovingPath(m.path);
    try {
      const res = await relocateLibraryItem({ path: m.path, title: m.title, year: m.year });
      toast.success("已一键归位", res.target);
      onDeleted();
    } catch (e) {
      toast.error("归位失败", e);
    } finally {
      setMovingPath("");
    }
  };

  const runConsolidate = async (): Promise<void> => {
    setConsolidating(true);
    try {
      const res = await consolidateLibrary(true);
      const okCount = res.actions.filter(a => a.done).length;
      const errCount = res.actions.filter(a => a.error).length;
      if (res.incomplete) toast.info(`已完成 ${okCount} 项，部分目录未能检查，请重新体检`);
      else if (errCount > 0) toast.info(`已完成 ${okCount} 项，${errCount} 项需手动查看`);
      else toast.success(`已完成 ${okCount} 项目录规整`);
      onDeleted();
    } catch (e) {
      toast.error("目录规整失败", e);
    } finally {
      setConsolidating(false);
      setConfirmConsolidate(false);
    }
  };

  const fresh = (c: AuditSource) => c.hasData && !c.pending && !c.paused && !c.failed && !c.incomplete && !c.refreshing;
  const findings = groups.length + misplaced.length + missingGaps.length + consolidateItems.length;
  const empty = !findings && checks.every(c => c.skipped || fresh(c));

  return (
    <Sheet open={open} onClose={onClose} width={740} title="片库体检与目录规整">
      {checks.map(c => c.skipped ? (
        <p key={c.name} className="my-2 text-[13px] text-muted">目录规整未检查，仅限具备全盘整理权限的主档案管理员。</p>
      ) : c.failed || c.incomplete ? (
        <div key={c.name} role="alert" className="my-2 flex items-center justify-between gap-3 rounded-[12px] bg-surface p-3 hairline">
          <span className="text-[13px]">{c.name}{c.incomplete && !c.failed ? "：部分目录未能检查" : c.hasData ? "刷新失败，保留上次结果" : "检查失败"}。尚不能确认片库整洁。</span>
          <button type="button" className="btn btn-line shrink-0" disabled={c.refreshing} onClick={c.retry} aria-label={`重试${c.name}`}>重试</button>
        </div>
      ) : c.paused ? (
        <p key={c.name} role="status" className="my-2 text-[13px] text-muted">{c.name}：等待网络连接，尚未核实当前状态。</p>
      ) : c.pending || c.refreshing ? (
        <p key={c.name} role="status" className="my-2 text-[13px] text-muted">{c.name}：{c.hasData ? "正在刷新…" : "正在检查…"}</p>
      ) : null)}
      {empty && (
        <div className="py-12 text-center">
          <CheckCircleIcon size={36} weight="fill" className="mx-auto text-accent-text" />
          <p className="mt-3 text-[15px] font-medium">{checks[1].skipped ? "当前检查范围未发现重复、错放或缺集" : "片库结构整洁"}</p>
        </div>
      )}
      {findings > 0 && (
        <div className="mt-1 space-y-5">
          {consolidateItems.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[14px] font-semibold text-ink">
                  <WarningCircleIcon size={16} weight="fill" className="text-accent-text" />
                  目录结构规整 ({consolidateItems.length})
                </span>
                <button type="button" disabled={consolidating || !fresh(checks[1])} onClick={() => setConfirmConsolidate(true)}
                  className="btn btn-primary h-9 px-3.5 text-[13.5px]">一键合并规整</button>
              </div>
              {confirmConsolidate && <div className="space-y-2 rounded-lg bg-surface p-3 hairline">
                <p className="text-[13px]">当前预览有 {consolidateItems.length} 项。执行时将重新检查并移动或合并目录，结果可能与预览不同，无法保证一键撤销。</p>
                <div className="flex gap-2">
                  <button type="button" disabled={consolidating || !fresh(checks[1])} className="btn btn-primary" onClick={() => void runConsolidate()}>{consolidating ? "正在规整…" : "确认执行规整"}</button>
                  <button type="button" disabled={consolidating} className="btn btn-ghost" onClick={() => setConfirmConsolidate(false)}>取消</button>
                </div>
              </div>}
              {consolidateItems.map(act => (
                <div key={act.path} className="flex items-center justify-between gap-3 rounded-[14px] bg-surface p-3.5 hairline">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[14.5px] font-medium text-ink">{act.name}</p>
                    <p className="mt-0.5 truncate text-[13px] text-muted" title={act.path}>
                      {act.kind === "organize" ? "自动整理归类" : `合并至 ${basename(act.target) || act.target}`}
                    </p>
                  </div>
                  <button type="button" className="btn btn-ghost h-9 shrink-0 px-3 text-[13.5px]"
                    onClick={() => { onClose(); onOpenDir(act.path); }}>
                    <FolderOpenIcon size={15} />打开
                  </button>
                </div>
              ))}
            </div>
          )}
          {missingGaps.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex items-center gap-1.5 text-[14px] font-semibold text-ink">
                <WarningCircleIcon size={16} weight="fill" className="text-accent-text" />
                <span>剧集缺集巡检 ({missingGaps.length})</span>
              </div>
              {missingGaps.map(g => {
                const epList = g.missing.slice(0, 8).map(n => `E${String(n).padStart(2, "0")}`).join("、") + (g.missing.length > 8 ? ` 等 ${g.missing.length} 集` : "");
                const query = g.missing.length === 1
                  ? `${g.title} S${String(g.season).padStart(2, "0")}E${String(g.missing[0]).padStart(2, "0")}`
                  : `${g.title} 第${cnNumeral(g.season)}季`;
                return (
                  <div key={`${g.dir}:${g.season}`} className="flex flex-col gap-2.5 rounded-[14px] bg-surface p-3.5 hairline sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <div className="relative aspect-[2/3] w-10 shrink-0 overflow-hidden rounded-[7px] bg-[var(--hover)]">
                        {g.poster
                          ? <img src={posterSrc(g.poster, "w185")} alt="" className="size-full object-cover" />
                          : <span className="grid size-full place-items-center text-faint"><FilmSlateIcon size={15} /></span>}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[14.5px] font-medium">{g.title} · 第 {g.season} 季</p>
                        <p className="mt-0.5 text-[13px] text-muted tabular">
                          {g.aired ? `已播 ${g.max_ep} 集 · 已有 ${g.have} 集` : "播出日期待核对"} · <span className="font-medium text-accent-text [overflow-wrap:anywhere]">{g.aired ? "缺 " : "集号间隔 "}{epList}</span>
                        </p>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <button type="button" className="btn btn-ghost h-9 px-3 text-[13.5px]"
                        onClick={() => { onClose(); onOpenDir(g.dir); }}>
                        <FolderOpenIcon size={15} />打开
                      </button>
                      {canFind && g.aired && (
                        <button type="button" className="btn btn-line h-9 px-3 text-[13.5px] text-accent-text"
                          onClick={() => {
                            onClose();
                            useUi.getState().openDialog({ kind: "resources", query, base: parent(g.dir), folder: basename(g.dir) });
                          }}>
                          <MagnetIcon size={15} />搜缺集
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          {misplaced.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex items-center gap-1.5 text-[14px] font-semibold text-ink">
                <WarningCircleIcon size={16} weight="fill" className="text-accent-text" />
                <span>疑似串门错放 ({misplaced.length})</span>
              </div>
              {misplaced.map(m => {
                const moving = movingPath === m.path;
                return (
                  <div key={m.path} className="flex flex-col gap-2.5 rounded-[14px] bg-surface p-3.5 hairline sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[14.5px] font-medium">
                        「{m.title}{m.year ? ` (${m.year})` : ""}」放在了「{m.parent_title}{m.parent_year ? ` (${m.parent_year})` : ""}」内
                      </p>
                      <p className="mt-0.5 truncate text-[13px] text-muted" title={m.path}>{m.name}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2 self-start sm:self-center">
                      <button type="button" className="btn btn-ghost h-9 px-3 text-[13.5px]"
                        onClick={() => { onClose(); onOpenDir(m.dir); }}>
                        <FolderOpenIcon size={15} />打开
                      </button>
                      <button type="button" disabled={moving || !fresh(checks[0])} className="btn btn-line h-9 px-3 text-[13.5px] text-accent-text"
                        onClick={() => void relocate(m)}>
                        <ArrowUpRightIcon size={15} />{moving ? "归位中…" : "一键归位"}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          {groups.length > 0 && (
            <div className="space-y-3">
              {(misplaced.length > 0 || missingGaps.length > 0 || consolidateItems.length > 0) && (
                <p className="text-[14px] font-semibold text-ink">多版本重复 ({groups.length} 组)</p>
              )}
              {groups.map(group => (
                <div key={group.key} className="rounded-[14px] bg-surface p-3.5 hairline">
                  <div className="flex items-center gap-3">
                    <div className="relative aspect-[2/3] w-11 shrink-0 overflow-hidden rounded-[8px] bg-[var(--hover)]">
                      {group.poster
                        ? <img src={posterSrc(group.poster, "w185")} alt="" className="size-full object-cover" />
                        : <span className="grid size-full place-items-center text-faint"><FilmSlateIcon size={16} /></span>}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[15px] font-semibold">
                        {group.title}{group.season ? ` 第 ${group.season} 季` : ""}
                      </p>
                      <p className="text-[13px] text-muted tabular">
                        {group.year ? `${group.year} · ` : ""}{group.copies.length} 份版本
                      </p>
                    </div>
                  </div>
                  <ul className="mt-2.5 divide-y divide-line rounded-[10px] bg-[var(--hover)]/45">
                    {group.copies.map(copy => {
                      const asking = confirmPath === copy.path;
                      const busy = busyPath === copy.path;
                      return (
                        <li key={copy.path} className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center">
                          <div className="min-w-0 flex-1">
                            <p className="break-all text-[14px] font-medium leading-snug sm:truncate" title={copy.path}>{copy.name}</p>
                            <div className="mt-1 flex flex-wrap items-center gap-2 text-[13px] text-muted">
                              <span className="max-w-full truncate text-faint sm:max-w-[240px]" title={copy.dir}>{basename(copy.dir) || copy.dir}</span>
                              {copy.size ? <span className="font-mono tabular text-ink">{formatBytes(copy.size)}</span> : null}
                              {copy.tags?.map(tag => (
                                <span key={tag} className={`rounded-[6px] px-2 py-0.5 text-[12px] ${tag === "4K" || tag === "杜比视界" || tag === "中字" ? "bg-accent-soft text-accent-text font-medium" : "hairline text-muted"}`}>
                                  {tag}
                                </span>
                              ))}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center justify-end gap-1.5 sm:justify-start">
                            <button type="button" className="btn btn-ghost h-9 px-2.5 text-[13px]" onClick={() => { onClose(); onOpenDir(copy.file ? copy.dir : copy.path); }}>
                              <FolderOpenIcon size={15} />打开
                            </button>
                            {asking ? (
                              <>
                                <span className="text-[12px] text-muted">能否恢复取决于存储</span>
                                <button type="button" disabled={busy || !fresh(checks[0])} className="btn btn-danger h-9 px-3 text-[13px]" onClick={() => void removeCopy(copy)}>
                                  {busy ? "删除中…" : "确认删除"}
                                </button>
                                <button type="button" className="btn btn-ghost h-9 px-2.5 text-[13px]" onClick={() => setConfirmPath("")}>取消</button>
                              </>
                            ) : (
                              <button type="button" className="btn btn-ghost h-9 px-2.5 text-[13px] text-danger" onClick={() => setConfirmPath(copy.path)}>
                                <TrashIcon size={15} />删除
                              </button>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}

export default function Library() {
  const userId = useSession(state => state.me?.id);
  const profileId = useProfiles(state => state.activeId);
  return <LibraryContent key={JSON.stringify([userId, profileId])} />;
}

function LibraryContent() {
  const [, navigate] = useLocation();
  const client = useQueryClient();
  const blur = usePrefs(state => state.blur);
  const title = useSession(state => state.settings.site_title) || "OpenList";
  const activeProfileId = useProfiles(state => state.activeId);
  const me = useSession(state => state.me);
  const userId = me?.id;
  const mayConsolidate = !!me && !activeProfileId && isAdmin(me) && (me.base_path.trim() || "/") === "/" &&
    [Perm.Rename, Perm.Move, Perm.Remove].every(bit => hasBit(me.permission, bit));
  const viewKey = `${VIEW_KEY}:${userId ?? "guest"}:${activeProfileId ?? ""}`;
  const viewerOpen = useUi(state => !!state.viewer);
  const query = useQuery({
    queryKey: ["library", userId, activeProfileId],
    queryFn: libraryQuery,
    refetchOnWindowFocus: "always",
    refetchOnMount: "always",
    refetchInterval: viewerOpen ? false : q => (q.state.data?.items.length ?? 0) > 1000 ? 60_000 : 30_000,
  });
  const profileItems = useProfiles(state => state.items);
  const activeProf = activeProfileOf({ activeId: activeProfileId, items: profileItems });
  const isKids = !!activeProf?.kids;
  const [dupOpen, setDupOpen] = useState(false);
  const dupQuery = useQuery({ queryKey: ["library-duplicates", userId, activeProfileId], queryFn: libraryDuplicates, enabled: !isKids, staleTime: 120_000, refetchInterval: dupOpen ? 60_000 : false, retry: false });
  const consolidateQuery = useQuery({ queryKey: ["library-consolidate", userId, activeProfileId], queryFn: () => consolidateLibrary(false), enabled: dupOpen && !isKids && mayConsolidate, staleTime: 30_000, retry: false });
  const adultStatus = useQuery({ queryKey: ["adult-status"], queryFn: adult.status, enabled: !activeProfileId, staleTime: 5 * 60_000, retry: false });
  const libStealth = useStealthTrigger(!activeProfileId && !!adultStatus.data?.enabled, () => navigate("/@space"), { allowTriple: true });
  const [cinemaTarget, setCinemaTarget] = useState<CinemaTarget | null>(null);
  const detailKeyRef = useRef("closed");
  if (cinemaTarget) {
    detailKeyRef.current = cinemaTarget.kind === "collection" ? `col:${cinemaTarget.name}` : `item:${cinemaTarget.item.path}`;
  }
  const [cardMenu, setCardMenu] = useState<{ open: boolean; x: number; y: number; item: LibraryItem } | null>(null);
  const cardMenuEntries = useMemo<MenuEntry[]>(() => {
    if (!cardMenu) return [];
    const item = cardMenu.item;
    const itemDir = item.file ? parent(item.path) : item.path;
    return [
      { heading: item.title },
      { label: "打开详情", icon: <ArrowSquareOutIcon size={15} />, run: () => setCinemaTarget({ kind: "item", item }) },
      ...(!isGuest(me) ? [{
        label: "加入片单…",
        icon: <BookmarkSimpleIcon size={15} />,
        run: () => setAddListTarget(item),
      }] : []),
      ...(!isGuest(me) ? [{
        label: "找字幕…",
        icon: <SubtitlesIcon size={15} />,
        run: () => useUi.getState().openDialog({ kind: "subtitle-search", path: item.path, isDir: !item.file, title: item.title }),
      }] : []),
      { label: "打开目录", icon: <FolderOpenIcon size={15} />, run: () => navigate(encodePath(itemDir)) },
      ...(!isKids && can(me, Perm.Rename) && !isGuest(me) ? [{
        label: "整理…",
        icon: <TextAaIcon size={15} />,
        run: () => useUi.getState().openDialog({ kind: "tmdb-rename", targets: [{ path: itemDir }] }),
      }] : []),
      ...(!isKids && !isGuest(me) && (isAdmin(me) || can(me, Perm.Write) || can(me, Perm.Rename)) ? [{
        label: "更换封面",
        icon: <FilmSlateIcon size={15} />,
        run: () => useUi.getState().openDialog({ kind: "poster", name: basename(item.path), dir: parent(item.path) }),
      }] : []),
    ];
  }, [cardMenu, isKids, me, navigate]);
  const dupGroups = dupQuery.data?.groups ?? [];
  const dupMisplaced = dupQuery.data?.misplaced ?? [];
  const dupMissing = dupQuery.data?.missing_episodes ?? [];
  const consolidateItems = mayConsolidate ? consolidateQuery.data?.actions ?? [] : [];
  const auditCount = dupGroups.length + dupMisplaced.length + dupMissing.length + consolidateItems.length;
  const saved = useMemo(() => savedView(viewKey), [viewKey]);
  const [search, setSearch] = useState(saved.search ?? "");
  // Not in the library: look it up on the resource sites, from the folder downloads go to.
  const resourceRoot = useResourceRoot();
  const deferred = useDeferredValue(search.trim());
  const [sort, setSort] = useState<LibrarySort>(saved.sort ?? "recent");
  const [cat, setCat] = useState<Category | "all">(saved.cat ?? "all");
  const [genre, setGenre] = useState<string>(saved.genre ?? "all");
  const [studioFilter, setStudioFilter] = useState<string>(saved.studio ?? "all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>(saved.status ?? "all");
  const [regionFilter, setRegionFilter] = useState<RegionFilter>(saved.region ?? "all");
  const [decadeFilter, setDecadeFilter] = useState<DecadeFilter>(saved.decade ?? "all");
  const [specFilter, setSpecFilter] = useState<SpecFilter>(saved.spec ?? "all");
  const [durationFilter, setDurationFilter] = useState<DurationFilter>(saved.duration ?? "all");
  const [airingFilter, setAiringFilter] = useState<AiringFilter>(saved.airing ?? "all");
  const [completenessFilter, setCompletenessFilter] = useState<CompletenessFilter>(saved.completeness ?? "all");
  const [listId, setListId] = useState<string>(saved.listId ?? "");
  const [moreFiltersOpen, setMoreFiltersOpen] = useState(false);
  const [strmOpen, setStrmOpen] = useState(false);
  const [insightsOpen, setInsightsOpen] = useState(false);
  useEffect(() => {
    const panel = new URLSearchParams(window.location.search).get("panel");
    if (panel === "insights" && !isGuest(me)) setInsightsOpen(true);
    else if (panel === "strm" && !isGuest(me)) setStrmOpen(true);
  }, [me]);
  const [addListTarget, setAddListTarget] = useState<LibraryItem | null>(null);
  const [shareListTarget, setShareListTarget] = useState<LibraryList | null>(null);
  const [creatingList, setCreatingList] = useState(false);
  const [newListName, setNewListName] = useState("");
  const [renamingList, setRenamingList] = useState(false);
  const [renameListValue, setRenameListValue] = useState("");
  const listsQuery = useQuery({
    queryKey: profileListKey("library-lists", userId, activeProfileId),
    queryFn: libraryExtra.lists,
    enabled: !isGuest(me),
    staleTime: 60_000,
    retry: false,
  });
  const customLists = useMemo(() => listsQuery.data?.lists ?? [], [listsQuery.data]);
  const [shelves, setShelves] = useState<ShelfState>(loadShelfState);
  const toggleShelf = (key: keyof ShelfState): void => {
    setShelves(prev => {
      const next = { ...prev, [key]: !prev[key] };
      localStorage.setItem(SHELVES_KEY, JSON.stringify(next));
      return next;
    });
  };
  // Series' folders of films fold into one card; opening one shows its films.
  const scope = useLibraryScope();
  const [grouped, setGrouped] = useState(() => localStorage.getItem(GROUP_KEY) !== "0");
  const [shelfDir, setShelfDir] = useState<string | null>(saved.shelfDir ?? null);
  useLibraryChanges(!!me && !isGuest(me) && !viewerOpen, viewKey);
  const [settings,setSettings]=useState(false);
  const [updates,setUpdates]=useState(false);
  const [density,setDensity]=useState(()=>{
    const d=localStorage.getItem(viewKey+":size");
    return d==="0"?0:d==="2"?2:1;
  });
  const sections=["精选","继续观看","最近入库","追剧","想看"];
  const [order,setOrder]=useState<string[]>(()=>{
    try{
      const sorted=JSON.parse(localStorage.getItem(viewKey+":order")||"[]");
      if(Array.isArray(sorted)&&sections.every(k=>sorted.includes(k))&&sorted.length===sections.length)return sorted;
    }catch{ /* default */ }
    return sections;
  });
  // Kept as it changes; the scroll position as the page is left.
  const scrollAt = useRef(saved.scroll ?? 0);
  useEffect(() => {
    sessionStorage.setItem(viewKey, JSON.stringify({
      search,
      sort,
      cat,
      genre,
      studio: studioFilter,
      status: statusFilter,
      region: regionFilter,
      decade: decadeFilter,
      spec: specFilter,
      duration: durationFilter,
      airing: airingFilter,
      completeness: completenessFilter,
      listId,
      shelfDir,

      scroll: scrollAt.current,
    } satisfies LibraryView));
  }, [viewKey, search, sort, cat, genre, studioFilter, statusFilter, regionFilter, decadeFilter, specFilter, durationFilter, airingFilter, completenessFilter, listId, shelfDir]);
  useEffect(() => {
    const onScroll = (): void => { scrollAt.current = window.scrollY; };
    const saveScroll = () => sessionStorage.setItem(viewKey, JSON.stringify({ ...savedView(viewKey), scroll: scrollAt.current }));
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("pagehide", saveScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("pagehide", saveScroll);
      saveScroll();
    };
  }, [viewKey]);
  const [viewerWanted, setViewerWanted] = useState(viewerOpen);
  if (viewerOpen && !viewerWanted) setViewerWanted(true);
  const progressTick = useProgressTick();
  const all = useMemo(() => query.data?.items ?? [], [query.data]);
  useUpdateHistory(viewKey,all,dupQuery.data?.coverage);
  const watchMap = useMemo(() => { void progressTick; return watchStatusMap(all); }, [all, progressTick]);
  const { items: newsItems, dismiss: dismissNews } = useActiveNews(!isKids, userId, activeProfileId);
  const byPath = useMemo(() => Object.fromEntries(all.map(item => [item.path, item])), [all]);
  const counts = useMemo(() => categoryCounts(all.map(item => item.path), byPath), [all, byPath]);
  const chosen = counts.some(([key]) => key === cat) ? cat : "all";
  const activeList = useMemo(() => customLists.find(l => l.id === listId) ?? null, [customLists, listId]);
  const activeListSet = useMemo(() => activeList ? new Set(activeList.items) : null, [activeList]);
  const catPool = useMemo(
    () => all.filter(item => (chosen === "all" || categoryOf(item) === chosen) && (!activeListSet || activeListSet.has(`${item.kind}/${item.id}`))),
    [all, chosen, activeListSet],
  );
  const genres = useMemo(() => genreCounts(catPool), [catPool]);
  const chosenGenre = genres.some(([g]) => g === genre) ? genre : "all";
  const studios = useMemo(() => studioCounts(catPool), [catPool]);
  const chosenStudio = studios.some(([s]) => s === studioFilter) ? studioFilter : "all";
  const extraFilterCount = (statusFilter !== "all" ? 1 : 0) + (regionFilter !== "all" ? 1 : 0) + (decadeFilter !== "all" ? 1 : 0) + (specFilter !== "all" ? 1 : 0) + (durationFilter !== "all" ? 1 : 0) + (airingFilter !== "all" ? 1 : 0) + (completenessFilter !== "all" ? 1 : 0) + (chosenStudio !== "all" ? 1 : 0);
  const hasActiveFilter = !!deferred || !!shelfDir || chosen !== "all" || chosenGenre !== "all" || extraFilterCount > 0 || !!activeList;
  const resetFilters = (): void => {

    setSearch("");
    setCat("all");
    setGenre("all");
    setStudioFilter("all");
    setStatusFilter("all");
    setRegionFilter("all");
    setDecadeFilter("all");
    setSpecFilter("all");
    setDurationFilter("all");
    setAiringFilter("all");
    setCompletenessFilter("all");
    setListId("");
    setShelfDir(null);
  };
  const incompleteTvPaths = useMemo(() => {
    const out = new Set<string>();
    for (const item of all) {
      if (item.kind !== "tv") continue;
      const places = [item.path, ...(item.places ?? [])];
      const hasGap = dupMissing.some(g => g.aired && (g.id ? g.id === item.id : places.some(p => g.dir === p || g.dir.startsWith((p === "/" ? "/" : p + "/")))));
      if (hasGap) out.add(item.path);
    }
    return out;
  }, [all, dupMissing]);
  const categoryFiltered = useMemo(
    () => sortItems(
      catPool.filter(item => {
        if (chosenGenre !== "all" && !(item.genres ?? []).includes(chosenGenre)) return false;
        if (chosenStudio !== "all" && !(item.studios ?? []).includes(chosenStudio)) return false;
        if (statusFilter !== "all") {
          const st = watchMap.get(item.path)?.status ?? "unwatched";
          if (st !== statusFilter) return false;
        }
        if (regionFilter !== "all" && (item.region || "其他") !== regionFilter) return false;
        if (decadeFilter !== "all") {
          const y = item.year ?? 0;
          if (decadeFilter === "2020s" && y < 2020) return false;
          if (decadeFilter === "2010s" && (y < 2010 || y >= 2020)) return false;
          if (decadeFilter === "2000s" && (y < 2000 || y >= 2010)) return false;
          if (decadeFilter === "classic" && (y === 0 || y >= 2000)) return false;
        }
        if (specFilter === "4k" && !item.uhd) return false;
        if (specFilter === "dvhdr" && !item.dv_hdr) return false;
        if (specFilter === "remux" && !item.remux) return false;
        if (specFilter === "iso" && !item.iso) return false;
        if (durationFilter !== "all") {
          const rt = item.runtime ?? 0;
          if (item.kind !== "movie" || rt <= 0) return false;
          if (durationFilter === "short" && rt > 100) return false;
          if (durationFilter === "medium" && (rt <= 100 || rt > 130)) return false;
          if (durationFilter === "epic" && rt <= 130) return false;
        }
        if (airingFilter !== "all") {
          if (item.kind !== "tv" || item.series_status !== airingFilter) return false;
        }
        if (completenessFilter !== "all") {
          if (item.kind !== "tv") return false;
          const inc = incompleteTvPaths.has(item.path);
          if (completenessFilter === "incomplete" && !inc) return false;
          if (completenessFilter === "complete" && (inc || !dupQuery.data?.checked_tv?.includes(item.id))) return false;
        }
        return true;
      }),
      sort,
    ),
    [catPool, chosenGenre, chosenStudio, statusFilter, regionFilter, decadeFilter, specFilter, durationFilter, airingFilter, completenessFilter, incompleteTvPaths, dupQuery.data?.checked_tv, watchMap, sort],
  );
  const individualHits = useMemo(
    () => categoryFiltered.filter(item => matches(item, deferred)),
    [categoryFiltered, deferred],
  );

  // Logical collection grouping (by TMDB collection first, then shared non-root folder).
  // Kept active during search so searching "潜伏" shows the unified collection card rather than scattered parts.
  const view = useMemo((): (LibraryItem | Shelf)[] => {
    if (shelfDir) return individualHits.filter(item => ownerOf(item) === shelfDir);
    if (!grouped) return individualHits;
    const roots = new Set(scope.paths);
    const colGroups = new Map<number, LibraryItem[]>();
    for (const item of categoryFiltered) {
      if (item.kind === "movie" && item.collection) {
        const arr = colGroups.get(item.collection) ?? [];
        arr.push(item);
        colGroups.set(item.collection, arr);
      }
    }
    const dirCounts = new Map<string, number>();
    for (const item of categoryFiltered) {
      if (item.kind === "movie" && item.collection && (colGroups.get(item.collection)?.length ?? 0) >= 2) continue;
      dirCounts.set(ownerOf(item), (dirCounts.get(ownerOf(item)) ?? 0) + 1);
    }
    const shelves = new Map<string, Shelf>();
    const out: (LibraryItem | Shelf)[] = [];
    for (const item of categoryFiltered) {
      const colId = item.kind === "movie" ? item.collection : undefined;
      if (colId && (colGroups.get(colId)?.length ?? 0) >= 2) {
        const key = `col:${colId}`;
        let shelf = shelves.get(key);
        if (!shelf) {
          const cleanName = (item.collection_name || basename(ownerOf(item)) || item.title)
            .replace(/[（(]系列[）)]$|系列$|\s*Collection$/i, "")
            .trim();
          const dir = ownerOf(item);
          shelf = { key, name: cleanName, dir: !roots.has(dir) && dir !== "/" ? dir : undefined, members: [] };
          shelves.set(key, shelf);
          out.push(shelf);
        }
        shelf.members.push(item);
        continue;
      }
      const dir = ownerOf(item);
      if ((dirCounts.get(dir) ?? 0) < 2 || roots.has(dir) || dir === "/") {
        out.push(item);
        continue;
      }
      const key = `dir:${dir}`;
      let shelf = shelves.get(key);
      if (!shelf) {
        shelf = { key, name: basename(dir), dir, members: [] };
        shelves.set(key, shelf);
        out.push(shelf);
      }
      shelf.members.push(item);
    }
    if (!deferred) return out;
    const q = deferred.toLowerCase();
    return out.filter(entry => {
      if ("members" in entry) {
        return matchesShelfName(entry, q) || entry.members.some(m => matches(m, deferred));
      }
      return matches(entry, deferred);
    });
  }, [categoryFiltered, individualHits, grouped, deferred, shelfDir, scope.paths]);

  // The displayed cards are the source of truth for both the count and random
  // playback, including a hit on a collection's name but none of its titles.
  const items = useMemo(() => {
    const q = deferred.toLowerCase();
    return view.flatMap(entry => {
      if (!("members" in entry)) return [entry];
      return !q || matchesShelfName(entry, q) ? entry.members : entry.members.filter(member => matches(member, deferred));
    });
  }, [view, deferred]);

  useEffect(() => { document.title = `片库 - ${title}`; }, [title]);

  // Back to where it was scrolled, once the cards are there.
  const restored = useRef(false);
  useLayoutEffect(() => {
    if (restored.current || !query.data) return;
    restored.current = true;
    if (scrollAt.current > 0) window.scrollTo(0, scrollAt.current);
  }, [query.data]);

  const prewarmItem = (item: LibraryItem): void => {
    if (item.file || !item.path) return;
    void client.prefetchQuery({
      queryKey: ["cinema-detail-list", item.path],
      queryFn: ({ signal }) => fs.listDir(item.path, passwordFor(item.path), false, signal),
      staleTime: 30_000,
    });
  };
  const open = (item: LibraryItem): void => {
    if (item.file) {
      useUi.getState().openViewer(parent(item.path), basename(item.path), null);
      return;
    }
    setCinemaTarget({ kind: "item", item });
  };
  const openShelf = (shelf: Shelf): void => {
    setCinemaTarget({ kind: "collection", name: shelf.name, dir: shelf.dir, members: shelf.members });
  };

  const reduce = useReducedMotion();
  const searchBox = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const focus = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented ||
          document.querySelector('[aria-modal="true"]') || viewerOpen ||
          (e.target instanceof HTMLElement && e.target.closest("input,textarea,select,[contenteditable]"))) return;
      e.preventDefault();
      searchBox.current?.focus();
    };
    window.addEventListener("keydown", focus);
    return () => window.removeEventListener("keydown", focus);
  }, [viewerOpen]);
  const picks = useMemo(() => all.filter(item => item.backdrop).slice(0, 5), [all]);
  const recentCount = Math.min(all.length, 14);
  const hasRecentArrival = useMemo(() => {
    const weekAgo = Math.floor(Date.now() / 1000) - 7 * 86400;
    return all.some(item => item.at >= weekAgo);
  }, [all]);

  return (
    <div className={`min-h-dvh overflow-x-clip ${blur ? "cover-blur" : ""}`}>
      <header className="glass sticky top-0 z-20 border-b border-line pt-[env(safe-area-inset-top)]">
        <div className="relative mx-auto flex h-[60px] max-w-[1400px] items-center gap-2 px-3 sm:gap-3 sm:px-8">
          <button className="shrink-0 select-none transition-transform hover:rotate-[-8deg] active:scale-90 max-sm:hidden"
            {...libStealth.pointerProps}
            aria-label={title}
            onClick={() => libStealth.handleClick(() => navigate("/"))}>
            <Mark className="size-8 text-[16px]" />
          </button>
          {/* Out of the library, back to the files: plain words, the way 管理 does it. */}
          <button className="btn btn-ghost h-9 shrink-0 px-2.5 text-[13.5px] max-sm:px-2" aria-label="返回文件" onClick={() => navigate("/")}>
            <ArrowUUpLeftIcon size={17} /><span className="max-sm:hidden">文件</span>
          </button>
          <span className="hidden flex-1 sm:block" />
          {!isKids && (
            <button type="button" className="icon-btn relative shrink-0" title={auditCount ? `片库体检（${auditCount} 项待处理）` : "片库体检"} aria-label="片库体检"
              onClick={() => setDupOpen(true)}>
              <BroomIcon size={17} />
              {auditCount > 0 && (
                <span className="absolute -right-0.5 -top-0.5 grid h-4 min-w-[16px] place-items-center rounded-full bg-accent px-1 font-mono text-[10px] font-semibold text-accent-ink tabular">
                  {auditCount > 9 ? "9+" : auditCount}
                </span>
              )}
            </button>
          )}
          {!isGuest(me) && (
            <button type="button" className="icon-btn shrink-0 max-sm:hidden" title="观影足迹与空间洞察" aria-label="观影足迹与空间洞察"
              onClick={() => setInsightsOpen(true)}>
              <ChartBarIcon size={17} />
            </button>
          )}
          {!isKids && !isGuest(me) && (
            <button type="button" className="icon-btn shrink-0 max-sm:hidden" title="外部播放器与媒体库接入" aria-label="外部播放器与媒体库接入"
              onClick={() => setStrmOpen(true)}>
              <TelevisionSimpleIcon size={17} />
            </button>
          )}
          <button type="button" className="icon-btn shrink-0" title="随便看一部" aria-label="随便看一部"
            disabled={!items.length}
            onClick={() => {
              const pool = items.filter(it => (watchMap.get(it.path)?.status ?? "unwatched") !== "done");
              const src = pool.length ? pool : items;
              if (!src.length) return;
              open(src[Math.floor(Math.random() * src.length)]);
            }}>
            <ShuffleIcon size={17} />
          </button>
          {!isKids && resourceRoot.enabled && (
            <button type="button" className="btn btn-ghost h-9 shrink-0 px-2.5 text-[12.5px] sm:px-3" aria-label="找资源" title="找资源"
              onClick={() => useUi.getState().openDialog({ kind: "resources", base: resourceRoot.folder })}>
              <MagnetIcon size={14} /><span className="max-sm:hidden">找资源</span>
            </button>
          )}
          <label className="library-search flex h-9 min-w-0 flex-1 items-center gap-2 rounded-[11px] bg-surface px-2.5 text-muted hairline focus-within:text-ink sm:w-72 sm:flex-none sm:px-3">
            <MagnifyingGlassIcon size={16} className="shrink-0" />
            <input ref={searchBox} value={search} onKeyDown={e => {
              if (e.key === "Escape" && !e.nativeEvent.isComposing) {
                e.stopPropagation();
                setSearch("");
                e.currentTarget.blur();
              }
            }} onChange={event => { document.documentElement.scrollTop = 0; setSearch(event.target.value); }} placeholder="搜索片名、导演、演员、厂牌" title="搜片名、原名、译名、导演、演员、厂牌" aria-label="搜索片库"
              className="min-w-0 flex-1 truncate text-ellipsis bg-transparent text-[13.5px] text-ink outline-none placeholder:text-faint" />
            {search && <button aria-label="清空" onClick={() => { setSearch(""); }} className="text-faint hover:text-ink"><XIcon size={14} /></button>}
          </label>
          <ProfileChip />
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1400px] px-3 pb-24 pt-3 sm:px-8 sm:pt-5" data-poster-blur={query.data?.blur ? "" : undefined}>
        {!deferred && query.isPending && <div className="cinema-stage skeleton" aria-hidden />}
        {order.map(section=> <div className="contents" key={section}>
          {section==="精选" && !deferred && !shelfDir && picks.length > 0 && <LibrarySpotlight items={picks} onOpen={open} />}
          {section==="继续观看" && query.data && !hasActiveFilter && <ContinueRow items={all} scopePaths={scope.paths} watchMap={watchMap} onOpenItem={open} onPlay={path => {
          useUi.getState().openViewer(parent(path), basename(path), null);
        }} />}
          {section==="最近入库" && query.data && !hasActiveFilter && shelves.recent && <RecentRow items={all} onPrewarm={prewarmItem} onOpen={open} onCollapse={() => toggleShelf("recent")} />}
          {section==="追剧" && query.data && !hasActiveFilter && shelves.news && <NewsRow items={newsItems} onDismiss={dismissNews} onOpen={dir => {
            const hit = byPath[dir] ?? all.find(it => (it.places ?? []).includes(dir));
            if (hit) setCinemaTarget({ kind: "item", item: hit });
            else navigate(encodePath(dir));
          }} onCollapse={() => toggleShelf("news")} />}
          {section==="想看" && query.data && !hasActiveFilter && <WatchlistRow allItems={all} activeProfileId={activeProfileId} onOpenDetail={it => setCinemaTarget({ kind: "item", item: it })} onOpenDir={dir => navigate(encodePath(dir))} />}
        </div>)}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 sm:mt-8">
          <div className="flex flex-wrap items-center gap-2">
        <h1
          {...libStealth.pointerProps}
          onClick={() => libStealth.handleClick()}
          className="select-none text-[22px] font-semibold leading-tight tracking-tight sm:text-[28px]"
        >影视库</h1>
            <p className="text-[13px] text-muted tabular">
              {query.data ? (hasActiveFilter ? `${items.length} / ${all.length} 部` : `${all.length} 部`) : " "}
            </p>
            {all.length > 0 && <button type="button" className="icon-btn" disabled={query.isFetching} aria-label="刷新片库" title="刷新片库" onClick={() => void syncLibrary(client)}>
              <ArrowsClockwiseIcon size={18} className={query.isFetching ? "motion-safe:animate-spin" : ""} />
            </button>}
            <button type="button" aria-label="海报墙设置" className="icon-btn" onClick={()=>setSettings(true)}><SlidersHorizontalIcon size={18}/></button>
            {!isKids && !isGuest(me) && <button type="button" className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] text-muted hairline transition-colors hover:bg-[var(--hover)] hover:text-ink touch:h-11" onClick={()=>setUpdates(true)}>更新</button>}
            {hasActiveFilter && (
              <button type="button" onClick={resetFilters} className="text-[12.5px] text-accent-text hover:underline">
                重置筛选
              </button>
            )}
          </div>
        {query.data && !hasActiveFilter && (recentCount > 0 || newsItems.length > 0 || !isGuest(me)) && (
          <div className="flex flex-wrap items-center gap-2">
            {!isGuest(me) && (
              <>
                <button type="button" onClick={() => setInsightsOpen(true)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] text-muted hairline transition-colors hover:bg-[var(--hover)] hover:text-ink sm:hidden touch:h-11">
                  <ChartBarIcon size={13} />
                  <span>洞察</span>
                </button>
                {!isKids && (
                  <button type="button" onClick={() => setStrmOpen(true)}
                    className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] text-muted hairline transition-colors hover:bg-[var(--hover)] hover:text-ink sm:hidden touch:h-11">
                    <TelevisionSimpleIcon size={13} />
                    <span>STRM</span>
                  </button>
                )}
              </>
            )}
            {recentCount > 0 && (
              <button type="button" aria-expanded={shelves.recent} onClick={() => toggleShelf("recent")}
                className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] transition-colors touch:h-11 ${shelves.recent ? "bg-raised font-medium text-ink hairline" : "text-muted hairline hover:bg-[var(--hover)] hover:text-ink"}`}>
                {hasRecentArrival && <span className="size-1.5 rounded-full bg-accent" aria-hidden />}
                <span>刚入库</span>
                <span className="text-[11.5px] text-faint tabular">{recentCount}</span>
                {shelves.recent ? <CaretUpIcon size={12} /> : <CaretDownIcon size={12} />}
              </button>
            )}
            {newsItems.length > 0 && (
              <button type="button" aria-expanded={shelves.news} onClick={() => toggleShelf("news")}
                className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] transition-colors touch:h-11 ${shelves.news ? "bg-raised font-medium text-ink hairline" : "text-muted hairline hover:bg-[var(--hover)] hover:text-ink"}`}>
                <span>追剧与新片</span>
                <span className="text-[11.5px] text-accent-text tabular">{newsItems.length}</span>
                {shelves.news ? <CaretUpIcon size={12} /> : <CaretDownIcon size={12} />}
              </button>
            )}
          </div>
        )}
        </div>


        <div className={all.length || query.isPending ? "library-tools mt-3 flex flex-wrap items-center justify-between gap-2 sm:mt-4 sm:gap-3" : "hidden"}>
            {counts.length > 1 && <CategoryFilter path="library" counts={counts} total={all.length} value={chosen} onChange={value => { setCat(value); }} />}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" aria-expanded={moreFiltersOpen} onClick={() => setMoreFiltersOpen(v => !v)}
              className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] transition-colors touch:h-11 ${moreFiltersOpen || extraFilterCount > 0 ? "bg-raised font-medium text-ink hairline" : "text-muted hairline hover:text-ink"}`}>
              <FunnelIcon size={14} />
              <span>更多筛选</span>
              {extraFilterCount > 0 && <span className="rounded-full bg-accent px-1.5 py-px font-mono text-[11px] font-semibold text-accent-ink tabular">{extraFilterCount}</span>}
            </button>
            <button aria-pressed={grouped} onClick={() => { localStorage.setItem(GROUP_KEY, grouped ? "0" : "1"); setGrouped(!grouped); setShelfDir(null); }}
              className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] transition-colors touch:h-11 ${grouped ? "bg-accent text-accent-ink" : "text-muted hairline hover:text-ink"}`}
              title="系列的电影合成一张卡片">
              <StackIcon size={14} />按系列
            </button>
            <Select variant="pill" label="排序" heading="排序方式" width={160} value={sort} className="h-8 rounded-full bg-surface px-3 text-[13px] text-ink hairline touch:h-11"
              options={SORTS}
              onChange={value => { setSort(value as LibrarySort); }} />
          </div>
        </div>

        <AnimatePresence initial={false}>
        {all.length > 0 && moreFiltersOpen && (
          <motion.div
            key="library-more-filters"
            initial={reduce ? false : { opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduce ? undefined : { opacity: 0, y: -6 }}
            transition={{ duration: reduce ? 0 : 0.18, ease: [0.23, 1, 0.32, 1] }}
            className="mt-3 space-y-2 rounded-[14px] bg-surface p-3.5 hairline"
          >
            <div className="flex items-baseline gap-2" role="group" aria-label="观看状态">
              <span className="w-9 shrink-0 text-[12px] text-faint">状态</span>
              <div className="flex flex-1 flex-wrap items-center gap-1.5">
                {STATUS_OPTIONS.map(([k, label]) => (
                  <button key={k} type="button" aria-pressed={statusFilter === k}
                    onClick={() => { setStatusFilter(k); }}
                    className={`h-7 rounded-full px-3 text-[12.5px] transition-colors touch:h-10 ${statusFilter === k ? (k === "all" ? "bg-raised font-medium text-ink hairline" : "bg-accent font-medium text-accent-ink") : "text-muted hover:bg-[var(--hover)] hover:text-ink"}`}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-baseline gap-2" role="group" aria-label="地区语种">
              <span className="w-9 shrink-0 text-[12px] text-faint">地区</span>
              <div className="flex flex-1 flex-wrap items-center gap-1.5">
                {REGION_OPTIONS.map(([k, label]) => (
                  <button key={k} type="button" aria-pressed={regionFilter === k}
                    onClick={() => { setRegionFilter(k); }}
                    className={`h-7 rounded-full px-3 text-[12.5px] transition-colors touch:h-10 ${regionFilter === k ? (k === "all" ? "bg-raised font-medium text-ink hairline" : "bg-accent font-medium text-accent-ink") : "text-muted hover:bg-[var(--hover)] hover:text-ink"}`}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-baseline gap-2" role="group" aria-label="年代">
              <span className="w-9 shrink-0 text-[12px] text-faint">年代</span>
              <div className="flex flex-1 flex-wrap items-center gap-1.5">
                {DECADE_OPTIONS.map(([k, label]) => (
                  <button key={k} type="button" aria-pressed={decadeFilter === k}
                    onClick={() => { setDecadeFilter(k); }}
                    className={`h-7 rounded-full px-3 text-[12.5px] transition-colors touch:h-10 ${decadeFilter === k ? (k === "all" ? "bg-raised font-medium text-ink hairline" : "bg-accent font-medium text-accent-ink") : "text-muted hover:bg-[var(--hover)] hover:text-ink"}`}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
            {(chosen === "movie" || chosen === "all") && (
              <div className="flex items-baseline gap-2" role="group" aria-label="片长筛选">
                <span className="w-9 shrink-0 text-[12px] text-faint">时长</span>
                <div className="flex flex-1 flex-wrap items-center gap-1.5">
                  {DURATION_OPTIONS.map(([k, label]) => (
                    <button key={k} type="button" aria-pressed={durationFilter === k}
                      onClick={() => { setDurationFilter(k); }}
                      className={`h-7 rounded-full px-3 text-[12.5px] transition-colors touch:h-11 ${durationFilter === k ? (k === "all" ? "bg-raised font-medium text-ink hairline" : "bg-accent font-medium text-accent-ink") : "text-muted hover:bg-[var(--hover)] hover:text-ink"}`}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {(chosen === "tv" || chosen === "anime" || chosen === "all") && (
              <>
                <div className="flex items-baseline gap-2" role="group" aria-label="连载状态">
                  <span className="w-9 shrink-0 text-[12px] text-faint">连载</span>
                  <div className="flex flex-1 flex-wrap items-center gap-1.5">
                    {AIRING_OPTIONS.map(([k, label]) => (
                      <button key={k} type="button" aria-pressed={airingFilter === k}
                        onClick={() => { setAiringFilter(k); }}
                        className={`h-7 rounded-full px-3 text-[12.5px] transition-colors touch:h-11 ${airingFilter === k ? (k === "all" ? "bg-raised font-medium text-ink hairline" : "bg-accent font-medium text-accent-ink") : "text-muted hover:bg-[var(--hover)] hover:text-ink"}`}>
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex items-baseline gap-2" role="group" aria-label="剧集完整度">
                  <span className="w-9 shrink-0 text-[12px] text-faint">完整度</span>
                  <div className="flex flex-1 flex-wrap items-center gap-1.5">
                    {COMPLETENESS_OPTIONS.map(([k, label]) => (
                      <button key={k} type="button" aria-pressed={completenessFilter === k}
                        onClick={() => { setCompletenessFilter(k); }}
                        className={`h-7 rounded-full px-3 text-[12.5px] transition-colors touch:h-11 ${completenessFilter === k ? (k === "all" ? "bg-raised font-medium text-ink hairline" : "bg-accent font-medium text-accent-ink") : "text-muted hover:bg-[var(--hover)] hover:text-ink"}`}>
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}
            <div className="flex items-baseline gap-2" role="group" aria-label="画质规格">
              <span className="w-9 shrink-0 text-[12px] text-faint">规格</span>
              <div className="flex flex-1 flex-wrap items-center gap-1.5">
                {SPEC_OPTIONS.map(([k, label]) => (
                  <button key={k} type="button" aria-pressed={specFilter === k}
                    onClick={() => { setSpecFilter(k); }}
                    className={`h-7 rounded-full px-3 text-[12.5px] transition-colors touch:h-11 ${specFilter === k ? (k === "all" ? "bg-raised font-medium text-ink hairline" : "bg-accent font-medium text-accent-ink") : "text-muted hover:bg-[var(--hover)] hover:text-ink"}`}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
            {studios.length > 0 && (
              <div className="flex items-baseline gap-2" role="group" aria-label="出品厂牌">
                <span className="w-9 shrink-0 text-[12px] text-faint">厂牌</span>
                <div className="flex flex-1 flex-wrap items-center gap-1.5">
                  <button type="button" aria-pressed={chosenStudio === "all"}
                    onClick={() => { setStudioFilter("all"); }}
                    className={`h-7 rounded-full px-3 text-[12.5px] transition-colors touch:h-10 ${chosenStudio === "all" ? "bg-raised font-medium text-ink hairline" : "text-muted hover:bg-[var(--hover)] hover:text-ink"}`}>
                    全部厂牌
                  </button>
                  {studios.map(([s, n]) => {
                    const active = chosenStudio === s;
                    return (
                      <button key={s} type="button" aria-pressed={active}
                        onClick={() => { setStudioFilter(active ? "all" : s); }}
                        className={`h-7 rounded-full px-3 text-[12.5px] transition-colors touch:h-10 ${active ? "bg-accent font-medium text-accent-ink" : "text-muted hover:bg-[var(--hover)] hover:text-ink"}`}>
                        <span className="tabular">{s}<span className={`ml-1 text-[11px] ${active ? "opacity-75" : "text-faint"}`}>{n}</span></span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            {items.length > 0 && (
              <div className="flex items-center justify-end pt-1">
                <button
                  type="button"
                  onClick={() => {
                    const pool = items.filter(it => (watchMap.get(it.path)?.status ?? "unwatched") !== "done");
                    const src = pool.length ? pool : items;
                    if (src.length) open(src[Math.floor(Math.random() * src.length)]);
                  }}
                  className="btn btn-line h-8 px-3 text-[12.5px] text-accent-text touch:h-11"
                >
                  <ShuffleIcon size={13} />按当前条件随机挑一部
                </button>
              </div>
            )}
        {!isGuest(me) && customLists.length === 0 && !creatingList && all.length > 0 && (
          <div className="mt-2.5 flex items-center gap-2 px-2 sm:px-0">
            <button type="button" onClick={() => setCreatingList(true)}
              className="inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[12px] text-muted hairline hover:bg-[var(--hover)] hover:text-ink touch:h-10">
              <PlusIcon size={12} />新建主题片单
            </button>
          </div>
        )}
          </motion.div>
        )}
        </AnimatePresence>

        {!isGuest(me) && (customLists.length > 0 || creatingList) && (
          <div className="mt-2.5 flex items-center gap-1.5 overflow-x-auto scroll-px-2 px-2 pb-0.5 text-[12.5px] [scrollbar-width:none] sm:flex-wrap sm:overflow-visible sm:px-0" role="group" aria-label="主题片单">
            <span className="shrink-0 text-[12px] text-faint">片单</span>
            {customLists.map(l => {
              const active = listId === l.id;
              return (
                <button key={l.id} type="button" aria-pressed={active}
                  onClick={() => { setListId(active ? "" : l.id); }}
                  className={`h-7 shrink-0 rounded-full px-3 transition-colors touch:h-10 ${active ? "bg-accent font-medium text-accent-ink" : "text-muted hairline hover:bg-[var(--hover)] hover:text-ink"}`}>
                  <span className="tabular">{l.name}<span className={`ml-1 text-[11px] ${active ? "opacity-75" : "text-faint"}`}>{l.items.length}</span></span>
                </button>
              );
            })}
            {creatingList ? (
              <form className="inline-flex items-center gap-1" onSubmit={async e => {
                e.preventDefault();
                const name = newListName.trim();
                if (!name) return;
                try {
                  const applyResult = beginListWrite(client, profileListKey("library-lists", userId, activeProfileId));
                  const res = await libraryExtra.mutateList({ action: "create", name });
                  if (!applyResult({ lists: res.lists })) return;
                  if (res.list) setListId(res.list.id);
                  setNewListName("");
                  setCreatingList(false);
                } catch (err) { toast.error("创建片单失败", err); }
              }}>
                <input autoFocus value={newListName} onChange={e => setNewListName(e.target.value)} placeholder="片单名称" maxLength={40}
                  className="h-7 w-28 rounded-full bg-surface px-3 text-[12.5px] text-ink outline-none hairline focus:ring-1 focus:ring-accent" />
                <button type="submit" className="btn btn-primary h-7 px-2.5 text-[12px]">创建</button>
                <button type="button" className="btn btn-ghost h-7 px-2 text-[12px]" onClick={() => { setCreatingList(false); setNewListName(""); }}>取消</button>
              </form>
            ) : (
              <button type="button" onClick={() => setCreatingList(true)}
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2.5 text-[12px] text-muted hairline hover:bg-[var(--hover)] hover:text-ink touch:h-10">
                <PlusIcon size={12} />新建片单
              </button>
            )}
          </div>
        )}

        {activeList && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-[14px] bg-surface px-4 py-2.5 hairline">
            <div className="flex min-w-0 items-center gap-2">
              <BookmarkSimpleIcon size={16} weight="fill" className="shrink-0 text-accent-text" />
              {renamingList ? (
                <form className="flex items-center gap-1.5" onSubmit={async e => {
                  e.preventDefault();
                  const name = renameListValue.trim();
                  if (!name) return;
                  try {
                    const applyResult = beginListWrite(client, profileListKey("library-lists", userId, activeProfileId));
                    const res = await libraryExtra.mutateList({ action: "rename", id: activeList.id, name });
                    if (!applyResult({ lists: res.lists })) return;
                    setRenamingList(false);
                  } catch (err) { toast.error("改名失败", err); }
                }}>
                  <input autoFocus value={renameListValue} onChange={e => setRenameListValue(e.target.value)} maxLength={40}
                    className="h-8 rounded-lg bg-raised px-2.5 text-[13.5px] text-ink outline-none hairline" />
                  <button type="submit" className="btn btn-primary h-8 px-2.5 text-[12.5px]">保存</button>
                  <button type="button" className="btn btn-ghost h-8 px-2 text-[12.5px]" onClick={() => setRenamingList(false)}>取消</button>
                </form>
              ) : (
                <>
                  <span className="truncate text-[14px] font-semibold text-ink">{activeList.name}</span>
                  <span className="text-[12.5px] text-muted tabular">{activeList.items.length} 部</span>
                </>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {!activeProfileId && activeList.items.length > 0 && (
                <button type="button" className="btn btn-primary h-8 px-3 text-[12.5px]" onClick={() => setShareListTarget(activeList)}>
                  <ShareNetworkIcon size={14} />分享片单
                </button>
              )}
              <button type="button" className="btn btn-ghost h-8 px-2.5 text-[12.5px]" onClick={() => { setRenameListValue(activeList.name); setRenamingList(true); }}>改名</button>
              <button type="button" className="btn btn-ghost h-8 px-2.5 text-[12.5px] text-danger" onClick={async () => {
                try {
                  const applyResult = beginListWrite(client, profileListKey("library-lists", userId, activeProfileId));
                  const res = await libraryExtra.mutateList({ action: "delete", id: activeList.id });
                  if (!applyResult({ lists: res.lists })) return;
                  setListId("");
                  toast.info("已删除片单", activeList.name);
                } catch (err) { toast.error("删除失败", err); }
              }}>删除</button>
            </div>
          </div>
        )}

        {genres.length > 0 && (
          <div className="mt-2.5 flex items-center gap-1.5 overflow-x-auto scroll-px-2 px-2 pb-0.5 text-[12.5px] [scrollbar-width:none] sm:flex-wrap sm:overflow-visible sm:px-0"
            role="group" aria-label="题材分类">
            <button type="button" aria-pressed={chosenGenre === "all"}
              onClick={() => { setGenre("all"); }}
              className={`h-7 shrink-0 rounded-full px-3 transition-colors touch:h-11 ${chosenGenre === "all" ? "bg-raised font-medium text-ink hairline" : "text-muted hover:bg-[var(--hover)] hover:text-ink"}`}>
              全部题材
            </button>
            {genres.map(([g, n]) => {
              const active = chosenGenre === g;
              return (
                <button key={g} type="button" aria-pressed={active}
                  onClick={() => { setGenre(active ? "all" : g); }}
                  className={`h-7 shrink-0 rounded-full px-3 transition-colors touch:h-11 ${active ? "bg-accent font-medium text-accent-ink" : "text-muted hairline hover:bg-[var(--hover)] hover:text-ink"}`}>
                  <span className="tabular">{g}<span className={`ml-1 text-[11px] ${active ? "opacity-75" : "text-faint"}`}>{n}</span></span>
                </button>
              );
            })}
          </div>
        )}

        {query.isPending && (
          <div className="mt-8 grid grid-cols-3 gap-x-2.5 gap-y-5 sm:grid-cols-[repeat(auto-fill,minmax(150px,1fr))] sm:gap-x-5 sm:gap-y-7">
            {Array.from({ length: 12 }, (_, i) => <div key={i} className="skeleton aspect-[2/3] rounded-[12px]" style={{ opacity: 1 - i * 0.06 }} />)}
          </div>
        )}
        {query.isError && <ErrorState className="mt-10" compact={!!query.data} title={query.data ? "片库刷新失败，当前是上次的结果" : "片库未能加载"} error={query.error} onRetry={() => query.refetch()} />}
        {query.data?.maybeTruncated && <p role="status" className="mt-3 text-[13px] text-muted">服务器仅返回前 5000 部，当前搜索和分类仅覆盖已加载内容。升级服务器以查看完整片库。</p>}
        {query.isSuccess && !all.length && (
          <div className="grid place-items-center py-24 text-center">
            <FilmSlateIcon size={40} className="text-faint" />
            <p className="mt-3 text-[15px] font-medium">片库还是空的</p>
            <p className="mt-1 max-w-[36ch] text-[13px] text-muted">{scope.paths.length ? "打开下面的目录，再进入存放电影或剧集的文件夹。匹配到 TMDB 海报后，影片会自动显示。" : "请先确认管理员已在「管理 → 设置 → 影视库」开启 TMDB 并添加生效目录，再打开存放影片的文件夹。"}</p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              <button className="btn btn-line" onClick={() => navigate(encodePath(scope.paths[0] || "/"))}><FolderOpenIcon size={16} />{scope.paths.length ? "打开片库目录" : "浏览文件"}</button>
              <button className="btn btn-ghost" disabled={query.isFetching} onClick={() => void query.refetch()}>{query.isFetching ? "刷新中…" : "刷新片库"}</button>
            </div>
          </div>
        )}
        {query.isSuccess && all.length > 0 && !view.length && (
          <div className="py-20 text-center">
            <p className="text-[13.5px] text-muted">{deferred ? `${query.data?.maybeTruncated ? "已加载内容" : "片库"}里没有「${deferred}」` : "当前分类或目录里没有影片"}</p>
            {deferred && !isKids && resourceRoot.enabled && (
              <button className="btn btn-primary mt-4 h-10 px-4" onClick={() => {
                navigate(encodePath(resourceRoot.folder));
                useUi.getState().openDialog({ kind: "resources", query: deferred });
              }}><MagnetIcon size={16} />去资源站找「{deferred}」</button>
            )}
          </div>
        )}
        {shelfDir && (
          <div className="mt-8 flex flex-wrap items-center gap-2 px-2 sm:px-0">
            <button className="btn btn-ghost h-9 px-2.5 text-[13.5px]" onClick={() => setShelfDir(null)}><ArrowLeftIcon size={16} />全部</button>
            <h2 className="min-w-0 truncate text-[17px] font-semibold tracking-tight">{basename(shelfDir)}</h2>
            <span className="text-[13px] text-muted tabular">{view.length} 部</span>
            <span className="flex-1" />
            <button className="btn btn-line h-9 px-3 text-[13px]" onClick={() => navigate(encodePath(shelfDir))}><FolderOpenIcon size={15} />打开文件夹</button>
          </div>
        )}
        {view.length > 0 && (
          <div className="mt-5 sm:mt-8">
            <PosterGrid items={view} size={density} render={(entry,index)=>"members" in entry
              ? <ShelfCard key={entry.key} shelf={entry} index={index} onOpen={openShelf} />
              : <Card key={entry.path} item={entry} index={index} watchInfo={watchMap.get(entry.path)} onPrewarm={prewarmItem} onOpen={open}
                  onContextMenu={(item,event)=>setCardMenu({open:true,x:event.clientX,y:event.clientY,item})} />} />
          </div>
        )}
      </main>
      <Sheet open={settings} title="海报墙设置" onClose={()=>setSettings(false)} width={440}>
        <h3 className="mb-2 font-medium">海报密度</h3>
        <div role="group" aria-label="海报密度" className="mb-5 grid grid-cols-3 gap-1 rounded-[12px] bg-surface p-1 hairline">
          {["紧凑","标准","宽松"].map((d,i)=>{
            const active = density === i;
            return (
              <button key={d} type="button" aria-pressed={active}
                className={`relative h-9 rounded-[9px] text-[13.5px] font-medium transition-colors touch:h-11 ${active ? "text-accent-ink" : "text-muted hover:text-ink"}`}
                onClick={()=>{setDensity(i);localStorage.setItem(viewKey+":size",String(i));}}>
                {active && <motion.span layoutId="library-density-pill" className="absolute inset-0 rounded-[9px] bg-accent" transition={spring.snappy} />}
                <span className="relative">{d}</span>
              </button>
            );
          })}
        </div>
        <h3 className="font-medium">首页顺序</h3>
        {order.map((name,i)=><div key={name} className="flex items-center border-b border-line py-1 text-sm">
          <span className="flex-1">{name}</span>
          {[-1,1].map(dir=><button key={dir} type="button" aria-label={name+(dir<0?"上移":"下移")} disabled={!order[i+dir]}
            className="btn btn-ghost h-10 disabled:opacity-30" onClick={()=>{
              const next=order.slice();next.splice(i,1);next.splice(i+dir,0,name);
              setOrder(next);localStorage.setItem(viewKey+":order",JSON.stringify(next));
            }}>{dir<0?"上移":"下移"}</button>)}
        </div>)}
      </Sheet>
      <LibraryUpdates shown={updates} items={all} news={newsItems} scope={viewKey} describe={newsLine} admin={!!me && isAdmin(me) && !activeProfileId}
        close={()=>setUpdates(false)} open={item=>{setUpdates(false);open(item);}}/>
      <LibraryDuplicatesSheet
        open={dupOpen && !isKids}
        groups={dupGroups}
        misplaced={dupMisplaced}
        missingGaps={dupMissing}
        consolidateItems={consolidateItems}
        canFind={resourceRoot.enabled}
        checks={[
          { name: "重复与缺集", paused: dupQuery.isPaused, pending: dupQuery.isPending, refreshing: dupQuery.isFetching, hasData: !!dupQuery.data, failed: dupQuery.isError, retry: () => void dupQuery.refetch() },
          { name: "目录规整", skipped: !mayConsolidate, paused: consolidateQuery.isPaused, pending: consolidateQuery.isPending, refreshing: consolidateQuery.isFetching, hasData: !!consolidateQuery.data, failed: consolidateQuery.isError, incomplete: consolidateQuery.data?.incomplete, retry: () => void consolidateQuery.refetch() },
        ]}
        onClose={() => setDupOpen(false)}
        onOpenDir={dir => navigate(encodePath(dir))}
        onDeleted={() => {
          void client.invalidateQueries({ queryKey: ["library"] });
          void client.invalidateQueries({ queryKey: ["library-duplicates"] });
          void client.invalidateQueries({ queryKey: ["library-consolidate"] });
        }}
      />
      <CinemaDetailSheet
        key={detailKeyRef.current}
        target={cinemaTarget}
        allItems={all}
        onClose={() => setCinemaTarget(null)}
        onOpenDir={dir => navigate(encodePath(dir))}
        onAddToList={it => setAddListTarget(it)}
        onFilterStudio={studioName => {
          setCinemaTarget(null);

          setStudioFilter(studioName);
          setMoreFiltersOpen(true);
        }}
      />
      <LibraryStrmSheet open={strmOpen} onClose={() => setStrmOpen(false)} />
      <LibraryInsightsSheet
        open={insightsOpen}
        isKids={isKids}
        onClose={() => setInsightsOpen(false)}
        onOpenDir={dir => navigate(encodePath(dir))}
        onFilterGenre={g => {

          setGenre(g);
        }}
        onFilterStudio={studioName => {

          setStudioFilter(studioName);
          setMoreFiltersOpen(true);
        }}
      />
      <AddToListSheet item={addListTarget} lists={customLists} onClose={() => setAddListTarget(null)} />
      <ShareListSheet list={shareListTarget} onClose={() => setShareListTarget(null)} />
      {cardMenu && <Menu open={cardMenu.open && cardMenuEntries.length > 0} x={cardMenu.x} y={cardMenu.y} onClose={() => setCardMenu(prev => prev ? { ...prev, open: false } : null)} entries={cardMenuEntries} />}
      {/* The library is its own page: without this, 找资源 opened a dialog nothing showed. */}
      <Dialogs />
      {viewerWanted && <Suspense fallback={null}><Viewer /></Suspense>}
    </div>
  );
}
