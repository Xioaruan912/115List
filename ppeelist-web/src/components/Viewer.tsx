import { PrivateCinema } from "./PrivateCinema";
import {
  ArrowSquareOutIcon, CaretDownIcon, CaretLeftIcon, DiscIcon, DotsThreeIcon, CaretRightIcon, DownloadSimpleIcon, InfoIcon, LinkIcon, MagnifyingGlassMinusIcon,
  MagnifyingGlassPlusIcon, MagnetIcon, MonitorPlayIcon, MusicNoteIcon, RowsIcon, ShareNetworkIcon, TrashIcon, XIcon,
} from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { animate, AnimatePresence, motion, useIsPresent, useMotionValue, useTransform, type MotionValue, type PanInfo } from "motion/react";
import { lazy, Suspense, useContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { isAdultPath } from "../api/adult";
import { loadOrPrewarmCloudVideo, prewarmNextEpisode } from "../lib/episodePrewarm";
import { hasExplicitPassword, passwordFor, useDir } from "../hooks/useDir";
import { useLibraryScope } from "../hooks/useLibraryScope";
import { touchFormFactor, useIsCoarsePointer, useIsMobile } from "../hooks/useMedia";
import { useResourceRoot } from "../hooks/useResourceRoot";
import * as actions from "../lib/actions";
import { formatBytes, formatDate } from "../lib/format";
import { detectClientOS, downloadM3uPlaylist } from "../lib/externalPlayers";
import { galleryKind, kindOf, type Kind } from "../lib/kind";
import { isExtraMediaName, parseSeasonFolderNumber, pickNextSequentialVideo } from "../lib/playbackPolicy";
import { downloadUrl, absolute, proxyUrl } from "../lib/links";
import { spring } from "../lib/motion";
import { useOverlayFocus } from "../lib/overlayFocus";
import { basename, extname, join, parent } from "../lib/path";
import { can, Perm } from "../lib/perm";
import { loadPreferredExternal, savePreferredExternal, sortExternalPlayers } from "../lib/playerPrefs";
import { sortObjs } from "../lib/sort";
import { preferSubtitle, subtitlesFor } from "../lib/subtitles";
import { onlineSubtitles } from "../api/subtitles";
import type { Obj } from "../lib/types";
import { useAudio } from "../stores/audio";
import { useMiniVideo } from "../stores/miniVideo";
import { usePrefs } from "../stores/prefs";
import { useProfiles } from "../stores/profiles";
import { useSession } from "../stores/session";
import { rectOf, useUi, type Rect } from "../stores/ui";
import { ArchiveView } from "./ArchiveView";
import { KindIcon } from "./KindIcon";
import { externalPlayers, VideoPlayer } from "./VideoPlayer";
import { Menu } from "./Menu";
import type { NextEpisode } from "./NextUp";
import { ErrorState } from "./ErrorState";

const Markdown = lazy(() => import("./Markdown"));

interface Box { left: number; top: number; width: number; height: number }

function useViewport() {
  const [size, setSize] = useState({ w: innerWidth, h: innerHeight });
  useEffect(() => {
    const onResize = (): void => setSize({ w: innerWidth, h: innerHeight });
    addEventListener("resize", onResize);
    return () => removeEventListener("resize", onResize);
  }, []);
  return size;
}

function fit(aspect: number, vw: number, vh: number, mobile: boolean, strip: boolean, isVideo = false): Box {
  // A phone on its side: the picture takes the whole screen, the bars float over it.
  const short = vh < 500;
  const padX = mobile || short ? 0 : isVideo ? 40 : 80;
  const top = short ? 0 : isVideo ? 56 : mobile ? 60 : 72;
  const bottom = short ? 0 : strip ? (mobile ? 92 : 104) : isVideo ? 24 : mobile ? 24 : 40;
  const bw = Math.max(80, vw - padX * 2);
  const bh = Math.max(80, vh - top - bottom);
  let width = bw;
  let height = width / aspect;
  if (height > bh) { height = bh; width = height * aspect; }
  return { left: (vw - width) / 2, top: top + (bh - height) / 2, width, height };
}

function panelBox(vw: number, vh: number, mobile: boolean): Box {
  const width = Math.min(vw - (mobile ? 16 : 160), 920);
  const top = mobile ? 60 : 72;
  const height = vh - top - (mobile ? 16 : 40);
  return { left: (vw - width) / 2, top, width, height };
}

/** Where the tile for this file sits right now, if it is on screen. */
function fileTile(name: string): HTMLElement | null {
  return [...document.querySelectorAll<HTMLElement>('[data-view="active"] [data-name]')].find(tile => tile.dataset.name === name) ?? null;
}

function tileRect(name: string): Rect | null {
  const tile = fileTile(name);
  const rect = rectOf(tile?.querySelector("[data-thumb]") ?? tile);
  if (!rect || rect.y + rect.height < 0 || rect.y > innerHeight) return null;
  return rect;
}

function flipFrom(rect: Rect, box: Box) {
  return {
    x: rect.x + rect.width / 2 - (box.left + box.width / 2),
    y: rect.y + rect.height / 2 - (box.top + box.height / 2),
    scale: Math.max(0.05, Math.min(rect.width / box.width, rect.height / box.height) * 1.02),
  };
}

function ImageView({ src, fallback, thumb, zoom, panX, panY, onAspect }: {
  src: string;
  fallback: string;
  thumb: string;
  zoom: MotionValue<number>;
  panX: MotionValue<number>;
  panY: MotionValue<number>;
  onAspect: (aspect: number) => void;
}) {
  const [url, setUrl] = useState(src);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <motion.div className="absolute inset-0" style={{ scale: zoom, x: panX, y: panY }}>
      {thumb && !loaded && (
        <img src={thumb} alt="" className="absolute inset-0 size-full object-contain blur-md" referrerPolicy="no-referrer"
          onLoad={event => onAspect(event.currentTarget.naturalWidth / event.currentTarget.naturalHeight)} />
      )}
      <motion.img
        src={url}
        alt=""
        draggable={false}
        referrerPolicy="no-referrer"
        className="absolute inset-0 size-full select-none object-contain"
        initial={{ opacity: 0 }}
        animate={{ opacity: loaded ? 1 : 0 }}
        transition={{ duration: 0.35 }}
        onLoad={event => { setLoaded(true); onAspect(event.currentTarget.naturalWidth / event.currentTarget.naturalHeight); }}
        onError={() => { if (url !== fallback) setUrl(fallback); else setFailed(true); }}
      />
      {!loaded && !failed && <div className="absolute inset-0 grid place-items-center"><span className="spin size-6 rounded-full border-2 border-white/20 border-t-white/80" /></div>}
      {failed && <div className="absolute inset-0 grid place-items-center text-white/70">图片加载失败</div>}
    </motion.div>
  );
}

function AudioView({ dir, obj, src, onMinimize }: { dir: string; obj: Obj; src: string; onMinimize: (time: number) => void }) {
  const [playing, setPlaying] = useState(false);
  const audioRef = useRef<HTMLAudioElement>(null);
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-6 rounded-[22px] bg-raised p-6 hairline">
      <div className="flex h-24 items-end gap-1.5" aria-hidden>
        {Array.from({ length: 9 }, (_, i) => (
          <span key={i} className="w-2 origin-bottom rounded-full bg-accent"
            style={{ height: `${30 + ((i * 47) % 70)}%`, animation: playing ? `eq 900ms ${i * 90}ms ease-in-out infinite alternate` : "none", transform: playing ? undefined : "scaleY(0.25)", transition: "transform 400ms" }} />
        ))}
      </div>
      <p className="max-w-full truncate text-center text-lg font-semibold tracking-tight">{obj.name}</p>
      <audio ref={audioRef} src={src} controls autoPlay className="w-full max-w-md" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} />
      <button type="button" className="btn btn-line h-9 px-3.5 text-[13px]"
        onClick={() => {
          const t = audioRef.current?.currentTime ?? 0;
          audioRef.current?.pause();
          useAudio.getState().play({ dir, name: obj.name, src }, t);
          onMinimize(t);
        }}>
        <MusicNoteIcon size={15} />后台悬浮播放
      </button>
    </div>
  );
}

async function fetchText(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

function TextView({ obj, url, kind }: { obj: Obj; url: string; kind: Kind }) {
  const tooBig = obj.size > 3 * 1024 * 1024;
  const text = useQuery({ queryKey: ["text", url], queryFn: () => fetchText(url), enabled: !tooBig, staleTime: 60_000, retry: false });
  const lines = useMemo(() => (text.data ?? "").split("\n"), [text.data]);
  return (
    <div className="absolute inset-0 overflow-auto rounded-[22px] bg-raised hairline" onPointerDown={event => event.stopPropagation()}>
      {tooBig && <p className="p-6 text-muted">文件超过 3 MB，请下载后查看。</p>}
      {text.isPending && !tooBig && <div className="space-y-2 p-6">{Array.from({ length: 12 }, (_, i) => <div key={i} className="skeleton h-3.5 rounded" style={{ width: `${40 + ((i * 29) % 55)}%` }} />)}</div>}
      {text.isError && <ErrorState className="m-6" error={text.error} onRetry={() => text.refetch()} />}
      {text.data !== undefined && (kind === "markdown" ? (
        <div className="px-6 py-6 sm:px-10"><Suspense fallback={null}><Markdown source={text.data} /></Suspense></div>
      ) : (
        <pre className="min-w-max py-5 font-mono text-[12.5px] leading-[1.7]">
          {lines.map((line, index) => (
            <div key={index} className="flex hover:bg-[var(--hover)]">
              <span className="w-14 shrink-0 select-none pr-4 text-right text-faint tabular">{index + 1}</span>
              <span className="pr-6 whitespace-pre">{line || " "}</span>
            </div>
          ))}
        </pre>
      ))}
    </div>
  );
}

function cleanIsoQuery(name: string): string {
  return name
    .replace(/\.iso$/i, "")
    .replace(/[（(](?:19|20)\d{2}[)）]/g, " ")
    .replace(/\b(2160p|1080p|4k|uhd|bdmv|bluray|blu-ray|remux|iso|3d)\b/gi, " ")
    .replace(/[._\[\]【】]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function IsoDiscView({ obj, dir, src, preferredExt, onPickExt, onFindMkv }: {
  obj: Obj;
  dir: string;
  src: string;
  preferredExt: string;
  onPickExt: (label: string) => void;
  onFindMkv?: (query: string) => void;
}) {
  const players = sortExternalPlayers(externalPlayers(absolute(src), undefined, obj.name.replace(/\.[^.]+$/, "")), preferredExt);
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-5 overflow-y-auto rounded-[22px] bg-raised p-6 text-center hairline sm:p-8">
      <motion.span initial={{ rotate: -18, scale: 0.7 }} animate={{ rotate: 0, scale: 1 }} transition={spring.pop}
        className="grid size-16 place-items-center rounded-[18px] bg-accent-soft text-accent-text">
        <DiscIcon size={38} weight="duotone" />
      </motion.span>
      <div className="max-w-[44ch]">
        <span className="inline-block rounded-full bg-surface px-2.5 py-0.5 font-mono text-[11px] font-semibold text-accent-text hairline">蓝光原盘镜像 · ISO</span>
        <p className="mt-2 break-all text-[17px] font-semibold tracking-tight">{obj.name}</p>
        <p className="mt-1 text-[13px] text-muted tabular">{formatBytes(obj.size)} · {formatDate(obj.modified)}</p>
        <p className="mt-2.5 text-[12.5px] leading-relaxed text-muted">
          浏览器与云端转码不支持直接解析 ISO 原盘。可用支持 BDMV 的外部播放器直连播放，或搜索 MKV 重编码版本洗版。
        </p>
      </div>
      <div className="flex max-w-[440px] flex-wrap items-center justify-center gap-2">
        {players.slice(0, 4).map((p, idx) => (
          <a key={p.label} href={p.href} onClick={() => onPickExt(p.label)}
            className={`btn h-9 px-3.5 text-[13px] ${idx === 0 ? "btn-primary" : "btn-line"}`}>
            <MonitorPlayIcon size={15} />
            <span>用 {p.label} 播放{p.label === preferredExt ? "（常用）" : ""}</span>
          </a>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <button type="button" className="btn btn-ghost h-9 px-3 text-[13px]" onClick={() => void actions.copyLinks(dir, [obj])}>
          <LinkIcon size={15} />复制直链
        </button>
        <button type="button" className="btn btn-ghost h-9 px-3 text-[13px]" onClick={() => actions.download(dir, obj)}>
          <DownloadSimpleIcon size={15} />下载
        </button>
        {onFindMkv && (
          <button type="button" className="btn btn-line h-9 px-3 text-[13px] text-accent-text" onClick={() => onFindMkv(cleanIsoQuery(obj.name))}>
            <MagnetIcon size={15} />搜 MKV 洗版
          </button>
        )}
      </div>
    </div>
  );
}

function OtherView({ obj, dir }: { obj: Obj; dir: string }) {
  const kind = kindOf(obj);
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-5 rounded-[22px] bg-raised p-8 text-center hairline">
      <motion.span initial={{ rotate: -12, scale: 0.6 }} animate={{ rotate: 0, scale: 1 }} transition={spring.pop} className="text-accent-text">
        <KindIcon kind={kind} size={72} weight="duotone" />
      </motion.span>
      <div>
        <p className="max-w-[40ch] break-all text-lg font-semibold tracking-tight">{obj.name}</p>
        <p className="mt-1 text-muted tabular">{formatBytes(obj.size)}，{formatDate(obj.modified)}</p>
      </div>
      <div className="flex gap-2">
        <button className="btn btn-primary" onClick={() => actions.download(dir, obj)}><DownloadSimpleIcon size={16} />下载</button>
        <button className="btn btn-line" onClick={() => void actions.copyLinks(dir, [obj])}><LinkIcon size={16} />复制链接</button>
      </div>
      {kind === "pdf" && <a className="text-[13px] text-accent-text underline underline-offset-4" href={downloadUrl(join(dir, obj.name), obj)} target="_blank" rel="noreferrer">在新标签页打开</a>}
    </div>
  );
}

function Strip({ items, current, onPick }: { items: Obj[]; current: number; onPick: (index: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const active = ref.current?.querySelector<HTMLElement>("[data-active=true]");
    active?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", inline: "center", block: "nearest" });
  }, [current]);
  return (
    <div ref={ref} className="pointer-events-auto flex max-w-full gap-1.5 overflow-x-auto px-[50vw] py-2 [scrollbar-width:none]">
      {items.map((obj, index) => {
        const active = index === current;
        return (
          <button key={obj.name} data-active={active} onClick={() => onPick(index)} aria-label={obj.name}
            className={`relative h-14 shrink-0 overflow-hidden rounded-lg transition-[width,opacity] duration-300 ease-[var(--ease-expo)] ${active ? "w-20 opacity-100" : "w-10 opacity-50 hover:opacity-90"}`}>
            {obj.thumb ? <img src={obj.thumb} alt="" loading="lazy" referrerPolicy="no-referrer" className="size-full object-cover" />
              : <span className="grid size-full place-items-center bg-white/10 text-white/70"><KindIcon kind={kindOf(obj)} size={16} /></span>}
            {active && <motion.span layoutId="strip-ring" className="absolute inset-0 rounded-lg ring-2 ring-inset ring-accent" transition={spring.snappy} />}
          </button>
        );
      })}
    </div>
  );
}

type ViewerSession = NonNullable<ReturnType<typeof useUi.getState>["viewer"]>;

function ViewerBody({ session, fullscreenContainerRef }: { session: ViewerSession; fullscreenContainerRef?: RefObject<HTMLElement | null> }) {
  const { dir, name, origin } = session;
  const privateSession = !!useContext(PrivateCinema);
  const list = useDir(dir);
  const sortKey = usePrefs(state => state.sortKey);
  const sortDesc = usePrefs(state => state.sortDesc);
  const me = useSession(state => state.me);
  const present = useIsPresent();
  const layer = useRef<HTMLDivElement>(null);
  const closeTimer = useRef(0);
  const closeStarted = useRef(false);
  const closeViewer = useCallback(() => {
    clearTimeout(closeTimer.current);
    const ui = useUi.getState();
    if (ui.viewer === session) ui.closeViewer();
  }, [session]);
  const canTakeFocus = useCallback(() => {
    const ui = useUi.getState();
    const profiles = useProfiles.getState();
    return ui.viewer === session && !(ui.dialog || ui.palette || profiles.switcherOpen || profiles.managerOpen);
  }, [session]);
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  useOverlayFocus({
    layer, present, initial: "[data-close-viewer]",
    fallback: () => {
      const tile = fileTile(name);
      return [...(tile?.querySelectorAll<HTMLElement>('button, [role="button"][tabindex]') ?? [])].find(control => control.getAttribute("aria-label") === name) ?? null;
    },
    canTakeFocus,
    canReturn: () => {
      const ui = useUi.getState();
      const profiles = useProfiles.getState();
      return !(ui.viewer || ui.palette || ui.dialog || ui.menu || ui.uploads || ui.tasks || profiles.switcherOpen || profiles.managerOpen);
    },
  });
  const openDialog = useUi(state => state.openDialog);
  const mobile = useIsMobile();
  const coarsePointer = useIsCoarsePointer();
  const libraryScope = useLibraryScope();
  const resourceRoot = useResourceRoot();
  const { w: vw, h: vh } = useViewport();
  const formFactor = touchFormFactor(vw, vh, coarsePointer);

  const allFiles = useMemo(() => sortObjs((list.data?.content ?? []).filter(item => !item.is_dir), sortKey, sortDesc), [list.data, sortKey, sortDesc]);
  // Private playback is entered through an explicit title. Never substitute a
  // neighboring file if it disappeared, but keep siblings for subtitle matching.
  const files = useMemo(() => privateSession ? allFiles.filter(item => item.name === name) : allFiles, [privateSession, allFiles, name]);
  const subFolder = useMemo(() => (list.data?.content ?? []).find(item => item.is_dir && /^(subs?|subtitles?|字幕)$/i.test(item.name)), [list.data]);
  // The file on show is held by name: a listing that changes underneath (a
  // subtitle saved beside the video, a rename, someone else's upload) must not
  // move the viewer to whatever now sits at the same position.
  const [shownName, setShownName] = useState(name);
  const [miniReturn, setMiniReturn] = useState(session.miniReturn);
  const lastIndex = useRef(0);
  const found = files.findIndex(item => item.name === shownName);
  const current = found >= 0 ? found : Math.min(lastIndex.current, Math.max(0, files.length - 1));
  lastIndex.current = current;
  const setCurrent = useCallback((index: number): void => {
    const item = files[index];
    if (item) {
      setMiniReturn(undefined);
      setShownName(item.name);
    }
  }, [files]);
  const [direction, setDirection] = useState(0);
  useEffect(() => {
    if (!list.data) return;
    if (!files.length) { closeViewer(); return; }
    if (current >= files.length) setCurrent(files.length - 1);
  }, [files, current, list.data, closeViewer]);
  const obj = files[current] as Obj | undefined;
  // The preview can open before its directory data arrives. Move on from the
  // loading surface only if focus is still there; leave any media focus alone.
  useLayoutEffect(() => {
    const panel = layer.current;
    if (present && obj && panel && panel === document.activeElement && canTakeFocus()) {
      panel.querySelector<HTMLElement>("[data-close-viewer]")?.focus({ preventScroll: true });
    }
  }, [obj, present, canTakeFocus]);
  const isIso = !!obj && /\.iso$/i.test(obj.name);
  const kind = obj ? kindOf(obj) : "file";
  const media = kind === "image" || kind === "video";
  const subDirList = useDir(subFolder ? join(dir, subFolder.name) : "", kind === "video" && !!subFolder);
  // The thumbnail strip is for pictures and videos only: documents and archives
  // page with the arrows, the keys and the wheel, but never look like a gallery.
  const gallery = useMemo(() => files.filter(item => galleryKind(kindOf(item)) === "media"), [files]);
  // Subtitles beside the video (and inside Subs/Subtitles subfolder), and the next episode by name.
  const videoName = obj && kind === "video" ? obj.name : "";
  const subtitles = useMemo(() => {
    if (!videoName || !obj) return undefined;
    const subFiles = (subDirList.data?.content ?? []).filter(item => !item.is_dir);
    const dirTracks = subtitlesFor(videoName, allFiles);
    let subTracks = subFolder && subFiles.length ? subtitlesFor(videoName, subFiles) : [];
    if (subFolder && subFiles.length && !subTracks.length && allFiles.filter(item => kindOf(item) === "video").length === 1) {
      subTracks = subtitlesFor(videoName, [...subFiles, obj]);
    }
    const tracks = [
      ...dirTracks,
      ...subTracks.map(t => ({ ...t, name: `${subFolder!.name}/${t.name}` })),
    ];
    if (!tracks.length) return undefined;
    const byName = new Map<string, Obj>(allFiles.map(item => [item.name, item]));
    if (subFolder) {
      for (const item of subFiles) byName.set(`${subFolder.name}/${item.name}`, item);
    }
    return {
      tracks,
      urlOf: (n: string) => {
        const item = byName.get(n);
        const base = proxyUrl(join(dir, n), item ?? { sign: "" });
        const ver = item && (item.modified || item.size) ? `${item.size ?? 0}-${item.modified ?? ""}` : "";
        return ver ? `${base}${base.includes("?") ? "&" : "?"}v=${encodeURIComponent(ver)}` : base;
      },
    };
  }, [videoName, obj, allFiles, subDirList.data, subFolder, dir]);
  const sidecarXmlUrl = useMemo(() => {
    if (!videoName) return undefined;
    const stem = videoName.replace(/\.[^.]+$/, "").toLowerCase();
    const xmlObj = allFiles.find(item => {
      if (item.is_dir || !/\.xml$/i.test(item.name)) return false;
      const itemStem = item.name.replace(/\.xml$/i, "").replace(/\.danmaku$/i, "").toLowerCase();
      return itemStem === stem || itemStem.startsWith(stem + ".");
    });
    return xmlObj ? proxyUrl(join(dir, xmlObj.name), xmlObj) : undefined;
  }, [videoName, allFiles, dir]);

  const canWriteFolder = can(me, Perm.Write, list.data?.write);
  const canSearchSubtitles = canWriteFolder;
  const [preferredExt, setPreferredExt] = useState(loadPreferredExternal);
  const videoFiles = useMemo(() => sortObjs(files.filter(item => kindOf(item) === "video"), "name", false), [files]);
  const nextVideo = useMemo(() => {
    if (!videoName) return undefined;
    const nextName = pickNextSequentialVideo(videoFiles, videoName);
    return nextName ? videoFiles.find(item => item.name === nextName) : undefined;
  }, [videoName, videoFiles]);
  const strip = kind === "image" && gallery.length > 1 && gallery.some(item => item.thumb) && !mobile && vh >= 500;
  const [aspects, setAspects] = useState<Record<string, number>>({});
  const [landscapeFull, setLandscapeFull] = useState(false);
  const [webFullscreen, setWebFullscreen] = useState(false);
  const [manualWindowed, setManualWindowed] = useState(false);
  const [manualPortrait, setManualPortrait] = useState(false);
  const [controlsShown, setControlsShown] = useState(true);
  const [playerLocked, setPlayerLocked] = useState(false);
  const [osFullscreen, setOsFullscreen] = useState(false);
  useEffect(() => {
    const sync = (): void => {
      const fs = document.fullscreenElement;
      const target = fullscreenContainerRef?.current ?? layer.current;
      setOsFullscreen(!!fs && !!target && (fs === target || target.contains(fs)));
    };
    sync();
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, [fullscreenContainerRef]);
  const candidatePath = obj ? join(dir, obj.name) : dir;
  const dirPassword = passwordFor(dir);
  const loadCloudVideo = useCallback(
    (signal?: AbortSignal) => loadOrPrewarmCloudVideo({ path: candidatePath, password: dirPassword, privateSpace: privateSession, signal }),
    [candidatePath, dirPassword, privateSession],
  );
  const isSensitiveMedia = privateSession || isAdultPath(candidatePath) || hasExplicitPassword(dir) || Boolean(dirPassword);
  const curSeasonNum = kind === "video" && !isSensitiveMedia && !nextVideo ? parseSeasonFolderNumber(basename(dir)) : 0;
  const parentDir = curSeasonNum > 0 ? parent(dir) : "";
  const parentDirList = useDir(parentDir, curSeasonNum > 0 && parentDir !== "" && parentDir !== dir);
  const nextSeasonFolder = useMemo(() => {
    if (curSeasonNum <= 0) return undefined;
    return (parentDirList.data?.content ?? []).find(item => item.is_dir && parseSeasonFolderNumber(item.name) === curSeasonNum + 1);
  }, [curSeasonNum, parentDirList.data]);
  const nextSeasonDir = nextSeasonFolder ? join(parentDir, nextSeasonFolder.name) : "";
  const nextSeasonList = useDir(nextSeasonDir, !!nextSeasonDir);
  const nextSeasonFirstVideo = useMemo(() => {
    if (!nextSeasonDir) return undefined;
    const vids = sortObjs((nextSeasonList.data?.content ?? []).filter(item => !item.is_dir && kindOf(item) === "video" && !isExtraMediaName(item.name)), "name", false);
    return vids[0];
  }, [nextSeasonDir, nextSeasonList.data]);
  const inOrdinaryLibrary = kind === "video" && !isSensitiveMedia && libraryScope.enabled && (libraryScope.has(candidatePath) || libraryScope.has(dir));
  const effectiveWebFullscreen = kind === "video" && (webFullscreen || (inOrdinaryLibrary && formFactor !== "desktop" && !manualWindowed));
  const wantPhoneLandscape = inOrdinaryLibrary && formFactor === "phone" && !manualPortrait;
  useEffect(() => {
    if (kind === "video") useMiniVideo.getState().stop();
  }, [kind, candidatePath]);
  const toggleWebFullscreen = useCallback(() => {
    const next = !effectiveWebFullscreen;
    setWebFullscreen(next);
    setManualWindowed(!next);
  }, [effectiveWebFullscreen]);
  useEffect(() => {
    if (kind !== "video") {
      setWebFullscreen(false);
      setManualWindowed(false);
      setManualPortrait(false);
    }
  }, [kind]);
  // Videos start 16:9 (the tile they came from may be a square icon) until the metadata says otherwise.
  const aspect = obj ? aspects[obj.name] ?? (origin && kind !== "video" ? origin.width / origin.height : 16 / 9) : 16 / 9;
  const box = kind === "video" && (effectiveWebFullscreen || osFullscreen || (mobile && vh > vw))
    ? { left: 0, top: 0, width: vw, height: vh }
    : media ? fit(aspect, vw, vh, mobile, strip, kind === "video") : panelBox(vw, vh, mobile);

  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const scale = useMotionValue(1);
  const zoom = useMotionValue(1);
  const panX = useMotionValue(0);
  const panY = useMotionValue(0);
  const scrim = useTransform(y, [0, 320], [1, 0.15]);
  const dragScale = useTransform(y, [0, 400], [1, 0.72]);
  const combinedScale = useTransform(() => scale.get() * dragScale.get());
  const [zoomed, setZoomed] = useState(false);
  const [chrome, setChrome] = useState(true);
  const [closing, setClosing] = useState(false);
  const [more, setMore] = useState<{ open: boolean; x: number; y: number }>({ open: false, x: 0, y: 0 });
  const [extMenu, setExtMenu] = useState<{ open: boolean; x: number; y: number }>({ open: false, x: 0, y: 0 });
  const [comicMode, setComicMode] = useState(false);
  const imageFiles = useMemo(() => files.filter(item => kindOf(item) === "image"), [files]);

  // Opening: grow out of the tile that was tapped.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    if (!origin || landscapeFull || (inOrdinaryLibrary && formFactor !== "desktop") || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const from = flipFrom(origin, box);
    x.set(from.x); y.set(from.y); scale.set(from.scale);
    animate(x, 0, spring.sheet);
    animate(y, 0, spring.sheet);
    animate(scale, 1, spring.sheet);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const resetZoom = useCallback(() => {
    animate(zoom, 1, spring.snappy); animate(panX, 0, spring.snappy); animate(panY, 0, spring.snappy);
    setZoomed(false);
  }, [zoom, panX, panY]);

  const go = useCallback((delta: number) => {
    const next = current + delta;
    if (next < 0 || next >= files.length) {
      animate(x, [0, -delta * 36, 0], { duration: 0.42, ease: "easeOut" }); // rubber-band at the ends
      return;
    }
    resetZoom();
    setDirection(delta);
    setCurrent(next);
  }, [current, files.length, resetZoom, x]);

  // Closing: shrink back into the tile of whatever is showing now.
  const close = useCallback(() => {
    if (closeStarted.current || useUi.getState().viewer !== session) return;
    closeStarted.current = true;
    setClosing(true);
    const target = obj ? tileRect(obj.name) : null;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!target || reduced || landscapeFull || (inOrdinaryLibrary && formFactor !== "desktop")) { closeViewer(); return; }
    resetZoom();
    const to = flipFrom(target, box);
    const scaleNow = combinedScale.get();
    scale.set(scaleNow);
    y.stop();
    const yNow = y.get();
    void Promise.all([
      animate(x, to.x, spring.sheet),
      animate(y, [yNow, to.y], spring.sheet),
      animate(scale, to.scale, spring.sheet),
    ]).then(closeViewer, closeViewer);
    closeTimer.current = window.setTimeout(closeViewer, 650);
  }, [session, obj, box, closeViewer, resetZoom, x, y, scale, combinedScale]);

  useEffect(() => {
    if (!present) return;
    const onKey = (event: KeyboardEvent): void => {
      const ui = useUi.getState();
      if (event.defaultPrevented || ui.viewer !== session || ui.dialog || ui.palette || ui.menu || more.open || extMenu.open) return;
      if (event.key === "Escape") {
        event.preventDefault();
        if (playerLocked) return;
        if (osFullscreen || document.fullscreenElement) return;
        if (effectiveWebFullscreen) { toggleWebFullscreen(); return; }
        close();
      }
      else if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || (event.target instanceof HTMLElement && event.target.isContentEditable)) return;
      else if (kind === "video") return;
      else if (event.key === "ArrowRight" && !(event.target instanceof HTMLMediaElement)) go(1);
      else if (event.key === "ArrowLeft" && !(event.target instanceof HTMLMediaElement)) go(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [present, session, close, go, more.open, extMenu.open, effectiveWebFullscreen, toggleWebFullscreen, osFullscreen, kind, playerLocked]);

  // Hide the chrome after a few idle seconds on media.
  const chromeTimer = useRef(0);
  const bumpChrome = useCallback((show: boolean) => {
    clearTimeout(chromeTimer.current);
    setChrome(show);
    if (show && media) {
      chromeTimer.current = window.setTimeout(() => setChrome(false), 3200);
    }
  }, [media]);
  useEffect(() => {
    if (!media) { clearTimeout(chromeTimer.current); setChrome(true); return; }
    bumpChrome(true);
    const onMove = (e: PointerEvent): void => { if (e.pointerType === "mouse") bumpChrome(true); };
    const onDown = (e: PointerEvent): void => { if (e.pointerType === "mouse" || kind !== "video") bumpChrome(true); };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerdown", onDown);
    return () => {
      clearTimeout(chromeTimer.current);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerdown", onDown);
    };
  }, [media, current, bumpChrome]);

  // Warm the 2 neighbours on both sides for instant gallery flipping.
  useEffect(() => {
    for (const offset of [1, 2, -1, -2]) {
      const near = files[current + offset];
      if (near && kindOf(near) === "image") { const img = new Image(); img.referrerPolicy = "no-referrer"; img.src = downloadUrl(join(dir, near.name), near); }
    }
  }, [current, files, dir]);

  // Pinch and wheel zoom for images.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ distance: number; zoom: number } | null>(null);
  const onPointerDown = (event: ReactPointerEvent): void => {
    if (kind !== "image") return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = { distance: Math.hypot(a.x - b.x, a.y - b.y), zoom: zoom.get() };
    }
  };
  const onPointerMove = (event: ReactPointerEvent): void => {
    if (!pointers.current.has(event.pointerId)) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pinch.current && pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const next = Math.min(6, Math.max(1, pinch.current.zoom * Math.hypot(a.x - b.x, a.y - b.y) / pinch.current.distance));
      zoom.set(next);
      setZoomed(next > 1.02);
    }
  };
  const onPointerUp = (event: ReactPointerEvent): void => {
    pointers.current.delete(event.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    if (zoom.get() <= 1.02) resetZoom();
  };
  const lastTap = useRef(0);
  const onTap = (event: ReactPointerEvent): void => {
    if (kind !== "image") return;
    const now = Date.now();
    if (now - lastTap.current < 300) {
      if (zoomed) resetZoom();
      else {
        const cx = event.clientX - (box.left + box.width / 2);
        const cy = event.clientY - (box.top + box.height / 2);
        animate(zoom, 2.5, spring.snappy); animate(panX, -cx * 1.5, spring.snappy); animate(panY, -cy * 1.5, spring.snappy);
        setZoomed(true);
      }
      lastTap.current = 0;
    } else lastTap.current = now;
  };
  const onWheel = (event: React.WheelEvent): void => {
    if (kind !== "image") return;
    const next = Math.min(6, Math.max(1, zoom.get() * (event.deltaY < 0 ? 1.15 : 1 / 1.15)));
    animate(zoom, next, spring.snappy);
    if (next <= 1.01) resetZoom(); else setZoomed(true);
  };

  // Wheel over the empty stage pages through files: one file per gesture. Each
  // wheel event during the cool-down extends it, so a trackpad fling or a fast
  // spin of the wheel moves one step, not ten.
  const wheel = useRef({ sum: 0, last: 0, lockUntil: 0 });
  const onStageWheel = (event: React.WheelEvent): void => {
    const now = performance.now();
    const state = wheel.current;
    const idle = now - state.last;
    state.last = now;
    if (now < state.lockUntil) { state.lockUntil = Math.max(state.lockUntil, now + 320); return; }
    if (idle > 320) state.sum = 0;
    const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
    state.sum += event.deltaMode === 1 ? delta * 40 : delta;
    if (Math.abs(state.sum) < 60) return;
    go(state.sum > 0 ? 1 : -1);
    state.sum = 0;
    state.lockUntil = now + 560;
  };

  const onDragEnd = (_: unknown, info: PanInfo): void => {
    if (zoomed) return;
    if (info.offset.y > 110 || info.velocity.y > 650) { close(); return; }
    if (info.offset.x < -70 || info.velocity.x < -500) go(1);
    else if (info.offset.x > 70 || info.velocity.x > 500) go(-1);
    animate(x, 0, spring.snappy);
    animate(y, 0, spring.snappy);
  };

  // 115 keeps its own transcodes; when provider is missing/unknown (e.g. cached list), still probe /api/ppeelist/video
  // which immediately returns empty qualities for non-115 storages.
  const cloudCapable = !list.data?.provider || list.data.provider === "unknown" || /115/.test(list.data.provider);
  const nextEpisode = useMemo<NextEpisode | undefined>(() => {
    const buildSidecarHints = (targetDir: string, targetObj: Obj, folderItems: Obj[], subFolderName?: string, subFolderItems?: Obj[]) => {
      const byName = new Map<string, Obj>(folderItems.map(item => [item.name, item]));
      if (subFolderName && subFolderItems) {
        for (const item of subFolderItems) byName.set(`${subFolderName}/${item.name}`, item);
      }
      const dirTracks = subtitlesFor(targetObj.name, folderItems);
      let subTracks = subFolderName && subFolderItems?.length ? subtitlesFor(targetObj.name, subFolderItems) : [];
      if (subFolderName && subFolderItems?.length && !subTracks.length && folderItems.filter(item => kindOf(item) === "video").length === 1) {
        subTracks = subtitlesFor(targetObj.name, [...subFolderItems, targetObj]);
      }
      const merged = [...dirTracks, ...subTracks.map(t => ({ ...t, name: `${subFolderName!}/${t.name}` }))];
      const sidecarSubUrls = merged.slice(0, 1).map(t => {
        const item = byName.get(t.name);
        const base = proxyUrl(join(targetDir, t.name), item ?? { sign: "" });
        const ver = item && (item.modified || item.size) ? `${item.size ?? 0}-${item.modified ?? ""}` : "";
        return ver ? `${base}${base.includes("?") ? "&" : "?"}v=${encodeURIComponent(ver)}` : base;
      });
      const stem = targetObj.name.replace(/\.[^.]+$/, "").toLowerCase();
      const xmlObj = folderItems.find(item => {
        if (item.is_dir || !/\.xml$/i.test(item.name)) return false;
        const itemStem = item.name.replace(/\.xml$/i, "").replace(/\.danmaku$/i, "").toLowerCase();
        return itemStem === stem || itemStem.startsWith(stem + ".");
      });
      return { sidecarSubUrls, sidecarXmlUrl: xmlObj ? proxyUrl(join(targetDir, xmlObj.name), xmlObj) : undefined };
    };
    if (nextVideo) {
      const nextPath = join(dir, nextVideo.name);
      const nextPw = passwordFor(dir);
      const hints = buildSidecarHints(dir, nextVideo, allFiles, subFolder?.name, (subDirList.data?.content ?? []).filter(item => !item.is_dir));
      return {
        key: nextPath,
        fileName: nextVideo.name,
        title: nextVideo.name.replace(/\.[^.]+$/, ""),
        thumb: nextVideo.thumb,
        play: () => { resetZoom(); setDirection(1); setCurrent(files.indexOf(nextVideo)); },
        prewarm: (signal?: AbortSignal, qualityPref?: string, provenHealthy?: boolean) => prewarmNextEpisode({
          path: nextPath,
          password: nextPw,
          qualityPref,
          thumb: nextVideo.thumb,
          cloudCapable,
          privateSpace: privateSession,
          sensitive: isSensitiveMedia || Boolean(nextPw),
          provenHealthy,
          ...hints,
          signal,
        }),
      };
    }
    if (nextSeasonFirstVideo && nextSeasonDir) {
      const nextPath = join(nextSeasonDir, nextSeasonFirstVideo.name);
      const nextPw = passwordFor(nextSeasonDir);
      const seasonItems = (nextSeasonList.data?.content ?? []).filter(item => !item.is_dir);
      const hints = buildSidecarHints(nextSeasonDir, nextSeasonFirstVideo, seasonItems);
      return {
        key: nextPath,
        fileName: nextSeasonFirstVideo.name,
        title: `第 ${curSeasonNum + 1} 季 · ${nextSeasonFirstVideo.name.replace(/\.[^.]+$/, "")}`,
        thumb: nextSeasonFirstVideo.thumb,
        play: () => { useUi.getState().openViewer(nextSeasonDir, nextSeasonFirstVideo.name, null); },
        prewarm: (signal?: AbortSignal, qualityPref?: string, provenHealthy?: boolean) => prewarmNextEpisode({
          path: nextPath,
          password: nextPw,
          qualityPref,
          thumb: nextSeasonFirstVideo.thumb,
          cloudCapable,
          privateSpace: privateSession,
          sensitive: isSensitiveMedia || Boolean(nextPw),
          provenHealthy,
          ...hints,
          signal,
        }),
      };
    }
    return undefined;
  }, [
    nextVideo, dir, allFiles, subFolder, subDirList.data, cloudCapable,
    privateSession, isSensitiveMedia, files, resetZoom, setCurrent,
    nextSeasonFirstVideo, nextSeasonDir, nextSeasonList.data, curSeasonNum,
  ]);

  if (!obj) {
    if (list.isError) return (
      <motion.div ref={layer} role="dialog" aria-modal="true" aria-label="文件预览" tabIndex={-1}
        className="fixed inset-0 z-60 grid place-items-center bg-scrim px-4 outline-none" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
        <div className="w-full max-w-sm rounded-[18px] bg-raised p-5 text-center hairline">
          <p role="alert" className="font-semibold">暂时无法读取文件所在的目录</p>
          <p className="mt-2 text-[13px] text-muted">还没有开始加载文件，可以先重试目录。</p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <button type="button" className="btn btn-primary" disabled={list.isFetching} onClick={() => void list.refetch()}>{list.isFetching ? "重试中…" : "重试"}</button>
            <button type="button" data-close-viewer className="btn btn-ghost" onClick={closeViewer}>关闭</button>
          </div>
        </div>
      </motion.div>
    );
    return (
      <motion.div ref={layer} role="dialog" aria-modal="true" aria-label="文件预览" tabIndex={-1}
        className="fixed inset-0 z-60 grid place-items-center bg-scrim outline-none" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
        <button type="button" data-close-viewer aria-label="关闭" onClick={closeViewer}
          className="absolute left-3 top-[max(0.6rem,env(safe-area-inset-top))] grid size-9 place-items-center rounded-full bg-white/10 text-white backdrop-blur-md transition-colors hover:bg-white/15 sm:left-5">
          <XIcon size={18} />
        </button>
        <span role="status" aria-label="正在读取文件目录" className="spin size-6 rounded-full border-2 border-line-strong border-t-ink" />
      </motion.div>
    );
  }

  const path = join(dir, obj.name);
  const src = downloadUrl(path, obj);
  const fallback = proxyUrl(path, obj);
  const externalTitle = obj.name.replace(/\.[^.]+$/, "");
  const externalSubUrl = subtitles?.tracks[0] ? absolute(subtitles.urlOf(subtitles.tracks[0].name)) : undefined;
  const setAspect = (value: number): void => {
    if (Number.isFinite(value) && value > 0 && Math.abs((aspects[obj.name] ?? 0) - value) > 0.01) setAspects(state => ({ ...state, [obj.name]: value }));
  };
  const draggable = !zoomed && kind !== "video" && kind !== "audio";
  const darkStage = media;
  const showHeader = (kind === "video" ? controlsShown : chrome) && !closing && !landscapeFull && !playerLocked && !osFullscreen;
  // Chrome over a dark stage is white; over the light scrim (documents) it follows the theme.
  const tone = darkStage
    ? { bar: "bg-gradient-to-b from-black/60 to-transparent text-white", text: "text-white", sub: "text-white/60", chip: "bg-white/10", hover: "hover:bg-white/15", danger: "text-[#ff8a7e]" }
    : { bar: "text-ink", text: "text-ink", sub: "text-muted", chip: "bg-raised hairline", hover: "hover:bg-[var(--hover)]", danger: "text-danger" };

  return (
    <motion.div ref={layer} tabIndex={-1} className="pointer-events-auto fixed inset-0 z-60 select-none overflow-hidden outline-none" role="dialog" aria-modal="true" aria-label={obj.name}
      initial={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.2 } }}>
      {/* Fade in and out on the wrapper; the drag-to-dismiss fade lives on the layer
          inside. One element doing both left the stage transparent until the next
          re-render whenever the open animation was skipped (Reduce Motion on iOS). */}
      <motion.div className="absolute inset-0" initial={{ opacity: 0 }} animate={{ opacity: closing ? 0 : 1 }} transition={{ duration: 0.35 }}
        onClick={() => { if (kind === "video" || kind === "audio" || isIso) return; close(); }}
        onWheel={event => { if (kind === "video" || kind === "audio" || isIso) return; onStageWheel(event); }}>
        <motion.div className={`absolute inset-0 ${darkStage ? "bg-stage-deep" : "bg-scrim backdrop-blur-xl"}`} style={{ opacity: scrim }} />
      </motion.div>

      {comicMode && kind === "image" && imageFiles.length > 1 ? (
        <div
          className="absolute inset-0 z-[1] overflow-y-auto px-0 pb-16 pt-16 sm:px-6"
          onClick={() => bumpChrome(!chrome)}
        >
          <div className="mx-auto flex max-w-[920px] flex-col items-center gap-1.5">
            {imageFiles.map(item => {
              const p = join(dir, item.name);
              return (
                <img
                  key={item.name}
                  src={downloadUrl(p, item)}
                  alt={item.name}
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  className="w-full max-w-full bg-black/20 object-contain"
                />
              );
            })}
          </div>
        </div>
      ) : (
      <AnimatePresence initial={false} custom={direction}>
        <motion.div
          key={obj.name}
          custom={direction}
          className={`absolute inset-0 ${landscapeFull ? "z-[30]" : ""}`}
          variants={{
            enter: (d: number) => ({ x: d * Math.min(vw * 0.6, 420), opacity: 0, scale: 0.92 }),
            center: { x: 0, opacity: 1, scale: 1 },
            exit: (d: number) => ({ x: -d * Math.min(vw * 0.6, 420), opacity: 0, scale: 0.92 }),
          }}
          initial="enter"
          animate="center"
          exit="exit"
          transition={spring.soft}
          style={{ pointerEvents: "none" }}
        >
          <motion.div
            className={`pointer-events-auto absolute overflow-hidden ${media && !landscapeFull && !effectiveWebFullscreen && !osFullscreen ? "rounded-[14px] max-sm:rounded-none [@media(max-height:499px)]:rounded-none" : ""}`}
            style={{ x, y, scale: combinedScale, touchAction: "none" }}
            animate={landscapeFull
              ? { left: (vw - vh) / 2, top: (vh - vw) / 2, width: vh, height: vw, rotate: 90 }
              : { left: box.left, top: box.top, width: box.width, height: box.height, rotate: 0 }}
            initial={false}
            transition={spring.soft}
            drag={landscapeFull ? false : draggable}
            dragDirectionLock
            dragElastic={0.9}
            dragMomentum={false}
            onDragEnd={onDragEnd}
            onPointerDown={event => { onPointerDown(event); onTap(event); }}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onWheel={onWheel}
          >
            {kind === "image" && <ImageView key={obj.name} src={src} fallback={fallback} thumb={obj.thumb} zoom={zoom} panX={panX} panY={panY} onAspect={setAspect} />}
            {kind === "video" && <VideoPlayer key={obj.name} path={path} src={src} subtitles={subtitles}
              danmakuContext={{ password: passwordFor(dir), sidecarXmlUrl }}
              miniReturn={obj.name === name && !isSensitiveMedia ? miniReturn : undefined}
              webFullscreen={effectiveWebFullscreen}
              onToggleWebFullscreen={toggleWebFullscreen}
              defaultLandscape={wantPhoneLandscape}
              onManualPortraitChange={setManualPortrait}
              fullscreenContainerRef={fullscreenContainerRef}
              onMinimize={!isSensitiveMedia && formFactor === "desktop" ? state => {
                useAudio.getState().stop();
                useMiniVideo.getState().start({
                  dir,
                  name: obj.name,
                  path,
                  title: obj.name.replace(/\.[^.]+$/, ""),
                  src,
                  fallback,
                  thumb: obj.thumb,
                  password: passwordFor(dir),
                  cloudCapable,
                  subtitles,
                  sidecarXmlUrl,
                  nextPrewarm: !isSensitiveMedia && nextEpisode?.prewarm
                    ? { key: nextEpisode.key || nextEpisode.title, prewarm: nextEpisode.prewarm }
                    : undefined,
                  ...state,
                });
                closeViewer();
              } : undefined}
              onClose={close}
              onUserActivity={() => bumpChrome(true)}
              playlist={videoFiles.length > 1 ? {
                items: videoFiles.map(v => ({ name: v.name, title: v.name.replace(/\.[^.]+$/, ""), size: v.size })),
                current: obj.name,
                onSelect: pickedName => {
                  const idx = files.findIndex(f => f.name === pickedName);
                  if (idx >= 0 && idx !== current) { resetZoom(); setDirection(idx > current ? 1 : -1); setCurrent(idx); }
                },
              } : undefined}
              onLandscapeChange={setLandscapeFull}
              onControlsChange={setControlsShown}
              onLockedChange={setPlayerLocked}
              onToggleChrome={() => bumpChrome(!chrome)}
              onSearchSubtitles={canSearchSubtitles ? () => openDialog({ kind: "subtitle-search", path }) : undefined}
              onUploadSubtitle={canWriteFolder ? async (filename, content, replaceExisting = false) => {
                const res = await onlineSubtitles.upload(path, passwordFor(dir), filename, content, replaceExisting);
                preferSubtitle(res.name);
                void list.refetch();
                return res.name;
              } : undefined}
              meta={{ title: obj.name.replace(/\.[^.]+$/, ""), artist: dir.split("/").pop() || undefined, artwork: obj.thumb || undefined }}
              next={nextEpisode} fallback={fallback} thumb={obj.thumb} chrome={chrome} onAspect={setAspect} cloud={cloudCapable ? loadCloudVideo : undefined} onDownload={() => actions.download(dir, obj)} onCopy={() => void actions.copyLinks(dir, [obj])} />}
            {kind === "audio" && <AudioView dir={dir} obj={obj} src={src} onMinimize={() => closeViewer()} />}
            {(kind === "text" || kind === "code" || kind === "markdown") && <TextView obj={obj} url={fallback} kind={kind} />}
            {isIso && <IsoDiscView obj={obj} dir={dir} src={src} preferredExt={preferredExt}
              onPickExt={label => { savePreferredExternal(label); setPreferredExt(label); }}
              onFindMkv={resourceRoot.enabled ? q => {
                closeViewer();
                openDialog({ kind: "resources", query: q, base: resourceRoot.folder });
              } : undefined} />}
            {!isIso && kind === "archive" && can(me, Perm.ReadArchives) && <ArchiveView dir={dir} obj={obj} />}
            {!isIso && !media && kind !== "audio" && kind !== "text" && kind !== "code" && kind !== "markdown" && !(kind === "archive" && can(me, Perm.ReadArchives)) && <OtherView obj={obj} dir={dir} />}
          </motion.div>
        </motion.div>
      </AnimatePresence>
      )}

      {zoomed && kind === "image" && (
        <motion.div className="absolute inset-0 z-[1]" style={{ cursor: "grab" }}
          drag dragMomentum
          onDrag={(_, info) => { panX.set(panX.get() + info.delta.x); panY.set(panY.get() + info.delta.y); }}
          onPointerDown={onTap}
          onWheel={onWheel}
          dragConstraints={{ left: 0, right: 0, top: 0, bottom: 0 }}
          dragElastic={0}
        />
      )}

      <motion.header
        className={`absolute inset-x-0 top-0 z-[2] flex items-center gap-2 ${tone.bar} px-3 pb-8 pt-[max(0.6rem,env(safe-area-inset-top))] ${tone.text} sm:px-5`}
        initial={{ opacity: 0, y: -16 }}
        animate={{ opacity: showHeader ? 1 : 0, y: showHeader ? 0 : -16 }}
        transition={spring.snappy}
        style={{ pointerEvents: showHeader ? "auto" : "none" }}
      >
        <button type="button" data-close-viewer className={`grid size-9 place-items-center rounded-full touch:size-10 ${tone.chip} backdrop-blur-md transition-transform ${tone.hover} active:scale-90`} onClick={close} aria-label="关闭"><XIcon size={18} /></button>
        <div className="min-w-0 flex-1 px-1">
          <p className="truncate text-[14px] font-medium">{obj.name}</p>
          <p className={`truncate text-[12px] ${tone.sub} tabular`}>{!privateSession && <>{current + 1} / {files.length}，</>}{formatBytes(obj.size)}{extname(obj.name) ? `，${extname(obj.name).toUpperCase()}` : ""}</p>
        </div>
        {kind === "image" && imageFiles.length > 1 && (
          <button className={`grid size-9 place-items-center rounded-full touch:size-10 ${comicMode ? "bg-accent text-accent-ink" : tone.hover}`}
            aria-label={comicMode ? "退出长图模式" : "长图/漫画模式"} title={comicMode ? "退出长图模式" : "长图/漫画模式"}
            onClick={() => { resetZoom(); setComicMode(m => !m); }}>
            <RowsIcon size={18} />
          </button>
        )}
        {(kind === "video" || isIso) && (() => {
          const sortedPlayers = sortExternalPlayers(externalPlayers(absolute(src), externalSubUrl, externalTitle), preferredExt);
          const primary = preferredExt ? sortedPlayers.find(p => p.label === preferredExt) : undefined;
          return (
            <div className="flex shrink-0 items-center">
              {primary && (
                <a
                  href={primary.href}
                  onClick={() => { savePreferredExternal(primary.label); setPreferredExt(primary.label); }}
                  title={`直接用 ${primary.label} 打开`}
                  className={`hidden h-8 items-center gap-1.5 rounded-l-full pl-3 pr-2 text-[12px] font-medium transition-colors sm:inline-flex ${tone.chip} ${tone.hover}`}
                >
                  <MonitorPlayIcon size={15} className="text-accent" />
                  <span>{primary.label}</span>
                </a>
              )}
              <button
                className={`grid place-items-center transition-colors ${primary ? `size-9 rounded-full sm:h-8 sm:w-7 sm:rounded-l-none sm:rounded-r-full ${tone.chip} ${tone.hover}` : `size-9 rounded-full touch:size-10 ${tone.hover}`}`}
                aria-label="外部播放器打开"
                title={primary ? `切换外部播放器（常用：${primary.label}）` : "外部播放器打开（Infuse / SenPlayer / VidHub / IINA）"}
                onClick={e => { const r = e.currentTarget.getBoundingClientRect(); setExtMenu({ open: true, x: r.right, y: r.bottom + 6 }); }}
              >
                {primary ? (
                  <>
                    <MonitorPlayIcon size={18} className="sm:hidden" />
                    <CaretDownIcon size={13} className="max-sm:hidden" />
                  </>
                ) : <MonitorPlayIcon size={18} />}
              </button>
            </div>
          );
        })()}
        {kind === "image" && !mobile && !comicMode && (
          <button className={`grid size-9 place-items-center rounded-full touch:size-10 ${tone.hover}`} aria-label={zoomed ? "缩小" : "放大"}
            onClick={() => { if (zoomed) resetZoom(); else { animate(zoom, 2, spring.snappy); setZoomed(true); } }}>
            {zoomed ? <MagnifyingGlassMinusIcon size={18} /> : <MagnifyingGlassPlusIcon size={18} />}
          </button>
        )}
        <a className={`${kind === "video" ? "max-sm:hidden" : ""} grid size-9 place-items-center rounded-full touch:size-10 ${tone.hover}`} href={src} target="_blank" rel="noreferrer" aria-label="新标签页打开"><ArrowSquareOutIcon size={18} /></a>
        <button className={`${kind === "video" ? "max-sm:hidden" : ""} grid size-9 place-items-center rounded-full touch:size-10 ${tone.hover}`} onClick={() => actions.download(dir, obj)} aria-label="下载"><DownloadSimpleIcon size={18} /></button>
        <button className={`${kind === "video" ? "max-sm:hidden" : ""} grid size-9 place-items-center rounded-full touch:size-10 ${tone.hover}`} onClick={() => void actions.copyLinks(dir, [obj])} aria-label="复制链接"><LinkIcon size={18} /></button>
        {can(me, Perm.Share) && (
          <button className={`grid size-9 place-items-center rounded-full touch:size-10 ${tone.hover} max-sm:hidden`} onClick={() => openDialog({ kind: "share", dir, names: [obj.name] })} aria-label="分享"><ShareNetworkIcon size={18} /></button>
        )}
        <button className={`grid size-9 place-items-center rounded-full touch:size-10 ${tone.hover} max-sm:hidden`} onClick={() => openDialog({ kind: "info", dir, obj })} aria-label="属性"><InfoIcon size={18} /></button>
        <button className={`grid size-9 place-items-center rounded-full touch:size-10 ${tone.hover} sm:hidden`} aria-label="更多"
          onClick={e => { const r = e.currentTarget.getBoundingClientRect(); setMore({ open: true, x: r.right, y: r.bottom + 6 }); }}><DotsThreeIcon size={20} weight="bold" /></button>
        {can(me, Perm.Remove) && (
          <button className={`grid size-9 place-items-center rounded-full touch:size-10 ${tone.danger} ${tone.hover} max-sm:hidden`} aria-label="删除"
            onClick={() => openDialog({ kind: "delete", dir, names: [obj.name] })}><TrashIcon size={18} /></button>
        )}
      </motion.header>

      {!mobile && kind !== "video" && files.length > 1 && !comicMode && !playerLocked && (
        <>
          {[-1, 1].map(delta => (
            <motion.button key={delta}
              className={`absolute top-1/2 z-[2] grid size-11 -translate-y-1/2 place-items-center rounded-full ${tone.chip} ${tone.text} backdrop-blur-md ${tone.hover} ${delta < 0 ? "left-4" : "right-4"}`}
              animate={{ opacity: chrome && !closing ? (files[current + delta] ? 1 : 0.25) : 0, x: chrome ? 0 : delta * 12 }}
              whileTap={{ scale: 0.88 }}
              onClick={() => go(delta)} aria-label={delta < 0 ? "上一个" : "下一个"}>
              {delta < 0 ? <CaretLeftIcon size={20} /> : <CaretRightIcon size={20} />}
            </motion.button>
          ))}
        </>
      )}

      <Menu open={extMenu.open} tone={darkStage ? "dark" : "theme"} x={extMenu.x} y={extMenu.y} onClose={() => setExtMenu(s => ({ ...s, open: false }))} entries={[
        { heading: `已识别 ${detectClientOS().label} 播放器` },
        ...sortExternalPlayers(externalPlayers(absolute(src), externalSubUrl, externalTitle), preferredExt).map(p => ({
          label: p.label === preferredExt ? `${p.label}（常用）` : p.label,
          icon: <MonitorPlayIcon size={15} />,
          run: () => {
            savePreferredExternal(p.label);
            setPreferredExt(p.label);
            window.location.href = p.href;
          },
        })),
        "divider" as const,
        { label: "下载 .m3u 播放文件", icon: <DownloadSimpleIcon size={15} />, run: () => downloadM3uPlaylist(obj.name, absolute(src)) },
        { label: "复制直链地址", icon: <LinkIcon size={15} />, run: () => void actions.copyLinks(dir, [obj]) },
      ]} />

      <Menu open={more.open} tone={darkStage ? "dark" : "theme"} x={more.x} y={more.y} onClose={() => setMore(s => ({ ...s, open: false }))} entries={[
        { heading: obj.name },
        ...(kind === "video" || isIso ? [{ label: "外部播放器打开", icon: <MonitorPlayIcon size={15} />, run: () => setExtMenu({ open: true, x: more.x, y: more.y }) }] : []),
        ...(kind === "image" && imageFiles.length > 1 ? [{ label: comicMode ? "退出长图模式" : "长图/漫画模式", icon: <RowsIcon size={15} />, run: () => { resetZoom(); setComicMode(m => !m); } }] : []),
        ...(kind === "video" ? [
          { label: "下载", icon: <DownloadSimpleIcon size={15} />, run: () => actions.download(dir, obj) },
          { label: "复制链接", icon: <LinkIcon size={15} />, run: () => void actions.copyLinks(dir, [obj]) },
        ] : []),
        { label: "属性", icon: <InfoIcon size={15} />, run: () => openDialog({ kind: "info", dir, obj }) },
        { label: "在新标签页打开", icon: <ArrowSquareOutIcon size={15} />, run: () => { window.open(src, "_blank", "noopener"); } },
        ...(can(me, Perm.Share) ? [{ label: "分享", icon: <ShareNetworkIcon size={15} />, run: () => openDialog({ kind: "share", dir, names: [obj.name] }) }] : []),
        ...(can(me, Perm.Remove) ? ["divider" as const, { label: "删除", icon: <TrashIcon size={15} />, danger: true, run: () => openDialog({ kind: "delete", dir, names: [obj.name] }) }] : []),
      ]} />

      {strip && !landscapeFull && !comicMode && !playerLocked && (
        <motion.footer className="absolute inset-x-0 bottom-0 z-[2] flex justify-center bg-gradient-to-t from-black/60 to-transparent pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-6"
          initial={{ opacity: 0, y: 20 }} animate={{ opacity: chrome && !closing ? 1 : 0, y: chrome && !closing ? 0 : 20 }} transition={spring.snappy}
          style={{ pointerEvents: chrome ? "auto" : "none" }}>
          <Strip items={gallery} current={gallery.indexOf(obj)} onPick={pick => {
            const index = files.indexOf(gallery[pick]);
            if (index >= 0 && index !== current) { resetZoom(); setDirection(index > current ? 1 : -1); setCurrent(index); }
          }} />
        </motion.footer>
      )}
    </motion.div>
  );
}

export function Viewer() {
  const viewer = useUi(state => state.viewer);
  const generation = useRef({ viewer, number: 0 });
  const fullscreenShellRef = useRef<HTMLDivElement>(null);
  if (generation.current.viewer !== viewer) generation.current = { viewer, number: generation.current.number + 1 };
  useEffect(() => {
    const closePipIfOpen = () => {
      const pipWin = (window as Window & { documentPictureInPicture?: { window: Window | null } }).documentPictureInPicture?.window;
      if (pipWin && !pipWin.closed) {
        try { pipWin.close(); } catch { /* ignore */ }
      }
    };
    if (!viewer) {
      const shell = fullscreenShellRef.current;
      const fs = document.fullscreenElement;
      if (fs && shell && (fs === shell || shell.contains(fs))) {
        void document.exitFullscreen().catch(() => undefined);
      }
      closePipIfOpen();
    }
    return () => {
      closePipIfOpen();
    };
  }, [viewer]);
  return createPortal(
    <div ref={fullscreenShellRef} className="pointer-events-none fixed inset-0 z-60">
      <AnimatePresence>{viewer && <ViewerBody key={generation.current.number} session={viewer} fullscreenContainerRef={fullscreenShellRef} />}</AnimatePresence>
    </div>,
    document.body,
  );
}
