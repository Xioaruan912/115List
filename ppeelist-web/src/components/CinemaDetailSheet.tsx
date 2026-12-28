import { beginListWrite, profileListKey } from "../media/services/profileLists";
import { gsap } from "gsap";
import { useLite } from "../lib/lite";
import { CollectionDetail, type CollectionTarget } from "../media/collection/CollectionDetail";
import { MediaDetail, MediaHeroControls } from "../media/MediaDetail";
import { useMediaDetailState } from "../media/hooks/useMediaDetailState";
import { extractTags } from "../media/shared/versions";
import { launchPlayback } from "../media/services/playback";
import { buildEpisodeFindQuery, resolveFranchiseFindBase, resolveStandaloneFindBase } from "../media/services/resourceQuery";
import { buildSubtitleQuery } from "../media/services/subtitleQuery";
import { Rating } from "../media/shared/Rating";
import { cnNumeral } from "./SeriesPanel";
import { findRelatedSeries } from "../media/services/relatedSeries";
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
  DotsThreeIcon,
  DownloadSimpleIcon,
  FilmSlateIcon,
  FolderOpenIcon,
  FunnelIcon,
  LinkIcon,
  MagnetIcon,
  MonitorPlayIcon,
  PlayIcon,
  SubtitlesIcon,
  UserIcon,
  VideoCameraIcon,
  XIcon,
} from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { follow } from "../api/follow";
import * as fs from "../api/fs";
import { libraryExtra, type LibraryExternalLinks, type PersonCredit, type StudioCredit } from "../api/libraryExtra";
import { posterSrc, type LibraryItem } from "../api/posters";
import { watchlist } from "../api/watchlist";
import { passwordFor } from "../hooks/useDir";
import { explain } from "../lib/errors";
import { useLibraryScope } from "../hooks/useLibraryScope";
import { useResourceRoot } from "../hooks/useResourceRoot";
import { copyText } from "../lib/links";
import { buildExternalPlayers, downloadM3uPlaylist } from "../lib/externalPlayers";
import { basename, join, parent } from "../lib/path";
import { stageOrdinarySeek, stageProportionalSeek } from "../lib/ordinaryBookmarks";
import { loadPreferredExternal, savePreferredExternal } from "../lib/playerPrefs";
import { subscribeProgress, watched } from "../lib/progress";
import { can, isAdmin, isGuest, Perm } from "../lib/perm";
import { activeProfileOf, useProfiles } from "../stores/profiles";
import { useSession } from "../stores/session";
import { toast } from "../stores/toast";
import { useUi } from "../stores/ui";
import { Menu, type MenuAnchorRect } from "./Menu";
import { Strip } from "./SeriesPanel";
import { Sheet } from "./Sheet";

export type CinemaTarget =
  | CollectionTarget
  | { kind: "item"; item: LibraryItem };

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
  const activeProfileId = useProfiles(state => state.activeId);
  const profileItems = useProfiles(state => state.items);
  const isKids = !!activeProfileOf({ activeId: activeProfileId, items: profileItems })?.kids;
  const finder = useResourceRoot();
  const libraryScope = useLibraryScope();
  const reduce = useReducedMotion();

  const lastTargetRef = useRef<CinemaTarget | null>(target);
  if (target) lastTargetRef.current = target;
  const effectiveTarget = target ?? lastTargetRef.current;
  const isOpen = !!target;

  const [overrideItem, setOverrideItem] = useState<LibraryItem | null>(null);
  const [activeMovie, setActiveMovie] = useState<LibraryItem | null>(null);
  const [pickedSeasonDir, setPickedSeasonDir] = useState<string>("");
  const [pickedVirtualSeason, setPickedVirtualSeason] = useState<number | null>(null);
  const [trailerOpen, setTrailerOpen] = useState(false);
  const [selectedPerson, setSelectedPerson] = useState<PersonCredit | null>(null);
  const [selectedStudio, setSelectedStudio] = useState<StudioCredit | null>(null);
  const [brokenLogos, setBrokenLogos] = useState<Record<string, boolean>>({});
  const [extMenu, setExtMenu] = useState<{ open: boolean; x: number; y: number; rect?: MenuAnchorRect; links: LibraryExternalLinks } | null>(null);
  const [extBusy, setExtBusy] = useState(false);
  const [preferredExt, setPreferredExt] = useState(() => loadPreferredExternal());
  const extBtnRef = useRef<HTMLButtonElement>(null);
  const moreBtnRef = useRef<HTMLButtonElement>(null);

  const siteTitle = useSession(state => state.settings.site_title) || "ppeelist";
  const [selection, setSelection] = useState("");
  const [queuedPlay, setQueuedPlay] = useState(false);
  const [externalError, setExternalError] = useState("");
  const requestId = useRef(0);
  const [moreMenu, setMoreMenu] = useState<{ open: boolean; x: number; y: number; rect?: MenuAnchorRect } | null>(null);
  const currentItem = overrideItem ?? (effectiveTarget?.kind === "item" ? effectiveTarget.item : activeMovie);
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
    if (!target) {
      setExtMenu(prev => prev ? { ...prev, open: false } : null);
      setMoreMenu(prev => prev ? { ...prev, open: false } : null);
      return;
    }
    setOverrideItem(null);
    setActiveMovie(null);
    setPickedSeasonDir("");
    setPickedVirtualSeason(null);
    setTrailerOpen(false);
    setSelectedPerson(null);
    setSelectedStudio(null);
    setExtMenu(null);
    setMoreMenu(null);
  }, [target]);
  const {
    activeDir,
    rootSeries,
    seasons,
    allSeasons,
    seasonPaths,
    recent,
    seriesDir,
    playDir,
    isBdmvStream,
    rawEntries,
    seriesQuery,
    dirQuery,
    videos,
    tv,
    isTV,
    mediaKind,
    mediaCaps,
    kindBadge,
    unit,
    playableEpisodes,
    files,
    pending,
    primaryVideoName,
    playbackPath,
    selectedEpisode,
    episodeLabel,
  } = useMediaDetailState({ target: isOpen ? effectiveTarget : null, currentItem: isOpen ? currentItem : null, pickedSeasonDir, pickedVirtualSeason, selection, progressTick });

  const canFollow = !isGuest(me) && !activeProfileId && (can(me, Perm.Write) || can(me, Perm.Offline));
  const canRadar = !isGuest(me) && !activeProfileId && (can(me, Perm.Write) || can(me, Perm.Offline));

  const follows = useQuery({
    queryKey: ["follow", me?.id, activeProfileId],
    queryFn: follow.list,
    staleTime: 60_000,
    enabled: isOpen && canFollow,
  });
  const [followBusy, setFollowBusy] = useState(false);
  const watchlistQuery = useQuery({
    queryKey: profileListKey("watchlist", me?.id, activeProfileId),
    queryFn: watchlist.list,
    staleTime: 60_000,
    enabled: isOpen && !isGuest(me),
    retry: false,
  });
  const [radarBusy, setRadarBusy] = useState(false);

  const metaQuery = useQuery({
    queryKey: ["library-meta", currentItem?.kind, currentItem?.id],
    queryFn: () => libraryExtra.meta(currentItem!.kind, currentItem!.id),
    enabled: isOpen && !!currentItem && currentItem.id > 0,
    staleTime: 10 * 60_000,
    retry: false,
  });

  const personQuery = useQuery({
    queryKey: ["library-person", selectedPerson?.id],
    queryFn: () => libraryExtra.person(selectedPerson!.id),
    enabled: isOpen && !!selectedPerson && selectedPerson.id > 0,
    staleTime: 10 * 60_000,
    retry: false,
  });

  const studioQuery = useQuery({
    queryKey: ["library-studio", selectedStudio?.kind, selectedStudio?.id],
    queryFn: () => libraryExtra.studio(selectedStudio!.kind, selectedStudio!.id, selectedStudio!.name),
    enabled: isOpen && !!selectedStudio && selectedStudio.id > 0,
    staleTime: 10 * 60_000,
    retry: false,
  });

  const openViewerAt = (dir: string, name: string): void => {
    onClose();
    launchPlayback(dir, name, useUi.getState().openViewer);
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
    setPickedVirtualSeason(null);
    onClose();
  };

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
      openViewerAt(playDir, primaryVideoName);
    } else if (!pending) {
      setQueuedPlay(false);
    }
  }, [queuedPlay, primaryVideoName, pending, playDir]); // eslint-disable-line react-hooks/exhaustive-deps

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

  const relatedSeries = useMemo(() => {
    if (!currentItem || currentItem.kind !== "tv") return [];
    const title = tv?.base?.title || rootSeries?.base?.title || currentItem.title;
    return findRelatedSeries(currentItem, title, allItems);
  }, [allItems, currentItem, rootSeries?.base?.title, tv?.base?.title]);

  const similarInLibrary = useMemo(() => {
    const item = currentItem;
    if (!item) return [];
    const relatedKeys = new Set(relatedSeries.map(r => `${r.kind}:${r.id}:${r.path}`));
    const recSet = new Set(meta?.recommendations ?? []);
    const genreSet = new Set(item.genres ?? []);
    const studioSet = new Set([...(item.studios ?? []), ...(meta?.studios?.map(s => s.name) ?? [])]);
    const scored: { it: LibraryItem; score: number }[] = [];
    for (const cand of allItems) {
      if (cand.kind === item.kind && cand.id === item.id) continue;
      if (relatedKeys.has(`${cand.kind}:${cand.id}:${cand.path}`)) continue;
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
  }, [allItems, currentItem, meta, relatedSeries]);

  if (!effectiveTarget) return null;

  if (effectiveTarget.kind === "collection" && !currentItem) {
    return <CollectionDetail open={isOpen} target={effectiveTarget} films={seriesQuery.data?.films} allItems={allItems}
      canFind={finder.enabled} libraryPaths={libraryScope.paths} finderFolder={finder.folder}
      openFinder={openFinder} openViewerAt={openViewerAt}
      onOpenDir={onOpenDir} handleClose={handleClose} onSelect={setActiveMovie} />;
  }

  // 2. Single Movie or TV Series detail view
  const item = currentItem!;
  const standaloneFindBase = resolveStandaloneFindBase(item.path, libraryScope.paths, finder.folder);
  const franchiseFindBase = resolveFranchiseFindBase({
    itemPath: item.path,
    isFile: item.file,
    libraryPaths: libraryScope.paths,
    finderFolder: finder.folder,
  });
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
      const applyResult = beginListWrite(client, profileListKey("watchlist", me?.id, activeProfileId));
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
      if (!applyResult(res)) return;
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

  const playbackTitle = episodeLabel ? `${displayTitle} ${episodeLabel}` : displayTitle;

  const runtime = isTV ? selectedEpisode?.runtime : (meta?.runtime || item.runtime);
  const certification = meta?.certification || item.certification;
  const fallbackRecent = !playbackPath && currentItem
    ? recent.find(entry => entry.path === currentItem.path || (activeDir && entry.path.startsWith(activeDir + "/")))
    : undefined;
  const mainSeen = playbackPath
    ? watched(playbackPath)
    : fallbackRecent && fallbackRecent.progress.duration > 0
      ? Math.min(0.99, fallbackRecent.progress.time / fallbackRecent.progress.duration)
      : 0;

  const openExternalMenu = async (e?: React.MouseEvent<HTMLButtonElement>): Promise<void> => {
    if (extMenu?.open && e) {
      setExtMenu(prev => prev ? { ...prev, open: false } : null);
      return;
    }
    if (extBusy || !playbackPath) return;
    const button = e?.currentTarget ?? extBtnRef.current;
    const id = ++requestId.current;
    setExtBusy(true);
    setExternalError("");
    try {
      const links = await libraryExtra.external(playbackPath, passwordFor(playDir));
      if (requestId.current !== id || (button && !button.isConnected)) return;
      const rect = button?.getBoundingClientRect();
      setExtMenu({
        open: true,
        x: rect ? rect.left : Math.max(16, window.innerWidth / 2 - 120),
        y: rect ? rect.bottom + 6 : 180,
        rect: rect ? { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right } : undefined,
        links,
      });
    } catch (err) {
      if (requestId.current === id) setExternalError(explain(err).title);
    } finally {
      if (requestId.current === id) setExtBusy(false);
    }
  };

  const switchToItem = (next: LibraryItem): void => {
    setOverrideItem(next);
    setPickedSeasonDir("");
    setPickedVirtualSeason(null);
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
      // Refresh the root season map and the selected physical/virtual season.
      await Promise.all([...new Set([activeDir, seriesDir])].map(dir =>
        client.invalidateQueries({ queryKey: ["cinema-detail-series", dir] }),
      ));
    } catch {
      // The directory query displays the failure and keeps the retry action available.
    }
  };

  return (
    <Sheet open={isOpen} onClose={handleClose} width={960} title={mediaCaps.hasIssueDates ? "综艺详情" : isTV ? "剧集详情" : "影片详情"}>
      <div ref={detail} className="cinema-detail space-y-5">
        {(overrideItem || (effectiveTarget.kind === "collection" && activeMovie)) && (
          <button type="button" className="btn btn-ghost h-9 px-3 text-[13.5px] text-muted" onClick={() => { setOverrideItem(null); setPickedSeasonDir(""); setPickedVirtualSeason(null); setActiveMovie(null); setSelectedPerson(null); setSelectedStudio(null); setTrailerOpen(false); }}>
            {overrideItem ? "返回上一部" : `返回「${effectiveTarget.kind === "collection" ? effectiveTarget.name : ""}」合集`}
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
                {certification ? (
                  <span className="rounded-[5px] border border-white/25 px-1.5 py-px text-[12px] font-medium tracking-wide text-white/85">
                    {certification}
                  </span>
                ) : null}
                {rating ? <Rating value={rating} className="text-white" /> : null}
                {meta?.imdb_id ? (
                  <a
                    href={`https://www.imdb.com/title/${encodeURIComponent(meta.imdb_id)}/`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-0.5 rounded-[5px] bg-white/10 px-1.5 py-px text-[12px] font-medium text-white/85 hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    IMDb<ArrowSquareOutIcon size={10} />
                  </a>
                ) : null}
                {isTV && tv?.season ? <span className="text-white/70">第 {tv.season} 季 · {tv.episodes.filter(e => e.file).length}/{tv.episodes.length} {unit}</span> : null}
                {isTV && !tv?.season && tv?.seasons.length ? <span className="text-white/70">共 {tv.seasons.filter(s => s.season > 0).length} 季</span> : null}
                {isTV && (() => {
                  const st = meta?.series_status || item.series_status;
                  if (!st) return null;
                  const label = st === "miniseries" ? "限定剧" : st === "ended" ? "已完结" : "连载中";
                  return (
                    <span className={`rounded-full px-2 py-0.5 text-[12px] font-medium ${st === "returning" ? "bg-[#c4ec5c]/15 text-accent" : "bg-white/10 text-white/80"}`}>
                      {label}
                    </span>
                  );
                })()}
                {mediaCaps.hasVersions && files.length > 1 ? <span key={playbackPath} className="detail-quality rounded-full bg-[#c4ec5c]/15 px-2 py-0.5 text-[12px] font-medium text-accent">
                  {primaryVideoName && (extractTags(primaryVideoName).join(" · ") || "版本 " + (files.indexOf(primaryVideoName) + 1))}
                </span> : null}
              </p>
              {meta?.tagline && meta.tagline.trim() !== displayTitle.trim() && (
                <p className="detail-beat mt-2 text-[13.5px] font-medium text-white/70">{meta.tagline}</p>
              )}
              {overview && <Synopsis key={item.path} text={overview} />}
            </div>
          </div>
          <div className="detail-beat detail-console space-y-3">
            <MediaHeroControls hasSeasons={mediaCaps.hasSeasons} seasons={seasons} seriesDir={seriesDir} seasonPaths={seasonPaths}
              setPickedSeasonDir={setPickedSeasonDir} setSelection={setSelection}
              primaryVideoName={primaryVideoName} playbackPath={playbackPath} files={files}
              singleFile={!!currentItem?.file} playableEpisodes={playableEpisodes}
              unit={unit} />

            <div className="flex flex-wrap items-center justify-between gap-2.5">
              {(primaryVideoName || pending) ? (
                <div className="flex flex-wrap items-center gap-2 max-sm:w-full max-sm:flex-nowrap">
                  <button
                    type="button"
                    aria-busy={pending && queuedPlay ? true : undefined}
                    className="btn btn-primary relative h-11 min-w-0 overflow-hidden rounded-[12px] px-5 text-[14.5px] font-semibold shadow-[0_10px_26px_-8px_rgb(196_236_92/0.42)] max-sm:flex-1 max-sm:gap-1.5 max-sm:px-3.5 max-sm:text-[13.5px]"
                    onClick={() => {
                      if (primaryVideoName) openViewerAt(playDir, primaryVideoName);
                      else if (pending) setQueuedPlay(true);
                    }}
                  >
                    {pending && queuedPlay ? (
                      <span aria-hidden className="spin size-3.5 shrink-0 rounded-full border-2 border-current/30 border-t-current" />
                    ) : (
                      <PlayIcon size={16} weight="fill" className="shrink-0" />
                    )}
                    <span className="truncate">{pending && queuedPlay ? "正在打开…" : playLabel}</span>
                    {isTV && selectedEpisode && (
                      <span className="shrink-0 rounded-full bg-black/15 px-1.5 py-px text-[12px] font-medium tabular max-sm:text-[11px]">
                        第 {selectedEpisode.episode} {unit}
                      </span>
                    )}
                    {mainSeen > 0 && mainSeen < 1 && (
                      <span className="ml-0.5 shrink-0 rounded-full bg-black/15 px-1.5 py-px font-mono text-[11px] font-semibold tabular max-sm:ml-0 max-sm:px-1">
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
                    <button ref={extBtnRef} type="button" disabled={extBusy} aria-haspopup="menu" aria-expanded={!!extMenu?.open}
                      className={`inline-flex h-11 shrink-0 items-center gap-1.5 rounded-[12px] px-4 text-[13.5px] font-medium text-white ring-1 ring-inset backdrop-blur-md transition-[transform,background-color,box-shadow] duration-150 ease-[var(--ease-expo)] enabled:active:scale-[0.98] disabled:opacity-50 max-sm:px-3 max-sm:text-[13px] ${extMenu?.open ? "bg-white/[0.18] ring-accent/70 shadow-[0_0_0_3px_rgb(196_236_92/0.16)]" : "bg-white/[0.12] ring-white/14 hover:bg-white/[0.18]"}`}
                      onClick={e => void openExternalMenu(e)}>
                      <MonitorPlayIcon size={16} className="shrink-0" />
                      <span>{extBusy ? "获取中…" : "外部播放"}</span>
                      <CaretDownIcon size={12} className={`shrink-0 transition-transform duration-200 ease-[var(--ease-expo)] ${extMenu?.open ? "rotate-180" : ""}`} />
                    </button>
                  )}
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-3 text-sm text-white/80" role="status">
                  <span>{dirQuery.isError ? explain(dirQuery.error).title : "没有可播放的视频"}</span>
                  <button className="inline-flex h-10 items-center rounded-[11px] bg-white/14 px-3.5 text-[13px] font-medium text-white ring-1 ring-inset ring-white/12 hover:bg-white/20" type="button" disabled={dirQuery.isFetching || seriesQuery.isFetching} onClick={refresh}>重新读取</button>
                </div>
              )}

              <div className="detail-actions flex items-center gap-1.5 max-sm:w-full">
                <div className="flex min-w-0 flex-1 items-center gap-1.5 max-sm:overflow-x-auto max-sm:[scrollbar-width:none] sm:flex-wrap">
                  {meta?.trailer && (
                    <button type="button" aria-pressed={trailerOpen}
                      className={`inline-flex h-10 shrink-0 items-center gap-1.5 rounded-[11px] px-3 text-[13px] font-medium ring-1 ring-inset backdrop-blur-md transition-[transform,background-color] duration-150 ease-[var(--ease-expo)] active:scale-[0.97] max-sm:px-2.5 max-sm:text-[12.5px] ${trailerOpen ? "bg-accent text-accent-ink ring-transparent" : "bg-white/[0.08] text-white/90 ring-white/12 hover:bg-white/[0.15]"}`}
                      onClick={() => setTrailerOpen(v => !v)}>
                      <VideoCameraIcon size={15} />{trailerOpen ? "收起预告" : "看预告"}
                    </button>
                  )}
                  {isTV && tv?.season && canFollow ? (
                    <button type="button" disabled={followBusy} onClick={() => void toggleFollow()}
                      aria-pressed={followed}
                      className={`inline-flex h-10 shrink-0 items-center gap-1.5 rounded-[11px] px-3 text-[13px] font-medium ring-1 ring-inset backdrop-blur-md transition-[transform,background-color] duration-150 ease-[var(--ease-expo)] enabled:active:scale-[0.97] disabled:opacity-50 max-sm:px-2.5 max-sm:text-[12.5px] ${followed ? "bg-[#c4ec5c]/16 text-[#c4ec5c] ring-[#c4ec5c]/35" : "bg-white/[0.08] text-white/90 ring-white/12 hover:bg-white/[0.15]"}`}>
                      {followed ? <CheckIcon size={15} weight="bold" /> : <BellSimpleIcon size={15} />}{followed ? "已追番" : "追番"}
                    </button>
                  ) : null}
                  {canRadar && item.id > 0 && (
                    <button type="button" disabled={radarBusy} onClick={() => void toggleUpgradeRadar()}
                      aria-pressed={radarActive}
                      className={`inline-flex h-10 shrink-0 items-center gap-1.5 rounded-[11px] px-3 text-[13px] font-medium ring-1 ring-inset backdrop-blur-md transition-[transform,background-color] duration-150 ease-[var(--ease-expo)] enabled:active:scale-[0.97] disabled:opacity-50 max-sm:px-2.5 max-sm:text-[12.5px] ${radarActive ? "bg-[#c4ec5c]/16 text-[#c4ec5c] ring-[#c4ec5c]/35" : "bg-white/[0.08] text-white/90 ring-white/12 hover:bg-white/[0.15]"}`}>
                      <BroadcastIcon size={15} />{radarActive ? "洗版蹲守中 · 4K" : "订阅 4K 洗版"}
                    </button>
                  )}
                  {!isGuest(me) && primaryVideoName && (
                    <button type="button"
                      className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-[11px] bg-white/[0.08] px-3 text-[13px] font-medium text-white/90 ring-1 ring-inset ring-white/12 backdrop-blur-md transition-[transform,background-color] duration-150 ease-[var(--ease-expo)] active:scale-[0.97] hover:bg-white/[0.15] max-sm:px-2.5 max-sm:text-[12.5px]"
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
                </div>
                <button ref={moreBtnRef} type="button"
                  className={`inline-flex h-10 shrink-0 items-center justify-center gap-1 rounded-[11px] px-3 text-[13px] font-medium ring-1 ring-inset backdrop-blur-md transition-[transform,background-color,box-shadow] duration-150 ease-[var(--ease-expo)] active:scale-[0.97] max-sm:w-10 max-sm:px-0 ${moreMenu?.open ? "bg-white/[0.18] text-white ring-accent/70 shadow-[0_0_0_3px_rgb(196_236_92/0.16)]" : "bg-white/[0.08] text-white/90 ring-white/12 hover:bg-white/[0.15]"}`}
                  aria-haspopup="menu"
                  aria-expanded={!!moreMenu?.open}
                  aria-label="更多操作"
                  onClick={e => {
                    const r = e.currentTarget.getBoundingClientRect();
                    setMoreMenu(prev => prev?.open
                      ? { ...prev, open: false }
                      : { open: true, x: r.right, y: r.bottom + 6, rect: { top: r.top, bottom: r.bottom, left: r.left, right: r.right } });
                  }}>
                  <DotsThreeIcon size={18} weight="bold" />
                  <span className="max-sm:hidden">更多</span>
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
        <AnimatePresence initial={false}>
          {trailerOpen && meta?.trailer && (
            <motion.div
              key="detail-trailer"
              initial={reduce ? false : { opacity: 0, y: -8, scale: 0.99 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={reduce ? undefined : { opacity: 0, y: -6, scale: 0.99 }}
              transition={{ duration: reduce ? 0 : 0.2, ease: [0.23, 1, 0.32, 1] }}
              className="overflow-hidden rounded-[14px] bg-stage hairline"
            >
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
            </motion.div>
          )}
        </AnimatePresence>

        {(() => {
          const filmsParts = seriesQuery.data?.films?.parts;
          const ownedByKey = new Map(allItems.map(x => [`${x.kind}:${x.id}`, x]));
          const franchiseParts = !isTV
            ? (filmsParts && filmsParts.length > 1
                ? filmsParts.map(p => {
                    const k = `${p.kind ?? "movie"}:${p.id}`;
                    const owned = ownedByKey.get(k);
                    return {
                      id: p.id,
                      kind: (p.kind ?? "movie") as "movie" | "tv",
                      title: p.title,
                      year: p.year,
                      release: p.release,
                      poster: p.poster || owned?.poster,
                      rating: p.rating ?? owned?.rating,
                      released: p.released,
                      ownedItem: owned,
                      current: p.id === item.id && (p.kind ?? "movie") === item.kind,
                    };
                  })
                : item.collection
                  ? allItems
                      .filter(x => x.kind === "movie" && x.collection === item.collection)
                      .sort((a, b) => (a.year ?? 9999) - (b.year ?? 9999))
                      .map(x => ({
                        id: x.id,
                        kind: "movie" as const,
                        title: x.title,
                        year: x.year,
                        poster: x.poster,
                        rating: x.rating,
                        released: true,
                        ownedItem: x,
                        current: x.id === item.id,
                      }))
                  : undefined)
            : undefined;
          return (
            <MediaDetail key={playDir} kind={mediaKind} format={isTV ? "tv" : "movie"}
              dir={playDir} files={files} videos={videos} rawEntries={rawEntries} current={primaryVideoName}
              episodes={tv?.episodes ?? []} backdrop={backdrop}
              onPlay={file => openViewerAt(playDir, file)} onSelect={setSelection}
              canFind={isTV ? (finder.enabled && !!tv && tv.season > 0) : finder.enabled}
              onFind={number => {
                openFinder(buildEpisodeFindQuery(displayTitle, tv?.season, number), parent(seriesDir), basename(seriesDir));
              }}
              seriesContext={isTV ? {
                seriesTitle: displayTitle,
                seriesPoster: poster,
                activeSeason: tv?.season,
                activeDir,
                allSeasons,
                seasonPaths,
                seasonsWithFolders: seasons,
                extraFiles: tv?.extra_files,
                relatedSeries,
                onPickSeasonDir: d => { setPickedSeasonDir(d); setPickedVirtualSeason(null); setSelection(""); },
                onPickVirtualSeason: s => { setPickedVirtualSeason(s); setSelection(""); },
                onFindSeason: s => openFinder(`${displayTitle} 第${s}季`, activeDir, `${displayTitle} 第${cnNumeral(s)}季`),
                onSwitchItem: switchToItem,
              } : undefined}
              movieContext={!isTV ? {
                collectionName: seriesQuery.data?.films?.name || item.collection_name,
                franchiseParts,
                isBdmvStream,
                onSwitchItem: switchToItem,
                onFindTitle: q => openFinder(q, franchiseFindBase),
                onOpenExternal: primaryVideoName && !isGuest(me) ? () => void openExternalMenu() : undefined,
                onPlayAtTime: (file, timeSec) => {
                  stageOrdinarySeek(join(playDir, file), timeSec);
                  openViewerAt(playDir, file);
                },
                onPlayProportional: (file, ratio, fallbackTimeSec) => {
                  stageProportionalSeek(join(playDir, file), ratio, fallbackTimeSec);
                  openViewerAt(playDir, file);
                },
              } : undefined}
            />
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
        <AnimatePresence mode="wait" initial={false}>
        {selectedStudio && (
          <motion.div
            key={`studio-${selectedStudio.kind}-${selectedStudio.id}`}
            initial={reduce ? false : { opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduce ? undefined : { opacity: 0, y: -4 }}
            transition={{ duration: reduce ? 0 : 0.18, ease: [0.23, 1, 0.32, 1] }}
            className="space-y-3 rounded-[14px] bg-surface p-4 hairline"
          >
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
            {studioQuery.isError && (
              <div className="flex items-center justify-between gap-2 text-[13px] text-muted">
                <span>暂时无法读取厂牌作品列表</span>
                <button type="button" className="btn btn-line h-8 px-2.5 text-[12px]" onClick={() => void studioQuery.refetch()}>重试</button>
              </div>
            )}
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
                              ? <img src={posterSrc(w.poster, "w185")} alt="" className="size-full object-cover transition-transform duration-300 [@media(hover:hover)]:group-hover/sw:scale-105" />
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
                              <button type="button" onClick={() => openFinder(w.title, standaloneFindBase)}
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
          </motion.div>
        )}
        </AnimatePresence>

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
        <AnimatePresence mode="wait" initial={false}>
        {selectedPerson && (
          <motion.div
            key={`person-${selectedPerson.id}`}
            initial={reduce ? false : { opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduce ? undefined : { opacity: 0, y: -4 }}
            transition={{ duration: reduce ? 0 : 0.18, ease: [0.23, 1, 0.32, 1] }}
            className="space-y-3 rounded-[14px] bg-surface p-4 hairline"
          >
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
            {personQuery.isError && (
              <div className="flex items-center justify-between gap-2 text-[13px] text-muted">
                <span>暂时无法读取人物作品列表</span>
                <button type="button" className="btn btn-line h-8 px-2.5 text-[12px]" onClick={() => void personQuery.refetch()}>重试</button>
              </div>
            )}
            {personQuery.data && (
              <>
                {personQuery.data.in_library.length === 0 && personQuery.data.missing.length === 0 && (
                  <p className="text-[13px] text-muted">暂无代表作记录</p>
                )}
                {personQuery.data.in_library.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-[12.5px] font-medium text-accent-text">片库已有 ({personQuery.data.in_library.length})</p>
                    <Strip className="flex gap-3 overflow-x-auto pb-1 [scrollbar-width:none]">
                      {personQuery.data.in_library.map(w => (
                        <button key={`${w.kind}-${w.id}`} type="button" onClick={() => switchToItem(w)} className="w-[96px] shrink-0 text-left group/pw">
                          <div className="aspect-[2/3] overflow-hidden rounded-[9px] bg-[var(--hover)] hairline">
                            {w.poster
                              ? <img src={posterSrc(w.poster, "w185")} alt="" loading="lazy" className="size-full object-cover transition-transform duration-300 [@media(hover:hover)]:group-hover/pw:scale-105" />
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
                              <button type="button" onClick={() => openFinder(w.title, standaloneFindBase)}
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
          </motion.div>
        )}
        </AnimatePresence>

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
      {extMenu && (
        <Menu
          open={isOpen && extMenu.open}
          tone="dark"
          x={extMenu.x}
          y={extMenu.y}
          anchorRect={extMenu.rect}
          triggerRef={extBtnRef}
          onClose={() => setExtMenu(prev => prev ? { ...prev, open: false } : null)}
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
      {moreMenu && (
        <Menu
          open={isOpen && moreMenu.open}
          tone="dark"
          align="right"
          width={188}
          x={moreMenu.x}
          y={moreMenu.y}
          anchorRect={moreMenu.rect}
          triggerRef={moreBtnRef}
          onClose={() => setMoreMenu(prev => prev ? { ...prev, open: false } : null)}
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
            ...(!isGuest(me) && !isKids && !activeProfileId && can(me, Perm.Rename) ? [{
              label: "整理",
              icon: <BroomIcon size={15} />,
              run: () => openOrganize(seriesDir),
            }] : []),
            ...(!isGuest(me) && !isKids && !activeProfileId && (isAdmin(me) || can(me, Perm.Write) || can(me, Perm.Rename)) ? [{
              label: "更换封面",
              icon: <FilmSlateIcon size={15} />,
              run: () => {
                handleClose();
                useUi.getState().openDialog({ kind: "poster", name: basename(item.path), dir: parent(item.path) });
              },
            }] : []),
          ]}
        />
      )}
    </Sheet>
  );
}
