import { aired } from "../media/services/airDate";
import { BellSimpleIcon, CaretLeftIcon, CaretRightIcon, CheckIcon, MagnetIcon, PlayIcon, StarIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { motion } from "motion/react";
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useLocation } from "wouter";
import { follow } from "../api/follow";
import { posterSrc } from "../api/posters";
import { series, seriesInShare, type Films, type SeriesEpisode } from "../api/series";
import { useResourceRoot } from "../hooks/useResourceRoot";
import { isFilm } from "../lib/kind";
import { passwordFor } from "../hooks/useDir";
import { useLibraryScope } from "../hooks/useLibraryScope";
import { spring } from "../lib/motion";
import { basename, encodePath, join, parent } from "../lib/path";
import { can, isGuest, Perm } from "../lib/perm";
import { getProgress, subscribeProgress, watched } from "../lib/progress";
import type { Obj } from "../lib/types";
import { useProfiles } from "../stores/profiles";
import { useSession } from "../stores/session";
import { toast } from "../stores/toast";
import { useUi } from "../stores/ui";

/**
 * A folder of a TV series, shown as the series: backdrop, synopsis, a button to
 * go on where the person left off, the seasons, and the season's episodes with
 * stills, names and what was watched. Episodes not in the folder are dimmed.
 * The file grid below stays as it is.
 */

/**
 * A share can show the same panel: a visitor has no drive to browse, so a
 * play and a folder both go back through the share page, and progress is kept
 * under the share's own keys.
 */
export interface SharePanel {
  sid: string;
  code: string;
  play: (path: string) => void;
  openDir: (path: string) => void;
}

const SharePanelContext = createContext<SharePanel | null>(null);

export function SharePanelProvider({ share, children }: { share: SharePanel; children: ReactNode }) {
  return <SharePanelContext.Provider value={share}>{children}</SharePanelContext.Provider>;
}

export function useSharePanel(): SharePanel | null {
  return useContext(SharePanelContext);
}

/** Where a video keeps its place: the drive's path, or the share's own key. */
function progressKey(share: SharePanel | null, full: string): string {
  return share ? `share:${share.sid}${full}` : full;
}

const CN = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
/** 1..99 as season folders are named: 二, 十二, 二十 (the server's cnNumeral). */
export function cnNumeral(n: number): string {
  if (n <= 0 || n >= 100) return String(n);
  if (n < 10) return CN[n];
  if (n === 10) return "十";
  if (n < 20) return "十" + CN[n % 10];
  return CN[Math.floor(n / 10)] + "十" + (n % 10 ? CN[n % 10] : "");
}

function openFinder(query: string, base: string, folder?: string): void {
  useUi.getState().openDialog({ kind: "resources", query, base, folder });
}

let tick = 0;
subscribeProgress(() => { tick++; });

/** The episode to offer: the one in progress, else the one after the last finished, else the first. */
function nextUp(path: string, episodes: SeriesEpisode[], share: SharePanel | null): { episode: SeriesEpisode; resume: boolean } | null {
  const withFiles = episodes.filter(e => e.file);
  if (!withFiles.length) return null;
  let last: { index: number; at: number; done: boolean } | null = null;
  withFiles.forEach((e, index) => {
    const full = progressKey(share, join(path, e.file!));
    const progress = getProgress(full);
    const seen = watched(full);
    if (!seen) return;
    const at = progress?.at ?? 0;
    if (!last || at >= last.at) last = { index, at, done: seen >= 1 };
  });
  if (!last) return { episode: withFiles[0], resume: false };
  const { index, done } = last as { index: number; done: boolean };
  if (!done) return { episode: withFiles[index], resume: true };
  return withFiles[index + 1] ? { episode: withFiles[index + 1], resume: false } : null;
}

/**
 * What a folder is as a title: a TV series (anime, 综艺 too), a film, a film
 * series, or a shelf of titles. Shared by the panel and the cinema view (one
 * request: the same query). A folder of neither folders nor videos is nothing.
 */
export function useTitlePanel(path: string, items: Obj[], shareArg?: SharePanel | null) {
  const library = useLibraryScope();
  const fromContext = useSharePanel();
  // A page can ask for itself (a share decides its first view before the panel
  // renders), so an explicit share wins over the provider.
  const share = shareArg !== undefined ? shareArg : fromContext;
  const media = useMemo(() => items.some(item => item.is_dir || isFilm(item)), [items]);
  return useQuery({
    queryKey: ["series", path, items.length, share?.sid ?? ""],
    queryFn: () => share ? seriesInShare(share.sid, share.code, path) : series(path, passwordFor(path)),
    enabled: media && (share ? true : library.has(path)),
    staleTime: 5 * 60_000,
    retry: false,
  });
}

/** Whether the folder shows a title panel. */
export function hasTitlePanel(data: Awaited<ReturnType<typeof series>> | undefined): boolean {
  return !!(data?.series || data?.films);
}

/**
 * A row that scrolls sideways: by touch, a trackpad, Shift and the wheel, the
 * arrows at its ends, or pressing the mouse and dragging (a drag is no click).
 */
export function Strip({ className, children }: { className: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [ends, setEnds] = useState({ start: true, end: true });
  const drag = useRef<{ x: number; left: number; moved: boolean } | null>(null);
  const measure = (): void => {
    const el = ref.current;
    if (el) setEnds({ start: el.scrollLeft <= 2, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 2 });
  };
  useEffect(() => {
    measure();
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [children]);
  const page = (direction: 1 | -1): void => {
    const el = ref.current;
    if (el) el.scrollBy({ left: direction * el.clientWidth * 0.8, behavior: "smooth" });
  };
  const arrow = "absolute top-[calc(50%-2.5rem)] z-10 grid size-10 place-items-center rounded-full bg-black/60 text-white backdrop-blur-md transition-opacity hover:bg-black/80 [@media(hover:none)]:hidden";
  return (
    <div className="group/strip relative isolate">
      <div ref={ref} className={`${className} [&_img]:select-none`} onScroll={measure}
        onPointerDown={event => {
          if (event.pointerType !== "mouse" || event.button !== 0) return;
          drag.current = { x: event.clientX, left: event.currentTarget.scrollLeft, moved: false };
        }}
        onPointerMove={event => {
          const d = drag.current;
          if (!d) return;
          if (!d.moved && Math.abs(event.clientX - d.x) > 6) {
            d.moved = true;
            event.currentTarget.setPointerCapture(event.pointerId);
            event.currentTarget.style.scrollSnapType = "none";
          }
          if (d.moved) event.currentTarget.scrollLeft = d.left - (event.clientX - d.x);
        }}
        onPointerUp={event => {
          const moved = drag.current?.moved;
          drag.current = null;
          event.currentTarget.style.scrollSnapType = "";
          // The release after a drag is no click on the poster under it.
          if (moved) event.currentTarget.addEventListener("click", stop => { stop.stopPropagation(); stop.preventDefault(); }, { capture: true, once: true });
        }}
        onPointerCancel={() => { drag.current = null; }}
        onDragStart={event => event.preventDefault()}>
        {children}
      </div>
      {!ends.start && <button type="button" aria-label="向左" className={`${arrow} left-1 opacity-0 group-hover/strip:opacity-100 focus-visible:opacity-100`} onClick={() => page(-1)}><CaretLeftIcon size={18} weight="bold" /></button>}
      {!ends.end && <button type="button" aria-label="向右" className={`${arrow} right-1 opacity-0 group-hover/strip:opacity-100 focus-visible:opacity-100`} onClick={() => page(1)}><CaretRightIcon size={18} weight="bold" /></button>}
    </div>
  );
}

export function SeriesPanel({ path, items }: { path: string; items: Obj[] }) {
  const client = useQueryClient();
  const [, navigate] = useLocation();
  const finder = useResourceRoot();
  const share = useSharePanel();
  const me = useSession(s => s.me);
  const activeProfileId = useProfiles(s => s.activeId);
  const canFollow = !share && !isGuest(me) && !activeProfileId && (can(me, Perm.Write) || can(me, Perm.Offline));
  const query = useTitlePanel(path, items);
  useSyncExternalStore(subscribeProgress, () => tick);
  const follows = useQuery({ queryKey: ["follow", me?.id, activeProfileId], queryFn: follow.list, staleTime: 60_000, enabled: canFollow });
  const [followOverride, setFollowOverride] = useState<boolean | null>(null);
  const [followBusy, setFollowBusy] = useState(false);
  useEffect(() => { setFollowOverride(null); }, [path]);
  const followed = followOverride ?? !!follows.data?.items.some(f => f.path === path);
  const toggleFollow = async (): Promise<void> => {
    if (followBusy) return;
    setFollowBusy(true);
    try {
      if (followed) {
        await follow.remove(path);
        setFollowOverride(false);
        toast.success("已取消追番");
      } else {
        const r = await follow.add(path);
        setFollowOverride(true);
        toast.success("已追番", `${r.item.title} 有新集时自动下载`);
      }
      void client.invalidateQueries({ queryKey: ["follow"] });
    } catch (e) {
      toast.error("追番失败", e);
    } finally {
      setFollowBusy(false);
    }
  };
  const data = query.data?.series;
  if (!data && query.data?.films) return <FilmsPanel path={path} films={query.data.films} items={items} canFind={finder.enabled && !share} />;
  if (!data) return null;
  const { base, subject } = data;
  const backdrop = base.backdrop || subject.backdrop;
  const up = nextUp(path, data.episodes, share);
  const play = (episode: SeriesEpisode): void => {
    if (!episode.file) return;
    if (share) share.play(join(path, episode.file));
    else useUi.getState().openViewer(path, episode.file, null);
  };
  const have = data.episodes.filter(e => e.file).length;
  // Missing: out already, not here. Not out yet is not missing.
  const missingEpisodes = data.season ? data.episodes.filter(e => !e.file && aired(e.air)) : [];
  const missingSeasons = !data.season ? data.seasons.filter(s => s.season > 0 && !s.folder && aired(s.air)) : [];
  const seasonFolder = (season: number, year?: number) => `${base.title} 第${cnNumeral(season)}季${year ? ` (${year})` : ""}`;

  return (
    <motion.section className="relative mb-8 overflow-hidden rounded-[var(--radius-sheet)] bg-stage text-white" style={{ boxShadow: "inset 0 0 0 1px var(--line)" }}
      initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={spring.soft} aria-label={`${base.title} 剧集信息`}>
      {backdrop && (
        <img src={posterSrc(backdrop)} alt="" draggable={false} className="absolute inset-0 size-full object-cover opacity-45 sm:left-auto sm:w-[70%]" style={{ maskImage: "linear-gradient(90deg, transparent, black 45%)" }} />
      )}
      <div className="absolute inset-0 bg-gradient-to-t from-stage via-stage/70 to-stage/20" />
      <div className="relative p-5 sm:p-8">
        <div className="flex gap-5">
          {subject.poster && <img src={posterSrc(subject.poster, "w342")} alt="" draggable={false} className="hidden h-[168px] w-[112px] shrink-0 rounded-[10px] object-cover shadow-2xl sm:block" />}
          <div className="min-w-0 sm:max-w-[60ch]">
            <h2 className="text-[clamp(24px,3.4vw,38px)] font-semibold leading-tight tracking-[-0.03em]">{base.title}</h2>
            <p className="mt-1.5 flex flex-wrap items-center gap-x-3 text-[13px] text-white/70 tabular">
              {base.year ? <span>{base.year}</span> : null}
              {data.season ? <span>第 {data.season} 季{data.episodes.length ? ` · 有 ${have}/${data.episodes.length} 集` : ""}</span> : <span>{data.seasons.filter(s => s.season > 0).length} 季</span>}
              {missingEpisodes.length > 0 && <span className="rounded-full bg-white/12 px-2 py-0.5 text-[12px] text-white">缺 {missingEpisodes.length} 集</span>}
              {missingSeasons.length > 0 && <span className="rounded-full bg-white/12 px-2 py-0.5 text-[12px] text-white">缺 {missingSeasons.length} 季</span>}
              {base.rating ? <span className="inline-flex items-center gap-1"><StarIcon size={12} weight="fill" className="text-accent" />{base.rating.toFixed(1)}</span> : null}
            </p>
            {(subject.overview || base.overview) && <p className="mt-3 line-clamp-3 text-[13.5px] leading-relaxed text-white/75">{subject.overview || base.overview}</p>}
            <div className="mt-4 flex flex-wrap gap-2">
              {up && (
                <button className="btn btn-primary h-10 px-4" onClick={() => play(up.episode)}>
                  <PlayIcon size={15} weight="fill" />{up.resume ? "继续看" : "开始看"} 第 {up.episode.episode} 集
                </button>
              )}
              {finder.enabled && missingEpisodes.length > 0 && (
                <button className="btn h-10 bg-white/12 px-4 text-white backdrop-blur-md hover:bg-white/20" title={`缺：${missingEpisodes.map(e => `第 ${e.episode} 集`).join("、")}`}
                  onClick={() => openFinder(
                    missingEpisodes.length === 1 && data.season > 0
                      ? `${base.title} S${String(data.season).padStart(2, "0")}E${String(missingEpisodes[0].episode).padStart(2, "0")}`
                      : base.title,
                    parent(path),
                    basename(path),
                  )}>
                  <MagnetIcon size={15} />找缺的 {missingEpisodes.length} 集
                </button>
              )}
              {finder.enabled && missingSeasons.length === 1 && (
                <button className="btn h-10 bg-white/12 px-4 text-white backdrop-blur-md hover:bg-white/20"
                  onClick={() => openFinder(base.title, path, seasonFolder(missingSeasons[0].season, missingSeasons[0].year))}>
                  <MagnetIcon size={15} />找第 {missingSeasons[0].season} 季
                </button>
              )}
              {data.root && !share && (
                <button className="btn h-10 bg-white/12 px-4 text-white backdrop-blur-md hover:bg-white/20" onClick={() => navigate(encodePath(data.root))}>
                  全部季<CaretRightIcon size={14} />
                </button>
              )}
              {canFollow && data.season > 0 && (
                <button className="btn h-10 bg-white/12 px-4 text-white backdrop-blur-md hover:bg-white/20 disabled:opacity-60" disabled={followBusy}
                  title={followed ? "不再自动下载新集" : "有新集时自动下载"} onClick={toggleFollow}>
                  {followed ? <CheckIcon size={15} /> : <BellSimpleIcon size={15} />}{followed ? "已追番" : "追番"}
                </button>
              )}
            </div>
          </div>
        </div>

        {!data.season && data.seasons.length > 0 && (
          <Strip className="mt-6 flex gap-3 overflow-x-auto pb-1 [scrollbar-width:none]">
            {data.seasons.map(s => (
              <button key={s.season} disabled={!s.folder && !(finder.enabled && !share && aired(s.air) && s.season > 0)}
                title={!s.folder && finder.enabled && !share && aired(s.air) ? `找第 ${s.season} 季的资源` : undefined}
                onClick={() => {
                  if (s.folder) {
                    if (share) share.openDir(join(path, s.folder));
                    else navigate(encodePath(join(path, s.folder)));
                  } else if (finder.enabled && !share && aired(s.air) && s.season > 0) openFinder(base.title, path, seasonFolder(s.season, s.year));
                }}
                className={`group/season w-[104px] shrink-0 text-left ${s.folder ? "" : "opacity-45 enabled:hover:opacity-80"}`}>
                <div className="aspect-[2/3] overflow-hidden rounded-[10px] bg-white/10 transition-transform duration-300 ease-[var(--ease-expo)] [@media(hover:hover)]:group-enabled/season:group-hover/season:-translate-y-1">
                  {s.poster && <img src={posterSrc(s.poster, "w185")} alt="" draggable={false} loading="lazy" className="size-full object-cover" />}
                </div>
                <p className="mt-1.5 truncate text-[13.5px] font-medium">{s.season ? `第 ${s.season} 季` : "特别篇"}</p>
                <p className="text-[12.5px] text-white/65 tabular">{s.folder ? `${s.episodes} 集` : aired(s.air) ? "未下载" : s.air ? `${s.air} 播出` : "还没播出"}</p>
              </button>
            ))}
          </Strip>
        )}

        {data.episodes.length > 0 && (
          <Strip className="-mx-5 mt-6 flex snap-x gap-3 overflow-x-auto px-5 pb-1 [scrollbar-width:none] sm:-mx-8 sm:px-8">
            {data.episodes.map(e => {
              const seen = e.file ? watched(progressKey(share, join(path, e.file))) : 0;
              const canFindEp = !e.file && aired(e.air) && finder.enabled && !share && data.season > 0;
              const epTag = `S${String(data.season).padStart(2, "0")}E${String(e.episode).padStart(2, "0")}`;
              return (
                <button key={e.episode} disabled={!e.file && !canFindEp}
                  onClick={() => {
                    if (e.file) play(e);
                    else if (canFindEp) openFinder(`${base.title} ${epTag}`, parent(path), basename(path));
                  }}
                  title={e.file ?? (canFindEp ? `点此搜索第 ${e.episode} 集资源 (${epTag})` : "这一集不在文件夹里")}
                  className={`group/ep w-[min(70vw,248px)] shrink-0 snap-start text-left ${e.file ? "" : "opacity-55 enabled:hover:opacity-90"}`}>
                  <div className="relative aspect-video overflow-hidden rounded-[10px] bg-white/10">
                    {e.still
                      ? <img src={e.still} alt="" draggable={false} loading="lazy" className="size-full object-cover transition-transform duration-500 ease-[var(--ease-expo)] [@media(hover:hover)]:group-enabled/ep:group-hover/ep:scale-105" />
                      : <>
                          {/* TMDB has no still for this one (yet): the series' own picture and the number, never a black box. */}
                          {backdrop && <img src={posterSrc(backdrop, "w780")} alt="" draggable={false} loading="lazy" className="size-full object-cover opacity-50" />}
                          <span className="absolute inset-0 grid place-items-center text-[28px] font-semibold tabular text-white/85 [text-shadow:0_2px_12px_rgb(0_0_0/0.6)]">{e.episode}</span>
                        </>}
                    {e.file && (
                      <span className="absolute inset-0 grid place-items-center bg-black/25 opacity-0 transition-opacity group-hover/ep:opacity-100 [@media(hover:none)]:hidden">
                        <span className="grid size-10 place-items-center rounded-full bg-accent text-accent-ink"><PlayIcon size={15} weight="fill" className="translate-x-px" /></span>
                      </span>
                    )}
                    {seen >= 1 && (
                      <span className="absolute right-1.5 top-1.5 inline-flex items-center gap-1 rounded-full bg-black/65 py-0.5 pl-2 pr-2.5 text-[12px] font-medium backdrop-blur-md">
                        <CheckIcon size={11} weight="bold" className="text-accent" />看完
                      </span>
                    )}
                    {seen > 0 && seen < 1 && (
                      <span className="absolute inset-x-0 bottom-0 h-1 bg-black/45"><span className="block h-full origin-left bg-accent" style={{ transform: `scaleX(${seen})` }} /></span>
                    )}
                    {!e.file && <span className="absolute bottom-1.5 left-1.5 rounded-full bg-black/65 px-2.5 py-0.5 text-[12px] font-medium">{aired(e.air) ? (canFindEp ? "未下载 · 找本集" : "未下载") : e.air ? `${e.air} 播出` : "还没播出"}</span>}
                  </div>
                  <p className="mt-2 truncate text-[14px] font-medium"><span className="text-white/60 tabular">{e.episode}. </span>{e.name || `第 ${e.episode} 集`}</p>
                </button>
              );
            })}
          </Strip>
        )}
      </div>
    </motion.section>
  );
}

/** The video to play for a film's folder: its largest, the first part for a film in parts. */
function filmVideo(items: Obj[]): Obj | undefined {
  const videos = items.filter(item => !item.is_dir && isFilm(item));
  const parts = videos.filter(item => /(?:cd|disc|part)\s*0?1\b/i.test(item.name));
  return (parts.length ? parts : videos).reduce<Obj | undefined>((best, item) => !best || item.size > best.size ? item : best, undefined);
}

/**
 * A folder of films, in the series panel's form: one film (its poster,
 * overview, a button to play), one film of a series or a series' folder (the
 * series below: which films are here, which are missing, which are not out
 * yet), or a shelf of titles (周星驰电影合集: every title here).
 */
function FilmsPanel({ path, films, items, canFind }: { path: string; films: Films; items: Obj[]; canFind: boolean }) {
  const [, navigate] = useLocation();
  const share = useSharePanel();
  const own = films.film;
  const shelf = films.kind === "shelf";
  // The folder is one film: its series' other films go beside it.
  const home = own ? parent(path) : path;
  const parts = films.kind === "film" ? [] : films.parts;
  const have = parts.filter(part => part.place).length;
  const missing = shelf ? [] : parts.filter(part => !part.place && part.released);
  const backdrop = own?.backdrop || films.backdrop || parts.find(part => part.place)?.backdrop;
  const plain = films.name.replace(/[（(]系列[）)]$|系列$|\s*Collection$/i, "").trim();
  const video = own ? filmVideo(items) : undefined;
  const seen = video ? watched(progressKey(share, join(path, video.name))) : 0;
  const open = (place: string): void => {
    if (place === ".") return;
    const targetPath = place.startsWith("/") ? place : join(path, place);
    if (isFilm({ name: basename(targetPath), is_dir: false, size: 0, modified: "", created: "", sign: "", thumb: "", type: 0, hashinfo: "" })) {
      if (share) share.play(targetPath);
      else useUi.getState().openViewer(parent(targetPath), basename(targetPath), null);
    } else if (share) share.openDir(targetPath);
    else navigate(encodePath(targetPath));
  };
  const title = own?.title ?? films.name;
  const poster = own?.poster || films.poster || (shelf ? parts.find(part => part.poster)?.poster : undefined);
  const overview = own?.overview || (shelf ? "" : films.overview);
  return (
    <motion.section className="relative mb-8 overflow-hidden rounded-[var(--radius-sheet)] bg-stage text-white" style={{ boxShadow: "inset 0 0 0 1px var(--line)" }}
      initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={spring.soft} aria-label={`${title} ${own ? "影片" : shelf ? "片单" : "系列"}信息`}>
      {backdrop && (
        <img src={posterSrc(backdrop)} alt="" draggable={false} className="absolute inset-0 size-full object-cover opacity-45 sm:left-auto sm:w-[70%]" style={{ maskImage: "linear-gradient(90deg, transparent, black 45%)" }} />
      )}
      <div className="absolute inset-0 bg-gradient-to-t from-stage via-stage/70 to-stage/20" />
      <div className="relative p-5 sm:p-8">
        <div className="flex gap-5">
          {poster && <img src={posterSrc(poster, "w342")} alt="" draggable={false} className="hidden h-[168px] w-[112px] shrink-0 rounded-[10px] object-cover shadow-2xl sm:block" />}
          <div className="min-w-0 sm:max-w-[60ch]">
            <h2 className="text-[clamp(24px,3.4vw,38px)] font-semibold leading-tight tracking-[-0.03em] break-words">{title}</h2>
            <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-white/70 tabular">
              {own?.year ? <span>{own.year}</span> : null}
              {own?.rating ? <span className="inline-flex items-center gap-1"><StarIcon size={12} weight="fill" className="text-accent" />{own.rating.toFixed(1)}</span> : null}
              {shelf && <span>{parts.length} 部</span>}
              {!shelf && parts.length > 0 && <span>{own ? `${plain} · ` : ""}{parts.length} 部 · 有 {have} 部</span>}
              {missing.length > 0 && <span className="rounded-full bg-white/12 px-2 py-0.5 text-[12px] text-white">缺 {missing.length} 部</span>}
              {seen >= 1 && <span className="inline-flex items-center gap-1"><CheckIcon size={12} weight="bold" className="text-accent" />看完了</span>}
            </p>
            {overview && <p className="mt-3 line-clamp-3 text-[13.5px] leading-relaxed text-white/75">{overview}</p>}
            {(video || canFind && missing.length > 0) && (
              <div className="mt-4 flex flex-wrap gap-2">
                {video && (
                  <button className="btn btn-primary h-10 px-4" onClick={() => {
                    if (share) share.play(join(path, video.name));
                    else useUi.getState().openViewer(path, video.name, null);
                  }}>
                    <PlayIcon size={15} weight="fill" />{seen > 0 && seen < 1 ? "继续看" : seen >= 1 ? "再看一遍" : "播放"}
                  </button>
                )}
                {canFind && missing.length > 0 && (
                  <button className={video ? "btn h-10 bg-white/12 px-4 text-white backdrop-blur-md hover:bg-white/20" : "btn btn-primary h-10 px-4"}
                    onClick={() => openFinder(missing.length === 1 ? missing[0].title : plain, home)}>
                    <MagnetIcon size={15} />{missing.length === 1 ? `找「${missing[0].title}」` : `找缺的 ${missing.length} 部`}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {parts.length > 0 && (
          <Strip className="-mx-5 mt-6 flex snap-x gap-3 overflow-x-auto px-5 pb-1 [scrollbar-width:none] sm:-mx-8 sm:px-8">
            {parts.map(part => {
              const here = !!part.place;
              const findable = !here && part.released && canFind;
              const place = own && part.place === "." ? "." : part.place;
              return (
                <button key={`${part.kind}-${part.id}-${part.place ?? ""}`} disabled={!here && !findable}
                  onClick={() => { if (place) { if (place.startsWith("/")) open(place); else if (own && place !== ".") navigate(encodePath(join(home, place))); else open(place); } else if (findable) openFinder(part.title, home); }}
                  title={here ? place === "." ? "就是这个文件夹" : part.place : findable ? `找「${part.title}」的资源` : part.release ? `${part.release} 上映` : "还没上映"}
                  className={`group/part w-[126px] shrink-0 snap-start text-left ${here ? "" : "opacity-50 enabled:hover:opacity-85"}`}>
                  <div className="relative aspect-[2/3] overflow-hidden rounded-[10px] bg-white/10 transition-transform duration-300 ease-[var(--ease-expo)] [@media(hover:hover)]:group-enabled/part:group-hover/part:-translate-y-1">
                    {part.poster && <img src={posterSrc(part.poster, "w342")} alt="" draggable={false} loading="lazy" className="size-full object-cover" />}
                    {place === "." && <span className="absolute left-1.5 top-1.5 rounded-full bg-accent px-2 py-0.5 text-[12px] font-medium text-accent-ink">当前</span>}
                    {part.kind === "tv" && <span className="absolute left-1.5 top-1.5 rounded-full bg-black/65 px-2 py-0.5 text-[12px] backdrop-blur-md">剧集</span>}
                    {!here && (
                      <span className="absolute inset-x-1.5 bottom-1.5 flex items-center justify-center gap-1 rounded-full bg-black/65 px-2 py-0.5 text-[12px] backdrop-blur-md">
                        {findable ? <><MagnetIcon size={12} />找资源</> : part.released ? "未下载" : part.release ? `${part.release} 上映` : "还没上映"}
                      </span>
                    )}
                  </div>
                  <p className="mt-1.5 line-clamp-2 text-[14px] font-medium leading-snug">{part.title}</p>
                  <p className="text-[12.5px] text-white/60 tabular">
                    {part.year || ""}{part.rating ? <span className="ml-1.5 inline-flex items-center gap-0.5"><StarIcon size={11} weight="fill" className="text-accent" />{part.rating.toFixed(1)}</span> : null}
                  </p>
                </button>
              );
            })}
          </Strip>
        )}
      </div>
    </motion.section>
  );
}
