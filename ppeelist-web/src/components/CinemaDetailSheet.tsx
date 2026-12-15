import { gsap } from "gsap";
import { useLite } from "../lib/lite";
import { CinemaEpisodes } from "./CinemaEpisodes";
import { capabilitiesFor } from "../media/core/capabilities";
import { mediaKindLabel } from "../media/core/identity";
import { resolveMediaKind } from "../media/core/types";
import { MovieVersions } from "../media/movie/MovieVersions";
import { buildSubtitleQuery } from "../media/services/subtitleQuery";
import { Rating } from "../media/shared/Rating";
import { DateSelector } from "../media/variety/DateSelector";
import "../styles/cinema-detail.css";
import {
  ArrowSquareOutIcon,
  BellSimpleIcon,
  BookmarkSimpleIcon,
  BroadcastIcon,
  BroomIcon,
  BuildingsIcon,
  CaretDownIcon,
  CheckIcon,
  CopyIcon,
  DiscIcon,
  DotsThreeIcon,
  DownloadSimpleIcon,
  FilmSlateIcon,
  FolderOpenIcon,
  FunnelIcon,
  LinkIcon,
  MagnetIcon,
  MonitorPlayIcon,
  PlayIcon,
  StarIcon,
  SubtitlesIcon,
  UserIcon,
  VideoCameraIcon,
  XIcon,
} from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { follow } from "../api/follow";
import * as fs from "../api/fs";
import { libraryExtra, type LibraryExternalLinks, type PersonCredit, type StudioCredit } from "../api/libraryExtra";
import { posterSrc, type LibraryItem } from "../api/posters";
import { series as fetchSeries, type FilmPart } from "../api/series";
import { watchlist } from "../api/watchlist";
import { passwordFor } from "../hooks/useDir";
import { explain } from "../lib/errors";
import { useResourceRoot } from "../hooks/useResourceRoot";
import { kindOf } from "../lib/kind";
import { copyText } from "../lib/links";
import { buildExternalPlayers, downloadM3uPlaylist } from "../lib/externalPlayers";
import { basename, join, parent } from "../lib/path";
import { loadPreferredExternal, savePreferredExternal } from "../lib/playerPrefs";
import { recentProgress, subscribeProgress, watched } from "../lib/progress";
import { can, isGuest, Perm } from "../lib/perm";
import { useSession } from "../stores/session";
import { toast } from "../stores/toast";
import { useUi } from "../stores/ui";
import { Menu } from "./Menu";
import { Select } from "./Select";
import { cnNumeral, Strip } from "./SeriesPanel";
import { Sheet } from "./Sheet";

export type CinemaTarget =
  | { kind: "collection"; name: string; dir?: string; members: LibraryItem[] }
  | { kind: "item"; item: LibraryItem };

const QUALITY_TAGS: [RegExp, string][] = [
  [/\b(2160p|4k|uhd)\b/i, "4K"],
  [/\b1080[pi]\b/i, "1080P"],
  [/(杜比视界|\bdv\b|dovi|dolby\.?vision)/i, "杜比视界"],
  [/\bhdr(10\+?)?\b/i, "HDR"],
  [/\bremux\b/i, "REMUX"],
  [/\.iso$/i, "ISO"],
];

function extractTags(name: string): string[] {
  const out: string[] = [];
  for (const [re, label] of QUALITY_TAGS) {
    if (re.test(name)) out.push(label);
  }
  return out;
}

function Synopsis({ text }: { text: string }) {
  const paragraph = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const el = paragraph.current;
    if (!el || expanded) return;
    const measure = () => setClipped(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text, expanded]);
  return (
    <div className="detail-beat mt-3 max-w-[55ch] text-sm leading-relaxed text-white/85">
      <p ref={paragraph} className={expanded ? "whitespace-pre-line" : "line-clamp-2"}>{text}</p>
      {(expanded || clipped) && <button type="button" aria-expanded={expanded} className="min-h-11 text-accent" onClick={() => setExpanded(!expanded)}>
        {expanded ? "收起简介" : "完整简介"}
      </button>}
    </div>
  );
}

let pTick = 0;
subscribeProgress(() => { pTick++; });

export function CinemaDetailSheet({ target, allItems, onClose, onOpenDir, onAddToList, onFilterStudio }: {
  target: CinemaTarget | null;
  allItems: LibraryItem[];
  onClose: () => void;
  onOpenDir: (dir: string) => void;
  onAddToList?: (item: LibraryItem) => void;
  onFilterStudio?: (studioName: string) => void;
}) {
  const progressTick = useSyncExternalStore(subscribeProgress, () => pTick);
  const client = useQueryClient();
  const me = useSession(state => state.me);
  const finder = useResourceRoot();

  const [overrideItem, setOverrideItem] = useState<LibraryItem | null>(null);
  const [activeMovie, setActiveMovie] = useState<LibraryItem | null>(null);
  const [pickedSeasonDir, setPickedSeasonDir] = useState<string>("");
  const [trailerOpen, setTrailerOpen] = useState(false);
  const [selectedPerson, setSelectedPerson] = useState<PersonCredit | null>(null);
  const [selectedStudio, setSelectedStudio] = useState<StudioCredit | null>(null);
  const [brokenLogos, setBrokenLogos] = useState<Record<string, boolean>>({});
  const [extMenu, setExtMenu] = useState<{ open: boolean; x: number; y: number; links: LibraryExternalLinks } | null>(null);
  const [extBusy, setExtBusy] = useState(false);
  const [preferredExt, setPreferredExt] = useState(() => loadPreferredExternal());

  const siteTitle = useSession(state => state.settings.site_title) || "ppeelist";
  const [selection, setSelection] = useState("");
  const [queuedPlay, setQueuedPlay] = useState(false);
  const [externalError, setExternalError] = useState("");
  const requestId = useRef(0);
  const [moreMenu, setMoreMenu] = useState<{ open: boolean; x: number; y: number } | null>(null);
  const [varietyDate, setVarietyDate] = useState("全部");
  const currentItem = overrideItem ?? (target?.kind === "item" ? target.item : activeMovie);
  const detail = useRef<HTMLDivElement>(null);
  const lite = useLite();
  const identity = currentItem?.path;
  useLayoutEffect(() => {
    const node = detail.current;
    if (!node || !identity) return;
    if (node.parentElement) node.parentElement.scrollTop = 0;
    if (lite || typeof matchMedia !== "function") return;
    const media = gsap.matchMedia();
    media.add({ mobile: "(max-width: 639px)", desktop: "(min-width: 640px)", reduce: "(prefers-reduced-motion: reduce)" }, ctx => {
      if (ctx.conditions?.reduce) return;
      const timeline = gsap.timeline({ defaults: { ease: "power3.out" } });
      const frame = node.querySelector(".detail-frame");
      const cover = node.querySelector(".detail-poster");
      if (frame) timeline.from(frame, { scale: 1.16, xPercent: 3, opacity: .4, duration: .95 }, 0);
      if (cover && ctx.conditions?.desktop) timeline.from(cover, {
        transformPerspective: 900, rotationY: -28, x: -18, y: 22, opacity: 0, duration: .64,
      }, .06);
      timeline.from(node.querySelectorAll(".detail-beat"), { opacity: 0, y: 14, stagger: .055, duration: .42 }, .08);
    });
    return () => media.revert();
  }, [identity, lite]);
  useEffect(() => {
    setOverrideItem(null);
    setActiveMovie(null);
    setPickedSeasonDir("");
    setTrailerOpen(false);
    setSelectedPerson(null);
    setSelectedStudio(null);
    setExtMenu(null);
  }, [target]);
  const activeDir = useMemo(() => {
    if (!target) return "";
    if (currentItem) return currentItem.file ? parent(currentItem.path) : currentItem.path;
    if (target.kind === "collection") {
      return target.dir || (target.members[0]?.file ? parent(target.members[0].path) : target.members[0]?.path ?? "");
    }
    return "";
  }, [target, currentItem]);

  // Keep the root query mounted. Season responses only describe their own children.
  const rootQuery = useQuery({
    queryKey: ["cinema-detail-series", activeDir],
    queryFn: () => fetchSeries(activeDir, passwordFor(activeDir)),
    enabled: !!activeDir,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    retry: false,
  });
  const rootSeries = rootQuery.data?.series;
  const seasons = currentItem?.file ? [] : (rootSeries?.seasons ?? [])
    .filter(s => s.folder).sort((a, b) => (a.season || Infinity) - (b.season || Infinity));
  const seasonPaths = seasons.map(s => join(activeDir, s.folder!));
  const recent = useMemo(() => currentItem ? recentProgress(Infinity) : [], [currentItem, progressTick]);
  const resumeDir = recent.find(entry => seasonPaths.includes(parent(entry.path)));
  const seriesDir = seasonPaths.includes(pickedSeasonDir) ? pickedSeasonDir
    : resumeDir ? parent(resumeDir.path) : seasonPaths[0] || activeDir;
  const seasonQuery = useQuery({
    queryKey: ["cinema-detail-series", seriesDir],
    queryFn: () => fetchSeries(seriesDir, passwordFor(seriesDir)),
    enabled: !!seriesDir && seriesDir !== activeDir,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    retry: false,
  });
  const seriesQuery = seriesDir === activeDir ? rootQuery : seasonQuery;
  const dirQuery = useQuery({
    queryKey: ["cinema-detail-list", seriesDir],
    queryFn: ({ signal }) => fs.listDir(seriesDir, passwordFor(seriesDir), false, signal),
    enabled: !!seriesDir && !!currentItem,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    retry: false,
  });

  const follows = useQuery({
    queryKey: ["follow"],
    queryFn: follow.list,
    staleTime: 60_000,
    enabled: !!target,
  });
  const [followBusy, setFollowBusy] = useState(false);
  const watchlistQuery = useQuery({
    queryKey: ["watchlist"],
    queryFn: watchlist.list,
    staleTime: 60_000,
    enabled: !!target && !isGuest(me),
    retry: false,
  });
  const [radarBusy, setRadarBusy] = useState(false);

  const metaQuery = useQuery({
    queryKey: ["library-meta", currentItem?.kind, currentItem?.id],
    queryFn: () => libraryExtra.meta(currentItem!.kind, currentItem!.id),
    enabled: !!currentItem && currentItem.id > 0,
    staleTime: 10 * 60_000,
    retry: false,
  });

  const personQuery = useQuery({
    queryKey: ["library-person", selectedPerson?.id],
    queryFn: () => libraryExtra.person(selectedPerson!.id),
    enabled: !!selectedPerson && selectedPerson.id > 0,
    staleTime: 10 * 60_000,
    retry: false,
  });

  const studioQuery = useQuery({
    queryKey: ["library-studio", selectedStudio?.kind, selectedStudio?.id],
    queryFn: () => libraryExtra.studio(selectedStudio!.kind, selectedStudio!.id, selectedStudio!.name),
    enabled: !!selectedStudio && selectedStudio.id > 0,
    staleTime: 10 * 60_000,
    retry: false,
  });

  const ownedById = useMemo(() => {
    const map = new Map<number, LibraryItem>();
    for (const it of allItems) {
      if (it.kind === "movie" && !map.has(it.id)) map.set(it.id, it);
    }
    return map;
  }, [allItems]);

  const videos = useMemo(() => {
    const list = (dirQuery.data?.content ?? []).filter(o => !o.is_dir && kindOf(o) === "video");
    return [...list].sort((a, b) => b.size - a.size);
  }, [dirQuery.data]);

  const openViewerAt = (dir: string, name: string): void => {
    onClose();
    useUi.getState().openViewer(dir, name, null);
  };

  const openFinder = (query: string, base: string, folder?: string): void => {
    onClose();
    useUi.getState().openDialog({ kind: "resources", query, base, folder });
  };

  const openOrganize = (dir: string): void => {
    onClose();
    useUi.getState().openDialog({ kind: "tmdb-rename", targets: [{ path: dir }] });
  };

  const handleClose = (): void => {
    setActiveMovie(null);
    setPickedSeasonDir("");
    onClose();
  };

  const tv = seriesQuery.data?.series;
  const isTV = currentItem?.kind === "tv" || !!rootSeries || !!tv;
  const mediaKind = currentItem ? resolveMediaKind(currentItem) : (isTV ? "series" : "movie");
  const mediaCaps = capabilitiesFor(mediaKind);
  const kindBadge = mediaKindLabel(mediaKind);
  const playableEpisodes = (tv?.episodes ?? []).filter(ep => ep.file);
  const files = currentItem?.file ? [basename(currentItem.path)] : playableEpisodes.length
    ? playableEpisodes.map(ep => ep.file!)
    : isTV ? videos.map(v => v.name).sort((a, b) => a.localeCompare(b, "zh-CN", { numeric: true }))
    : videos.map(v => v.name);
  const resume = recent.find(entry => parent(entry.path) === seriesDir && files.includes(basename(entry.path)));
  const pending = !currentItem?.file && ((isTV && seriesQuery.isPending) || (!files.length && dirQuery.isPending));
  const primaryVideoName = pending ? undefined : files.find(name => join(seriesDir, name) === selection)
    ?? (resume ? basename(resume.path) : undefined)
    ?? files.find(name => watched(join(seriesDir, name)) < 1) ?? files[0];
  const playbackPath = primaryVideoName ? join(seriesDir, primaryVideoName) : "";
  const selectedEpisode = currentItem?.file ? undefined : playableEpisodes.find(ep => ep.file === primaryVideoName);
  useEffect(() => {
    setExtMenu(null);
    setMoreMenu(null);
    setExtBusy(false);
    setExternalError("");
    return () => { requestId.current++; };
  }, [playbackPath, seriesDir]);
  useEffect(() => {
    setMoreMenu(null);
    setSelection("");
    setQueuedPlay(false);
  }, [identity]);
  useEffect(() => {
    setQueuedPlay(false);
  }, [target, seriesDir]);
  useEffect(() => {
    if (!queuedPlay) return;
    if (primaryVideoName) {
      setQueuedPlay(false);
      openViewerAt(seriesDir, primaryVideoName);
    } else if (!pending) {
      setQueuedPlay(false);
    }
  }, [queuedPlay, primaryVideoName, pending, seriesDir]); // eslint-disable-line react-hooks/exhaustive-deps

  const meta = metaQuery.data;
  const peopleList = useMemo(() => {
    if (!meta) return [];
    const seen = new Set<number>();
    const out: PersonCredit[] = [];
    for (const d of meta.directors ?? []) {
      if (!seen.has(d.id)) { seen.add(d.id); out.push({ ...d, role: d.job || "导演" }); }
    }
    for (const c of meta.cast ?? []) {
      if (!seen.has(c.id)) { seen.add(c.id); out.push(c); }
    }
    return out;
  }, [meta]);

  const similarInLibrary = useMemo(() => {
    const item = currentItem;
    if (!item) return [];
    const recSet = new Set(meta?.recommendations ?? []);
    const genreSet = new Set(item.genres ?? []);
    const studioSet = new Set([...(item.studios ?? []), ...(meta?.studios?.map(s => s.name) ?? [])]);
    const scored: { it: LibraryItem; score: number }[] = [];
    for (const cand of allItems) {
      if (cand.kind === item.kind && cand.id === item.id) continue;
      let s = 0;
      if (recSet.has(cand.id)) s += 100;
      if (item.collection && cand.collection === item.collection) s += 60;
      if (cand.kind === item.kind) s += 8;
      for (const g of cand.genres ?? []) {
        if (genreSet.has(g)) s += 15;
      }
      for (const st of cand.studios ?? []) {
        if (studioSet.has(st)) s += 30;
      }
      if (s > 15) scored.push({ it: cand, score: s + (cand.rating ?? 0) });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, 12).map(x => x.it);
  }, [allItems, currentItem, meta]);

  if (!target) return null;

  // 1. Collection / Shelf view (when no single movie inside the collection is drilled into)
  if (target.kind === "collection" && !activeMovie) {
    const members = [...target.members].sort((a, b) => (a.year ?? 9999) - (b.year ?? 9999));
    const films = seriesQuery.data?.films;
    const parts: FilmPart[] = films?.parts?.length
      ? films.parts
      : members.map(m => ({
          id: m.id,
          title: m.title,
          original: m.original,
          year: m.year,
          poster: m.poster,
          backdrop: m.backdrop,
          overview: m.overview,
          rating: m.rating,
          place: m.path,
          released: true,
          kind: m.kind,
        }));

    // Merge TMDB parts with full library inventory so cross-folder sequels never read as missing.
    const mergedParts = parts.map(p => {
      const libMatch = ownedById.get(p.id) ?? members.find(m => m.id === p.id);
      return { part: p, owned: libMatch };
    });
    const ownedCount = mergedParts.filter(x => x.owned || x.part.place).length;
    const missingParts = mergedParts.filter(x => !x.owned && !x.part.place && x.part.released);
    const backdrop = films?.backdrop || members.find(m => m.backdrop)?.backdrop || members[0]?.poster;
    const baseDir = target.dir || (members[0] ? parent(members[0].path) : "");

    return (
      <Sheet open onClose={handleClose} width={860} title="系列合集">
        <div className="space-y-5">
          <div className="relative overflow-hidden rounded-[16px] bg-stage p-5 text-white sm:p-6" style={{ boxShadow: "inset 0 0 0 1px var(--line)" }}>
            {backdrop && (
              <img src={posterSrc(backdrop, "w780")} alt="" className="absolute inset-0 size-full object-cover opacity-35" />
            )}
            <div className="absolute inset-0 bg-gradient-to-t from-stage via-stage/80 to-stage/35" />
            <div className="relative flex flex-wrap items-end justify-between gap-4">
              <div className="min-w-0">
                <h2 className="text-[clamp(22px,3vw,30px)] font-semibold tracking-tight">{target.name}</h2>
                <p className="mt-1.5 flex flex-wrap items-center gap-2.5 text-[14px] text-white/80 tabular">
                  <span>共 {mergedParts.length} 部</span>
                  <span className="rounded-full bg-accent/20 px-2.5 py-0.5 text-[13px] font-medium text-accent">已入库 {ownedCount} 部</span>
                  {missingParts.length > 0 && (
                    <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-[13px] text-white">缺 {missingParts.length} 部</span>
                  )}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {finder.enabled && missingParts.length > 0 && (
                  <button type="button" className="btn btn-primary h-10 px-4 text-[14px]"
                    onClick={() => openFinder(missingParts.length === 1 ? missingParts[0].part.title : target.name, baseDir || "/影视库")}>
                    <MagnetIcon size={15} />{missingParts.length === 1 ? `找《${missingParts[0].part.title}》` : `找缺的 ${missingParts.length} 部`}
                  </button>
                )}
                {baseDir && (
                  <button type="button" className="btn h-10 bg-white/12 px-4 text-[14px] text-white hover:bg-white/20"
                    onClick={() => { handleClose(); onOpenDir(baseDir); }}>
                    <FolderOpenIcon size={15} />打开目录
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-4 sm:gap-4">
            {mergedParts.map(({ part, owned }) => {
              const here = !!(owned || part.place);
              const findable = !here && part.released && finder.enabled;
              return (
                <button
                  key={`${part.kind ?? "movie"}-${part.id}-${part.title}`}
                  type="button"
                  disabled={!here && !findable}
                  onClick={() => {
                    if (owned) {
                      if (owned.file) openViewerAt(parent(owned.path), basename(owned.path));
                      else setActiveMovie(owned);
                    } else if (part.place) {
                      const resolved = part.place.startsWith("/") ? part.place : join(baseDir, part.place);
                      if (/\.[a-z0-9]{2,4}$/i.test(resolved)) openViewerAt(parent(resolved), basename(resolved));
                      else { handleClose(); onOpenDir(resolved); }
                    } else if (findable) {
                      openFinder(part.title, baseDir || "/影视库");
                    }
                  }}
                  className={`group/part text-left ${here ? "" : "opacity-55 enabled:hover:opacity-90"}`}
                >
                  <div className="relative aspect-[2/3] overflow-hidden rounded-[12px] bg-surface transition-transform duration-300 ease-[var(--ease-expo)] group-enabled/part:group-hover/part:-translate-y-1"
                    style={{ boxShadow: "inset 0 0 0 1px var(--line)" }}>
                    {part.poster || owned?.poster
                      ? <img src={posterSrc(part.poster || owned?.poster, "w342")} alt="" loading="lazy" className="size-full object-cover" />
                      : <span className="grid size-full place-items-center text-faint"><FilmSlateIcon size={28} /></span>}
                    {owned?.iso && (
                      <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-full bg-black/65 px-2.5 py-0.5 text-[12px] font-medium text-white backdrop-blur-md">
                        <DiscIcon size={12} className="text-accent" />ISO
                      </span>
                    )}
                    {!here && (
                      <span className="absolute inset-x-2 bottom-2 flex items-center justify-center gap-1 rounded-full bg-black/70 px-2.5 py-1 text-[12px] font-medium text-white backdrop-blur-md">
                        {findable ? <><MagnetIcon size={12} />找资源</> : part.released ? "未下载" : part.release ? `${part.release.slice(0, 7)} 上映` : "待映"}
                      </span>
                    )}
                  </div>
                  <p className="mt-2 line-clamp-2 text-[14.5px] font-medium leading-snug text-ink">{part.title}</p>
                  <p className="mt-0.5 flex items-center gap-2 text-[13px] text-muted tabular">
                    {part.year ? <span>{part.year}</span> : null}
                    {part.rating ? <span className="inline-flex items-center gap-0.5"><StarIcon size={11} weight="fill" className="text-accent-text" />{part.rating.toFixed(1)}</span> : null}
                  </p>
                </button>
              );
            })}
          </div>
        </div>
        {moreMenu?.open && (
        <Menu
          open
          tone="dark"
          align="right"
          width={184}
          x={moreMenu.x}
          y={moreMenu.y}
          onClose={() => setMoreMenu(null)}
          entries={[
            ...(onAddToList && !isGuest(me) ? [{
              label: "加入片单",
              icon: <BookmarkSimpleIcon size={15} />,
              run: () => onAddToList(item),
            }] : []),
            {
              label: "打开目录",
              icon: <FolderOpenIcon size={15} />,
              run: () => { handleClose(); onOpenDir(seriesDir); },
            },
            {
              label: "整理",
              icon: <BroomIcon size={15} />,
              run: () => openOrganize(seriesDir),
            },
          ]}
        />
      )}
    </Sheet>
    );
  }

  // 2. Single Movie or TV Series detail view
  const item = currentItem!;
  const film = seriesQuery.data?.films?.film;
  const backdrop = tv?.base?.backdrop || rootSeries?.base?.backdrop || tv?.subject?.backdrop || film?.backdrop || item.backdrop;
  const poster = tv?.subject?.poster || film?.poster || item.poster;
  const overview = rootSeries?.base?.overview || tv?.subject?.overview || tv?.base?.overview || film?.overview || item.overview;
  const rating = tv?.base?.rating || film?.rating || item.rating;
  const year = tv?.base?.year || film?.year || item.year;
  const displayTitle = tv?.base?.title || rootSeries?.base?.title || film?.title || item.title;
  const followed = !!follows.data?.items?.some(f => f.path === seriesDir);
  const radarKey = item.id > 0 ? `${item.kind}:${item.id}` : "";
  const radarItem = radarKey ? watchlistQuery.data?.items.find(w => w.key === radarKey) : undefined;
  const radarActive = !!radarItem?.auto_grab;

  const toggleUpgradeRadar = async (): Promise<void> => {
    if (!radarKey || radarBusy) return;
    setRadarBusy(true);
    try {
      const nextOn = !radarActive;
      const res = await watchlist.setRadar({
        key: radarKey,
        auto_grab: nextOn,
        target_spec: "4k",
        item: {
          kind: item.kind,
          id: item.id,
          title: displayTitle,
          original: item.original,
          year: year || item.year,
          poster: poster || item.poster,
          rating: rating || item.rating,
          cat: item.cat,
        },
      });
      client.setQueryData(["watchlist"], res);
      toast.success(nextOn ? "已订阅 4K 洗版蹲守" : "已取消 4K 洗版蹲守", displayTitle);
    } catch (e) {
      toast.error("操作失败", e);
    } finally {
      setRadarBusy(false);
    }
  };

  const toggleFollow = async (): Promise<void> => {
    if (followBusy) return;
    setFollowBusy(true);
    try {
      if (followed) {
        await follow.remove(seriesDir);
        toast.success("已取消追番");
      } else {
        const res = await follow.add(seriesDir);
        toast.success("已追番", `${res.item.title} 有新集时自动下载`);
      }
      void client.invalidateQueries({ queryKey: ["follow"] });
    } catch (e) {
      toast.error("操作失败", e);
    } finally {
      setFollowBusy(false);
    }
  };

  const seasonNumber = tv?.season || seasons[seasonPaths.indexOf(seriesDir)]?.season;
  const episodeLabel = selectedEpisode ? `${seasonNumber ? `第 ${seasonNumber} 季 ` : ""}第 ${selectedEpisode.episode} 集` : "";
  const playbackTitle = episodeLabel ? `${displayTitle} ${episodeLabel}` : displayTitle;

  const runtime = isTV ? selectedEpisode?.runtime : meta?.runtime;
  const fallbackRecent = !playbackPath && currentItem
    ? recent.find(entry => entry.path === currentItem.path || (activeDir && entry.path.startsWith(activeDir + "/")))
    : undefined;
  const mainSeen = playbackPath
    ? watched(playbackPath)
    : fallbackRecent && fallbackRecent.progress.duration > 0
      ? Math.min(0.99, fallbackRecent.progress.time / fallbackRecent.progress.duration)
      : 0;

  const openExternalMenu = async (e: React.MouseEvent<HTMLButtonElement>): Promise<void> => {
    if (extBusy || !playbackPath) return;
    const button = e.currentTarget;
    const id = ++requestId.current;
    setExtBusy(true);
    setExternalError("");
    try {
      const links = await libraryExtra.external(playbackPath, passwordFor(seriesDir));
      if (requestId.current !== id || !button.isConnected) return;
      const rect = button.getBoundingClientRect();
      setExtMenu({ open: true, x: rect.left, y: rect.bottom + 6, links });
    } catch (err) {
      if (requestId.current === id) setExternalError(explain(err).title);
    } finally {
      if (requestId.current === id) setExtBusy(false);
    }
  };

  const switchToItem = (next: LibraryItem): void => {
    setOverrideItem(next);
    setPickedSeasonDir("");
    setTrailerOpen(false);
    setSelectedPerson(null);
    setSelectedStudio(null);
    setExtMenu(null);
  };

  const extOptions = (links: LibraryExternalLinks) =>
    buildExternalPlayers({
      streamUrl: links.stream_url,
      subUrl: links.sub_url,
      title: playbackTitle,
      siteTitle,
      username: me?.username,
      preferred: preferredExt,
    });

  const playLabel = mainSeen > 0 && mainSeen < 1 ? "继续观看" : mainSeen >= 1 ? "再看一遍" : "立即播放";
  const refresh = async () => {
    setExternalError("");
    try {
      await client.fetchQuery({
        queryKey: ["cinema-detail-list", seriesDir],
        queryFn: ({ signal }) => fs.listDir(seriesDir, passwordFor(seriesDir), true, signal),
        staleTime: 0,
        retry: false,
      });
      await client.invalidateQueries({ queryKey: ["cinema-detail-series", seriesDir], exact: true });
    } catch {
      // The directory query displays the failure and keeps the retry action available.
    }
  };

  return (
    <Sheet open onClose={handleClose} width={960} title={isTV ? "剧集详情" : "影片详情"}>
      <div ref={detail} className="cinema-detail space-y-5">
        {(overrideItem || (target.kind === "collection" && activeMovie)) && (
          <button type="button" className="btn btn-ghost h-9 px-3 text-[13.5px] text-muted" onClick={() => { setOverrideItem(null); setPickedSeasonDir(""); setActiveMovie(null); setSelectedPerson(null); setSelectedStudio(null); setTrailerOpen(false); }}>
            {overrideItem ? "返回上一部" : `返回「${target.kind === "collection" ? target.name : ""}」合集`}
          </button>
        )}

        <section className="detail-hero relative isolate overflow-hidden rounded-[20px] bg-[#0b0d10] text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.12),0_18px_42px_-18px_rgb(0_0_0/0.45)]">
          {backdrop && <div className="detail-depth absolute inset-0 -z-20">
            <img key={backdrop} src={posterSrc(backdrop)} alt="" className="detail-frame size-full object-cover" onError={e => { e.currentTarget.hidden = true; }} />
          </div>}
          <div className="detail-content">
            {poster && <img key={poster} src={posterSrc(poster, "w342")} onError={e => { e.currentTarget.style.display = "none"; }} alt="" className="detail-poster hidden rounded-[14px] ring-1 ring-white/15 shadow-[0_20px_44px_-12px_rgb(0_0_0/0.75)] sm:block" />}
            <div className="min-w-0 flex-1">
              <div className="detail-beat mb-2.5 flex flex-wrap items-center gap-2 text-[12.5px] font-medium">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-2.5 py-0.5 text-accent ring-1 ring-inset ring-white/12 backdrop-blur-md">
                  <span className="size-1.5 rounded-full bg-current" />{kindBadge}
                </span>
                {item.genres?.length ? <span className="text-white/80">{item.genres.slice(0,3).join(" · ")}</span> : null}
              </div>
              <h2 className="detail-beat text-[clamp(28px,4vw,44px)] font-semibold leading-[1.12] tracking-[-0.03em] [overflow-wrap:anywhere]">{displayTitle}</h2>
              <p className="detail-beat mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13.5px] text-white/80 tabular">
                {year ? <span>{year}</span> : null}
                {(meta?.region || item.region) ? <span>{meta?.region || item.region}</span> : null}
                {runtime ? <span>{runtime} 分钟</span> : null}
                {rating ? <Rating value={rating} className="text-white" /> : null}
                {isTV && tv?.season ? <span className="text-white/70">第 {tv.season} 季 · {tv.episodes.filter(e => e.file).length}/{tv.episodes.length} 集</span> : null}
                {isTV && !tv?.season && tv?.seasons.length ? <span className="text-white/70">共 {tv.seasons.filter(s => s.season > 0).length} 季</span> : null}
                {!isTV && files.length > 1 ? <span key={playbackPath} className="detail-quality rounded-full bg-[#c4ec5c]/15 px-2 py-0.5 text-[12px] font-medium text-accent">
                  {primaryVideoName && (extractTags(primaryVideoName).join(" · ") || "版本 " + (files.indexOf(primaryVideoName) + 1))}
                </span> : null}
              </p>
              {overview && <Synopsis key={item.path} text={overview} />}
            </div>
          </div>
          <div className="detail-beat detail-console space-y-3">
            {(seasons.length > 0 || (primaryVideoName && isTV)) && (
              <div className="flex flex-wrap items-center gap-2">
                {seasons.length > 0 && (
                  <Select
                    tone="stage"
                    label="选择季"
                    heading="切换剧季"
                    value={seriesDir}
                    width={210}
                    className="h-10 min-w-[126px] shrink-0 px-3.5 text-[13.5px] font-medium sm:w-40"
                    onChange={val => { setPickedSeasonDir(val); setSelection(""); }}
                    options={seasons.map((season, i) => ({
                      value: seasonPaths[i],
                      label: season.season ? `第${cnNumeral(season.season)}季` : "特别篇",
                      hint: season.episodes ? `${season.episodes} 集` : undefined,
                    }))}
                  />
                )}
                {primaryVideoName && isTV && (
                  <Select
                    tone="stage"
                    label="选择集数"
                    heading="快速选集"
                    value={playbackPath}
                    width={320}
                    className="h-10 min-w-[180px] flex-1 px-3.5 text-[13.5px] sm:max-w-md"
                    onChange={val => setSelection(val)}
                    options={files.map((file, i) => {
                      const ep = currentItem?.file ? undefined : playableEpisodes[i];
                      const p = join(seriesDir, file);
                      const seen = watched(p);
                      return {
                        value: p,
                        label: ep ? `第 ${ep.episode} 集${ep.name ? " · " + ep.name : ""}` : file,
                        hint: seen >= 1 ? "已看完" : seen > 0 ? `${Math.round(seen * 100)}%` : undefined,
                      };
                    })}
                  />
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2.5">
              {(primaryVideoName || pending) ? (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    aria-busy={pending && queuedPlay ? true : undefined}
                    className="btn btn-primary relative h-11 overflow-hidden rounded-[12px] px-5 text-[14.5px] font-semibold shadow-[0_10px_26px_-8px_rgb(196_236_92/0.42)]"
                    onClick={() => {
                      if (primaryVideoName) openViewerAt(seriesDir, primaryVideoName);
                      else if (pending) setQueuedPlay(true);
                    }}
                  >
                    {pending && queuedPlay ? (
                      <span aria-hidden className="spin size-3.5 rounded-full border-2 border-current/30 border-t-current" />
                    ) : (
                      <PlayIcon size={16} weight="fill" />
                    )}
                    <span>{pending && queuedPlay ? "正在打开…" : playLabel}</span>
                    {mainSeen > 0 && mainSeen < 1 && (
                      <span className="ml-0.5 rounded-full bg-black/15 px-1.5 py-px font-mono text-[11px] font-semibold tabular">
                        {Math.round(mainSeen * 100)}%
                      </span>
                    )}
                    {mainSeen > 0 && mainSeen < 1 && (
                      <span role="progressbar" aria-label="观看进度" aria-valuenow={Math.round(mainSeen * 100)}
                        className="absolute inset-x-0 bottom-0 h-[3px] bg-black/15">
                        <span className="block h-full origin-left bg-black/45" style={{ transform: `scaleX(${mainSeen})` }} />
                      </span>
                    )}
                  </button>
                  {primaryVideoName && !isGuest(me) && (
                    <button type="button" disabled={extBusy} aria-haspopup="menu" aria-expanded={!!extMenu?.open}
                      className="inline-flex h-11 items-center gap-1.5 rounded-[12px] bg-white/[0.12] px-4 text-[13.5px] font-medium text-white ring-1 ring-inset ring-white/14 backdrop-blur-md transition-colors hover:bg-white/[0.18] disabled:opacity-50"
                      onClick={e => void openExternalMenu(e)}>
                      <MonitorPlayIcon size={16} />
                      <span>{extBusy ? "获取中…" : "外部播放"}</span>
                      <CaretDownIcon size={12} className={`transition-transform duration-200 ${extMenu?.open ? "rotate-180" : ""}`} />
                    </button>
                  )}
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-3 text-sm text-white/80" role="status">
                  <span>{dirQuery.isError ? explain(dirQuery.error).title : "没有可播放的视频"}</span>
                  <button className="inline-flex h-10 items-center rounded-[11px] bg-white/14 px-3.5 text-[13px] font-medium text-white ring-1 ring-inset ring-white/12 hover:bg-white/20" type="button" disabled={dirQuery.isFetching || seriesQuery.isFetching} onClick={refresh}>重新读取</button>
                </div>
              )}

              <div className="detail-actions flex flex-wrap items-center gap-1.5">
                {meta?.trailer && (
                  <button type="button" aria-pressed={trailerOpen}
                    className={`inline-flex h-10 items-center gap-1.5 rounded-[11px] px-3 text-[13px] font-medium ring-1 ring-inset backdrop-blur-md transition-colors ${trailerOpen ? "bg-accent text-accent-ink ring-transparent" : "bg-white/[0.08] text-white/90 ring-white/12 hover:bg-white/[0.15]"}`}
                    onClick={() => setTrailerOpen(v => !v)}>
                    <VideoCameraIcon size={15} />{trailerOpen ? "收起预告" : "看预告"}
                  </button>
                )}
                {isTV && tv?.season ? (
                  <button type="button" disabled={followBusy} onClick={() => void toggleFollow()}
                    aria-pressed={followed}
                    className={`inline-flex h-10 items-center gap-1.5 rounded-[11px] px-3 text-[13px] font-medium ring-1 ring-inset backdrop-blur-md transition-colors disabled:opacity-50 ${followed ? "bg-[#c4ec5c]/16 text-[#c4ec5c] ring-[#c4ec5c]/35" : "bg-white/[0.08] text-white/90 ring-white/12 hover:bg-white/[0.15]"}`}>
                    {followed ? <CheckIcon size={15} weight="bold" /> : <BellSimpleIcon size={15} />}{followed ? "已追番" : "追番"}
                  </button>
                ) : null}
                {!isGuest(me) && can(me, Perm.Write) && item.id > 0 && (
                  <button type="button" disabled={radarBusy} onClick={() => void toggleUpgradeRadar()}
                    aria-pressed={radarActive}
                    className={`inline-flex h-10 items-center gap-1.5 rounded-[11px] px-3 text-[13px] font-medium ring-1 ring-inset backdrop-blur-md transition-colors disabled:opacity-50 ${radarActive ? "bg-[#c4ec5c]/16 text-[#c4ec5c] ring-[#c4ec5c]/35" : "bg-white/[0.08] text-white/90 ring-white/12 hover:bg-white/[0.15]"}`}>
                    <BroadcastIcon size={15} />{radarActive ? "洗版蹲守中 · 4K" : "订阅 4K 洗版"}
                  </button>
                )}
                {!isGuest(me) && primaryVideoName && (
                  <button type="button"
                    className="inline-flex h-10 items-center gap-1.5 rounded-[11px] bg-white/[0.08] px-3 text-[13px] font-medium text-white/90 ring-1 ring-inset ring-white/12 backdrop-blur-md transition-colors hover:bg-white/[0.15]"
                    onClick={() => {
                      const subSpec = buildSubtitleQuery({
                        mediaKind,
                        title: playbackTitle,
                        year,
                        season: tv?.season,
                        episode: selectedEpisode?.episode,
                      });
                      useUi.getState().openDialog({ kind: "subtitle-search", path: playbackPath, title: subSpec.query });
                    }}>
                    <SubtitlesIcon size={15} />找字幕
                  </button>
                )}
                <button type="button"
                  className={`inline-flex h-10 items-center gap-1 rounded-[11px] px-3 text-[13px] font-medium ring-1 ring-inset backdrop-blur-md transition-colors ${moreMenu?.open ? "bg-white/[0.18] text-white ring-white/25" : "bg-white/[0.08] text-white/90 ring-white/12 hover:bg-white/[0.15]"}`}
                  aria-haspopup="menu"
                  aria-expanded={!!moreMenu?.open}
                  aria-label="更多操作"
                  onClick={e => {
                    const r = e.currentTarget.getBoundingClientRect();
                    setMoreMenu(prev => prev?.open ? null : { open: true, x: r.right, y: r.bottom + 6 });
                  }}>
                  <DotsThreeIcon size={18} weight="bold" />
                  <span>更多</span>
                </button>
              </div>
            </div>

            {(externalError || (dirQuery.isError && primaryVideoName)) && (
              <div role="alert" className="flex items-center justify-between gap-2 rounded-[11px] bg-white/10 px-3.5 py-2 text-[13px] text-white/90">
                <span>{externalError || explain(dirQuery.error).title}</span>
                <button type="button" disabled={dirQuery.isFetching} className="inline-flex h-8 items-center rounded-lg bg-white/15 px-3 text-xs font-medium text-white hover:bg-white/25" onClick={refresh}>刷新文件</button>
              </div>
            )}
          </div>
        </section>
        {/* Inline YouTube Trailer */}
        {trailerOpen && meta?.trailer && (
          <div className="overflow-hidden rounded-[14px] bg-stage hairline">
            <div className="flex items-center justify-between gap-2 px-4 py-2.5 text-white">
              <p className="truncate text-[13.5px] font-medium">{meta.trailer.name || "官方预告片"}</p>
              <a
                href={`https://www.youtube.com/watch?v=${encodeURIComponent(meta.trailer.key)}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex shrink-0 items-center gap-1 text-[12.5px] text-white/75 hover:text-white"
              >
                去 YouTube 打开<ArrowSquareOutIcon size={13} />
              </a>
            </div>
            <div className="aspect-video w-full bg-black">
              <iframe
                src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(meta.trailer.key)}?autoplay=1&rel=0&playsinline=1&origin=${encodeURIComponent(window.location.origin)}`}
                title={meta.trailer.name || "预告片"}
                referrerPolicy="strict-origin-when-cross-origin"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                allowFullScreen
                className="size-full border-0"
              />
            </div>
          </div>
        )}

        {/* Multi-version selector for movies */}
        {!isTV && mediaCaps.hasVersions && files.length > 1 && (
          <MovieVersions
            versions={videos.map(v => ({ path: join(seriesDir, v.name), name: v.name, tags: extractTags(v.name), size: v.size }))}
            selectedPath={playbackPath}
            selectedName={primaryVideoName}
            onSelect={v => setSelection(v.path)}
            onPlay={v => openViewerAt(seriesDir, v.name)}
          />
        )}

        {isTV && tv && tv.episodes.length > 0 && (() => {
          const monthSet = mediaKind === "variety"
            ? Array.from(new Set(tv.episodes.map(e => e.air?.slice(0, 7)).filter((m): m is string => !!m)))
            : [];
          const filteredEpisodes = mediaKind === "variety" && varietyDate !== "全部" && monthSet.includes(varietyDate)
            ? tv.episodes.filter(e => e.air?.startsWith(varietyDate))
            : tv.episodes;
          return (
            <div className="space-y-3">
              {monthSet.length > 1 && (
                <DateSelector
                  dates={["全部", ...monthSet]}
                  activeDate={monthSet.includes(varietyDate) ? varietyDate : "全部"}
                  onSelect={setVarietyDate}
                />
              )}
              <CinemaEpisodes key={playbackPath || seriesDir} episodes={filteredEpisodes} dir={seriesDir}
                current={primaryVideoName} canFind={finder.enabled && tv.season > 0}
                backdrop={backdrop} mediaKind={mediaKind}
                onPlay={file => openViewerAt(seriesDir, file)}
                onFind={number => {
                  const tag = `S${String(tv.season).padStart(2, "0")}E${String(number).padStart(2, "0")}`;
                  openFinder(displayTitle + " " + tag, parent(seriesDir), basename(seriesDir));
                }} />
            </div>
          );
        })()}
        {/* Studios & Networks strip */}
        {(meta?.studios?.length || (metaQuery.isPending && item.studios?.length)) ? (
          <div className="space-y-2.5">
            <h3 className="text-[15px] font-semibold text-ink">出品与发行</h3>
            <Strip className="flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none]">
              {meta?.studios?.length
                ? meta.studios.map(st => {
                    const key = `${st.kind}-${st.id}`;
                    const active = selectedStudio?.kind === st.kind && selectedStudio?.id === st.id;
                    const hasLogo = !!st.logo && !brokenLogos[key];
                    return (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          setSelectedPerson(null);
                          setSelectedStudio(active ? null : st);
                        }}
                        className={`flex shrink-0 items-center gap-2 rounded-full py-1.5 pl-2.5 pr-3.5 text-left transition-colors ${
                          active ? "bg-accent text-accent-ink" : "bg-surface text-ink hairline hover:bg-[var(--hover)]"
                        }`}
                      >
                        {hasLogo ? (
                          <span className="inline-flex h-[22px] min-w-[28px] shrink-0 items-center justify-center rounded-[6px] bg-[#eceef2] px-1.5 shadow-[inset_0_0_0_1px_rgba(0,0,0,0.08)]">
                            <img
                              src={st.logo}
                              alt=""
                              onError={() => setBrokenLogos(p => ({ ...p, [key]: true }))}
                              className="max-h-3.5 w-auto max-w-[52px] object-contain"
                            />
                          </span>
                        ) : (
                          <BuildingsIcon size={14} className={active ? "shrink-0 text-accent-ink" : "shrink-0 text-muted"} />
                        )}
                        <span className="max-w-[140px] truncate text-[13px] font-medium">{st.name}</span>
                      </button>
                    );
                  })
                : item.studios?.map(name => (
                    <span key={name} className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-surface px-3 py-1.5 text-[13px] text-muted hairline">
                      <BuildingsIcon size={14} className="text-faint" />
                      {name}
                    </span>
                  ))}
            </Strip>
          </div>
        ) : null}

        {/* Inline Studio Filmography Drill-down */}
        {selectedStudio && (
          <div className="space-y-3 rounded-[14px] bg-surface p-4 hairline">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2.5">
                {selectedStudio.logo && !brokenLogos[`${selectedStudio.kind}-${selectedStudio.id}`] ? (
                  <span className="inline-flex h-7 min-w-[36px] shrink-0 items-center justify-center rounded-[7px] bg-[#eceef2] px-2 shadow-[inset_0_0_0_1px_rgba(0,0,0,0.08)]">
                    <img src={selectedStudio.logo} alt="" className="max-h-4 w-auto max-w-[68px] object-contain" />
                  </span>
                ) : (
                  <span className="grid size-8 shrink-0 place-items-center rounded-full bg-[var(--hover)] text-muted">
                    <BuildingsIcon size={16} />
                  </span>
                )}
                <div className="min-w-0">
                  <p className="truncate text-[14.5px] font-semibold text-ink">{selectedStudio.name} 作品</p>
                  {(() => {
                    const orig = selectedStudio.original_name && selectedStudio.original_name !== selectedStudio.name ? selectedStudio.original_name : "";
                    const country = studioQuery.data?.origin_country || "";
                    const sub = [orig, country].filter(Boolean).join(" · ");
                    return sub ? <p className="truncate text-[12px] text-muted">{sub}</p> : null;
                  })()}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {onFilterStudio && (studioQuery.data?.in_library.length ?? 0) > 0 && (
                  <button
                    type="button"
                    onClick={() => onFilterStudio(selectedStudio.name)}
                    className="btn btn-line h-8 px-2.5 text-[12px]"
                  >
                    <FunnelIcon size={13} />在片库中筛选
                  </button>
                )}
                <button type="button" aria-label="关闭厂牌作品墙" className="icon-btn size-8" onClick={() => setSelectedStudio(null)}>
                  <XIcon size={15} />
                </button>
              </div>
            </div>
            {studioQuery.isPending && <p className="text-[13px] text-muted">正在读取厂牌作品…</p>}
            {studioQuery.isError && <p className="text-[13px] text-muted">暂时无法读取厂牌作品</p>}
            {studioQuery.data && (
              <>
                {studioQuery.data.in_library.length === 0 && studioQuery.data.missing.length === 0 && (
                  <p className="text-[13px] text-muted">暂无代表作记录</p>
                )}
                {studioQuery.data.in_library.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-[12.5px] font-medium text-accent-text">片库已有 ({studioQuery.data.in_library.length})</p>
                    <Strip className="flex gap-3 overflow-x-auto pb-1 [scrollbar-width:none]">
                      {studioQuery.data.in_library.map(w => (
                        <button key={`${w.kind}-${w.id}`} type="button" onClick={() => switchToItem(w)} className="w-[96px] shrink-0 text-left group/sw">
                          <div className="aspect-[2/3] overflow-hidden rounded-[9px] bg-[var(--hover)] hairline">
                            {w.poster
                              ? <img src={posterSrc(w.poster, "w185")} alt="" className="size-full object-cover transition-transform duration-300 group-hover/sw:scale-105" />
                              : <span className="grid size-full place-items-center text-faint"><FilmSlateIcon size={20} /></span>}
                          </div>
                          <p className="mt-1.5 truncate text-[12.5px] font-medium text-ink">{w.title}</p>
                          <p className="text-[11.5px] text-muted tabular">{w.year || ""}</p>
                        </button>
                      ))}
                    </Strip>
                  </div>
                )}
                {studioQuery.data.missing.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-[12.5px] font-medium text-muted">未入库代表作 ({studioQuery.data.missing.length})</p>
                    <Strip className="flex gap-3 overflow-x-auto pb-1 [scrollbar-width:none]">
                      {studioQuery.data.missing.map(w => (
                        <div key={`${w.kind}-${w.id}`} className="w-[96px] shrink-0 text-left">
                          <div className="relative aspect-[2/3] overflow-hidden rounded-[9px] bg-[var(--hover)] hairline opacity-80">
                            {w.poster
                              ? <img src={w.poster} alt="" className="size-full object-cover" />
                              : <span className="grid size-full place-items-center text-faint"><FilmSlateIcon size={20} /></span>}
                            {finder.enabled && (
                              <button type="button" onClick={() => openFinder(w.title, parent(seriesDir) || "/影视库")}
                                className="absolute inset-x-1.5 bottom-1.5 flex items-center justify-center gap-1 rounded-full bg-black/75 py-1 text-[11px] font-medium text-white backdrop-blur-md hover:bg-black">
                                <MagnetIcon size={11} />找资源
                              </button>
                            )}
                          </div>
                          <p className="mt-1.5 truncate text-[12.5px] font-medium text-ink">{w.title}</p>
                          <p className="text-[11.5px] text-muted tabular">{w.year || ""}</p>
                        </div>
                      ))}
                    </Strip>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* Director & Cast strip */}
        {peopleList.length > 0 && (
          <div className="space-y-2.5">
            <h3 className="text-[15px] font-semibold text-ink">导演与主演</h3>
            <Strip className="flex gap-2.5 overflow-x-auto pb-1 [scrollbar-width:none]">
              {peopleList.map(person => {
                const active = selectedPerson?.id === person.id;
                return (
                  <button
                    key={person.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setSelectedStudio(null);
                      setSelectedPerson(active ? null : person);
                    }}
                    className={`flex shrink-0 items-center gap-2.5 rounded-full py-1.5 pl-1.5 pr-3.5 text-left transition-colors ${
                      active ? "bg-accent text-accent-ink" : "bg-surface text-ink hairline hover:bg-[var(--hover)]"
                    }`}
                  >
                    <span className="grid size-8 shrink-0 place-items-center overflow-hidden rounded-full bg-[var(--hover)]">
                      {person.avatar
                        ? <img src={person.avatar} alt="" loading="lazy" className="size-full object-cover" />
                        : <UserIcon size={15} className={active ? "text-accent-ink" : "text-faint"} />}
                    </span>
                    <span className="min-w-0">
                      <span className="block max-w-[120px] truncate text-[13px] font-medium leading-tight">{person.name}</span>
                      {person.role && (
                        <span className={`block max-w-[120px] truncate text-[11.5px] ${active ? "opacity-75" : "text-muted"}`}>{person.role}</span>
                      )}
                    </span>
                  </button>
                );
              })}
            </Strip>
          </div>
        )}

        {/* Inline Person Filmography Drill-down */}
        {selectedPerson && (
          <div className="space-y-3 rounded-[14px] bg-surface p-4 hairline">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="grid size-9 shrink-0 place-items-center overflow-hidden rounded-full bg-[var(--hover)]">
                  {selectedPerson.avatar
                    ? <img src={selectedPerson.avatar} alt="" className="size-full object-cover" />
                    : <UserIcon size={16} className="text-faint" />}
                </span>
                <div className="min-w-0">
                  <p className="truncate text-[14.5px] font-semibold text-ink">{selectedPerson.name} 的作品</p>
                  {personQuery.data?.known_for && <p className="text-[12px] text-muted">{personQuery.data.known_for}</p>}
                </div>
              </div>
              <button type="button" aria-label="关闭人物作品墙" className="icon-btn size-8" onClick={() => setSelectedPerson(null)}>
                <XIcon size={15} />
              </button>
            </div>
            {personQuery.isPending && <p className="text-[13px] text-muted">正在读取作品列表…</p>}
            {personQuery.data && (
              <>
                {personQuery.data.in_library.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-[12.5px] font-medium text-accent-text">片库已有 ({personQuery.data.in_library.length})</p>
                    <Strip className="flex gap-3 overflow-x-auto pb-1 [scrollbar-width:none]">
                      {personQuery.data.in_library.map(w => (
                        <button key={`${w.kind}-${w.id}`} type="button" onClick={() => switchToItem(w)} className="w-[96px] shrink-0 text-left group/pw">
                          <div className="aspect-[2/3] overflow-hidden rounded-[9px] bg-[var(--hover)] hairline">
                            {w.poster
                              ? <img src={posterSrc(w.poster, "w185")} alt="" loading="lazy" className="size-full object-cover transition-transform duration-300 group-hover/pw:scale-105" />
                              : <span className="grid size-full place-items-center text-faint"><FilmSlateIcon size={20} /></span>}
                          </div>
                          <p className="mt-1.5 truncate text-[12.5px] font-medium text-ink">{w.title}</p>
                          <p className="text-[11.5px] text-muted tabular">{w.year || ""}</p>
                        </button>
                      ))}
                    </Strip>
                  </div>
                )}
                {personQuery.data.missing.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-[12.5px] font-medium text-muted">未入库代表作 ({personQuery.data.missing.length})</p>
                    <Strip className="flex gap-3 overflow-x-auto pb-1 [scrollbar-width:none]">
                      {personQuery.data.missing.map(w => (
                        <div key={`${w.kind}-${w.id}`} className="w-[96px] shrink-0 text-left">
                          <div className="relative aspect-[2/3] overflow-hidden rounded-[9px] bg-[var(--hover)] hairline opacity-80">
                            {w.poster
                              ? <img src={w.poster} alt="" className="size-full object-cover" />
                              : <span className="grid size-full place-items-center text-faint"><FilmSlateIcon size={20} /></span>}
                            {finder.enabled && (
                              <button type="button" onClick={() => openFinder(w.title, parent(seriesDir) || "/影视库")}
                                className="absolute inset-x-1.5 bottom-1.5 flex items-center justify-center gap-1 rounded-full bg-black/75 py-1 text-[11px] font-medium text-white backdrop-blur-md hover:bg-black">
                                <MagnetIcon size={11} />找资源
                              </button>
                            )}
                          </div>
                          <p className="mt-1.5 truncate text-[12.5px] font-medium text-ink">{w.title}</p>
                          <p className="text-[11.5px] text-muted tabular">{w.year || ""}</p>
                        </div>
                      ))}
                    </Strip>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* Similar Titles in Library */}
        {similarInLibrary.length > 0 && (
          <div className="space-y-2.5 pt-1">
            <h3 className="text-[15px] font-semibold text-ink">库内相似推荐</h3>
            <Strip className="flex gap-3 overflow-x-auto pb-1 [scrollbar-width:none]">
              {similarInLibrary.map(sim => (
                <button key={`${sim.kind}-${sim.id}`} type="button" onClick={() => switchToItem(sim)} className="w-[104px] shrink-0 text-left group/sim">
                  <div className="aspect-[2/3] overflow-hidden rounded-[10px] bg-surface hairline">
                    {sim.poster
                      ? <img src={posterSrc(sim.poster, "w185")} alt="" loading="lazy" className="size-full object-cover transition-transform duration-300 group-hover/sim:scale-105" />
                      : <span className="grid size-full place-items-center text-faint"><FilmSlateIcon size={22} /></span>}
                  </div>
                  <p className="mt-1.5 truncate text-[13px] font-medium text-ink">{sim.title}</p>
                  <p className="text-[12px] text-muted tabular">{sim.year || ""}{sim.rating ? ` · ${sim.rating.toFixed(1)}` : ""}</p>
                </button>
              ))}
            </Strip>
          </div>
        )}
      </div>
      {extMenu?.open && (
        <Menu
          open
          tone="dark"
          x={extMenu.x}
          y={extMenu.y}
          onClose={() => setExtMenu(null)}
          entries={[
            { heading: episodeLabel ? `选择播放器 · ${episodeLabel}` : "选择外部播放器" },
            ...extOptions(extMenu.links).map(p => ({
              label: p.kind === "connector" ? `${p.label}（${p.badge ?? "媒体库"}）` : p.label === preferredExt ? `${p.label}（上次使用）` : p.label,
              icon: <MonitorPlayIcon size={15} />,
              run: () => {
                if (p.kind !== "connector") {
                  savePreferredExternal(p.label);
                  setPreferredExt(p.label);
                } else {
                  toast.success("已唤起小幻影视", "确认后即可浏览当前 OpenList 片库");
                }
                window.location.href = p.href;
              },
            })),
            "divider" as const,
            {
              label: "下载 .m3u 播放文件",
              icon: <DownloadSimpleIcon size={15} />,
              run: () => { downloadM3uPlaylist(playbackTitle, extMenu.links.stream_url); toast.success("已生成 .m3u 播放列表"); },
            },
            {
              label: "复制直链地址",
              icon: <CopyIcon size={15} />,
              run: () => { void copyText(extMenu.links.stream_url).then(() => toast.success("已复制直链地址"), () => toast.error("复制失败")); },
            },
            {
              label: "复制云端转码 (HLS)",
              icon: <LinkIcon size={15} />,
              run: () => { void copyText(extMenu.links.hls_url).then(() => toast.success("已复制 HLS 地址"), () => toast.error("复制失败")); },
            },
          ]}
        />
      )}
      {moreMenu?.open && (
        <Menu
          open
          tone="dark"
          align="right"
          width={184}
          x={moreMenu.x}
          y={moreMenu.y}
          onClose={() => setMoreMenu(null)}
          entries={[
            ...(onAddToList && !isGuest(me) ? [{
              label: "加入片单",
              icon: <BookmarkSimpleIcon size={15} />,
              run: () => onAddToList(item),
            }] : []),
            {
              label: "打开目录",
              icon: <FolderOpenIcon size={15} />,
              run: () => { handleClose(); onOpenDir(seriesDir); },
            },
            {
              label: "整理",
              icon: <BroomIcon size={15} />,
              run: () => openOrganize(seriesDir),
            },
          ]}
        />
      )}
    </Sheet>
  );
}
