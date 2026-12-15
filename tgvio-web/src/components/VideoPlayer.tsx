import { danmakuApi, type DanmakuComment, type DanmakuMatch } from "../api/danmaku";
import { computeDanmakuHeatmap, parseDanmakuFile, type DanmakuHeatmap } from "../lib/danmaku";
import { DanmakuLayer, DanmakuMenu, DanmakuSendBox } from "./Danmaku";
import { PlaybackDiagnostics, usePlaybackClock } from "./PlaybackDiagnostics";
import { bufferAhead, preloadLevel } from "../lib/playbackHealth";
import { PrivateCinema, MovieQueue } from "./PrivateCinema";
import { ShortPreview } from "./ShortPreview";
import { ListBulletsIcon, XIcon } from "@phosphor-icons/react";
import { privatePlaybackItem, savePrivatePosition, updatePrivateItem } from "../lib/privatePlayback";
import "../styles/playback.css";
import {
  ArrowCounterClockwiseIcon, ArrowClockwiseIcon, BookmarkSimpleIcon, CameraIcon, CaretLeftIcon, CheckIcon, CornersInIcon, CornersOutIcon, FastForwardIcon, FlipHorizontalIcon, FrameCornersIcon, LockOpenIcon, LockSimpleIcon, MoonIcon, PauseIcon, PictureInPictureIcon, PlayIcon, RepeatIcon, ScreencastIcon, SkipForwardIcon, SlidersHorizontalIcon, SpeakerHighIcon, SpeakerLowIcon, SpeakerSlashIcon, SunDimIcon, SunIcon,
} from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { useContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { adult, adultImageSrc, getAdultToken, privateProgressSignal, consumeSeekTarget, isAdultPath, type AdultBookmark } from "../api/adult";
import { videoStoryboard, videoStreams, type CloudQuality, type CloudVideo, type EmbeddedSubStream, type VideoStoryboard } from "../api/fs";
import { hasExplicitPassword } from "../hooks/useDir";
import { useCanHover, useIsCoarsePointer, useIsMobile } from "../hooks/useMedia";
import { useCast, useMediaSession, type SessionMeta } from "../hooks/useMediaSession";
import { useWakeLock } from "../hooks/useWakeLock";
import { apiBase } from "../lib/config";
import { createOptimizedHls, getCachedHls, preloadHlsModule, qualityShortSide } from "../lib/hlsPrewarm";
import { buildExternalPlayers } from "../lib/externalPlayers";
import { absolute } from "../lib/links";
import { spring } from "../lib/motion";
import {
  LONG_SPEEDS, QUALITY_KEY, clearVideoSubDelay, loadDanmakuDelay, loadDanmakuPrefs, loadFit, loadSessionBrightness, loadSideGestures, loadSkipIntro, loadSkipOutro, loadSound, loadSpeed, loadSubStyle, loadVideoSubDelay, mapRotatedDelta, nearestPreviewFrame, saveDanmakuDelay, saveDanmakuPrefs, saveFit, saveSessionBrightness, saveSideGestures, saveSkipIntro, saveSkipOutro, saveSound, saveSpeed, saveSubDelay, saveSubStyle, swipeSeekSeconds, type DanmakuPrefs, type PreviewFrame, type SubtitleStyle, type VideoFit,
} from "../lib/playerPrefs";
import { formatClock, resumeAt, saveProgress, watched } from "../lib/progress";
import { decodeSubtitle, rememberSubtitleTrack, rememberedSubtitleTrack, setSubtitlesOff, shiftSubtitleContent, subtitlesOff, takePreferred, type SubtitleTrack } from "../lib/subtitles";
import { useUi } from "../stores/ui";
import { NextUp, type NextEpisode } from "./NextUp";
import { SubtitleLayer, SubtitleMenu, TranscriptDrawer } from "./Subtitles";

/**
 * The video player inside the viewer: its own controls (scrubber with buffered
 * ranges, bookmark markers, and hover/drag time preview, volume, persistent speed,
 * picture in picture, full screen, swipe-to-seek, fill/mirror/sleep timer),
 * keyboard and double-tap seeking, resume, and honest states for the slow and
 * the unplayable.
 */

/** Hand-off links for players that take a URL, per platform. */
export function externalPlayers(url: string, subUrl?: string, title?: string): { label: string; href: string }[] {
  return buildExternalPlayers({ streamUrl: url, subUrl, title }).filter(p => p.kind !== "connector");
}

type Phase = "loading" | "ready" | "blocked" | "failed";
type SleepMode = "off" | "episode" | 15 | 30 | 60;
// null means this session has not yet obtained a media position; 0 may be an
// intentional seek to the start. Only a real position overrides initial resume.
type PlaybackCheckpoint = { time: number | null; paused: boolean };
const CLOUD_LOOKUP_LIMIT_MS = 10_000;
type PlaybackRecovery = {
  checkpoint: PlaybackCheckpoint | null;
  request: AbortController | null;
  queued: boolean;
  restoring: boolean;
  attempted: boolean;
  waitForNetwork: boolean;
};
function cancelRefresh(recovery: PlaybackRecovery): void {
  const request = recovery.request;
  recovery.request = null;
  request?.abort();
}
type Source = { kind: "origin" } | { kind: "abr"; seed: CloudQuality } | { kind: "cloud"; quality: CloudQuality };

/** The cloud version that plays everywhere without eating bandwidth: 1080P or the nearest below. */
function bestCloud(qualities: CloudQuality[]): CloudQuality {
  const sorted = [...qualities].sort((a, b) => qualityShortSide(b) - qualityShortSide(a));
  return sorted.find(q => qualityShortSide(q) > 0 && qualityShortSide(q) <= 1080) ?? sorted[sorted.length - 1];
}

function firstSource(info: CloudVideo | null): Source {
  let preferred = "";
  try { preferred = localStorage.getItem(QUALITY_KEY) ?? ""; } catch { /* ignore */ }
  if (!info || preferred === "origin") return { kind: "origin" };
  if (!preferred || preferred === "auto") {
    const abrCandidates = info.qualities.filter(q => qualityShortSide(q) <= 1080);
    if (abrCandidates.length > 1) return { kind: "abr", seed: bestCloud(info.qualities) };
  }
  return { kind: "cloud", quality: info.qualities.find(q => q.name === preferred) ?? bestCloud(info.qualities) };
}

function IconButton({ label, onClick, children, active = false }: { label: string; onClick: () => void; children: React.ReactNode; active?: boolean }) {
  return (
    <motion.button type="button" aria-label={label} title={label} onClick={onClick} whileTap={{ scale: 0.86 }}
      className={`relative grid size-8 shrink-0 place-items-center rounded-full transition-colors sm:size-9 sm:touch:size-11 hover:bg-white/12 ${active ? "text-accent" : "text-white"}`}>
      {children}
    </motion.button>
  );
}

/** Renders a pre-decoded storyboard thumbnail (either a sprite tile slice or a single frame image). */
function PreviewThumb({ frame, className }: { frame: PreviewFrame; className: string }) {
  if (frame.sprite) {
    const { cols, rows, col, row } = frame.sprite;
    const posX = cols > 1 ? (col / (cols - 1)) * 100 : 0;
    const posY = rows > 1 ? (row / (rows - 1)) * 100 : 0;
    return (
      <div
        role="img"
        aria-label="预览缩略图"
        data-testid="scrub-preview-thumb"
        className={`bg-black/50 ${className}`}
        style={{
          backgroundImage: `url("${frame.url}")`,
          backgroundSize: `${cols * 100}% ${rows * 100}%`,
          backgroundPosition: `${posX}% ${posY}%`,
          backgroundRepeat: "no-repeat",
        }}
      />
    );
  }
  return <img src={frame.url} alt="" data-testid="scrub-preview-thumb" className={className} />;
}

/** A big icon that pops in the centre and fades, like a tap acknowledgement. */
function Flash({ flash }: { flash: { id: number; kind: "play" | "pause" } | null }) {
  return (
    <AnimatePresence>
      {flash && (
        <motion.span key={flash.id} className="pointer-events-none absolute left-1/2 top-1/2 -ml-9 -mt-9 grid size-18 place-items-center rounded-full bg-black/45 text-white backdrop-blur-md"
          initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 1.35, opacity: 0 }} transition={{ duration: 0.38, ease: [0.16, 1, 0.3, 1] }}>
          {flash.kind === "play" ? <PlayIcon size={30} weight="fill" className="translate-x-0.5" /> : <PauseIcon size={30} weight="fill" />}
        </motion.span>
      )}
    </AnimatePresence>
  );
}

function Scrubber({ video, time, duration, buffered, bookmarks, previewFrames = [], heatmap = null, loopRange, rotated = false, onSeek, onScrub, onPreview }: {
  video: HTMLVideoElement | null;
  time: number;
  duration: number;
  buffered: [number, number][];
  bookmarks: AdultBookmark[];
  previewFrames?: PreviewFrame[];
  heatmap?: DanmakuHeatmap | null;
  loopRange?: { a: number | null; b: number | null };
  rotated?: boolean;
  onSeek: (time: number) => void;
  onScrub: (active: boolean) => void;
  onPreview: (time: number | null) => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const at = (event: ReactPointerEvent): number => {
    const rect = track.current!.getBoundingClientRect();
    const ratio = rotated
      ? (event.clientY - rect.top) / rect.height
      : (event.clientX - rect.left) / rect.width;
    return Math.min(1, Math.max(0, ratio));
  };
  const shown = drag ?? (duration ? time / duration : 0);
  const tip = drag ?? hover;
  const hoverTarget = tip !== null && duration > 0 ? tip * duration : 0;
  const hoverFrame = tip !== null && drag === null && duration > 0 ? nearestPreviewFrame(previewFrames, hoverTarget) : null;
  const peakAtHover = tip !== null && heatmap
    ? (heatmap.values[Math.min(heatmap.values.length - 1, Math.max(0, Math.floor(tip * heatmap.values.length)))] ?? 0) >= 0.85
    : false;
  const heatmapClipId = "dm-hm-clip";
  const loopStart = loopRange?.a !== null && loopRange?.a !== undefined && duration > 0 ? Math.min(100, Math.max(0, (loopRange.a / duration) * 100)) : null;
  const loopEnd = loopRange?.b !== null && loopRange?.b !== undefined && duration > 0 ? Math.min(100, Math.max(0, (loopRange.b / duration) * 100)) : null;
  return (
    <div
      ref={track}
      className="group/scrub relative flex h-6 cursor-pointer touch-none items-center"
      role="slider" aria-label="进度" aria-keyshortcuts="ArrowLeft ArrowRight Home End" aria-valuemin={0} aria-valuemax={Math.round(duration)} aria-valuenow={Math.round(time)} tabIndex={0}
      aria-valuetext={formatClock(time) + " / " + formatClock(duration)}
      onPointerDown={event => {
        if (!duration) return;
        try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch { /* ignore */ }
        const v = at(event);
        setDrag(v);
        onScrub(true);
        onPreview(v * duration);
      }}
      onPointerMove={event => {
        const value = at(event);
        if (event.pointerType === "mouse") setHover(value);
        if (drag !== null) {
          setDrag(value);
          onPreview(value * duration);
        }
      }}
      onPointerUp={event => {
        if (event.pointerType !== "mouse") setHover(null);
        if (drag !== null) {
          onSeek(at(event) * duration);
          setDrag(null);
          onScrub(false);
          onPreview(null);
        }
      }}
      onPointerCancel={() => { setHover(null); setDrag(null); onScrub(false); onPreview(null); }}
      onPointerLeave={() => setHover(null)}
    >
      {heatmap && tip !== null && (
        <svg viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden
          className="pointer-events-none absolute inset-x-0 bottom-[14px] h-6 w-full overflow-visible">
          <defs>
            <clipPath id={heatmapClipId}>
              <rect x="0" y="0" width={Math.max(0, Math.min(100, shown * 100))} height="24" />
            </clipPath>
          </defs>
          <path d={heatmap.fillPath} fill="rgb(255 255 255 / 0.14)" />
          <path d={heatmap.linePath} fill="none" stroke="rgb(255 255 255 / 0.34)" strokeWidth="0.65" vectorEffect="non-scaling-stroke" />
          <g clipPath={`url(#${heatmapClipId})`}>
            <path d={heatmap.fillPath} fill="rgb(196 236 92 / 0.28)" />
            <path d={heatmap.linePath} fill="none" stroke="var(--accent)" strokeWidth="0.9" vectorEffect="non-scaling-stroke" />
          </g>
        </svg>
      )}
      <div className={`relative w-full overflow-hidden rounded-full bg-white/18 transition-[height] duration-200 ${drag !== null ? "h-[6px]" : "h-[3px] group-hover/scrub:h-[5px]"}`}>
        {duration > 0 && buffered.map(([start, end], index) => (
          <span key={index} className="absolute inset-y-0 bg-white/30" style={{ left: `${start / duration * 100}%`, width: `${(end - start) / duration * 100}%` }} />
        ))}
        {!duration && video && <span className="scrub-wait absolute inset-y-0 w-1/3 bg-gradient-to-r from-transparent via-white/45 to-transparent" />}
        <span className="absolute inset-y-0 left-0 origin-left bg-accent" style={{ width: "100%", transform: `scaleX(${shown})` }} />
        {loopStart !== null && loopEnd !== null && loopEnd > loopStart && (
          <span className="absolute inset-y-0 bg-white/75" style={{ left: `${loopStart}%`, width: `${loopEnd - loopStart}%` }} />
        )}
      </div>
      {/* A-B loop ticks */}
      {loopStart !== null && (
        <span className="pointer-events-none absolute top-1/2 z-[1] h-3 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow" style={{ left: `${loopStart}%` }} />
      )}
      {loopEnd !== null && (
        <span className="pointer-events-none absolute top-1/2 z-[1] h-3 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow" style={{ left: `${loopEnd}%` }} />
      )}
      {/* Saved bookmark ticks */}
      {duration > 0 && bookmarks.map(bm => {
        const left = Math.min(100, Math.max(0, (bm.at / duration) * 100));
        return (
          <button
            key={bm.at}
            type="button"
            title={`跳转书签 ${bm.label || formatClock(bm.at)}`}
            aria-label={`跳转书签 ${bm.label || formatClock(bm.at)}`}
            onPointerDown={e => e.stopPropagation()}
            onClick={e => { e.stopPropagation(); onSeek(bm.at); }}
            style={{ left: `${left}%` }}
            className="absolute top-1/2 z-[1] size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white ring-2 ring-black/60 transition-transform hover:scale-150 hover:bg-accent"
          />
        );
      })}
      {duration > 0 && (
        <span className={`pointer-events-none absolute top-1/2 player-head size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent shadow-[0_0_0_4px_rgb(196_236_92/0.25)] transition-transform duration-200 ${drag !== null ? "scale-115" : "scale-0 group-hover/scrub:scale-100"}`}
          style={{ left: `${shown * 100}%` }} />
      )}
      <AnimatePresence>
        {tip !== null && drag === null && duration > 0 && (
          hoverFrame ? (
            <motion.div
              className="pointer-events-none absolute bottom-7 -translate-x-1/2 overflow-hidden rounded-[10px] bg-black/85 p-1 text-center backdrop-blur-xl"
              style={{
                left: `${Math.min(86, Math.max(14, tip * 100))}%`,
                boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.16), 0 12px 28px -8px rgb(0 0 0 / 0.7)",
              }}
              initial={{ opacity: 0, y: 6, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.12 }}
            >
              <PreviewThumb frame={hoverFrame} className="h-[90px] w-[160px] rounded-[7px] object-cover" />
              <div className="mt-1 flex items-center justify-center gap-1.5">
                <span className="font-mono text-[11px] font-medium text-white tabular">{formatClock(hoverTarget)}</span>
                {peakAtHover && <span className="rounded bg-accent px-1 py-px text-[9.5px] font-semibold text-accent-ink">高能</span>}
              </div>
            </motion.div>
          ) : (
            <motion.span className="pointer-events-none absolute bottom-7 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-md bg-black/75 px-2 py-1 font-mono text-[11.5px] text-white backdrop-blur-md tabular"
              style={{ left: `${Math.min(95, Math.max(5, tip * 100))}%` }} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.12 }}>
              {formatClock(hoverTarget)}
              {peakAtHover && <span className="rounded bg-accent px-1 py-px text-[9.5px] font-semibold text-accent-ink">高能</span>}
            </motion.span>
          )
        )}
      </AnimatePresence>
    </div>
  );
}

// Moving on to the next episode replaces the player; a fullscreen one asks the next to go fullscreen too.
let carryFullscreen = false;

type VideoPlayerProps = {
  path: string;
  onLandscapeChange?: (on: boolean) => void;
  onControlsChange?: (shown: boolean) => void;
  onLockedChange?: (locked: boolean) => void;
  onToggleChrome?: () => void;
  /** What the lock screen and notifications show. */
  meta?: SessionMeta;
  /** Subtitle files beside the video and how to read one. */
  subtitles?: { tracks: SubtitleTrack[]; urlOf: (name: string) => string };
  /** The next episode of the folder, offered when this one ends. */
  next?: NextEpisode;
  /** Open the online subtitle search for this video. */
  onSearchSubtitles?: () => void;
  /** Upload a locally picked or calibrated subtitle beside the video on 115; absent on read-only folders. */
  onUploadSubtitle?: (filename: string, content: string, replaceExisting?: boolean) => Promise<string>;
  /** Asks for the drive's own transcodes (115); absent for other storages. */
  cloud?: (signal?: AbortSignal) => Promise<CloudVideo>;
  src: string;
  fallback: string;
  thumb: string;
  /** Whether the surrounding chrome is showing; omit to let the player track activity itself. */
  chrome?: boolean;
  onAspect?: (aspect: number) => void;
  /** Whether the viewer is in browser-window fullscreen (网页全屏). */
  webFullscreen?: boolean;
  onToggleWebFullscreen?: () => void;
  /** Default to rotated landscape on portrait phones (ordinary media library only). */
  defaultLandscape?: boolean;
  onManualPortraitChange?: (manualPortrait: boolean) => void;
  /** Close the outer viewer directly from rotated landscape top bar. */
  onClose?: () => void;
  /** Reset the outer viewer chrome idle timer on control bar interaction. */
  onUserActivity?: () => void;
  /** Sibling video playlist for in-player 选集 drawer. */
  playlist?: {
    items: Array<{ name: string; title: string; size: number }>;
    current: string;
    onSelect: (name: string) => void;
  };
  /** Danmaku context (folder password + optional same-folder .xml file). */
  danmakuContext?: { password?: string; sidecarXmlUrl?: string };
  onDownload: () => void;
  onCopy: () => void;
};

export function VideoPlayer(props: VideoPlayerProps) {
  return <VideoSession key={props.path} {...props} />;
}

function VideoSession({ path, src, fallback, thumb, chrome, cloud, subtitles, danmakuContext, next: directoryNext, onSearchSubtitles, onUploadSubtitle, meta, onAspect, onDownload, onCopy, onLandscapeChange, onLockedChange, onControlsChange, onToggleChrome, webFullscreen = false, onToggleWebFullscreen, defaultLandscape = false, onManualPortraitChange, onClose, onUserActivity, playlist }: VideoPlayerProps) {
  const cinema = useContext(PrivateCinema);
  const privateSession = !!cinema;
  const incognito = !!cinema?.incognito;
  // Keep the signal from the opening session. Locking revokes it before
  // the viewer unmounts, even if a different session is already active.
  const writeSignal = useMemo(() => privateProgressSignal(), [path, incognito]);
  const next = cinema ? cinema.next : directoryNext;
  const [queueOpen,setQueueOpen] = useState(false);
  const [brightness, setBrightness] = useState(loadSessionBrightness);
  const [sideGestures, setSideGestures] = useState(loadSideGestures);
  const [brightnessHud, setBrightnessHud] = useState<number | null>(null);
  const brightnessHudTimerRef = useRef(0);
  const privacyPause = useRef(privateSession && document.hidden);
  const [hidden,setHidden] = useState(privacyPause.current);
  const root = useRef<HTMLDivElement>(null);
  const dock = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLVideoElement>(null);
  const clock = usePlaybackClock(ref, path);
  const isMobile = useIsMobile();
  const canHover = useCanHover();
  const coarsePointer = useIsCoarsePointer();
  const [url, setUrl] = useState(src);
  const [phase, setPhase] = useState<Phase>("loading");
  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(true);
  const [seeking, setSeeking] = useState(false);
  const seekStartedAtRef = useRef(0);
  const [remaining, setRemaining] = useState(false);
  const [keyFocus, setKeyFocus] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [buffered, setBuffered] = useState<[number, number][]>([]);
  const [{ volume, muted }, setSound] = useState(loadSound);
  const [speed, setSpeed] = useState(() => loadSpeed(LONG_SPEEDS, 1));
  const [fitMode, setFitMode] = useState<VideoFit>(() => loadFit("long"));
  const [mirrored, setMirrored] = useState(false);
  const [speedMenu, setSpeedMenu] = useState(false);
  const [toolsMenu, setToolsMenu] = useState(false);
  const [volumeMenu, setVolumeMenu] = useState(false);
  const [episodeDrawerOpen, setEpisodeDrawerOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);
  const [scrubPreview, setScrubPreview] = useState<number | null>(null);
  const [sleepMode, setSleepMode] = useState<SleepMode>("off");
  const [sleepRemain, setSleepRemain] = useState(0); // seconds left for timed sleep
  const [flash, setFlash] = useState<{ id: number; kind: "play" | "pause" } | null>(null);
  useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(() => setFlash(null), 420);
    return () => clearTimeout(timer);
  }, [flash]);
  const [skip, setSkip] = useState<{ id: number; side: -1 | 1; secs: number } | null>(null);
  const [resumed, setResumed] = useState(0);
  const [stuck, setStuck] = useState(false);
  const [size, setSize] = useState("");
  const progressAt = useRef(performance.now());
  // Outside the viewer nobody hides the controls for us: do it after 3 s without a pointer.
  const [active, setActive] = useState(true);
  useEffect(() => {
    if (chrome !== undefined) return;
    const element = root.current;
    if (!element) return;
    let timer = window.setTimeout(() => setActive(false), 3000);
    const wake = (): void => { setActive(true); clearTimeout(timer); timer = window.setTimeout(() => setActive(false), 3000); };
    element.addEventListener("pointermove", wake);
    element.addEventListener("pointerdown", wake);
    return () => { clearTimeout(timer); element.removeEventListener("pointermove", wake); element.removeEventListener("pointerdown", wake); };
  }, [chrome]);
  const saved = useRef(0);
  const [cloudInfo, setCloudInfo] = useState<CloudVideo | null | undefined>(cloud ? undefined : null);
  const [source, setSource] = useState<Source | null>(cloud ? null : { kind: "origin" });
  const [reloadKey, setReloadKey] = useState(0);
  const [qualityMenu, setQualityMenu] = useState(false);
  const [notice, setNotice] = useState("");
  const recovery = useRef<PlaybackRecovery>({
    checkpoint: null, request: null, queued: false, restoring: false, attempted: false, waitForNetwork: false,
  });
  const cloudRef = useRef(cloud);
  cloudRef.current = cloud;
  const shouldPlay = useRef(true);
  const lastPosition = useRef<number | null>(null);
  const initialResumeApplied = useRef(false);
  const attemptedCloud = useRef(false);
  const mediaClock = useRef<number | null>(null);
  const mediaVersion = useRef(0);
  const recoveryBaseline = useRef(0);
  useEffect(() => () => cancelRefresh(recovery.current), []);

  const sidecarTracks = subtitles?.tracks ?? [];
  const [embeddedStreams, setEmbeddedStreams] = useState<EmbeddedSubStream[]>([]);
  useEffect(() => {
    setEmbeddedStreams([]);
    if (!cloudInfo?.ticket || sidecarTracks.length > 0) return;
    const ctrl = new AbortController();
    void videoStreams(cloudInfo.ticket, ctrl.signal)
      .then(res => { if (!ctrl.signal.aborted) setEmbeddedStreams(res.streams ?? []); })
      .catch(() => undefined);
    return () => ctrl.abort();
  }, [cloudInfo?.ticket, sidecarTracks.length]);

  const { tracks, urlOfTrack, embeddedHint } = useMemo(() => {
    const urls = new Map<string, string>();
    const list: SubtitleTrack[] = [...sidecarTracks];
    if (subtitles) {
      for (const t of sidecarTracks) urls.set(t.name, subtitles.urlOf(t.name));
    }
    if (cloudInfo?.ticket && cloudInfo.subtitles?.length) {
      for (const cs of cloudInfo.subtitles) {
        const key = `__cloud__:${cs.id}`;
        list.push({ name: key, format: cs.format, label: `云端 · ${cs.title}`, rank: 2 });
        urls.set(key, `${apiBase}/tgvio/hls/${encodeURIComponent(cloudInfo.ticket)}/sub/${encodeURIComponent(cs.id)}`);
      }
    }
    let hint: { label: string } | null = null;
    if (cloudInfo?.ticket && embeddedStreams.length > 0) {
      for (const es of embeddedStreams) {
        if (es.extractable && es.format) {
          const key = `__embed__:${es.index}`;
          list.push({ name: key, format: es.format, label: `内封 · ${es.label}`, rank: 3 });
          urls.set(key, `${apiBase}/tgvio/hls/${encodeURIComponent(cloudInfo.ticket)}/embed-sub/${es.index}`);
        } else if (es.bitmap && !hint) {
          hint = { label: es.label };
        }
      }
    }
    return {
      tracks: list,
      urlOfTrack: (name: string) => urls.get(name) ?? "",
      embeddedHint: list.length === 0 ? hint : null,
    };
  }, [sidecarTracks, subtitles, cloudInfo?.ticket, cloudInfo?.subtitles, embeddedStreams]);

  // A cloud ticket can mark a file private after the component mounts.
  // Keep subtitle selection in memory until we know the path may be stored.
  const sensitiveMedia = privateSession || isAdultPath(path) || hasExplicitPassword(path) || !!cloudInfo?.private;
  const rememberTrack = !sensitiveMedia && !incognito && cloudInfo !== undefined;
  const [trackName, setTrackName] = useState<string | null>(() => {
    if (subtitlesOff()) return null;
    const names = tracks.map(t => t.name);
    const rem = rememberTrack ? rememberedSubtitleTrack(path) : null;
    return (rem && names.includes(rem)) ? rem : (tracks[0]?.name ?? null);
  });
  const [localSub, setLocalSub] = useState<{ track: SubtitleTrack; content: string } | null>(null);
  const [savingLocalSub, setSavingLocalSub] = useState(false);
  const [subStyle, setSubStyle] = useState<SubtitleStyle>(loadSubStyle);
  const track = localSub?.track ?? tracks.find(item => item.name === trackName) ?? null;
  // A subtitle saved from the online search shows as soon as the folder lists it;
  // cloud/embedded tracks also auto-attach when no sidecar track is active, and
  // stale/deleted trackNames fall back to tracks[0] automatically.
  const trackNames = tracks.map(item => item.name).join("\n");
  useEffect(() => {
    const names = tracks.map(t => t.name);
    const savedSub = takePreferred(names);
    if (savedSub) {
      setLocalSub(null);
      setTrackName(savedSub);
      if (rememberTrack) rememberSubtitleTrack(path, savedSub);
      return;
    }
    if (subtitlesOff()) return;
    const rem = rememberTrack ? rememberedSubtitleTrack(path) : null;
    if (rem && names.includes(rem)) {
      if (trackName !== rem) setTrackName(rem);
      return;
    }
    if (trackName && names.includes(trackName)) return;
    setTrackName(tracks[0]?.name ?? null);
  }, [trackNames, path, rememberTrack]); // eslint-disable-line react-hooks/exhaustive-deps
  const folderKey = path.slice(0, Math.max(1, path.lastIndexOf("/")));
  const [subDelay, setSubDelay] = useState(() => loadVideoSubDelay(path, folderKey));
  const [subMenu, setSubMenu] = useState(false);
  const [danmakuMenu, setDanmakuMenu] = useState(false);
  const [danmakuPrefs, setDanmakuPrefs] = useState<DanmakuPrefs>(loadDanmakuPrefs);
  const [danmakuDelay, setDanmakuDelay] = useState(() => loadDanmakuDelay(path));
  const [danmakuComments, setDanmakuComments] = useState<DanmakuComment[]>([]);
  const [danmakuMatch, setDanmakuMatch] = useState<DanmakuMatch | null>(null);
  const [danmakuLoading, setDanmakuLoading] = useState(false);
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const [bakingDelay, setBakingDelay] = useState(false);
  const [loopRange, setLoopRange] = useState<{ a: number | null; b: number | null }>({ a: null, b: null });
  const updateSubStyle = (next: SubtitleStyle): void => {
    setSubStyle(next);
    saveSubStyle(next);
  };
  const onPickLocalSub = (file: File): void => {
    if (file.size > 4 * 1024 * 1024) { setNotice("字幕文件不能超过 4 MB"); return; }
    void file.arrayBuffer().then(buf => {
      const content = decodeSubtitle(buf);
      const low = file.name.toLowerCase();
      const format: SubtitleTrack["format"] = low.endsWith(".ass") || low.endsWith(".ssa") ? "ass" : low.endsWith(".vtt") ? "vtt" : "srt";
      setLocalSub({ track: { name: file.name, label: file.name, format, rank: 0 }, content });
      setSubtitlesOff(false);
      setNotice(`已加载本地字幕：${file.name}`);
    }).catch(() => setNotice("读取本地字幕失败"));
  };
  const onSaveLocalSub = async (): Promise<void> => {
    if (!localSub || !onUploadSubtitle || savingLocalSub) return;
    setSavingLocalSub(true);
    try {
      const savedName = await onUploadSubtitle(localSub.track.name, localSub.content, false);
      setLocalSub(null);
      setTrackName(savedName);
      setNotice(`已保存到网盘：${savedName}`);
    } catch {
      setNotice("保存字幕到网盘失败");
    } finally {
      setSavingLocalSub(false);
    }
  };
  const activeTrackUrl = track && !localSub ? urlOfTrack(track.name) : "";
  const bakeSubtitleDelay = async (rawContent?: string): Promise<void> => {
    if (!track || !onUploadSubtitle || bakingDelay || Math.abs(subDelay) < 0.1) return;
    setBakingDelay(true);
    try {
      let text = rawContent ?? localSub?.content ?? "";
      if (!text && activeTrackUrl) {
        const resp = await fetch(activeTrackUrl);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        text = decodeSubtitle(await resp.arrayBuffer());
      }
      if (!text) {
        setNotice("字幕尚未加载完成，请稍后再试");
        return;
      }
      const shifted = shiftSubtitleContent(text, track.format, subDelay);
      const savedName = await onUploadSubtitle(localSub ? localSub.track.name : track.name, shifted, true);
      setLocalSub(null);
      setTrackName(savedName);
      if (rememberTrack) rememberSubtitleTrack(path, savedName);
      setSubDelay(clearVideoSubDelay(path, folderKey));
      setNotice("已写入校准版字幕，外部播放器同步生效");
    } catch {
      setNotice("写入校准字幕失败");
    } finally {
      setBakingDelay(false);
    }
  };
  useWakeLock(playing);
  const [ended, setEnded] = useState(false);
  const [locked, setLocked] = useState(false);
  const [lockHint, setLockHint] = useState(false);
  const lockHintTimer = useRef(0);
  const flashLockHint = useCallback((ms = 2200) => {
    clearTimeout(lockHintTimer.current);
    setLockHint(true);
    lockHintTimer.current = window.setTimeout(() => setLockHint(false), ms);
  }, []);
  useEffect(() => { onLockedChange?.(locked); }, [locked, onLockedChange]);
  useEffect(() => () => { clearTimeout(lockHintTimer.current); onLockedChange?.(false); }, [onLockedChange]);

  const [introSecs, setIntroSecs] = useState<number>(() => loadSkipIntro(folderKey, 90));
  const [introSkipped, setIntroSkipped] = useState(false);
  const [outroSecs, setOutroSecs] = useState<number>(() => loadSkipOutro(folderKey, 0));
  const outroTriggeredRef = useRef(false);
  const [audioTracks, setAudioTracks] = useState<Array<{ index: number; label: string; active: boolean; kind: "hls" | "native" }>>([]);

  const [abrHeight, setAbrHeight] = useState(0);
  const nextPrewarmedRef = useRef("");

  useEffect(() => {
    void preloadHlsModule();
  }, []);

  useEffect(() => {
    setIntroSecs(loadSkipIntro(folderKey, 90));
    setOutroSecs(loadSkipOutro(folderKey, 0));
    setSubDelay(loadVideoSubDelay(path, folderKey));
    outroTriggeredRef.current = false;
    nextPrewarmedRef.current = "";
    setAbrHeight(0);
    setAudioTracks([]);
  }, [folderKey, path]);

  const updateIntroSecs = (nextVal: number): void => {
    const savedVal = saveSkipIntro(folderKey, nextVal);
    setIntroSecs(savedVal);
    setNotice(`片头跳过已设为 ${savedVal} 秒`);
  };
  const updateOutroSecs = (nextVal: number): void => {
    const savedVal = saveSkipOutro(folderKey, nextVal);
    setOutroSecs(savedVal);
    outroTriggeredRef.current = false;
    setNotice(savedVal > 0 ? `将在剩余 ${savedVal} 秒时自动切到下一集` : "已关闭自动跳过片尾");
  };
  const skipIntroNow = (): void => {
    const v = video();
    if (!v || !duration) return;
    const target = Math.min(duration - 5, time + introSecs);
    v.currentTime = target;
    setTime(target);
    setIntroSkipped(true);
    saveSkipIntro(folderKey, introSecs);
    setNotice(`已跳过片头 +${introSecs}s`);
  };

  // Sleep timer countdown.
  const applySleep = (mode: SleepMode): void => {
    setSleepMode(mode);
    if (typeof mode === "number") {
      setSleepRemain(mode * 60);
      setNotice(`定时停止：${mode} 分钟后暂停`);
    } else if (mode === "episode") {
      setSleepRemain(0);
      setNotice("定时停止：播完本集后暂停");
    } else {
      setSleepRemain(0);
      setNotice("已关闭定时停止");
    }
  };
  useEffect(() => {
    if (typeof sleepMode !== "number") return;
    const timer = window.setInterval(() => {
      setSleepRemain(prev => {
        if (prev <= 1) {
          ref.current?.pause();
          setSleepMode("off");
          setNotice("定时已到，已自动暂停");
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [sleepMode]);

  const playNext = (): void => {
    if (!next) return;
    carryFullscreen = !!document.fullscreenElement;
    next.play();
  };
  const [element, setElement] = useState<HTMLVideoElement | null>(null);
  const sessionMeta = sensitiveMedia ? { title: "视频播放" } : (meta ?? { title: path.split("/").pop() ?? "", artwork: thumb });
  useMediaSession(element, sessionMeta, playing, next ? playNext : undefined);
  const cast = useCast(element);
  const hlsRef = useRef<{ destroy: () => void; audioTrack?: number; audioTracks?: Array<{ id?: number; name?: string; lang?: string }> } | null>(null);

  // Ask which cloud versions exist before loading anything: a 4K original would
  // otherwise start downloading only to be thrown away.
  useEffect(() => {
    if (!cloud) return;
    const load = new AbortController();
    const timeout = window.setTimeout(() => {
      load.abort();
      setCloudInfo(null);
    }, CLOUD_LOOKUP_LIMIT_MS);
    void (async () => {
      try {
        const info = await cloud(load.signal);
        if (!load.signal.aborted) setCloudInfo(info.qualities.length && info.ticket ? info : null);
      } catch {
        if (!load.signal.aborted) setCloudInfo(null);
      } finally {
        clearTimeout(timeout);
      }
    })();
    return () => { clearTimeout(timeout); load.abort(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!source && cloudInfo !== undefined) setSource(firstSource(cloudInfo));
  }, [cloudInfo, source]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 4000);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => () => hlsRef.current?.destroy(), []);

  const video = (): HTMLVideoElement | null => ref.current;

  const applySpeed = useCallback((nextSpeed: number) => {
    setSpeed(nextSpeed);
    saveSpeed(nextSpeed);
    const v = ref.current;
    if (v) v.playbackRate = nextSpeed;
  }, []);

  const toggleFit = useCallback(() => {
    setFitMode(cur => {
      const next: VideoFit = cur === "contain" ? "cover" : "contain";
      saveFit("long", next);
      setNotice(next === "cover" ? "画面：铺满裁剪" : "画面：完整适应");
      return next;
    });
  }, []);

  const showFailure = useCallback(() => {
    recovery.current.restoring = false;
    setPhase("failed");
    setWaiting(false);
    setSeeking(false);
    setStuck(false);
  }, []);

  const captureCheckpoint = useCallback((): PlaybackCheckpoint => {
    const r = recovery.current;
    const v = ref.current;
    const position = v && Number.isFinite(v.currentTime) && (v.currentTime > 0 || (initialResumeApplied.current && v.readyState >= 1))
      ? v.currentTime : lastPosition.current;
    return r.checkpoint ??= { time: position, paused: !shouldPlay.current };
  }, []);

  const reloadCloud = useCallback((manual = false) => {
    if (!source || source.kind === "origin") return;
    const r = recovery.current;
    if (r.request || r.queued) return;
    const requestEntry = cloudRef.current;
    if (!requestEntry || (!manual && r.attempted)) {
      showFailure();
      return;
    }
    recoveryBaseline.current = captureCheckpoint().time ?? 0;
    if (navigator.onLine === false) {
      r.waitForNetwork = true;
      showFailure();
      return;
    }
    r.waitForNetwork = false;
    r.attempted = true;
    const request = new AbortController();
    r.request = request;
    const timeout = window.setTimeout(() => {
      if (r.request !== request) return;
      cancelRefresh(r);
      showFailure();
    }, 12_000);
    request.signal.addEventListener("abort", () => clearTimeout(timeout), { once: true });
    setPhase("loading");
    setWaiting(true);
    setStuck(false);
    progressAt.current = performance.now();
    void (async () => {
      try {
        const info = await requestEntry(request.signal);
        if (r.request !== request) return;
        if (!info.ticket || !info.qualities.length) { showFailure(); return; }
        const seed = bestCloud(info.qualities);
        const refreshed: Source = source.kind === "abr" ? { kind: "abr", seed } : {
          kind: "cloud", quality: info.qualities.find(q => q.id === source.quality.id) ?? seed,
        };
        r.queued = true;
        setCloudInfo(info);
        setSource(refreshed);
      } catch {
        if (r.request === request) showFailure();
      } finally {
        clearTimeout(timeout);
        if (r.request === request) r.request = null;
      }
    })();
  }, [source, showFailure, captureCheckpoint]);

  useEffect(() => {
    const onOnline = () => { if (recovery.current.waitForNetwork) reloadCloud(); };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [reloadCloud]);

  const switchTo = useCallback((nextSource: Source, message = "", rememberChoice = true) => {
    const r = recovery.current;
    captureCheckpoint();
    cancelRefresh(r);
    r.waitForNetwork = false;
    r.restoring = false;
    r.attempted = false;
    r.queued = true;
    if (nextSource.kind === "origin") setUrl(src);
    setAbrHeight(0);
    setPhase("loading"); setWaiting(true); setStuck(false); setQualityMenu(false);
    setSource(nextSource);
    if (message) setNotice(message);
    if (rememberChoice) try {
      localStorage.setItem(
        QUALITY_KEY,
        nextSource.kind === "origin" ? "origin" : nextSource.kind === "abr" ? "auto" : nextSource.quality.name,
      );
    } catch { /* ignore */ }
  }, [captureCheckpoint, src]);

  // Follow a bounded chain. Do not bounce back to a failed cloud source after
  // the user has chosen the original; proxy URLs retain the existing auth/signing.
  const originFailed = useCallback(() => {
    const r = recovery.current;
    if (r.queued) return;
    if (cloudInfo && !attemptedCloud.current) {
      const quality = bestCloud(cloudInfo.qualities);
      switchTo({ kind: "cloud", quality }, `原画未能播放，正在尝试云端 ${quality.name}`, false);
    } else if (url !== fallback) {
      captureCheckpoint();
      r.queued = true;
      setUrl(fallback);
      setPhase("loading"); setWaiting(true); setStuck(false);
      progressAt.current = performance.now();
    } else showFailure();
  }, [cloudInfo, switchTo, url, fallback, captureCheckpoint, showFailure]);

  // Attach the chosen source. A replacement seeks on metadata before playback
  // starts, so it cannot begin at zero or autoplay a paused video.
  useEffect(() => {
    const v = video();
    if (!v || !source) return;
    hlsRef.current?.destroy();
    hlsRef.current = null;
    setSeeking(false);
    let cancelled = false;
    let retryTimer = 0;
    const r = recovery.current;
    mediaVersion.current++;
    r.restoring = r.queued;
    r.queued = false;
    mediaClock.current = null;
    progressAt.current = performance.now();
    const start = (): void => {
      v.volume = volume;
      v.muted = muted;
      v.playbackRate = speed;
      progressAt.current = performance.now();
      if (r.restoring || privacyPause.current || (privateSession && document.hidden)) return; // Loaded metadata restores the seek before play().
      v.play().catch((error: unknown) => {
        if (!cancelled && error instanceof DOMException && error.name === "NotAllowedError") setPhase(state => state === "failed" ? state : "blocked");
      });
    };
    if (source.kind === "origin") {
      v.src = url;
      start();
      return () => { cancelled = true; };
    }
    attemptedCloud.current = true;
    if (!cloudInfo?.ticket) { showFailure(); return; }
    const playlist = source.kind === "abr"
      ? `${apiBase}/tgvio/hls/${cloudInfo.ticket}/auto/index.m3u8`
      : `${apiBase}/tgvio/hls/${cloudInfo.ticket}/${encodeURIComponent(source.quality.id)}/index.m3u8`;
    const native = v.canPlayType("application/vnd.apple.mpegurl") !== "" && /Apple/.test(navigator.vendor);
    if (native) {
      v.src = playlist; // Safari and iPhone play HLS themselves
      v.load();
      start();
    } else {
      const attachHls = (Hls: typeof import("hls.js").default) => {
        if (cancelled) return;
        if (!Hls.isSupported()) {
          if (v.canPlayType("application/vnd.apple.mpegurl")) { v.src = playlist; v.load(); start(); } else showFailure();
          return;
        }
        const hls = createOptimizedHls(Hls, "long");
        hlsRef.current = hls;
        const syncHlsAudio = () => {
          const list = hls.audioTracks ?? [];
          if (list.length <= 1) { setAudioTracks([]); return; }
          setAudioTracks(list.map((tr, i) => ({
            index: i,
            label: tr.name || tr.lang?.toUpperCase() || `音轨 ${i + 1}`,
            active: i === hls.audioTrack,
            kind: "hls" as const,
          })));
        };
        hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, syncHlsAudio);
        hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, syncHlsAudio);
        hls.on(Hls.Events.MANIFEST_PARSED, syncHlsAudio);
        hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
          const lv = hls.levels?.[data.level];
          const ss = lv ? (lv.width > 0 && lv.height > 0 ? Math.min(lv.width, lv.height) : lv.height) : 0;
          if (ss > 0) setAbrHeight(ss);
        });
        let netRetries = 0;
        let mediaRetries = 0;
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (cancelled || !data.fatal) return;
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && (data.response?.code === 410 || navigator.onLine === false)) {
            clearTimeout(retryTimer);
            reloadCloud();
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetries < 2) {
            mediaRetries++;
            hls.recoverMediaError();
          } else if (data.type === Hls.ErrorTypes.NETWORK_ERROR && netRetries < 2) {
            netRetries++;
            clearTimeout(retryTimer);
            retryTimer = window.setTimeout(() => { if (!cancelled) hls.startLoad(); }, 800 * netRetries);
          } else if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            reloadCloud();
          } else {
            showFailure();
          }
        });
        hls.loadSource(playlist);
        hls.attachMedia(v);
        start();
      };
      const syncHls = getCachedHls();
      if (syncHls) {
        attachHls(syncHls);
      } else {
        void preloadHlsModule().then(attachHls).catch(() => { if (!cancelled) showFailure(); });
      }
    }
    return () => { cancelled = true; clearTimeout(retryTimer); };
  }, [source, url, reloadKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const id = cinema?.next ? cinema.queue[cinema.queue.findIndex(it => it.key === cinema.current?.key) + 1]?.key : next?.title;
    if (!id || !next?.prewarm || nextPrewarmedRef.current === id || duration <= 60 || hidden || !playing || waiting || incognito || document.hidden || preloadLevel() === "off") return;
    if (time / duration >= 0.85 || duration - time <= 90) {
      nextPrewarmedRef.current = id;
      next.prewarm();
    }
  }, [next, time, duration, cinema, hidden, incognito, playing, waiting]);

  // A fixed rendition can outgrow the current connection. Use the existing
  // checkpoint handoff once per stall without changing the user's saved choice.
  useEffect(() => {
    if (source?.kind !== "cloud" || !cloudInfo || phase !== "ready" || !playing || !waiting || scrubbing || hidden) return;
    const options = cloudInfo.qualities.filter(q => qualityShortSide(q) > 0 && qualityShortSide(q) <= 1080);
    if (options.length < 2 || !options.some(q => qualityShortSide(q) < qualityShortSide(source.quality))) return;
    const timer = window.setTimeout(() => {
      const v = ref.current;
      const r = recovery.current;
      if (!v || v.paused || v.seeking || v.ended || document.hidden || navigator.onLine === false || !shouldPlay.current ||
          r.queued || r.request || r.restoring || r.waitForNetwork || bufferAhead(v) > 1) return;
      switchTo({ kind: "abr", seed: bestCloud(options) }, "缓冲较慢，本次改用自动画质", false);
    }, 5500);
    return () => window.clearTimeout(timer);
  }, [source, cloudInfo, phase, playing, waiting, scrubbing, hidden, switchTo]);

  // Nothing arriving for a long while: offer the way out, without stopping the attempt.
  useEffect(() => {
    if (phase === "failed" || phase === "blocked") return;
    const timer = window.setInterval(() => {
      const v = video();
      if (!v) return;
      const quiet = performance.now() - progressAt.current;
      const stalled = shouldPlay.current && (phase === "loading" || waiting) && quiet > (duration ? 20_000 : 14_000);
      const r = recovery.current;
      if (stalled && r.request) return;
      if (stalled && source && source.kind !== "origin" && !r.attempted && !r.waitForNetwork && shouldPlay.current) {
        reloadCloud();
        return;
      }
      setStuck(stalled);
    }, 1000);
    return () => clearInterval(timer);
  }, [waiting, duration, phase, source, reloadCloud]);

  // Clear stuck seeking/waiting flags on iOS/iPadOS WebKit HLS when playback is visibly advancing
  // or when the media element is ready without firing a trailing seeked/playing event.
  useEffect(() => {
    if (!seeking && !waiting) return;
    let lastPos = ref.current?.currentTime ?? null;
    const timer = window.setInterval(() => {
      const v = ref.current;
      const r = recovery.current;
      if (!v || r.request || r.queued || r.restoring) return;
      const nowPos = v.currentTime;
      const delta = lastPos !== null ? nowPos - lastPos : 0;
      lastPos = nowPos;
      if (!v.paused && delta > 0.03 && delta < 1.5) {
        setSeeking(false);
        setWaiting(false);
        if (v.videoWidth > 0) setPhase(p => (p === "loading" ? "ready" : p));
        return;
      }
      const age = performance.now() - seekStartedAtRef.current;
      if (seeking && age > 350 && !v.seeking && v.readyState >= 3) {
        setSeeking(false);
      } else if (seeking && v.paused && age > 800 && !v.seeking && v.readyState >= 2) {
        setSeeking(false);
      }
      if (waiting && !v.seeking && v.readyState >= 3 && (!v.paused || !shouldPlay.current)) {
        setWaiting(false);
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, [seeking, waiting]);

  useEffect(() => {
    if (!privateSession) return;
    const change = () => {
      setHidden(document.hidden);
      if (!document.hidden) return;
      privacyPause.current = true;
      shouldPlay.current = false;
      setEnded(false);
      ref.current?.pause();
      if (document.pictureInPictureElement === ref.current && document.exitPictureInPicture) {
        void document.exitPictureInPicture().catch(() => undefined);
      }
    };
    document.addEventListener("visibilitychange", change);
    return () => document.removeEventListener("visibilitychange", change);
  }, [privateSession]);

  // Read the element before React detaches it and the source cleanup clears its timeline.
  useLayoutEffect(() => () => {
    const v = ref.current;
    if (latest.current.incognito || !v || !(v.currentTime > 0) || outroTriggeredRef.current) return;
    if (!latest.current.adultVideo) {
      persistProgressRef.current(v.currentTime, v.duration);
      return;
    }
    if (!latest.current.writeSignal.aborted) void savePrivatePosition(path, v.currentTime, v.duration);
  }, [path]);

  useEffect(() => {
    if (!resumed) return;
    const timer = window.setTimeout(() => setResumed(0), 5200);
    return () => clearTimeout(timer);
  }, [resumed]);

  useEffect(() => {
    const onChange = (): void => {
      setFullscreen(document.fullscreenElement === root.current);
      if (!document.fullscreenElement) try { screen.orientation?.unlock?.(); } catch { /* not locked */ }
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const toggle = useCallback(() => {
    const v = video();
    if (!v || phase === "failed") return;
    const r = recovery.current;
    if (r.checkpoint && (r.request || r.queued || r.restoring)) {
      r.checkpoint.paused = !r.checkpoint.paused;
      shouldPlay.current = !r.checkpoint.paused;
      if (r.checkpoint.paused && !v.paused) v.pause();
      return;
    }
    if (v.paused) {
      shouldPlay.current = true;
      if (phase === "blocked") { setPhase("loading"); setWaiting(true); progressAt.current = performance.now(); }
      void v.play().catch(() => setPhase("blocked"));
      setFlash({ id: Date.now(), kind: "play" });
    } else {
      shouldPlay.current = false;
      v.pause();
      setFlash({ id: Date.now(), kind: "pause" });
    }
  }, [phase]);

  const seekBy = useCallback((delta: number) => {
    const v = video();
    if (!v || !Number.isFinite(v.duration) || v.duration <= 0) return;
    v.currentTime = Math.max(0, Math.min(v.duration - 0.1, v.currentTime + delta));
    setTime(v.currentTime);
    setSkip({ id: Date.now(), side: delta < 0 ? -1 : 1, secs: Math.abs(delta) });
  }, []);

  const setVolume = useCallback((nextSound: { volume?: number; muted?: boolean }): void => {
    setSound(state => {
      const value = { ...state, ...nextSound };
      const v = ref.current;
      if (v) { v.volume = value.volume; v.muted = value.muted; }
      saveSound(value);
      return value;
    });
  }, []);

  const [isVerticalVideo, setIsVerticalVideo] = useState(false);
  const [cssLandscape, setCssLandscape] = useState(() => Boolean(defaultLandscape && typeof window !== "undefined" && window.innerHeight > window.innerWidth));

  const setRotatedLandscape = useCallback((on: boolean): void => {
    setCssLandscape(on);
    setFullscreen(on);
    onLandscapeChange?.(on);
  }, [onLandscapeChange]);

  useLayoutEffect(() => {
    if (cssLandscape) {
      setFullscreen(true);
      onLandscapeChange?.(true);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const syncOrientation = (): void => {
      if (!defaultLandscape || isVerticalVideo) {
        if (isVerticalVideo && cssLandscape) setRotatedLandscape(false);
        return;
      }
      const portraitNow = window.innerHeight > window.innerWidth;
      if (portraitNow && !cssLandscape) setRotatedLandscape(true);
      else if (!portraitNow && cssLandscape) setRotatedLandscape(false);
    };
    syncOrientation();
    window.addEventListener("resize", syncOrientation);
    window.addEventListener("orientationchange", syncOrientation);
    return () => {
      window.removeEventListener("resize", syncOrientation);
      window.removeEventListener("orientationchange", syncOrientation);
    };
  }, [defaultLandscape, isVerticalVideo, cssLandscape, setRotatedLandscape]);

  useEffect(() => () => { onLandscapeChange?.(false); }, [onLandscapeChange]);

  const landscape = (): void => {
    const v = video();
    const orientation = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
    const isPortraitVideo = !!v && v.videoHeight > v.videoWidth && v.videoWidth > 0;
    if (isPortraitVideo || !matchMedia("(pointer: coarse)").matches) return;
    void orientation?.lock?.("landscape").catch(() => undefined);
  };

  const toggleFullscreen = useCallback((): void => {
    const v = ref.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    const shortSide = typeof window !== "undefined" ? Math.min(window.innerWidth, window.innerHeight) : 1024;
    const isPhoneTouch = (coarsePointer && shortSide < 600) || isMobile;
    if (cssLandscape) {
      if (isPhoneTouch) onManualPortraitChange?.(true);
      setRotatedLandscape(false);
      return;
    }
    if (document.fullscreenElement) { void document.exitFullscreen(); return; }
    const isPortraitPhone = isPhoneTouch && window.innerHeight > window.innerWidth;
    if (isPortraitPhone) {
      onManualPortraitChange?.(false);
      setRotatedLandscape(true);
      return;
    }
    const isStandalonePWA = typeof navigator !== "undefined" && (
      (navigator as Navigator & { standalone?: boolean }).standalone === true
      || (typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches)
    );
    if (coarsePointer && !isPhoneTouch) {
      if (isStandalonePWA && onToggleWebFullscreen) {
        onToggleWebFullscreen();
        return;
      }
      if (!webFullscreen && onToggleWebFullscreen) {
        onToggleWebFullscreen();
        return;
      }
    }
    if (root.current?.requestFullscreen) {
      void root.current.requestFullscreen().then(landscape, () => {
        if (isPortraitPhone) setRotatedLandscape(true);
        else if (onToggleWebFullscreen) onToggleWebFullscreen();
        else v?.webkitEnterFullscreen?.();
      });
    } else if (onToggleWebFullscreen) {
      onToggleWebFullscreen();
    } else {
      v?.webkitEnterFullscreen?.();
    }
  }, [cssLandscape, coarsePointer, isMobile, webFullscreen, onToggleWebFullscreen, onManualPortraitChange, setRotatedLandscape]); // eslint-disable-line react-hooks/exhaustive-deps

  type WebKitPiPVideo = HTMLVideoElement & {
    webkitSupportsPresentationMode?: (mode: "picture-in-picture") => boolean;
    webkitPresentationMode?: string;
    webkitSetPresentationMode?: (mode: "inline" | "picture-in-picture") => void;
  };
  const pipElement = element as WebKitPiPVideo | null;
  const standardPiP = typeof document !== "undefined" && !!document.pictureInPictureEnabled && typeof pipElement?.requestPictureInPicture === "function";
  const webKitPiP = !!pipElement?.webkitSetPresentationMode && !!pipElement.webkitSupportsPresentationMode?.("picture-in-picture");
  const pip = standardPiP || webKitPiP;
  const [pipActive, setPiPActive] = useState(false);
  useEffect(() => {
    if (!pipElement) return;
    const sync = (): void => setPiPActive(document.pictureInPictureElement === pipElement || pipElement.webkitPresentationMode === "picture-in-picture");
    const events = ["enterpictureinpicture", "leavepictureinpicture", "webkitpresentationmodechanged"];
    for (const event of events) pipElement.addEventListener(event, sync);
    sync();
    return () => { for (const event of events) pipElement.removeEventListener(event, sync); };
  }, [pipElement]);
  const togglePiP = async (): Promise<void> => {
    if (!pipElement || !(standardPiP || webKitPiP)) return;
    setToolsMenu(false);
    try {
      if (document.pictureInPictureElement === pipElement) await document.exitPictureInPicture();
      else if (pipElement.webkitPresentationMode === "picture-in-picture") pipElement.webkitSetPresentationMode?.("inline");
      else if (standardPiP) await pipElement.requestPictureInPicture();
      else pipElement.webkitSetPresentationMode?.("picture-in-picture");
    } catch {
      setNotice("暂时无法开启画中画，请先播放视频后再试");
    }
  };

  const adultVideo = privateSession || isAdultPath(path) || !!cloudInfo?.private || hasExplicitPassword(folderKey);
  const [hold2x, setHold2x] = useState(false);
  const [holdArrow3x, setHoldArrow3x] = useState(false);
  const holdRef = useRef<{ timer: number; active: boolean; prevSpeed: number }>({ timer: 0, active: false, prevSpeed: 1 });
  const arrowHoldRef = useRef<{ timer: number; active: boolean; prevSpeed: number }>({ timer: 0, active: false, prevSpeed: 1 });
  const clickTimerRef = useRef(0);
  const hoverTimersRef = useRef<{ quality: number; speed: number; volume: number }>({ quality: 0, speed: 0, volume: 0 });
  const [bookmarks, setBookmarks] = useState<AdultBookmark[]>([]);
  const [previewFrames, setPreviewFrames] = useState<PreviewFrame[]>([]);
  const [activeSpriteUrl, setActiveSpriteUrl] = useState<string>("");
  const pinnedImagesRef = useRef<HTMLImageElement[]>([]);
  const liveSnapAttemptedRef = useRef(false);
  const adultBookmarksRef = useRef<AdultBookmark[] | null>(null);

  const preloadAndPinSprite = useCallback((spriteUrl: string, signal?: AbortSignal): Promise<void> => {
    if (!spriteUrl) return Promise.resolve();
    return new Promise<void>(resolve => {
      if (signal?.aborted) { resolve(); return; }
      const img = new Image();
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        pinnedImagesRef.current = [img, ...pinnedImagesRef.current.slice(0, 1)];
        resolve();
      };
      img.onload = () => {
        if (typeof img.decode === "function") void img.decode().then(done, done);
        else done();
      };
      img.onerror = done;
      img.src = spriteUrl;
      if (img.complete && img.naturalWidth > 0) {
        if (typeof img.decode === "function") void img.decode().then(done, done);
        else done();
      }
      signal?.addEventListener("abort", done, { once: true });
    });
  }, []);

  const applyVideoStoryboard = useCallback(async (sb: VideoStoryboard, signal: AbortSignal): Promise<boolean> => {
    if (!sb.ready || !sb.sprite_url || !sb.frames?.length) return false;
    const cols = Math.max(1, sb.cols || 6);
    const rows = Math.max(1, sb.rows || 1);
    const tileW = sb.tile_w || 240;
    const tileH = sb.tile_h || 135;
    const fullUrl = sb.sprite_url.startsWith("http") || sb.sprite_url.startsWith("blob:") || sb.sprite_url.startsWith("data:")
      ? sb.sprite_url
      : `${apiBase}${sb.sprite_url.startsWith("/") ? "" : "/"}${sb.sprite_url}`;
    await preloadAndPinSprite(fullUrl, signal);
    if (signal.aborted) return false;
    setActiveSpriteUrl(fullUrl);
    setPreviewFrames(sb.frames.map(f => ({
      at: f.at,
      url: fullUrl,
      sprite: { cols, rows, col: f.col, row: f.row, tileW, tileH },
    })));
    return true;
  }, [preloadAndPinSprite]);

  // Reset per-video preview state when switching videos.
  useEffect(() => {
    setBookmarks([]);
    setPreviewFrames([]);
    setActiveSpriteUrl("");
    pinnedImagesRef.current = [];
    liveSnapAttemptedRef.current = false;
    adultBookmarksRef.current = null;
  }, [path]);

  // Load saved adult bookmarks & cached adult storyboard preview frames (fallback if cloud sprite not ready).
  useEffect(() => {
    if (!adultVideo) return;
    let alive = true;
    privatePlaybackItem(path).then(match => {
      if (!alive) return;
      const list = match?.bookmarks ?? [];
      if (!adultBookmarksRef.current) {
        adultBookmarksRef.current = list;
        setBookmarks(list);
      }
      if (match?.key) {
        void adult.storyboard(match.key).then(async sb => {
          if (!alive || !sb.ready || !sb.frames?.length) return;
          const urls = sb.frames.map(f => ({ at: f.at, url: adultImageSrc(f.url) }));
          await Promise.all(urls.map(u => {
            const img = new Image();
            img.src = u.url;
            return typeof img.decode === "function" ? img.decode().catch(() => undefined) : Promise.resolve();
          }));
          if (!alive) return;
          setPreviewFrames(prev => prev.length >= urls.length ? prev : urls);
        }).catch(() => undefined);
      }
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [adultVideo, path]);

  // Cloud HLS storyboard loader: immediately consume from cloudInfo or poll with fast backoff
  // so Stage 1 (12 anchors) and Stage 2 (36 frames) are pre-decoded before the user scrubs.
  useEffect(() => {
    if (!cloudInfo?.ticket || incognito) return;
    const ctrl = new AbortController();
    const run = async () => {
      let currentPartial = false;
      if (cloudInfo.storyboard?.ready) {
        await applyVideoStoryboard(cloudInfo.storyboard, ctrl.signal);
        currentPartial = !!cloudInfo.storyboard.partial;
        if (!cloudInfo.storyboard.pending && !currentPartial) return;
      }
      const delays = [450, 800, 1200, 1800, 2600, 3500, 4500, 5000, 6000, 7000];
      for (const waitMs of delays) {
        if (ctrl.signal.aborted) return;
        await new Promise<void>(r => {
          const t = window.setTimeout(r, waitMs);
          ctrl.signal.addEventListener("abort", () => { clearTimeout(t); r(); }, { once: true });
        });
        if (ctrl.signal.aborted) return;
        try {
          const sb = await videoStoryboard(cloudInfo.ticket!, ctrl.signal);
          if (ctrl.signal.aborted) return;
          if (sb.ready) {
            await applyVideoStoryboard(sb, ctrl.signal);
            currentPartial = !!sb.partial;
            if (!sb.pending && !currentPartial) return;
          } else if (!sb.pending) {
            return;
          }
        } catch {
          if (ctrl.signal.aborted) return;
        }
      }
    };
    void run();
    return () => ctrl.abort();
  }, [cloudInfo, incognito, applyVideoStoryboard]);

  // Direct/origin video offscreen sprite pre-generator (when no cloud HLS storyboard exists).
  useEffect(() => {
    if (cloudInfo !== null || incognito || !url || !Number.isFinite(duration) || duration <= 1) return;
    if (typeof document === "undefined") return;
    let cancelled = false;
    let objectUrl = "";
    const sampler = document.createElement("video");
    sampler.muted = true;
    sampler.playsInline = true;
    sampler.preload = "auto";
    sampler.crossOrigin = "anonymous";

    const cleanupSampler = () => {
      sampler.removeAttribute("src");
      try { sampler.load(); } catch { /* ignore */ }
    };

    const generate = async () => {
      const count = Math.min(16, Math.max(6, Math.ceil(duration)));
      const cols = Math.min(4, count);
      const rows = Math.ceil(count / cols);
      const tileW = 240;
      const tileH = 135;
      const canvas = document.createElement("canvas");
      canvas.width = cols * tileW;
      canvas.height = rows * tileH;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      await new Promise<void>(resolve => {
        const done = () => resolve();
        sampler.addEventListener("loadeddata", done, { once: true });
        sampler.addEventListener("error", done, { once: true });
        window.setTimeout(done, 4000);
        sampler.src = url;
        try { sampler.load(); } catch { resolve(); }
      });
      if (cancelled || !sampler.videoWidth || !sampler.videoHeight) { cleanupSampler(); return; }

      const tiles: PreviewFrame[] = [];
      for (let i = 0; i < count; i++) {
        if (cancelled) { cleanupSampler(); return; }
        const frac = count === 1 ? 0.2 : 0.04 + (0.91 * i) / (count - 1);
        const at = Math.max(0.05, Math.min(duration - 0.1, duration * frac));
        await new Promise<void>(resolve => {
          const timer = window.setTimeout(resolve, 1200);
          const onSeeked = () => { clearTimeout(timer); resolve(); };
          sampler.addEventListener("seeked", onSeeked, { once: true });
          try { sampler.currentTime = at; } catch { clearTimeout(timer); resolve(); }
        });
        if (cancelled) { cleanupSampler(); return; }
        const col = i % cols;
        const row = Math.floor(i / cols);
        try {
          ctx.drawImage(sampler, col * tileW, row * tileH, tileW, tileH);
          tiles.push({ at, url: "", sprite: { cols, rows, col, row, tileW, tileH } });
        } catch {
          cleanupSampler();
          return;
        }
      }
      cleanupSampler();
      if (cancelled || !tiles.length) return;

      let spriteUrl = "";
      try {
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", 0.76));
        if (blob && typeof URL.createObjectURL === "function") {
          objectUrl = URL.createObjectURL(blob);
          spriteUrl = objectUrl;
        } else {
          spriteUrl = canvas.toDataURL("image/jpeg", 0.76);
        }
      } catch {
        return;
      }
      if (cancelled || !spriteUrl) return;
      await preloadAndPinSprite(spriteUrl);
      if (cancelled) return;
      setActiveSpriteUrl(spriteUrl);
      setPreviewFrames(tiles.map(t => ({ ...t, url: spriteUrl })));
    };
    void generate();
    return () => {
      cancelled = true;
      cleanupSampler();
      if (objectUrl && typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(objectUrl);
    };
  }, [cloudInfo, incognito, url, duration, preloadAndPinSprite]);

  const persistProgress = useCallback((pos: number, dur: number) => {
    if (incognito) return;
    if (adultVideo) {
      if (!writeSignal.aborted && pos > 0 && dur > 0) void savePrivatePosition(path, pos, dur);
      return;
    }
    saveProgress(path, pos, dur);
  }, [adultVideo, path, incognito, writeSignal]);
  const persistProgressRef = useRef(persistProgress);
  persistProgressRef.current = persistProgress;

  const switchAudioTrack = useCallback((index: number) => {
    const picked = audioTracks.find(t => t.index === index);
    if (!picked) return;
    if (picked.kind === "hls" && hlsRef.current) {
      hlsRef.current.audioTrack = index;
      setAudioTracks(prev => prev.map(t => ({ ...t, active: t.index === index })));
      setNotice(`音轨已切至：${picked.label}`);
      return;
    }
    const v = ref.current as (HTMLVideoElement & { audioTracks?: { length: number; [k: number]: { enabled: boolean } } }) | null;
    if (v?.audioTracks && v.audioTracks.length > index) {
      for (let i = 0; i < v.audioTracks.length; i++) v.audioTracks[i].enabled = i === index;
      setAudioTracks(prev => prev.map(t => ({ ...t, active: t.index === index })));
      setNotice(`音轨已切至：${picked.label}`);
    }
  }, [audioTracks]);

  const captureScreenshot = useCallback(() => {
    const v = ref.current;
    if (!v || !v.videoWidth || !v.videoHeight) { setNotice("画面尚未加载完成"); return; }
    try {
      const canvas = document.createElement("canvas");
      canvas.width = v.videoWidth;
      canvas.height = v.videoHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) { setNotice("当前浏览器不支持画布截图"); return; }
      if (mirrored) {
        ctx.translate(canvas.width, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL("image/png");
      const rawName = (meta?.title || path.split("/").pop() || "screenshot").replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|]+/g, "_");
      const stamp = formatClock(v.currentTime).replace(/:/g, "-");
      const a = document.createElement("a");
      a.href = dataUrl;
      a.download = `${rawName}-${stamp}.png`;
      a.click();
      setNotice(`已保存截图 ${formatClock(v.currentTime)}`);
    } catch {
      setNotice("当前视频源受跨域限制，切换转码或同源播放后可截图");
    }
  }, [meta?.title, mirrored, path]);

  const bookmarkWrite = useRef<string | null>(null);
  const addAdultBookmark = useCallback(async () => {
    const v = ref.current;
    if (!v || !adultVideo || bookmarkWrite.current) return;
    bookmarkWrite.current = path;
    const at = Math.max(0, Math.floor(v.currentTime));
    try {
      const token = getAdultToken();
      const existing = adultBookmarksRef.current ?? (await privatePlaybackItem(path))?.bookmarks ?? [];
      if (ref.current !== v || token !== getAdultToken()) return;
      if (existing.some(b => Math.floor(b.at) === at)) {
        setNotice("该时间已有书签");
        return;
      }
      const nextList = [...existing, { at, label: formatClock(at) }].sort((a, b) => a.at - b.at);
      const { item } = await adult.bookmarks({ path }, nextList);
      if (token !== getAdultToken()) return;
      if (item) updatePrivateItem(item.key, { bookmarks: nextList });
      if (ref.current !== v) return;
      adultBookmarksRef.current = nextList;
      setBookmarks(nextList);
      setNotice(`已添加书签 ${formatClock(at)}`);
    } catch {
      setNotice("书签保存失败");
    } finally {
      bookmarkWrite.current = null;
    }
  }, [adultVideo, path]);

  useEffect(() => {
    setDanmakuDelay(loadDanmakuDelay(path));
    setDanmakuComments([]);
    setDanmakuMatch(null);
    if (cloudInfo === undefined) return;

    const ctrl = new AbortController();
    const sidecarUrl = danmakuContext?.sidecarXmlUrl;
    if (sidecarUrl) {
      setDanmakuLoading(true);
      void fetch(sidecarUrl, { signal: ctrl.signal })
        .then(r => r.ok ? r.text() : "")
        .then(xml => {
          if (ctrl.signal.aborted || !xml) return;
          setDanmakuComments(parseDanmakuFile(xml, "sidecar.xml"));
        })
        .catch(() => undefined)
        .finally(() => { if (!ctrl.signal.aborted) setDanmakuLoading(false); });
      return () => ctrl.abort();
    }

    if (sensitiveMedia || incognito) return;
    setDanmakuLoading(true);
    void danmakuApi.match(path, danmakuContext?.password ?? "", ctrl.signal)
      .then(res => {
        if (ctrl.signal.aborted || !res.enabled || res.private) return;
        setDanmakuComments(res.comments ?? []);
        setDanmakuMatch(res.matched ?? null);
      })
      .catch(() => undefined)
      .finally(() => { if (!ctrl.signal.aborted) setDanmakuLoading(false); });
    return () => ctrl.abort();
  }, [path, cloudInfo, sensitiveMedia, incognito, danmakuContext?.password, danmakuContext?.sidecarXmlUrl]);

  const danmakuHeatmap = useMemo(() => computeDanmakuHeatmap(danmakuComments, duration), [danmakuComments, duration]);

  const updateDanmakuPrefs = useCallback((next: DanmakuPrefs) => {
    setDanmakuPrefs(next);
    saveDanmakuPrefs(next);
  }, []);

  const onImportDanmaku = useCallback((file: File) => {
    if (file.size > 12 * 1024 * 1024) { setNotice("弹幕文件不能超过 12 MB"); return; }
    void file.text().then(text => {
      const parsed = parseDanmakuFile(text, file.name);
      if (!parsed.length) { setNotice("未在文件中识别到有效弹幕"); return; }
      setDanmakuComments(parsed);
      setDanmakuMatch({ key: "local:" + file.name, anime: file.name, episode_title: "", source: "local", count: parsed.length });
      setNotice(`已加载本地弹幕 ${parsed.length} 条`);
    }).catch(() => setNotice("读取本地弹幕失败"));
  }, []);

  const onSendDanmaku = useCallback(async (req: { text: string; m: 1 | 4 | 5; c: number }): Promise<boolean> => {
    if (sensitiveMedia || incognito) return false;
    const at = Math.max(0, ref.current?.currentTime ?? time);
    try {
      const res = await danmakuApi.send({
        path,
        password: danmakuContext?.password ?? "",
        t: at,
        m: req.m,
        c: req.c,
        text: req.text,
      });
      const item: DanmakuComment = { ...res.item, self: true };
      setDanmakuComments(prev => [...prev, item].sort((a, b) => a.t - b.t));
      if (!danmakuPrefs.enabled) {
        updateDanmakuPrefs({ ...danmakuPrefs, enabled: true });
      }
      return true;
    } catch {
      setNotice("发送弹幕失败");
      return false;
    }
  }, [sensitiveMedia, incognito, path, danmakuContext?.password, time, danmakuPrefs, updateDanmakuPrefs]);

  const latest = useRef({ playNext, tracks, speed, locked, adultVideo, incognito, writeSignal, addAdultBookmark, toggleFit, applySpeed, captureScreenshot, onToggleWebFullscreen, phase, danmakuPrefs, updateDanmakuPrefs });
  latest.current = { playNext, tracks, speed, locked, adultVideo, incognito, writeSignal, addAdultBookmark, toggleFit, applySpeed, captureScreenshot, onToggleWebFullscreen, phase, danmakuPrefs, updateDanmakuPrefs };

  useEffect(() => {
    if (!carryFullscreen) return;
    carryFullscreen = false;
    void root.current?.requestFullscreen?.().catch(() => setNotice("已到下一集 · 按 F 回到全屏"));
  }, []);

  // Keys while the player is open. They win over the viewer's (arrows seek instead of paging).
  useEffect(() => {
    const endArrowBoost = (seekIfShort: boolean): void => {
      clearTimeout(arrowHoldRef.current.timer);
      const v = ref.current;
      if (arrowHoldRef.current.active) {
        if (v) v.playbackRate = arrowHoldRef.current.prevSpeed || latest.current.speed || 1;
        arrowHoldRef.current.active = false;
        setHoldArrow3x(false);
      } else if (seekIfShort && v && !v.paused && latest.current.phase === "ready" && !latest.current.locked) {
        seekBy(5);
      }
    };
    const onKey = (event: KeyboardEvent): void => {
      if (episodeDrawerOpen) {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopImmediatePropagation();
          setEpisodeDrawerOpen(false);
        }
        return;
      }
      if (queueOpen) {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopImmediatePropagation();
          setQueueOpen(false);
        } else if (event.key.startsWith("Arrow")) event.stopImmediatePropagation();
        return;
      }
      if (useUi.getState().dialog || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      const v = ref.current;
      if (!v) return;
      const key = event.key.toLowerCase();
      const handled = () => { event.preventDefault(); event.stopImmediatePropagation(); };
      if (latest.current.locked) {
        handled();
        if (key === "escape") { setLocked(false); setLockHint(false); setNotice("已解锁屏幕"); }
        else flashLockHint(2000);
        return;
      }
      if (key === " " && event.target instanceof HTMLButtonElement && event.target.matches(":focus-visible")) return;
      if (Number.isFinite(v.duration) && v.duration > 0 && !event.shiftKey &&
          (/^[0-9]$/.test(key) || key === "home" || key === "end")) {
        handled();
        const fraction = key === "home" ? 0 : key === "end" ? 1 : Number(key) / 10;
        v.currentTime = Math.max(0, Math.min(v.duration - .1, v.duration * fraction));
        setTime(v.currentTime);
        setNotice(formatClock(v.currentTime) + " · " + Math.round(fraction * 100) + "%");
      }
      else if (key === " " || key === "k") { handled(); toggle(); }
      else if (key === "arrowleft" && !event.shiftKey) { handled(); seekBy(-5); }
      else if (key === "arrowright" && !event.shiftKey) {
        handled();
        if (v.paused || latest.current.phase !== "ready") {
          seekBy(5);
        } else if (!event.repeat && !arrowHoldRef.current.active) {
          clearTimeout(arrowHoldRef.current.timer);
          arrowHoldRef.current.timer = window.setTimeout(() => {
            const cur = ref.current;
            if (!cur || cur.paused) return;
            arrowHoldRef.current.prevSpeed = cur.playbackRate;
            arrowHoldRef.current.active = true;
            cur.playbackRate = Math.max(3, latest.current.speed);
            setHoldArrow3x(true);
          }, 220);
        }
      }
      else if (key === "j") { handled(); seekBy(-10); }
      else if (key === "l") { handled(); seekBy(10); }
      else if (key === "m") { handled(); setVolume({ muted: !v.muted }); }
      else if (key === "f") { handled(); toggleFullscreen(); }
      else if ((key === "w" || key === "t") && latest.current.onToggleWebFullscreen) { handled(); latest.current.onToggleWebFullscreen(); }
      else if (key === "z") { handled(); latest.current.toggleFit(); }
      else if (key === "b" && latest.current.adultVideo) { handled(); void latest.current.addAdultBookmark(); }
      else if (key === "[" || key === "]") {
        handled();
        const curIdx = LONG_SPEEDS.indexOf(latest.current.speed as (typeof LONG_SPEEDS)[number]);
        const baseIdx = curIdx >= 0 ? curIdx : LONG_SPEEDS.indexOf(1);
        const nextIdx = Math.min(LONG_SPEEDS.length - 1, Math.max(0, baseIdx + (key === "]" ? 1 : -1)));
        const nextSpd = LONG_SPEEDS[nextIdx];
        latest.current.applySpeed(nextSpd);
        setNotice(`播放速度 ${nextSpd}×`);
      } else if (/^[0-9]$/.test(key) && v.duration > 0) {
        handled();
        const pct = Number(key) * 10;
        const target = (pct / 100) * v.duration;
        v.currentTime = target;
        setTime(target);
        setNotice(`已跳转至 ${pct}%（${formatClock(target)}）`);
      } else if (key === "n" && event.shiftKey) { handled(); latest.current.playNext(); }
      else if (key === "s" && !event.shiftKey) { handled(); latest.current.captureScreenshot(); }
      else if (key === "c" && latest.current.tracks.length) {
        handled();
        setTrackName(name => { const on = name ? null : latest.current.tracks[0].name; setSubtitlesOff(!on); return on; });
      }
      else if (key === "d") {
        handled();
        const nextOn = !latest.current.danmakuPrefs.enabled;
        latest.current.updateDanmakuPrefs({ ...latest.current.danmakuPrefs, enabled: nextOn });
        setNotice(nextOn ? "已开启弹幕" : "已关闭弹幕");
      }
      else if (key === "arrowup") { handled(); setVolume({ volume: Math.min(1, v.volume + 0.1), muted: false }); }
      else if (key === "arrowdown") { handled(); setVolume({ volume: Math.max(0, v.volume - 0.1) }); }
    };
    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.key.toLowerCase() === "arrowright") endArrowBoost(true);
    };
    const onBlur = (): void => endArrowBoost(false);
    const timers = hoverTimersRef.current;
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      clearTimeout(arrowHoldRef.current.timer);
      clearTimeout(clickTimerRef.current);
      clearTimeout(timers.quality);
      clearTimeout(timers.speed);
      clearTimeout(timers.volume);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [queueOpen, episodeDrawerOpen, toggle, seekBy, setVolume, toggleFullscreen, flashLockHint]);

  // Touch & swipe gestures on video stage:
  // - Horizontal drag seeks continuously with centered time HUD (respecting rotated cssLandscape)
  // - Long-press (350ms) engages temporary 2x playback speed until released
  // - Double tap on left/right seeks seekStep; single tap toggles controls
  const taps = useRef({ at: 0, x: 0, timer: 0, touch: false, shown: true });
  const swipeRef = useRef<{
    pointerId: number;
    x: number;
    y: number;
    startTime: number;
    target: number | null;
    active: boolean;
    adjust?: "light";
    level?: number;
    side: number;
  } | null>(null);
  const swipeCommitAt = useRef(0);
  const [swipeHud, setSwipeHud] = useState<{ target: number; delta: number } | null>(null);
  const seekStep = 5;

  const startHold2x = (): void => {
    if (locked || phase !== "ready" || !playing) return;
    clearTimeout(holdRef.current.timer);
    holdRef.current.timer = window.setTimeout(() => {
      const v = ref.current;
      if (!v || v.paused || swipeRef.current?.active) return;
      holdRef.current.prevSpeed = v.playbackRate;
      holdRef.current.active = true;
      v.playbackRate = Math.max(2, speed);
      setHold2x(true);
    }, 350);
  };
  const endHold2x = (): void => {
    clearTimeout(holdRef.current.timer);
    if (holdRef.current.active) {
      const v = ref.current;
      if (v) v.playbackRate = holdRef.current.prevSpeed || speed || 1;
      setHold2x(false);
      window.setTimeout(() => { holdRef.current.active = false; }, 60);
    }
  };

  const onStagePointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (locked) return;
    const isTouch = event.pointerType !== "mouse";
    taps.current.touch = isTouch;
    taps.current.shown = visibleRef.current;
    if (isTouch) {
      const rect = event.currentTarget.getBoundingClientRect();
      const side = cssLandscape
        ? (rect.height > 0 ? (event.clientY - rect.top) / rect.height : 0.5)
        : (rect.width > 0 ? (event.clientX - rect.left) / rect.width : 0.5);
      swipeRef.current = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        startTime: ref.current?.currentTime ?? time,
        target: null,
        active: false,
        side,
      };
    } else {
      swipeRef.current = null;
    }
    startHold2x();
  };

  const onStagePointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const st = swipeRef.current;
    if (!st || st.pointerId !== event.pointerId || holdRef.current.active) return;
    const dx = event.clientX - st.x;
    const dy = event.clientY - st.y;
    const { x: localX, y: localY } = mapRotatedDelta(dx, dy, cssLandscape);
    if (sideGestures && !st.active && !st.adjust && Math.abs(localY) > 14 && Math.abs(localY) > Math.abs(localX) * 1.15 && st.side < 0.28) {
      clearTimeout(holdRef.current.timer);
      st.adjust = "light";
      st.level = brightness;
      try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* pointer released */ }
    }
    if (st.adjust === "light") {
      clearTimeout(brightnessHudTimerRef.current);
      const stageH = Math.max(160, event.currentTarget.clientHeight * 0.65);
      const level = saveSessionBrightness((st.level ?? 1) - localY / stageH);
      setBrightness(level);
      setBrightnessHud(level);
      return;
    }
    const dur = duration || ref.current?.duration || 0;
    if (!st.active) {
      if (dur > 0 && Math.abs(localX) > 14 && Math.abs(localX) > Math.abs(localY) * 1.2) {
        clearTimeout(holdRef.current.timer);
        st.active = true;
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* ignore */ }
      } else if (Math.abs(localY) > 18 && Math.abs(localY) > Math.abs(localX)) {
        // Right-side / center vertical swipe does nothing (explicitly no right-side volume gesture).
        clearTimeout(holdRef.current.timer);
        swipeRef.current = null;
        return;
      } else {
        return;
      }
    }
    if (dur <= 0) return;
    const delta = swipeSeekSeconds(dx, dy, cssLandscape, dur);
    const target = Math.min(Math.max(0, dur - 0.5), Math.max(0, st.startTime + delta));
    st.target = target;
    setSwipeHud({ target, delta: Math.round(target - st.startTime) });
  };

  const finishSwipe = (commit: boolean): void => {
    endHold2x();
    const st = swipeRef.current;
    swipeRef.current = null;
    if (st?.adjust === "light") {
      swipeCommitAt.current = Date.now();
      clearTimeout(brightnessHudTimerRef.current);
      brightnessHudTimerRef.current = window.setTimeout(() => setBrightnessHud(null), 550);
    }
    if (st?.active) {
      const target = st.target ?? swipeHud?.target ?? null;
      if (commit && target !== null) {
        const v = ref.current;
        if (v) v.currentTime = target;
        setTime(target);
      }
      swipeCommitAt.current = Date.now();
      setSwipeHud(null);
    }
  };

  const onSurfaceClick = (event: React.MouseEvent<HTMLDivElement>): void => {
    if (locked || holdRef.current.active || Date.now() - swipeCommitAt.current < 180) return;
    if (phase !== "ready" && phase !== "loading") return;
    if (episodeDrawerOpen) {
      setEpisodeDrawerOpen(false);
      return;
    }
    if (speedMenu || qualityMenu || subMenu || toolsMenu || volumeMenu) {
      setSpeedMenu(false); setQualityMenu(false); setSubMenu(false); setToolsMenu(false); setVolumeMenu(false);
      return;
    }
    if (!taps.current.touch) {
      if (event.detail >= 2) {
        clearTimeout(clickTimerRef.current);
        return;
      }
      clearTimeout(clickTimerRef.current);
      clickTimerRef.current = window.setTimeout(() => { toggle(); }, 180);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const x = cssLandscape
      ? (event.clientY - rect.top) / rect.height
      : (event.clientX - rect.left) / rect.width;
    const now = Date.now();
    const state = taps.current;
    if (now - state.at < 260) {
      clearTimeout(state.timer);
      state.at = 0;
      if (x < 0.35) seekBy(-seekStep);
      else if (x > 0.65) seekBy(seekStep);
      else toggle();
      return;
    }
    state.at = now;
    state.x = x;
    state.timer = window.setTimeout(() => {
      if (onToggleChrome) onToggleChrome();
      else setActive(v => !v);
    }, 260);
  };

  const closeAllMenus = (): void => { setSpeedMenu(false); setQualityMenu(false); setSubMenu(false); setDanmakuMenu(false); setToolsMenu(false); setVolumeMenu(false); setTranscriptOpen(false); };
  const visible = !locked && (keyFocus || (chrome ?? active) || !playing || scrubbing || speedMenu || qualityMenu || subMenu || danmakuMenu || toolsMenu || volumeMenu || episodeDrawerOpen);
  useEffect(() => { onControlsChange?.(visible); }, [visible, onControlsChange]);
  // Actual controls change height with the safe area, device rotation and available playback tools.
  useEffect(() => {
    const container = root.current;
    const bar = dock.current;
    if (!container || !bar || !visible || typeof ResizeObserver === "undefined") return;
    const measure = () => container.style.setProperty("--transport-height", Math.max(0, bar.offsetHeight - 32) + "px");
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    return () => {
      observer.disconnect();
      container.style.removeProperty("--transport-height");
    };
  }, [visible, phase]);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const players = externalPlayers(absolute(src));
  const VolumeIcon = muted || volume === 0 ? SpeakerSlashIcon : volume < 0.5 ? SpeakerLowIcon : SpeakerHighIcon;
  const showCover = phase !== "ready" || (waiting && time === 0);
  const activePreview = swipeHud ? { target: swipeHud.target, delta: swipeHud.delta } : scrubPreview !== null ? { target: scrubPreview, delta: null as number | null } : null;

  const onStageWheel = (event: React.WheelEvent<HTMLDivElement>): void => {
    if (locked || queueOpen || episodeDrawerOpen || transcriptOpen) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest(".transport-tools, .transport-captions, .transport-quality, .transport-rate")) return;
    if (Math.abs(event.deltaY) < 4) return;
    const cur = muted ? 0 : volume;
    const nextVol = Math.round(Math.min(1, Math.max(0, cur + (event.deltaY < 0 ? 0.05 : -0.05))) * 100) / 100;
    setVolume({ volume: nextVol, muted: nextVol === 0 });
    setNotice(nextVol === 0 ? "已静音" : `音量 ${Math.round(nextVol * 100)}%`);
  };

  const openHoverMenu = (key: "quality" | "speed" | "volume", setter: (v: boolean) => void) => {
    if (!canHover) return;
    clearTimeout(hoverTimersRef.current[key]);
    setter(true);
  };
  const closeHoverMenu = (key: "quality" | "speed" | "volume", setter: (v: boolean) => void) => {
    if (!canHover) return;
    clearTimeout(hoverTimersRef.current[key]);
    hoverTimersRef.current[key] = window.setTimeout(() => setter(false), 140);
  };

  return (
    <div ref={root}
      onWheel={onStageWheel}
      className={`video-player absolute inset-0 overflow-hidden bg-stage-deep ${visible || locked ? "" : "cursor-none"}`}>
      <video
        ref={node => { ref.current = node; setElement(node); }}
        {...{ "x-webkit-airplay": "allow" }}
        playsInline
        preload="metadata"
        className={`absolute inset-0 size-full transition-transform duration-200 ${fitMode === "cover" ? "object-cover" : "object-contain"}`}
        style={{ transform: mirrored ? "scaleX(-1)" : undefined, filter: brightness < 1 ? `brightness(${brightness})` : undefined }}
        onLoadedMetadata={event => {
          const v = event.currentTarget as HTMLVideoElement & {
            audioTracks?: { length: number; [k: number]: { enabled: boolean; label?: string; language?: string } };
          };
          v.playbackRate = speed;
          setDuration(v.duration || 0);
          if (v.videoWidth) {
            onAspect?.(v.videoWidth / v.videoHeight);
            setSize(`${v.videoWidth}×${v.videoHeight}`);
            setIsVerticalVideo(v.videoHeight > v.videoWidth);
          }
          if (!hlsRef.current && v.audioTracks && v.audioTracks.length > 1) {
            const list: Array<{ index: number; label: string; active: boolean; kind: "hls" | "native" }> = [];
            for (let i = 0; i < v.audioTracks.length; i++) {
              const tr = v.audioTracks[i];
              list.push({
                index: i,
                label: tr.label || tr.language?.toUpperCase() || `音轨 ${i + 1}`,
                active: !!tr.enabled,
                kind: "native",
              });
            }
            setAudioTracks(list);
          }
          const r = recovery.current;
          const initialTarget = (): number | null => {
            if (initialResumeApplied.current) return null;
            initialResumeApplied.current = true;
            const jumpTo = consumeSeekTarget(path) ?? (!adultVideo ? resumeAt(path) : 0);
            if (jumpTo <= 0) return null;
            setResumed(jumpTo);
            return jumpTo;
          };
          const clampSeek = (seek: number): number => Math.max(0, Math.min(seek, Number.isFinite(v.duration) ? v.duration - 0.1 : Infinity));
          if (r.restoring && r.checkpoint) {
            const { time: seek, paused } = r.checkpoint;
            const target = clampSeek(seek ?? lastPosition.current ?? initialTarget() ?? v.currentTime);
            initialResumeApplied.current = true;
            v.currentTime = target;
            lastPosition.current = target;
            recoveryBaseline.current = target;
            setTime(target);
            r.restoring = false;
            r.checkpoint = null;
            if (paused) {
              setWaiting(false);
              setPhase("ready");
            } else {
              const version = mediaVersion.current;
              void v.play().catch((error: unknown) => {
                if (ref.current === v && mediaVersion.current === version && error instanceof DOMException && error.name === "NotAllowedError") {
                  setPhase(state => state === "failed" ? state : "blocked");
                }
              });
            }
          } else {
            const target = initialTarget();
            if (target !== null) v.currentTime = clampSeek(target);
            lastPosition.current = v.currentTime;
          }
          progressAt.current = performance.now();
        }}
        onDurationChange={event => setDuration(event.currentTarget.duration || 0)}
        onLoadedData={event => {
          const v = event.currentTarget;
          if (!liveSnapAttemptedRef.current && previewFrames.length === 0 && !incognito && v.videoWidth > 0 && v.videoHeight > 0) {
            liveSnapAttemptedRef.current = true;
            try {
              const c = document.createElement("canvas");
              c.width = 240;
              c.height = 135;
              const ctx = c.getContext("2d");
              if (ctx) {
                ctx.drawImage(v, 0, 0, 240, 135);
                const snap = c.toDataURL("image/jpeg", 0.72);
                if (snap) setPreviewFrames(prev => prev.length ? prev : [{ at: v.currentTime || 0, url: snap }]);
              }
            } catch { /* ignore cross-origin canvas */ }
          }
        }}
        onSeeking={() => {
          seekStartedAtRef.current = performance.now();
          mediaClock.current = null;
          setSeeking(true);
        }}
        onSeeked={event => {
          setSeeking(false);
          if (!recovery.current.queued && !recovery.current.restoring) lastPosition.current = event.currentTarget.currentTime;
          if (recovery.current.attempted) recoveryBaseline.current = event.currentTarget.currentTime;
        }}
        onPlay={event => {
          if (privateSession && (document.hidden || queueOpen)) { event.currentTarget.pause(); return; }
          privacyPause.current = false;
          shouldPlay.current = true;
          if (recovery.current.checkpoint) recovery.current.checkpoint.paused = false;
          event.currentTarget.playbackRate = holdRef.current.active ? Math.max(2, speed) : speed;
          setPlaying(true);
          setEnded(false);
        }}
        onPause={event => {
          setPlaying(false);
          const r = recovery.current;
          if (r.request || r.queued || r.restoring || event.currentTarget.error) return;
          shouldPlay.current = false;
          if (r.checkpoint) r.checkpoint.paused = true;
          persistProgress(event.currentTarget.currentTime, event.currentTarget.duration);
        }}
        onPlaying={event => {
          setWaiting(false); setSeeking(false); setStuck(false);
          if (event.currentTarget.videoWidth === 0) {
            if (source?.kind === "origin") originFailed(); else showFailure();
            event.currentTarget.pause();
          }
          else setPhase("ready");
        }}
        onWaiting={() => setWaiting(true)}
        onCanPlay={() => { setWaiting(false); setSeeking(false); }}
        onCanPlayThrough={() => { setWaiting(false); setSeeking(false); }}
        onProgress={event => {
          const ranges = event.currentTarget.buffered;
          setBuffered(Array.from({ length: ranges.length }, (_, i) => [ranges.start(i), ranges.end(i)] as [number, number]));
        }}
        onTimeUpdate={event => {
          const v = event.currentTarget;
          const r = recovery.current;
          if (r.queued || r.restoring) return;
          if ((r.attempted || r.waitForNetwork) && !v.paused && !v.seeking && v.currentTime - recoveryBaseline.current >= 0.25) {
            // The old stream can recover on its own while a replacement is
            // being looked up. Its next real playback tick wins that race.
            cancelRefresh(r);
            r.attempted = false;
            r.checkpoint = null;
            r.waitForNetwork = false;
            setPhase("ready");
            setWaiting(false);
            setStuck(false);
          }
          lastPosition.current = v.currentTime;
          if (loopRange.a !== null && loopRange.b !== null && loopRange.b > loopRange.a + 0.5 && v.currentTime >= loopRange.b) {
            v.currentTime = loopRange.a;
            setTime(loopRange.a);
            return;
          }
          setTime(v.currentTime);
          if (!v.paused) {
            const prevClock = mediaClock.current;
            const delta = prevClock !== null ? v.currentTime - prevClock : 0;
            if (!r.request && prevClock !== null && delta > 0.03 && delta < 1.5) {
              if (seeking) setSeeking(false);
              if (waiting) setWaiting(false);
              if (phase === "loading" && v.videoWidth > 0) setPhase("ready");
            }
            if (!v.seeking && v.currentTime !== mediaClock.current) {
              mediaClock.current = v.currentTime;
              progressAt.current = performance.now();
            }
          }
          if (
            outroSecs > 0
            && next
            && sleepMode !== "episode"
            && !outroTriggeredRef.current
            && v.duration > outroSecs + 60
            && v.currentTime > 30
            && v.duration - v.currentTime <= outroSecs
          ) {
            outroTriggeredRef.current = true;
            persistProgress(v.duration, v.duration);
            setNotice("跳过片尾 · 即将播放下一集");
            playNext();
            return;
          }
          if (Math.abs(v.currentTime - saved.current) < 4) return;
          saved.current = v.currentTime;
          persistProgress(v.currentTime, v.duration);
        }}
        onRateChange={event => { if (!holdRef.current.active) setSpeed(event.currentTarget.playbackRate); }}
        onEnded={event => {
          setPlaying(false);
          setSeeking(false);
          setWaiting(false);
          persistProgress(event.currentTarget.duration, event.currentTarget.duration);
          if (sleepMode === "episode") {
            setSleepMode("off");
            setEnded(false);
            setNotice("本集已播完，定时停止生效");
            return;
          }
          setEnded(true);
        }}
        onError={event => {
          if (source?.kind !== "origin") {
            if (!hlsRef.current && event.currentTarget.error?.code !== 1) reloadCloud();
            return;
          }
          originFailed();
        }}
      />

      <DanmakuLayer
        video={ref.current}
        comments={danmakuComments}
        prefs={danmakuPrefs}
        delay={danmakuDelay}
      />

      {track && (localSub || urlOfTrack(track.name)) && phase === "ready" && (
        <SubtitleLayer key={localSub ? `local:${localSub.track.name}` : track.name} video={ref.current} track={track}
          url={localSub ? "" : urlOfTrack(track.name)} localContent={localSub?.content}
          delay={subDelay} lifted={visible} previewTime={activePreview?.target ?? null} style={subStyle}
          onFailed={() => { setNotice(`字幕「${track.label}」读不出来`); setLocalSub(null); setTrackName(null); }} />
      )}

      <TranscriptDrawer
        open={transcriptOpen && !!track && phase === "ready"}
        onClose={() => setTranscriptOpen(false)}
        track={track}
        url={localSub ? "" : (track ? urlOfTrack(track.name) : "")}
        localContent={localSub?.content}
        currentTime={time}
        delay={subDelay}
        mobileSheet={!cssLandscape && isMobile}
        onSeek={targetSec => {
          const v = ref.current;
          if (v) { v.currentTime = targetSec; setTime(targetSec); }
        }}
        onDelay={(nextDelay, cue) => {
          const saved = saveSubDelay(path, nextDelay);
          setSubDelay(saved);
          if (cue) setNotice(`已按台词校准（${saved > 0 ? "+" : ""}${saved.toFixed(1)}s）`);
        }}
        onBakeDelay={onUploadSubtitle ? raw => void bakeSubtitleDelay(raw) : undefined}
        bakingDelay={bakingDelay}
      />

      {/* Poster and loading: the thumbnail, blurred, until the first frame. */}
      <AnimatePresence>
        {showCover && (
          <motion.div key="cover" className="pointer-events-none absolute inset-0" initial={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.6 } }}>
            {thumb && <img src={thumb} alt="" referrerPolicy="no-referrer" className="absolute inset-0 size-full scale-110 object-cover opacity-45 blur-2xl" />}
            <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgb(6_6_7/0.2)_0%,rgb(6_6_7/0.85)_75%)]" />
          </motion.div>
        )}
      </AnimatePresence>

      {/* Interactive touch/mouse stage */}
      <div
        className="absolute inset-0 touch-none"
        onPointerDown={onStagePointerDown}
        onPointerMove={onStagePointerMove}
        onPointerUp={() => finishSwipe(true)}
        onPointerCancel={() => finishSwipe(false)}
        onPointerLeave={() => endHold2x()}
        onClick={onSurfaceClick}
        onDoubleClick={event => { if (!taps.current.touch && !locked) { event.preventDefault(); clearTimeout(clickTimerRef.current); toggleFullscreen(); } }}
      />

      {/* Keep decoded storyboard sprite sheet warm in browser compositor memory while player is open */}
      {activeSpriteUrl && (
        <img src={activeSpriteUrl} alt="" aria-hidden decoding="sync" className="pointer-events-none absolute left-0 top-0 size-px opacity-0" />
      )}

      {/* Centered swipe-to-seek / scrubber-drag HUD (with pre-decoded storyboard frame preview) */}
      <AnimatePresence>
        {activePreview && duration > 0 && (() => {
          const frame = nearestPreviewFrame(previewFrames, activePreview.target);
          return (
            <motion.div key="seek-hud"
              initial={{ opacity: 0, scale: 0.92, y: 6 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.94 }}
              transition={{ duration: 0.14 }}
              className={`pointer-events-none absolute left-1/2 top-1/2 z-[5] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-[14px] bg-[#141518]/86 text-center text-white backdrop-blur-xl ${frame ? "w-56 p-2" : "w-48 px-4 py-3"}`}
              style={{ boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.14), 0 16px 36px -12px rgb(0 0 0 / 0.72)" }}>
              {!frame && cinema && !incognito && source && !hidden && !(navigator as Navigator & {connection?: {saveData?: boolean}}).connection?.saveData && (
                <ShortPreview inline time={activePreview.target} hls={source.kind !== "origin"}
                  src={source.kind === "origin" ? url : cloudInfo?.ticket ? `${apiBase}/tgvio/hls/${cloudInfo.ticket}/${source.kind === "abr" ? "auto" : encodeURIComponent(source.quality.id)}/index.m3u8` : ""} />
              )}
              {frame && (
                <PreviewThumb frame={frame} className="mb-2 aspect-video w-full rounded-[9px] object-cover" />
              )}
              <div className="font-mono text-[16px] font-semibold tabular">
                {formatClock(activePreview.target)}
                <span className="text-[12px] font-normal text-white/50"> / {formatClock(duration)}</span>
              </div>
              {activePreview.delta !== null && (
                <p className="mt-0.5 font-mono text-[12px] font-medium text-accent tabular">
                  {activePreview.delta >= 0 ? `+${activePreview.delta}s` : `${activePreview.delta}s`}
                </p>
              )}
              <div className="mt-2 h-[3px] w-full overflow-hidden rounded-full bg-white/20">
                <div className="h-full origin-left bg-accent" style={{ transform: `scaleX(${Math.min(1, Math.max(0, activePreview.target / duration))})` }} />
              </div>
            </motion.div>
          );
        })()}
      </AnimatePresence>

      {/* Centered left-edge brightness gesture HUD */}
      <AnimatePresence>
        {brightnessHud !== null && (
          <motion.div key="brightness-hud"
            data-testid="brightness-hud"
            initial={{ opacity: 0, scale: 0.92, y: 6 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.94 }}
            transition={{ duration: 0.14 }}
            className="pointer-events-none absolute left-1/2 top-1/2 z-[5] w-44 -translate-x-1/2 -translate-y-1/2 rounded-[14px] bg-[#141518]/86 px-4 py-3 text-white backdrop-blur-xl"
            style={{ boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.14), 0 16px 36px -12px rgb(0 0 0 / 0.72)" }}>
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-white/90">
                {brightnessHud >= 0.55
                  ? <SunIcon size={16} weight="fill" className="text-accent" />
                  : <SunDimIcon size={16} weight="fill" className="text-accent" />}
                画面亮度
              </span>
              <span className="font-mono text-[13px] font-semibold text-white tabular">{Math.round(brightnessHud * 100)}%</span>
            </div>
            <div className="mt-2.5 h-[3px] w-full overflow-hidden rounded-full bg-white/20">
              <div className="h-full origin-left bg-accent" style={{ transform: `scaleX(${Math.min(1, Math.max(0.2, brightnessHud))})` }} />
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {(hold2x || holdArrow3x) && (
          <motion.div key="hold2x" className="pointer-events-none absolute left-1/2 top-16 -translate-x-1/2 flex items-center gap-1.5 rounded-full bg-black/75 px-3.5 py-1.5 text-[12.5px] font-medium text-accent backdrop-blur-xl"
            initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }}>
            <FastForwardIcon size={14} weight="fill" />{holdArrow3x ? `${Math.max(3, speed)}× 快进播放中` : `${Math.max(2, speed)}× 倍速播放中`}
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {phase !== "failed" && !stuck && phase !== "blocked" && !activePreview && brightnessHud === null && (waiting || seeking || (phase === "loading" && shouldPlay.current)) && (
          <motion.div key="wait" data-testid="buffering-loader" className="pointer-events-none absolute inset-0 z-[4] grid place-items-center"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: { delay: phase === "loading" ? 0 : 0.16 } }}
            exit={{ opacity: 0 }}>
            <div className="flex flex-col items-center gap-2.5 rounded-[16px] bg-black/72 px-5 py-3.5 text-white backdrop-blur-xl"
              style={{ boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.14), 0 16px 36px -12px rgb(0 0 0 / 0.7)" }}>
              <span className="loader-bars" aria-hidden><i /><i /><i /><i /></span>
              <p role="status" className="text-[12.5px] font-medium text-white/85">
                {seeking ? "正在跳转缓冲"
                  : !source ? "正在查找可用的播放线路"
                    : phase === "ready" ? "视频缓冲中"
                      : source.kind !== "origin" ? "正在连接云端播放"
                        : url === fallback ? "正在通过代理读取原画" : "正在加载原画"}
              </p>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <Flash flash={flash} />

      <AnimatePresence>
        {!playing && phase === "ready" && !flash && !scrubbing && !locked && !activePreview && (
          <motion.button key="paused" type="button" aria-label="播放" onClick={toggle}
            className="transport-orbit absolute left-1/2 top-1/2 -ml-9 -mt-9 grid size-18 place-items-center rounded-full bg-black/55 text-white backdrop-blur-xl transition-colors hover:bg-accent hover:text-accent-ink sm:left-auto sm:top-auto sm:right-6 sm:bottom-20 sm:ml-0 sm:mt-0 sm:size-14"
            style={{ boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.18), 0 20px 50px -20px rgb(0 0 0 / 0.7)" }}
            initial={{ opacity: 0, scale: 0.7 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 1.15 }} transition={spring.pop}>
            {duration > 0 && <svg viewBox="0 0 80 80" className="pointer-events-none absolute -inset-1 size-[calc(100%+8px)] -rotate-90" aria-hidden>
              <circle cx="40" cy="40" r="38" fill="none" stroke="white" strokeOpacity=".25" strokeWidth="2" />
              <motion.circle cx="40" cy="40" r="38" fill="none" stroke="var(--accent)" strokeLinecap="round" strokeWidth="3"
                initial={{ pathLength: 0 }} animate={{ pathLength: Math.min(1, time / duration) }} transition={spring.soft} />
            </svg>}
            <PlayIcon size={26} weight="fill" className="translate-x-0.5" />
          </motion.button>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {skip && (
          <motion.span key={skip.id} className={`pointer-events-none absolute top-1/2 -mt-8 grid size-16 place-items-center rounded-full bg-white/12 text-[13px] font-semibold text-white backdrop-blur-md ${skip.side < 0 ? "left-[14%]" : "right-[14%]"}`}
            initial={{ opacity: 0, scale: 0.7, x: skip.side * -10 }} animate={{ opacity: 1, scale: 1, x: 0 }} exit={{ opacity: 0, scale: 1.2, x: skip.side * 16 }} transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
            onAnimationComplete={() => window.setTimeout(() => setSkip(current => current?.id === skip.id ? null : current), 250)}>
            {skip.side < 0 ? "-" : "+"}{skip.secs}s
          </motion.span>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {phase === "blocked" && (
          <motion.button key="blocked" className="absolute inset-0 grid place-items-center" onClick={toggle} aria-label="播放"
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, scale: 1.15 }} transition={spring.soft}>
            <span className="relative grid size-20 place-items-center rounded-full bg-accent text-accent-ink">
              <span className="absolute inset-0 animate-ping rounded-full bg-accent/40 [animation-duration:1.8s]" />
              <PlayIcon size={30} weight="fill" className="relative translate-x-0.5" />
            </span>
          </motion.button>
        )}
        {(phase === "failed" || stuck) && (
          <motion.div key="help" className="absolute inset-0 grid place-items-center p-4"
            initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={spring.soft}>
            <div className="w-full max-w-sm rounded-[18px] bg-black/60 p-5 text-center text-white backdrop-blur-xl" style={{ boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.1)" }}>
              <p className="font-semibold">{phase === "failed" ? "暂时无法播放" : phase === "loading" ? "还没开始播放" : "视频缓冲时间较长"}</p>
              <p className="mt-1.5 text-[13px] leading-relaxed text-white/65">
                {phase === "failed"
                  ? recovery.current.waitForNetwork ? "网络已断开，恢复连接后会自动重试。" : source && source.kind !== "origin" ? "云端视频未能播放，可以重新获取播放地址或切换原画。" : "原画未能播放，可以重试或用外部播放器打开。"
                  : "可以继续等，也可以重试或换个播放器。"}
              </p>
              {cloudInfo && source?.kind === "origin" && (
                <button className="btn btn-primary mt-4 w-full" onClick={() => switchTo({ kind: "cloud", quality: bestCloud(cloudInfo.qualities) })}>
                  <PlayIcon size={15} weight="fill" />用网盘云端 {bestCloud(cloudInfo.qualities).name} 播放
                </button>
              )}
              {source && source.kind !== "origin" && (
                <button className="btn btn-line mt-3 w-full text-white" onClick={() => switchTo({ kind: "origin" }, "已尝试切换原画直连")}>
                  切回原画试试
                </button>
              )}
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                {players.map(player => (
                  <a key={player.label} href={player.href} className="rounded-full bg-white/12 px-3.5 py-1.5 text-[13px] font-medium transition-colors hover:bg-white/20">{player.label}</a>
                ))}
              </div>
              <div className="mt-3 flex justify-center gap-1 text-[13px] text-white/75">
                <button className="rounded-full px-3 py-1.5 hover:bg-white/10" onClick={onDownload}>下载</button>
                <button className="rounded-full px-3 py-1.5 hover:bg-white/10" onClick={onCopy}>复制链接</button>
                {stuck && phase !== "failed" && (
                  <button className="rounded-full px-3 py-1.5 hover:bg-white/10" onClick={() => { setStuck(false); progressAt.current = performance.now(); }}>继续等</button>
                )}
                <button className="inline-flex items-center gap-1 rounded-full px-3 py-1.5 hover:bg-white/10" onClick={() => {
                  if (source && source.kind !== "origin") { reloadCloud(true); return; }
                  const r = recovery.current;
                  if (r.queued) return;
                  captureCheckpoint();
                  r.queued = true;
                  setUrl(`${src}${src.includes("?") ? "&" : "?"}_=${Date.now()}`);
                  setReloadKey(k => k + 1);
                  setPhase("loading"); setWaiting(true); setStuck(false);
                  progressAt.current = performance.now();
                }}><ArrowClockwiseIcon size={13} />重试</button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {notice && !toolsMenu && !speedMenu && !qualityMenu && !subMenu && (
          <motion.div key="notice" className="transport-floating pointer-events-none absolute left-1/2 top-3 z-[3] -translate-x-1/2 whitespace-nowrap rounded-full bg-black/72 px-3.5 py-1.5 text-[13px] text-white backdrop-blur-xl"
            initial={{ opacity: 0, y: -12, scale: 0.9 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -8 }} transition={spring.pop}>
            {notice}
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {resumed > 0 && !notice && !toolsMenu && !speedMenu && !qualityMenu && !subMenu && (
          <motion.div key="resume" className="transport-floating w-max absolute left-1/2 top-3 z-[3] flex -translate-x-1/2 items-center gap-1 rounded-full bg-black/60 py-1 pl-3.5 pr-1 text-[13px] text-white backdrop-blur-xl"
            initial={{ opacity: 0, y: -12, scale: 0.9 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -8 }} transition={spring.pop}>
            <span className="tabular">从 {formatClock(resumed)} 继续</span>
            <button className="rounded-full px-2.5 py-1 text-accent hover:bg-white/10" onClick={() => { const v = video(); if (v) v.currentTime = 0; setResumed(0); }}>从头播放</button>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {ended && !hidden && !queueOpen && next && phase === "ready" && !subMenu && !speedMenu && !qualityMenu && !toolsMenu && <NextUp key="next" next={next} onPlay={playNext} onCancel={() => setEnded(false)} />}
      </AnimatePresence>

      {hidden && <div className="absolute inset-0 z-[100] bg-black" />}
      {queueOpen && cinema && <div className="absolute inset-0 z-30 flex cursor-default items-end justify-center bg-black/50 sm:justify-end" onClick={() => setQueueOpen(false)}>
        <div role="dialog" aria-label="播放队列" className="max-h-[85%] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-3xl bg-[#171719] p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-white sm:m-4 sm:rounded-3xl" onClick={e => e.stopPropagation()}>
          <div className="flex items-center justify-between"><strong>播放队列</strong>
            <button type="button" autoFocus aria-label="关闭队列" className="grid size-11 place-items-center" onClick={() => setQueueOpen(false)}><XIcon size={20}/></button>
          </div>
          <MovieQueue playing />
          <label className="flex min-h-11 items-center justify-between text-sm">左侧竖滑调节亮度<input className="size-5" type="checkbox" checked={sideGestures} onChange={e => { setSideGestures(e.target.checked); saveSideGestures(e.target.checked); }} /></label>
          <button type="button" className="mt-2 h-11 w-full rounded-xl bg-white/10" onClick={cinema.lock}><LockSimpleIcon className="mr-2 inline" />立即上锁</button>
        </div>
      </div>}

      {/* Screen lock shield: blocks accidental touches until user taps Unlock */}
      {locked && (
        <div
          className="absolute inset-0 z-[6] flex items-end justify-center pb-12"
          onClick={e => {
            e.stopPropagation();
            flashLockHint(2400);
          }}
        >
          <AnimatePresence>
            {lockHint && (
              <motion.button type="button"
                onClick={e => { e.stopPropagation(); clearTimeout(lockHintTimer.current); setLocked(false); setLockHint(false); }}
                initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
                className="inline-flex items-center gap-1.5 rounded-full bg-black/75 px-4 py-2 text-[13px] font-medium text-white backdrop-blur-md"
                style={{ boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.16)" }}>
                <LockOpenIcon size={15} className="text-accent" />已锁定屏幕 · 点此解锁
              </motion.button>
            )}
          </AnimatePresence>
        </div>
      )}

      {/* Skip Intro pill for series / long videos during first 3.5 minutes */}
      <AnimatePresence>
        {!locked && !introSkipped && phase === "ready" && duration > 600 && time >= 2 && time < 210 && (
          <motion.button type="button" onClick={skipIntroNow}
            initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 16 }} transition={spring.snappy}
            className="transport-skip absolute bottom-20 right-3 z-[3] inline-flex items-center gap-1.5 rounded-full bg-black/70 px-3.5 py-1.5 text-[12.5px] font-medium text-white backdrop-blur-md hover:bg-black/85 sm:bottom-24 sm:right-5"
            style={{ boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.16)" }}>
            <FastForwardIcon size={14} weight="fill" className="text-accent" />跳过片头 +{introSecs}s
          </motion.button>
        )}
      </AnimatePresence>

      {/* Rotated landscape or native fullscreen top bar: 1-tap close/exit + title, clear of notch/home indicator */}
      {(cssLandscape || fullscreen) && !locked && (
        <motion.div
          className="absolute inset-x-0 top-0 z-[2] flex items-center gap-2 bg-gradient-to-b from-black/70 via-black/30 to-transparent pb-8 pt-3 pl-[max(1rem,env(safe-area-inset-top))] pr-[max(1rem,env(safe-area-inset-bottom))] text-white"
          initial={false}
          animate={{ opacity: visible ? 1 : 0, y: visible ? 0 : -12 }}
          transition={spring.snappy}
          style={{ pointerEvents: visible ? "auto" : "none" }}
        >
          <motion.button
            type="button"
            whileTap={{ scale: 0.88 }}
            onClick={() => {
              if (cssLandscape && onClose) { onClose(); return; }
              if (cssLandscape) setRotatedLandscape(false);
              else if (document.fullscreenElement) void document.exitFullscreen();
            }}
            aria-label={cssLandscape && onClose ? "关闭播放" : "退出全屏"}
            className="grid size-9 shrink-0 place-items-center rounded-full bg-white/12 text-white backdrop-blur-md hover:bg-white/20"
          >
            <CaretLeftIcon size={18} weight="bold" />
          </motion.button>
          <p className="min-w-0 flex-1 truncate text-[14px] font-medium">{meta?.title || path.split("/").pop()}</p>
          {sleepMode !== "off" && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-black/55 px-2.5 py-1 font-mono text-[11px] text-accent tabular">
              <MoonIcon size={12} weight="fill" />
              {sleepMode === "episode" ? "本集完" : formatClock(sleepRemain)}
            </span>
          )}
        </motion.div>
      )}

      {/* Bilibili-style 2px bottom micro-progress line when controls auto-hide */}
      {playing && !visible && !locked && duration > 0 && phase === "ready" && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-[1] h-[2px] bg-white/12" aria-hidden>
          <div className="h-full origin-left bg-accent/85" style={{ transform: `scaleX(${Math.min(1, time / duration)})` }} />
        </div>
      )}

      {/* In-player Episode Switcher Drawer (选集) */}
      <AnimatePresence>
        {episodeDrawerOpen && playlist && playlist.items.length > 1 && (
          <motion.aside
            role="region"
            aria-label="选集列表"
            initial={{ opacity: 0, x: 24 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 24 }}
            transition={spring.snappy}
            onClick={e => e.stopPropagation()}
            className="transport-episodes absolute bottom-[76px] right-3 top-12 z-[5] flex w-72 max-w-[calc(100%-1.5rem)] flex-col rounded-[16px] bg-[#121316]/92 text-white backdrop-blur-2xl sm:bottom-[84px] sm:right-4"
            style={{ boxShadow: "inset 0 1px 0 rgb(255 255 255 / 0.14), inset 0 0 0 1px rgb(255 255 255 / 0.1), 0 24px 54px -12px rgb(0 0 0 / 0.78)" }}
          >
            <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
              <div>
                <p className="text-[14px] font-semibold">选集</p>
                <p className="text-[11.5px] text-white/50 tabular">共 {playlist.items.length} 集</p>
              </div>
              <button type="button" aria-label="关闭选集" onClick={() => setEpisodeDrawerOpen(false)}
                className="grid size-8 place-items-center rounded-full text-white/70 hover:bg-white/12 hover:text-white">
                <XIcon size={16} />
              </button>
            </div>
            <div className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain p-2">
              {playlist.items.map((ep, idx) => {
                const isCur = ep.name === playlist.current;
                const dirPrefix = path.slice(0, Math.max(0, path.lastIndexOf("/")));
                const seen = watched(dirPrefix ? `${dirPrefix}/${ep.name}` : ep.name);
                return (
                  <button key={ep.name} type="button" aria-current={isCur ? "true" : undefined}
                    onClick={() => { setEpisodeDrawerOpen(false); if (!isCur) playlist.onSelect(ep.name); }}
                    className={`flex w-full items-center gap-2.5 rounded-[10px] px-3 py-2.5 text-left transition-colors ${isCur ? "bg-[#c4ec5c]/16 text-[#c4ec5c]" : "text-white/85 hover:bg-white/10"}`}>
                    <span className={`grid size-6 shrink-0 place-items-center rounded-[7px] font-mono text-[11px] font-semibold tabular ${isCur ? "bg-accent text-accent-ink" : "bg-white/10 text-white/65"}`}>
                      {idx + 1}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium">{ep.title}</span>
                      {seen > 0 && (
                        <span className="mt-0.5 block font-mono text-[11px] text-white/45 tabular">
                          {seen >= 1 ? "已看完" : `已看 ${Math.round(seen * 100)}%`}
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </motion.aside>
        )}
      </AnimatePresence>

      {/* Control bar: Bilibili-inspired ergonomic layout, scrubber on top. */}
      {phase !== "failed" && phase !== "blocked" && !locked && (
        <motion.div
          onPointerDown={() => onUserActivity?.()}
          onFocus={e => setKeyFocus(e.target.matches(":focus-visible"))}
          onBlur={() => setKeyFocus(false)}
          ref={dock}
          data-landscape={cssLandscape || undefined}
          data-visible={visible}
          className={`transport-dock pointer-events-none absolute inset-x-0 bottom-0 z-[2] bg-gradient-to-t from-black/92 via-black/55 to-transparent pt-10 ${cssLandscape ? "pb-3 pl-[max(1rem,env(safe-area-inset-top))] pr-[max(1rem,env(safe-area-inset-bottom))]" : "px-2.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:px-4"}`}
          initial={false}
          animate={{ opacity: visible ? 1 : 0, y: visible ? 0 : 12 }}
          transition={spring.snappy}
        >
          <div style={{ pointerEvents: visible ? "auto" : "none" }}>
          {cinema && <div className="flex justify-end gap-2">
            <button type="button" className="flex min-h-10 items-center gap-1.5 rounded-full bg-black/70 px-3 text-sm text-white ring-1 ring-white/25 hover:bg-white/20" aria-label="播放队列"
              onClick={() => { closeAllMenus(); ref.current?.pause(); setQueueOpen(true); }}>
              <ListBulletsIcon size={18}/>{incognito ? "无痕 · " : ""}队列 {cinema.queue.length || ""}
            </button>
          </div>}
          {duration > 0 && <div className="transport-status pointer-events-none hidden items-center justify-between gap-3 text-[13px] text-white/75">
            <span className="truncate">{size ? size.replace("×", " × ") : "视频"}{speed !== 1 && " · " + speed + "×"}</span>
            <span className="shrink-0 tabular">{Math.min(100,Math.floor(time / duration * 100))}%</span>
          </div>}
          <Scrubber video={ref.current} time={time} duration={duration} buffered={buffered} bookmarks={bookmarks} previewFrames={previewFrames} heatmap={danmakuPrefs.enabled ? danmakuHeatmap : null} loopRange={loopRange} rotated={cssLandscape} onScrub={setScrubbing}
            onPreview={setScrubPreview}
            onSeek={value => { const v = video(); if (v) v.currentTime = value; setTime(value); }} />
          <div className="transport-line flex flex-wrap items-center gap-0.5 text-white sm:flex-nowrap sm:gap-1">
            <div className="transport-play flex items-center gap-0.5">
              <IconButton label={playing ? "暂停" : "播放"} active={!playing} onClick={toggle}>
                <AnimatePresence mode="popLayout" initial={false}>
                  <motion.span key={playing ? "pause" : "play"} initial={{ scale: 0.4, opacity: 0, rotate: -40 }} animate={{ scale: 1, opacity: 1, rotate: 0 }} exit={{ scale: 0.4, opacity: 0 }} transition={spring.pop}>
                    {playing ? <PauseIcon size={19} weight="fill" /> : <PlayIcon size={19} weight="fill" />}
                  </motion.span>
                </AnimatePresence>
              </IconButton>
              {next && (
                <span className="transport-next" title={`下一集：${next.title}`}>
                  <IconButton label="下一集" onClick={playNext}><SkipForwardIcon size={19} weight="fill" /></IconButton>
                </span>
              )}
              <IconButton label="后退 10 秒" onClick={() => seekBy(-10)}>
                <ArrowCounterClockwiseIcon size={23} /><span className="absolute mt-0.5 text-[9px] font-semibold">10</span>
              </IconButton>
              <IconButton label="前进 10 秒" onClick={() => seekBy(10)}>
                <ArrowClockwiseIcon size={23} /><span className="absolute mt-0.5 text-[9px] font-semibold">10</span>
              </IconButton>
            </div>
            <button type="button" className="transport-clock inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap px-2 font-mono text-[12.5px] text-white tabular"
              title={remaining ? "显示总时长" : "显示剩余时间"} aria-label={remaining ? "显示总时长" : "显示剩余时间"} onClick={() => setRemaining(v => !v)}>
              {formatClock(time)}
              <span className="text-white/45">/</span>
              <motion.span key={String(remaining)} initial={{ opacity: .3, y: 4 }} animate={{ opacity: 1, y: 0 }}
                className="text-white/75">{!duration ? "--:--" : remaining ? "−" + formatClock(Math.max(0, duration-time) / speed) : formatClock(duration)}</motion.span>
            </button>
            {sleepMode !== "off" && !cssLandscape && (
              <span className="ml-1 hidden items-center gap-1 rounded-full bg-white/10 px-2 py-0.5 font-mono text-[11px] text-accent tabular md:inline-flex">
                <MoonIcon size={11} weight="fill" />
                {sleepMode === "episode" ? "本集完" : formatClock(sleepRemain)}
              </span>
            )}
            <span className="transport-space flex-1" />
            {!sensitiveMedia && !incognito && (
              <DanmakuSendBox onSend={onSendDanmaku} />
            )}
            <DanmakuMenu
              open={danmakuMenu}
              onOpen={open => { if (open) closeAllMenus(); setDanmakuMenu(open); }}
              prefs={danmakuPrefs}
              onPrefs={updateDanmakuPrefs}
              delay={danmakuDelay}
              onDelay={sec => setDanmakuDelay(saveDanmakuDelay(path, sec))}
              count={danmakuComments.length}
              matched={danmakuMatch}
              privateMode={sensitiveMedia || incognito}
              loading={danmakuLoading}
              mobileSheet={!cssLandscape && isMobile}
              onSearch={async q => (await danmakuApi.search(path, danmakuContext?.password ?? "", q)).animes}
              onSelectEpisode={async key => {
                setDanmakuLoading(true);
                try {
                  const res = await danmakuApi.comments(path, danmakuContext?.password ?? "", key, true);
                  setDanmakuComments(res.comments ?? []);
                  setDanmakuMatch(res.matched ?? null);
                  setNotice(`已切换弹幕：${res.matched?.episode_title || res.matched?.anime || "已绑定"}`);
                } catch {
                  setNotice("切换弹幕源失败");
                } finally {
                  setDanmakuLoading(false);
                }
              }}
              onImportLocal={onImportDanmaku}
              onSend={(!sensitiveMedia && !incognito) ? onSendDanmaku : undefined}
            />
            {playlist && playlist.items.length > 1 && (
              <motion.button type="button" whileTap={{ scale: 0.92 }}
                aria-label="选集"
                aria-expanded={episodeDrawerOpen}
                onClick={() => { closeAllMenus(); setEpisodeDrawerOpen(v => !v); }}
                className={`flex h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 text-[12.5px] font-medium transition-colors sm:touch:h-11 ${episodeDrawerOpen ? "bg-accent text-accent-ink" : "text-white hover:bg-white/12"}`}>
                选集
              </motion.button>
            )}
            {cloudInfo ? (
              <div className="relative"
                onMouseEnter={() => openHoverMenu("quality", setQualityMenu)}
                onMouseLeave={() => closeHoverMenu("quality", setQualityMenu)}>
                <motion.button type="button" whileTap={{ scale: 0.9 }} onClick={() => { const nextOpen = !qualityMenu; closeAllMenus(); setQualityMenu(nextOpen); }} aria-label="清晰度"
                  className="flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 sm:touch:h-11 text-[12.5px] font-medium text-white transition-colors hover:bg-white/12">
                  {source?.kind !== "origin" && <span className="size-1.5 rounded-full bg-accent" aria-hidden />}
                  {source?.kind === "abr" ? `自动${abrHeight ? ` · ${abrHeight}P` : ""}` : source?.kind === "cloud" ? source.quality.name : "原画"}
                </motion.button>
                {(() => {
                  const mobileSheet = !cssLandscape && isMobile;
                  const body = (
                    <>
                      <p className="px-3 pb-1.5 pt-1 text-[11.5px] text-white/45">网盘云端转码</p>
                      {cloudInfo.qualities.filter(q => qualityShortSide(q) <= 1080).length > 1 && (
                        <button type="button" className={`flex w-full items-center justify-between rounded-[10px] px-3 py-2 text-left text-[13.5px] sm:py-1.5 sm:text-[13px] hover:bg-white/12 ${source?.kind === "abr" ? "text-accent font-medium" : "text-white"}`}
                          onClick={() => { if (source?.kind !== "abr") switchTo({ kind: "abr", seed: bestCloud(cloudInfo.qualities) }); else setQualityMenu(false); }}>
                          自动<span className="text-[11px] text-white/45">智能流畅</span>
                        </button>
                      )}
                      {[...cloudInfo.qualities].sort((a, b) => b.height - a.height).map(q => {
                        const activeQ = source?.kind === "cloud" && source.quality.id === q.id;
                        return (
                          <button key={q.id} type="button" className={`flex w-full items-center justify-between rounded-[10px] px-3 py-2 text-left text-[13.5px] sm:py-1.5 sm:text-[13px] hover:bg-white/12 ${activeQ ? "text-accent font-medium" : "text-white"}`}
                            onClick={() => { if (!activeQ) switchTo({ kind: "cloud", quality: q }); else setQualityMenu(false); }}>
                            {q.name}<span className="font-mono text-[11px] text-white/45 tabular">{(q.bandwidth / 1e6).toFixed(1)}M</span>
                          </button>
                        );
                      })}
                      <div className="mx-2 my-1.5 h-px bg-white/10" />
                      <button type="button" className={`flex w-full items-center justify-between rounded-[10px] px-3 py-2 text-left text-[13.5px] sm:py-1.5 sm:text-[13px] hover:bg-white/12 ${source?.kind === "origin" ? "text-accent font-medium" : "text-white"}`}
                        onClick={() => { if (source?.kind !== "origin") switchTo({ kind: "origin" }); else setQualityMenu(false); }}>
                        原画<span className="text-[11px] text-white/45">原文件</span>
                      </button>
                    </>
                  );
                  if (mobileSheet) {
                    return createPortal(
                      <AnimatePresence>
                        {qualityMenu && (
                          <motion.div className="fixed inset-0 z-[70] flex items-end bg-black/50 backdrop-blur-[2px]"
                            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                            onClick={() => setQualityMenu(false)}>
                            <motion.div className="w-full rounded-t-[22px] bg-[#141416]/96 p-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-white backdrop-blur-xl"
                              style={{ boxShadow: "inset 0 1px 0 rgb(255 255 255 / 0.12)" }}
                              initial={{ y: "100%" }} animate={{ y: 0 }} exit={{ y: "100%" }} transition={spring.snappy}
                              onClick={e => e.stopPropagation()}>
                              <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-white/20" aria-hidden />
                              {body}
                            </motion.div>
                          </motion.div>
                        )}
                      </AnimatePresence>,
                      document.body,
                    );
                  }
                  return (
                    <AnimatePresence>
                      {qualityMenu && (
                        <motion.div className="transport-quality absolute bottom-9 right-0 pb-2 sm:touch:bottom-11" style={{ transformOrigin: "100% 100%" }}
                          initial={{ opacity: 0, scale: 0.9, y: 6 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.94 }} transition={spring.snappy}>
                          <div className="max-h-[min(65vh,calc(100cqh-76px))] w-44 overflow-y-auto overscroll-contain rounded-[12px] bg-[#141518]/92 p-1 backdrop-blur-2xl" style={{ boxShadow: "inset 0 1px 0 rgb(255 255 255 / 0.14), inset 0 0 0 1px rgb(255 255 255 / 0.1)" }}>
                            {body}
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  );
                })()}
              </div>
            ) : size ? <span className="mr-1 rounded-md bg-white/10 px-1.5 py-0.5 font-mono text-[10.5px] text-white/70 max-sm:hidden">{size.split("×")[1]}p</span> : null}
            <div className="relative"
              onMouseEnter={() => openHoverMenu("speed", setSpeedMenu)}
              onMouseLeave={() => closeHoverMenu("speed", setSpeedMenu)}>
              <motion.button type="button" whileTap={{ scale: 0.9 }} onClick={() => { const nextOpen = !speedMenu; closeAllMenus(); setSpeedMenu(nextOpen); }} aria-label="播放速度"
                className={`h-9 shrink-0 whitespace-nowrap rounded-full px-2.5 sm:touch:h-11 text-[12.5px] font-medium transition-colors hover:bg-white/12 ${speed !== 1 ? "font-mono text-accent tabular" : "text-white"}`}>
                {speed === 1 ? "倍速" : `${speed}×`}
              </motion.button>
              {(() => {
                const mobileSheet = !cssLandscape && isMobile;
                if (mobileSheet) {
                  return createPortal(
                    <AnimatePresence>
                      {speedMenu && (
                        <motion.div className="fixed inset-0 z-[70] flex items-end bg-black/50 backdrop-blur-[2px]"
                          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                          onClick={() => setSpeedMenu(false)}>
                          <motion.div className="w-full rounded-t-[22px] bg-[#141416]/96 p-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-white backdrop-blur-xl"
                            style={{ boxShadow: "inset 0 1px 0 rgb(255 255 255 / 0.12)" }}
                            initial={{ y: "100%" }} animate={{ y: 0 }} exit={{ y: "100%" }} transition={spring.snappy}
                            onClick={e => e.stopPropagation()}>
                            <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-white/20" aria-hidden />
                            <p className="mb-2.5 px-1 text-[12px] text-white/55">播放倍速</p>
                            <div className="grid grid-cols-4 gap-2">
                              {LONG_SPEEDS.map(value => (
                                <button key={value} type="button"
                                  className={`rounded-[10px] py-2.5 text-center font-mono text-[13.5px] transition-colors ${value === speed ? "bg-accent text-accent-ink font-semibold" : "bg-white/8 text-white hover:bg-white/15"}`}
                                  onClick={() => { applySpeed(value); setSpeedMenu(false); }}>
                                  {value}×
                                </button>
                              ))}
                            </div>
                          </motion.div>
                        </motion.div>
                      )}
                    </AnimatePresence>,
                    document.body,
                  );
                }
                return (
                  <AnimatePresence>
                    {speedMenu && (
                      <motion.div className="transport-rate absolute bottom-9 right-0 pb-2 sm:touch:bottom-11" style={{ transformOrigin: "100% 100%" }}
                        initial={{ opacity: 0, scale: 0.9, y: 6 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.94 }} transition={spring.snappy}>
                        <div className="flex max-h-[min(65vh,calc(100cqh-76px))] flex-col overflow-y-auto overscroll-contain rounded-[12px] bg-[#141518]/92 p-1 backdrop-blur-2xl" style={{ boxShadow: "inset 0 1px 0 rgb(255 255 255 / 0.14), inset 0 0 0 1px rgb(255 255 255 / 0.1)" }}>
                          {[...LONG_SPEEDS].reverse().map(value => (
                            <button key={value} type="button" className={`flex items-center justify-between gap-4 rounded-[8px] px-3.5 py-1.5 text-left font-mono text-[12.5px] hover:bg-white/12 ${value === speed ? "text-accent font-medium" : "text-white"}`}
                              onClick={() => { applySpeed(value); setSpeedMenu(false); }}>
                              <span>{value}×</span>
                              {value === speed && <CheckIcon size={12} weight="bold" />}
                            </button>
                          ))}
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                );
              })()}
            </div>
            <SubtitleMenu tracks={tracks} current={track} localName={localSub?.track.name} savingLocal={savingLocalSub}
              delay={subDelay} style={subStyle} mobileSheet={!cssLandscape && isMobile} open={subMenu}
              embeddedHint={embeddedHint}
              onOpen={open => { if (open) closeAllMenus(); setSubMenu(open); }}
              onPick={picked => { setLocalSub(null); setTrackName(picked?.name ?? null); if (rememberTrack) rememberSubtitleTrack(path, picked?.name ?? null); setSubtitlesOff(!picked); setSubMenu(false); }}
              onDelay={value => setSubDelay(saveSubDelay(path, value))}
              onStyle={updateSubStyle}
              onPickLocal={onPickLocalSub}
              onSaveLocal={onUploadSubtitle ? () => void onSaveLocalSub() : undefined}
              onOpenTranscript={track ? () => { closeAllMenus(); setTranscriptOpen(true); } : undefined}
              onBakeDelay={onUploadSubtitle ? () => void bakeSubtitleDelay() : undefined}
              bakingDelay={bakingDelay}
              onSearch={onSearchSubtitles ? () => {
                setSubMenu(false);
                video()?.pause();
                if (cssLandscape) setRotatedLandscape(false);
                if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
                onSearchSubtitles();
              } : undefined} />
            <div className="relative flex items-center max-sm:hidden"
              onMouseEnter={() => openHoverMenu("volume", setVolumeMenu)}
              onMouseLeave={() => closeHoverMenu("volume", setVolumeMenu)}>
              <IconButton label={muted ? "取消静音" : "静音"} onClick={() => setVolume({ muted: !muted })}><VolumeIcon size={19} /></IconButton>
              <AnimatePresence>
                {volumeMenu && (
                  <motion.div
                    initial={{ opacity: 0, scale: 0.9, y: 6 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.94 }}
                    transition={spring.snappy}
                    className="absolute bottom-9 left-1/2 -translate-x-1/2 pb-2"
                  >
                    <div className="flex w-10 flex-col items-center gap-2 rounded-[12px] bg-[#141518]/92 py-2.5 backdrop-blur-2xl"
                      style={{ boxShadow: "inset 0 1px 0 rgb(255 255 255 / 0.14), inset 0 0 0 1px rgb(255 255 255 / 0.1)" }}>
                      <span className="font-mono text-[11px] font-medium text-white/90 tabular">{muted ? 0 : Math.round(volume * 100)}</span>
                      <div className="relative flex h-24 w-6 items-center justify-center">
                        <input
                          type="range"
                          min={0}
                          max={1}
                          step={0.02}
                          value={muted ? 0 : volume}
                          aria-label="音量"
                          onChange={event => setVolume({ volume: Number(event.target.value), muted: Number(event.target.value) === 0 })}
                          className="volume-range h-1.5 w-20 -rotate-90 cursor-pointer"
                          style={{ "--v": `${(muted ? 0 : volume) * 100}%` } as React.CSSProperties}
                        />
                      </div>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
            {adultVideo && (
              <IconButton label="添加时间点书签" onClick={() => void addAdultBookmark()} active={bookmarks.length > 0}>
                <BookmarkSimpleIcon size={19} weight={bookmarks.length > 0 ? "fill" : "regular"} />
              </IconButton>
            )}
            <div className="relative">
              <IconButton label="画面与播放选项" active={toolsMenu || fitMode === "cover" || mirrored || brightness < 0.99 || sleepMode !== "off" || loopRange.a !== null || outroSecs > 0 || audioTracks.some((t, i) => i > 0 && t.active)}
                onClick={() => { const nextOpen = !toolsMenu; closeAllMenus(); setToolsMenu(nextOpen); }}>
                <SlidersHorizontalIcon size={18} />
              </IconButton>
              {(() => {
                const mobileSheet = !cssLandscape && isMobile;
                const toolsBody = (
                  <>
                    <PlaybackDiagnostics video={ref} clock={clock}
                      quality={!source ? "" : source.kind === "origin" ? "原画" : source.kind === "abr" ? "自动" : source.quality.name}
                      bitrate={source?.kind === "cloud" ? source.quality.bandwidth : source?.kind === "abr"
                        ? cloudInfo?.qualities.find(q => qualityShortSide(q) === abrHeight)?.bandwidth : undefined} />
                    <div className="flex items-center justify-between gap-2 px-1 py-1.5">
                      <span className="inline-flex items-center gap-1.5 text-white/75"><FrameCornersIcon size={15} />画面填充</span>
                      <div className="flex rounded-full bg-white/10 p-0.5 text-[12px]">
                        {(["contain", "cover"] as const).map(mode => (
                          <button key={mode} type="button" onClick={() => { setFitMode(mode); saveFit("long", mode); }}
                            className={`rounded-full px-3 py-1 transition-colors ${fitMode === mode ? "bg-accent text-accent-ink font-medium" : "text-white/75 hover:text-white"}`}>
                            {mode === "contain" ? "适应" : "铺满"}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="mt-1 flex items-center justify-between gap-2 px-1 py-1.5">
                      <span className="inline-flex items-center gap-1.5 text-white/75"><FlipHorizontalIcon size={15} />水平镜像</span>
                      <button type="button" onClick={() => setMirrored(m => !m)}
                        className={`rounded-full px-3 py-1 text-[12px] transition-colors ${mirrored ? "bg-accent text-accent-ink font-medium" : "bg-white/10 text-white/75 hover:text-white"}`}>
                        {mirrored ? "已开启" : "关闭"}
                      </button>
                    </div>
                    <div className="mt-1 border-t border-white/10 px-1 py-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-white/75"><SunIcon size={15} />画面亮度</span>
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-[12px] text-accent tabular">{Math.round(brightness * 100)}%</span>
                          {brightness < 0.99 && (
                            <button type="button" onClick={() => { const v = saveSessionBrightness(1); setBrightness(v); }}
                              className="rounded-full bg-white/10 px-2 py-0.5 text-[11px] text-white/80 hover:bg-white/18">重置</button>
                          )}
                        </div>
                      </div>
                      <input type="range" min={0.2} max={1} step={0.05} value={brightness} aria-label="画面亮度"
                        onChange={e => { const v = saveSessionBrightness(Number(e.target.value)); setBrightness(v); }}
                        className="volume-range mt-2 block h-1.5 w-full cursor-pointer"
                        style={{ "--v": `${((brightness - 0.2) / 0.8) * 100}%` } as React.CSSProperties} />
                      <div className="mt-2 flex items-center justify-between gap-2">
                        <span className="text-[12px] text-white/60">左侧竖滑调节亮度</span>
                        <button type="button" onClick={() => { const nextVal = !sideGestures; setSideGestures(nextVal); saveSideGestures(nextVal); }}
                          className={`rounded-full px-3 py-0.5 text-[11.5px] transition-colors ${sideGestures ? "bg-accent text-accent-ink font-medium" : "bg-white/10 text-white/75 hover:text-white"}`}>
                          {sideGestures ? "已开启" : "关闭"}
                        </button>
                      </div>
                    </div>
                    {pip && isMobile && !cssLandscape && (
                      <div className="mt-1 flex items-center justify-between gap-2 px-1 py-1.5">
                        <span className="inline-flex items-center gap-1.5 text-white/75"><PictureInPictureIcon size={15} />画中画</span>
                        <button type="button" onClick={() => void togglePiP()}
                          className="min-h-10 rounded-full bg-white/10 px-3 text-[12px] text-white/85 transition-colors hover:bg-white/18">
                          {pipActive ? "退出画中画" : "开启画中画"}
                        </button>
                      </div>
                    )}
                    <div className="mt-1 flex items-center justify-between gap-2 px-1 py-1.5">
                      <span className="inline-flex items-center gap-1.5 text-white/75"><CameraIcon size={15} />画面截图</span>
                      <button type="button" onClick={() => { captureScreenshot(); setToolsMenu(false); }}
                        className="rounded-full bg-white/10 px-3 py-1 text-[12px] text-white/85 transition-colors hover:bg-white/18">
                        保存当前帧
                      </button>
                    </div>
                    {audioTracks.length > 1 && (
                      <div className="mt-2 border-t border-white/10 pt-2.5">
                        <p className="mb-1.5 flex items-center gap-1.5 px-1 text-[12px] text-white/60"><SpeakerHighIcon size={13} />音轨切换</p>
                        <div className="flex flex-wrap gap-1.5">
                          {audioTracks.map(tr => (
                            <button key={tr.index} type="button" onClick={() => switchAudioTrack(tr.index)}
                              className={`rounded-[9px] px-2.5 py-1 text-[11.5px] transition-colors ${tr.active ? "bg-accent text-accent-ink font-medium" : "bg-white/8 text-white/80 hover:bg-white/15"}`}>
                              {tr.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    {duration > 10 && (
                      <div className="mt-1 flex items-center justify-between gap-2 px-1 py-1.5">
                        <span className="inline-flex items-center gap-1.5 text-white/75">
                          <RepeatIcon size={15} />A-B 循环
                          {loopRange.a !== null && (
                            <span className="font-mono text-[11px] text-accent tabular">
                              {formatClock(loopRange.a)}–{loopRange.b !== null ? formatClock(loopRange.b) : "?"}
                            </span>
                          )}
                        </span>
                        <div className="flex items-center gap-1">
                          {loopRange.a === null ? (
                            <button type="button" onClick={() => { setLoopRange({ a: Math.floor(time), b: null }); setNotice(`已设起点 A：${formatClock(time)}`); }}
                              className="rounded-full bg-white/10 px-2.5 py-1 text-[11.5px] text-white/85 hover:bg-white/18">设 A 点</button>
                          ) : loopRange.b === null ? (
                            <>
                              <button type="button" onClick={() => {
                                const b = Math.floor(time);
                                if (b <= loopRange.a! + 1) { setNotice("B 点需要晚于 A 点"); return; }
                                setLoopRange({ a: loopRange.a, b });
                                const v = video();
                                if (v) v.currentTime = loopRange.a!;
                                setNotice(`A-B 循环已开启：${formatClock(loopRange.a!)} 至 ${formatClock(b)}`);
                              }} className="rounded-full bg-accent px-2.5 py-1 text-[11.5px] font-medium text-accent-ink">设 B 点</button>
                              <button type="button" onClick={() => setLoopRange({ a: null, b: null })}
                                className="rounded-full bg-white/10 px-2 py-1 text-[11.5px] text-white/70 hover:text-white">取消</button>
                            </>
                          ) : (
                            <button type="button" onClick={() => { setLoopRange({ a: null, b: null }); setNotice("已关闭 A-B 循环"); }}
                              className="rounded-full bg-accent/20 px-2.5 py-1 text-[11.5px] text-accent hover:bg-accent/30">清除</button>
                          )}
                        </div>
                      </div>
                    )}
                    <div className="mt-2 border-t border-white/10 pt-2.5">
                      <p className="mb-2 flex items-center gap-1.5 px-1 text-[12px] text-white/60"><MoonIcon size={13} />定时停止</p>
                      <div className="grid grid-cols-5 gap-1.5">
                        {([
                          ["off", "关"],
                          [15, "15分"],
                          [30, "30分"],
                          [60, "60分"],
                          ["episode", "本集"],
                        ] as const).map(([val, label]) => (
                          <button key={String(val)} type="button" onClick={() => applySleep(val)}
                            className={`rounded-[9px] py-1.5 text-center text-[11.5px] transition-colors ${sleepMode === val ? "bg-accent text-accent-ink font-medium" : "bg-white/8 text-white/80 hover:bg-white/15"}`}>
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>
                    {duration > 600 && (
                      <div className="mt-2.5 border-t border-white/10 pt-2.5">
                        <div className="flex items-center justify-between px-1">
                          <span className="text-[12px] text-white/60">跳过片头</span>
                          <span className="font-mono text-[12px] text-accent tabular">{introSecs}s</span>
                        </div>
                        <div className="mt-1.5 flex items-center gap-1.5">
                          <button type="button" onClick={() => updateIntroSecs(introSecs - 15)} className="flex-1 rounded-[9px] bg-white/8 py-1.5 text-[12px] hover:bg-white/15">-15s</button>
                          <button type="button" onClick={() => updateIntroSecs(introSecs + 15)} className="flex-1 rounded-[9px] bg-white/8 py-1.5 text-[12px] hover:bg-white/15">+15s</button>
                          {time >= 15 && time <= 600 && (
                            <button type="button" onClick={() => updateIntroSecs(Math.round(time))} className="flex-1 rounded-[9px] bg-accent/20 py-1.5 text-[12px] text-accent hover:bg-accent/30">设为当前</button>
                          )}
                        </div>
                        {next && (
                          <div className="mt-2.5 border-t border-white/10 pt-2.5">
                            <div className="flex items-center justify-between px-1">
                              <span className="text-[12px] text-white/60">自动跳过片尾</span>
                              <span className="font-mono text-[12px] text-accent tabular">{outroSecs > 0 ? `剩余 ${outroSecs}s` : "关闭"}</span>
                            </div>
                            <div className="mt-1.5 grid grid-cols-5 gap-1">
                              {[0, 30, 60, 90, 120].map(sec => (
                                <button key={sec} type="button" onClick={() => updateOutroSecs(sec)}
                                  className={`rounded-[9px] py-1 text-center text-[11.5px] transition-colors ${outroSecs === sec ? "bg-accent text-accent-ink font-medium" : "bg-white/8 text-white/80 hover:bg-white/15"}`}>
                                  {sec === 0 ? "关" : `${sec}s`}
                                </button>
                              ))}
                            </div>
                            {duration - time >= 15 && duration - time <= 240 && (
                              <button type="button" onClick={() => updateOutroSecs(Math.round(duration - time))}
                                className="mt-1.5 w-full rounded-[9px] bg-accent/20 py-1 text-[11.5px] text-accent hover:bg-accent/30">
                                设为当前剩余（{Math.round(duration - time)}s）
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </>
                );
                if (mobileSheet) {
                  return createPortal(
                    <AnimatePresence>
                      {toolsMenu && (
                        <motion.div className="fixed inset-0 z-[70] flex items-end bg-black/50 backdrop-blur-[2px]"
                          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                          onClick={() => setToolsMenu(false)}>
                          <motion.div
                            className="max-h-[88dvh] w-full overflow-y-auto rounded-t-[22px] bg-[#141416]/96 p-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-[13px] text-white backdrop-blur-xl"
                            role="region" aria-label="画面与播放选项"
                            style={{ boxShadow: "inset 0 1px 0 rgb(255 255 255 / 0.12)" }}
                            initial={{ y: "100%" }} animate={{ y: 0 }} exit={{ y: "100%" }} transition={spring.snappy}
                            onClick={e => e.stopPropagation()}
                          >
                            <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-white/20" aria-hidden />
                            {toolsBody}
                          </motion.div>
                        </motion.div>
                      )}
                    </AnimatePresence>,
                    document.body,
                  );
                }
                return (
                  <AnimatePresence>
                    {toolsMenu && (
                      <motion.div
                        className="transport-tools absolute bottom-11 right-0 sm:touch:bottom-13 w-64 overflow-y-auto overscroll-contain max-h-[min(65dvh,calc(100cqh-76px))] rounded-[14px] bg-black/88 p-2.5 text-[12.5px] text-white backdrop-blur-xl"
                        style={{ boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.12)", transformOrigin: "100% 100%" }}
                        initial={{ opacity: 0, scale: 0.88, y: 6 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.92 }} transition={spring.snappy}
                      >
                        {toolsBody}
                      </motion.div>
                    )}
                  </AnimatePresence>
                );
              })()}
            </div>
            {cast.available && (
              <IconButton label="投屏" onClick={() => void cast.cast().catch((error: unknown) => {
                if (error instanceof DOMException && error.name === "NotSupportedError") setNotice(source?.kind === "cloud" ? "云端转码不能投屏，切到原画再试" : "这个视频不能投屏");
                else if (!(error instanceof DOMException && error.name === "NotAllowedError")) setNotice("没有投屏成功");
              })}><ScreencastIcon size={19} /></IconButton>
            )}
            {pip && (!isMobile || cssLandscape) && (
              <span className={cssLandscape ? "" : "max-sm:hidden"}>
                <IconButton label={pipActive ? "退出画中画" : "画中画"} active={pipActive} onClick={() => void togglePiP()}><PictureInPictureIcon size={19} /></IconButton>
              </span>
            )}
            <IconButton label="锁定屏幕防误触" onClick={() => { closeAllMenus(); setLocked(true); flashLockHint(1800); }}>
              <LockSimpleIcon size={18} />
            </IconButton>
              {onToggleWebFullscreen && (
                <span className={coarsePointer ? "hidden" : "max-sm:hidden"}>
                  <IconButton label={webFullscreen ? "退出网页全屏" : "网页全屏"} active={webFullscreen} onClick={onToggleWebFullscreen}>
                    <FrameCornersIcon size={19} />
                  </IconButton>
                </span>
              )}
              <IconButton label={(fullscreen || (coarsePointer && webFullscreen)) ? "退出全屏" : "全屏"} onClick={toggleFullscreen}>{(fullscreen || (coarsePointer && webFullscreen)) ? <CornersInIcon size={19} /> : <CornersOutIcon size={19} />}</IconButton>
          </div>
          </div>
        </motion.div>
      )}
    </div>
  );
}
