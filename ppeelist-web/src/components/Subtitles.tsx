import { CheckIcon, CloudArrowUpIcon, CrosshairIcon, FileArrowUpIcon, ListBulletsIcon, MagnifyingGlassIcon, MinusIcon, MonitorPlayIcon, PlusIcon, SubtitlesIcon, SubtitlesSlashIcon, XIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { spring } from "../lib/motion";
import { DEFAULT_SUB_STYLE, type SubtitleBottom, type SubtitleSize, type SubtitleStyle } from "../lib/playerPrefs";
import { formatClock } from "../lib/progress";
import { cuesAt, decodeSubtitle, normalizeAssScript, parseAssPreviewCues, parseCues, parseTranscriptCues, type Cue, type SubtitleTrack } from "../lib/subtitles";

export { normalizeAssScript, parseAssPreviewCues };

/**
 * Subtitles over the player. ASS goes to ASS.js (loaded only when one is shown)
 * so its fonts, positions and effects survive; SRT and WebVTT are drawn here,
 * lifted above the control bar while it shows. Supports customizable size,
 * vertical offset, translucent backing, local subtitle loading, and mobile bottom sheet.
 */

async function fetchSubtitle(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`subtitle: HTTP ${response.status}`);
  return decodeSubtitle(await response.arrayBuffer());
}

/** Shared cached subtitle text loader for both overlay rendering and the transcript timeline drawer. */
export function useSubtitleText(url: string, localContent?: string) {
  return useQuery({
    queryKey: ["subtitle", url],
    queryFn: () => fetchSubtitle(url),
    enabled: !localContent && !!url,
    staleTime: Infinity,
    retry: 1,
  });
}

const pipTextTracks = new WeakMap<HTMLVideoElement, TextTrack>();

function clearTextTrack(tt: TextTrack): void {
  const cues = tt.cues;
  if (cues) {
    for (let i = cues.length - 1; i >= 0; i--) {
      try { tt.removeCue(cues[i]); } catch { /* ignore already removed cue */ }
    }
  }
  tt.mode = "disabled";
}

function useNativePipTextTrack(
  video: HTMLVideoElement | null,
  content: string | undefined,
  format: SubtitleTrack["format"],
  delay: number,
  active: boolean,
): void {
  const parsed = useMemo(
    () => (active && content ? parseTranscriptCues(content, format) : []),
    [active, content, format],
  );
  useEffect(() => {
    if (!video) return;
    if (!active || !parsed.length || typeof VTTCue !== "function") {
      const existing = pipTextTracks.get(video);
      if (existing) clearTextTrack(existing);
      return;
    }
    let tt = pipTextTracks.get(video);
    if (!tt) {
      if (typeof video.addTextTrack !== "function") return;
      tt = video.addTextTrack("subtitles", "字幕", "zh");
      pipTextTracks.set(video, tt);
    }
    clearTextTrack(tt);
    for (const cue of parsed) {
      const end = cue.end + delay;
      if (end <= 0.05) continue;
      const start = Math.max(0, cue.start + delay);
      if (end <= start) continue;
      try {
        tt.addCue(new VTTCue(start, end, cue.text));
      } catch {
        // Ignore malformed cue ranges in native TextTrack fallback
      }
    }
    tt.mode = "showing";
    return () => {
      const cur = pipTextTracks.get(video);
      if (cur) clearTextTrack(cur);
    };
  }, [video, active, parsed, delay]);
}

function ensureAssGlobalStyle(ownerDoc: Document, ASSCtor: typeof import("assjs").default): void {
  if (!ownerDoc || ownerDoc === document || ownerDoc.getElementById("ASS-global-style")) return;
  let source = document.getElementById("ASS-global-style");
  if (!source) {
    const tempWrap = document.createElement("div");
    tempWrap.style.cssText = "position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;opacity:0;pointer-events:none;";
    const tempVideo = document.createElement("video");
    document.body.appendChild(tempWrap);
    tempWrap.appendChild(tempVideo);
    let tmpAss: { destroy: () => void } | null = null;
    try {
      tmpAss = new ASSCtor(
        "[Script Info]\nPlayResX: 640\nPlayResY: 360\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize\nStyle: Default,Arial,18\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n",
        tempVideo,
        { container: tempWrap },
      );
    } catch {
      // Ignore bootstrap error; style element may still have been skipped
    } finally {
      try { tmpAss?.destroy(); } catch { /* ignore */ }
      tempWrap.remove();
    }
    source = document.getElementById("ASS-global-style");
  }
  if (source && ownerDoc.head && !ownerDoc.getElementById("ASS-global-style")) {
    ownerDoc.head.appendChild(source.cloneNode(true));
  }
}

type MountAss = (ctor: typeof import("assjs").default, script: string, video: HTMLVideoElement, box: HTMLElement) =>
  { delay: number; destroy: () => void };

export function SubtitleLayer({ mountAss, onAssLoaded, video, track, url, localContent, delay, lifted, previewTime = null, style = DEFAULT_SUB_STYLE, compact = false, nativePipActive = false, interactiveCues = false, onCopyCue, onActiveTextChange, onFailed }: {
  mountAss?: MountAss;
  onAssLoaded?: (content: string, format: "ass") => void;
  video: HTMLVideoElement | null;
  track: SubtitleTrack;
  url: string;
  /** Inline decoded subtitle text for locally picked files (skips network fetch). */
  localContent?: string;
  /** Seconds the subtitles are shifted later (negative: earlier). */
  delay: number;
  /** The control bar is showing: plain cues move up out of its way. */
  lifted: boolean;
  /** Active scrubber/swipe target time (seconds) while user is dragging. */
  previewTime?: number | null;
  style?: SubtitleStyle;
  /** Compact container-proportional typography for mini-player and PiP windows. */
  compact?: boolean;
  /** Mirror cues into a single native TextTrack while native <video> PiP is active. */
  nativePipActive?: boolean;
  /** Allow hovering and clicking rendered cues to copy dialogue text (PC only). */
  interactiveCues?: boolean;
  onCopyCue?: (text: string) => void;
  onActiveTextChange?: (text: string) => void;
  onFailed: () => void;
}) {
  const text = useSubtitleText(url, localContent);
  useEffect(() => { if (!localContent && text.isError) onFailed(); }, [localContent, text.isError]); // eslint-disable-line react-hooks/exhaustive-deps
  const content = localContent ?? text.data;
  useEffect(() => {
    if (track.format === "ass" && content) onAssLoaded?.(content, "ass");
  }, [track.format, content, onAssLoaded]);
  useNativePipTextTrack(video, content, track.format, delay, nativePipActive);
  if (!content || !video) return null;
  return track.format === "ass"
    ? <AssLayer mountAss={mountAss} video={video} content={content} delay={delay} lifted={lifted} previewTime={previewTime} style={style} compact={compact} onActiveTextChange={onActiveTextChange} onFailed={onFailed} />
    : <CueLayer video={video} content={content} delay={delay} lifted={lifted} previewTime={previewTime} style={style} compact={compact} interactiveCues={interactiveCues} onCopyCue={onCopyCue} onActiveTextChange={onActiveTextChange} />;
}

// A renderer with a detached clock cannot observe layout changes on the source.
function assSizeKey(video: HTMLVideoElement, includeLayout: boolean): string {
  if (!video.videoWidth || !video.videoHeight) return "";
  return `${video.videoWidth}x${video.videoHeight}` + (includeLayout ? `:${video.clientWidth}x${video.clientHeight}` : "");
}

function AssLayer({ mountAss, video, content, delay, lifted, previewTime, style, compact, onActiveTextChange, onFailed }: {
  mountAss?: MountAss;
  video: HTMLVideoElement;
  content: string;
  delay: number;
  lifted: boolean;
  previewTime: number | null;
  style: SubtitleStyle;
  compact: boolean;
  onActiveTextChange?: (text: string) => void;
  onFailed: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const instance = useRef<{ delay: number; destroy: () => void } | null>(null);
  const delayRef = useRef(delay);
  delayRef.current = delay;
  const normalizedContent = useMemo(() => normalizeAssScript(content), [content]);
  const previewCues = useMemo(() => parseAssPreviewCues(content), [content]);
  const [videoResKey, setVideoResKey] = useState(() =>
    assSizeKey(video, !!mountAss),
  );
  useEffect(() => {
    const syncVideoRes = () => {
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        const next = assSizeKey(video, !!mountAss);
        setVideoResKey(prev => (prev === next ? prev : next));
      }
    };
    const observer = mountAss ? new ResizeObserver(syncVideoRes) : null;
    observer?.observe(video);
    syncVideoRes();
    video.addEventListener("loadedmetadata", syncVideoRes);
    video.addEventListener("resize", syncVideoRes);
    return () => {
      observer?.disconnect();
      video.removeEventListener("loadedmetadata", syncVideoRes);
      video.removeEventListener("resize", syncVideoRes);
    };
  }, [video, mountAss]);
  useEffect(() => {
    let live = true;
    let resyncing = false;
    const resync = (): void => {
      if (resyncing || !instance.current) return;
      resyncing = true;
      try {
        video.dispatchEvent(new Event("seeking"));
      } finally {
        resyncing = false;
      }
    };
    void import("assjs").then(({ default: ASS }) => {
      if (!live || !box.current) return;
      try {
        ensureAssGlobalStyle(box.current.ownerDocument, ASS);
        if (mountAss) {
          instance.current = mountAss(ASS, normalizedContent, video, box.current);
          instance.current.delay = delayRef.current;
          return;
        }
        const ass = new ASS(normalizedContent, video, { container: box.current, resampling: "video_height" });
        ass.delay = delayRef.current;
        instance.current = ass;
        resync();
        if (!video.paused) video.dispatchEvent(new Event("play"));
      } catch {
        onFailed();
      }
    }, () => { if (live) onFailed(); });
    if (!mountAss) {
      video.addEventListener("seeked", resync);
      video.addEventListener("canplay", resync);
    }
    return () => {
      live = false;
      video.removeEventListener("seeked", resync);
      video.removeEventListener("canplay", resync);
      instance.current?.destroy();
      instance.current = null;
    };
  }, [video, normalizedContent, videoResKey, compact, mountAss]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (instance.current) instance.current.delay = delay; }, [delay]);
  useEffect(() => {
    if (!onActiveTextChange) return;
    let last = "";
    const syncActive = () => {
      const joined = cuesAt(previewCues, video.currentTime - delay).map(c => c.text).join("\n");
      if (joined !== last) { last = joined; onActiveTextChange(joined); }
    };
    syncActive();
    video.addEventListener("timeupdate", syncActive);
    video.addEventListener("seeked", syncActive);
    return () => {
      video.removeEventListener("timeupdate", syncActive);
      video.removeEventListener("seeked", syncActive);
      onActiveTextChange("");
    };
  }, [previewCues, video, delay, onActiveTextChange]);
  const previewLines = useMemo(
    () => (previewTime !== null ? cuesAt(previewCues, previewTime - delay).map(c => c.text) : []),
    [previewCues, previewTime, delay],
  );
  // Only lift ASS subtitles by the portion of the bottom control bar that actually intrudes
  // into the rendered video frame; on portrait/letterboxed screens the black bar already clears it.
  const [bottomPadPx, setBottomPadPx] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const containerH = el.clientHeight;
      const assBox = el.querySelector<HTMLElement>(".ASS-box");
      const videoBoxH = assBox?.offsetHeight || containerH;
      const letterboxBottom = Math.max(0, Math.round((containerH - videoBoxH) / 2));
      setBottomPadPx(prev => (prev === letterboxBottom ? prev : letterboxBottom));
    };
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    const mo = typeof MutationObserver !== "undefined" ? new MutationObserver(measure) : null;
    mo?.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ["style"] });
    return () => {
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [videoResKey, normalizedContent]);
  const bottomMap = compact ? COMPACT_BOTTOM_CLASS : BOTTOM_CLASS;
  const pos = lifted ? bottomMap[style.bottom].lifted : bottomMap[style.bottom].rest;
  const minLift = compact ? 50 : 74;
  const liftPad = compact ? 6 : 12;
  const liftTransform = lifted
    ? `translateY(calc(-1 * max(0px, calc(max(${minLift}px, calc(var(--transport-height, 0px) + ${liftPad}px)) - ${bottomPadPx}px))))`
    : "translateY(0)";
  return (
    <>
      <div
        ref={box}
        data-backing={style.bg || undefined}
        className={`subtitle-ass pointer-events-none absolute inset-0 overflow-hidden transition-transform duration-300 ease-[var(--ease-expo)] ${previewTime !== null ? "invisible" : ""}`}
        style={{ transform: liftTransform }}
      />
      {previewTime !== null && previewLines.length > 0 && (
        <div className={`pointer-events-none absolute inset-x-0 flex flex-col items-center gap-1 px-[6%] text-center ${pos}`}>
          {previewLines.map((line, index) => (
            <p key={index} className={cueClass(style, compact)}>
              {line}
            </p>
          ))}
        </div>
      )}
    </>
  );
}

const SIZE_CLASS: Record<SubtitleSize, string> = {
  sm: "text-[clamp(13px,2vw,26px)]",
  md: "text-[clamp(16px,2.5vw,34px)]",
  lg: "text-[clamp(19px,3.2vw,42px)]",
};

const COMPACT_SIZE_CLASS: Record<SubtitleSize, string> = {
  sm: "text-[clamp(11px,3.2cqw,16px)]",
  md: "text-[clamp(12.5px,3.8cqw,19px)]",
  lg: "text-[clamp(14px,4.4cqw,22px)]",
};

function cueClass(style: SubtitleStyle, compact = false) {
  const sizeCls = compact ? COMPACT_SIZE_CLASS[style.size] : SIZE_CLASS[style.size];
  const bgCls = style.bg ? (compact ? "rounded-[6px] bg-black/68 px-2 py-0.5" : "rounded-[8px] bg-black/65 px-3 py-0.5") : "";
  return `subtitle-cue whitespace-pre-line font-medium leading-snug text-white ${sizeCls} ${bgCls}`;
}

const BOTTOM_CLASS: Record<SubtitleBottom, { rest: string; lifted: string }> = {
  low: { rest: "bottom-[3.5%]", lifted: "bottom-[max(90px,calc(var(--transport-height,0px)+14px))]" },
  mid: { rest: "bottom-[6.5%]", lifted: "bottom-[max(104px,calc(var(--transport-height,0px)+24px))]" },
  high: { rest: "bottom-[13%]", lifted: "bottom-[max(124px,calc(var(--transport-height,0px)+42px))]" },
};

const COMPACT_BOTTOM_CLASS: Record<SubtitleBottom, { rest: string; lifted: string }> = {
  low: { rest: "bottom-[4%]", lifted: "bottom-[max(50px,calc(var(--transport-height,0px)+6px))]" },
  mid: { rest: "bottom-[6.5%]", lifted: "bottom-[max(56px,calc(var(--transport-height,0px)+10px))]" },
  high: { rest: "bottom-[11%]", lifted: "bottom-[max(64px,calc(var(--transport-height,0px)+16px))]" },
};

function CueLayer({ video, content, delay, lifted, previewTime, style, compact = false, interactiveCues = false, onCopyCue, onActiveTextChange }: {
  video: HTMLVideoElement;
  content: string;
  delay: number;
  lifted: boolean;
  previewTime: number | null;
  style: SubtitleStyle;
  compact?: boolean;
  interactiveCues?: boolean;
  onCopyCue?: (text: string) => void;
  onActiveTextChange?: (text: string) => void;
}) {
  const cues = useMemo(() => parseCues(content), [content]);
  const [lines, setLines] = useState<string[]>([]);
  const previewRef = useRef<number | null>(previewTime);
  previewRef.current = previewTime;
  useEffect(() => {
    let rafState: { win: Window | null; id: number } = { win: null, id: 0 };
    let running = false;
    let last = "";
    const cancelLoopFrame = (): void => {
      if (rafState.id && rafState.win) {
        rafState.win.cancelAnimationFrame(rafState.id);
      }
      rafState = { win: null, id: 0 };
    };
    const scheduleLoopFrame = (): void => {
      const targetWin = video.ownerDocument?.defaultView ?? window;
      if (rafState.win && rafState.win !== targetWin && rafState.id) {
        rafState.win.cancelAnimationFrame(rafState.id);
        rafState.id = 0;
      }
      rafState = { win: targetWin, id: targetWin.requestAnimationFrame(tick) };
    };
    const syncNow = (): void => {
      const t = previewRef.current ?? video.currentTime;
      const now = cuesAt(cues, t - delay).map(cue => cue.text);
      const key = now.join("\u0000");
      if (key !== last) { last = key; setLines(now); }
    };
    const tick = (): void => {
      rafState.id = 0;
      syncNow();
      if (!video.paused && !video.ended) {
        scheduleLoopFrame();
      } else {
        running = false;
      }
    };
    const startLoop = (): void => {
      if (running) return;
      running = true;
      scheduleLoopFrame();
    };
    const stopLoop = (): void => {
      cancelLoopFrame();
      running = false;
      syncNow();
    };
    syncNow();
    video.addEventListener("seeked", syncNow);
    video.addEventListener("timeupdate", syncNow);
    video.addEventListener("play", startLoop);
    video.addEventListener("pause", stopLoop);
    video.addEventListener("ended", stopLoop);
    if (!video.paused && !video.ended) startLoop();
    return () => {
      cancelLoopFrame();
      video.removeEventListener("seeked", syncNow);
      video.removeEventListener("timeupdate", syncNow);
      video.removeEventListener("play", startLoop);
      video.removeEventListener("pause", stopLoop);
      video.removeEventListener("ended", stopLoop);
    };
  }, [cues, video, delay, previewTime, compact]);
  useEffect(() => {
    onActiveTextChange?.(lines.join("\n"));
  }, [lines, onActiveTextChange]);
  useEffect(() => () => { onActiveTextChange?.(""); }, [onActiveTextChange]);
  const bottomMap = compact ? COMPACT_BOTTOM_CLASS : BOTTOM_CLASS;
  const pos = lifted ? bottomMap[style.bottom].lifted : bottomMap[style.bottom].rest;
  return (
    <div
      data-compact={compact || undefined}
      className={`pointer-events-none absolute inset-x-0 flex flex-col items-center gap-1 px-[6%] text-center transition-[bottom] duration-300 ease-[var(--ease-expo)] ${pos}`}
    >
      {lines.map((line, index) => (
        <p
          key={index}
          title={interactiveCues ? "点击复制台词" : undefined}
          onDoubleClick={interactiveCues ? e => e.stopPropagation() : undefined}
          onClick={interactiveCues ? e => {
            e.stopPropagation();
            const joined = lines.join("\n");
            void navigator.clipboard?.writeText(joined).catch(() => undefined);
            onCopyCue?.(joined);
          } : undefined}
          className={`${cueClass(style, compact)} ${interactiveCues ? "pointer-events-auto cursor-pointer select-text rounded-[8px] px-2.5 transition-colors hover:bg-black/78 hover:ring-1 hover:ring-accent/45" : ""}`}
        >
          {line}
        </p>
      ))}
    </div>
  );
}

/** The CC button and its menu: tracks, local file loader, online search, delay, and visual style. */
export function SubtitleMenu({
  tracks,
  current,
  localName,
  savingLocal,
  delay,
  style = DEFAULT_SUB_STYLE,
  mobileSheet = false,
  open,
  onOpen,
  onPick,
  onDelay,
  onStyle,
  onPickLocal,
  onSaveLocal,
  embeddedHint,
  onOpenExternal,
  onSearch,
  onOpenTranscript,
  onBakeDelay,
  bakingDelay,
}: {
  tracks: SubtitleTrack[];
  /** The track showing, or null when off. */
  current: SubtitleTrack | null;
  /** Name of the active local subtitle file, if loaded from disk. */
  localName?: string;
  savingLocal?: boolean;
  delay: number;
  style?: SubtitleStyle;
  /** Render as an iOS-style bottom sheet on narrow portrait phones to avoid frame clipping. */
  mobileSheet?: boolean;
  open: boolean;
  onOpen: (open: boolean) => void;
  onPick: (track: SubtitleTrack | null) => void;
  onDelay: (delay: number) => void;
  onStyle?: (style: SubtitleStyle) => void;
  onPickLocal?: (file: File) => void;
  onSaveLocal?: () => void;
  embeddedHint?: { label: string } | null;
  onOpenExternal?: () => void;
  /** Look for subtitles online (射手网); absent when not set up or the folder is read-only. */
  onSearch?: () => void;
  onOpenTranscript?: () => void;
  onBakeDelay?: () => void;
  bakingDelay?: boolean;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  if (!tracks.length && !onSearch && !onPickLocal && !embeddedHint) return null;
  const Icon = current ? SubtitlesIcon : SubtitlesSlashIcon;
  const row = "flex w-full items-center justify-between min-h-10 gap-3 rounded-[10px] px-3 py-1.5 text-left text-sm touch:min-h-11 hover:bg-white/12 touch:py-2.5";

  const body = (
    <>

      <div className="max-h-44 overflow-y-auto">
        {tracks.map(track => {
          const active = current?.name === track.name && !localName;
          return (
            <button key={track.name} type="button" className={`${row} ${active ? "text-accent" : "text-white"}`} title={track.name} onClick={() => onPick(track)}>
              <span className="min-w-0 truncate">{track.label}</span>
              <span className="flex shrink-0 items-center gap-1.5 font-mono text-[10.5px] uppercase text-white/70">{track.format}{active && <CheckIcon size={12} className="text-accent" />}</span>
            </button>
          );
        })}
        {localName && (
          <div className={`${row} text-accent`}>
            <span className="min-w-0 truncate">本地：{localName}</span>
            <CheckIcon size={12} className="shrink-0 text-accent" />
          </div>
        )}
        {(tracks.length > 0 || localName) && (
          <button type="button" className={`${row} ${current ? "text-white" : "text-accent"}`} onClick={() => onPick(null)}>
            关闭字幕{!current && <CheckIcon size={12} />}
          </button>
        )}
        {!tracks.length && !localName && embeddedHint && onOpenExternal && (
          <button type="button" onClick={onOpenExternal} className={row}>
            <span className="flex items-center gap-2"><MonitorPlayIcon size={16} />用外部播放器看内封字幕</span>
          </button>
        )}
      </div>

      {(onPickLocal || onSearch || (localName && onSaveLocal)) && (
        <>
          {(tracks.length > 0 || localName || (embeddedHint && onOpenExternal)) && <div className="mx-2 my-1.5 h-px bg-white/10" />}
          {onSearch && (
            <button type="button" className={`${row} text-white`} onClick={onSearch}>
              <span className="flex items-center gap-2"><MagnifyingGlassIcon size={14} />在线找字幕</span>
            </button>
          )}
          {onPickLocal && (
            <button type="button" className={`${row} text-white`} onClick={() => fileRef.current?.click()}>
              <span className="flex items-center gap-2"><FileArrowUpIcon size={14} />导入本地字幕</span>
            </button>
          )}
          {localName && onSaveLocal && (
            <button type="button" disabled={savingLocal} className={`${row} text-accent disabled:opacity-50`} onClick={onSaveLocal}>
              <span className="flex items-center gap-2"><CloudArrowUpIcon size={14} />{savingLocal ? "正在保存到网盘…" : "保存到网盘"}</span>
            </button>
          )}
        </>
      )}

      {current && (
        <>
          <div className="mx-2 my-1.5 h-px bg-white/10" />
          {onOpenTranscript && (
            <button type="button" className={`${row} text-white`} onClick={() => { onOpen(false); onOpenTranscript(); }}>
              <span className="flex items-center gap-2"><ListBulletsIcon size={14} />台词列表与听声对轴</span>
            </button>
          )}
          <div className="flex items-center justify-between gap-2 px-3 py-1 text-[12.5px] text-white/75">
            <span>时间轴</span>
            <span className="flex items-center gap-0.5">
              <button type="button" className="rounded-full px-1.5 py-0.5 font-mono text-[11px] hover:bg-white/12 touch:py-1" aria-label="字幕提前 5 秒" onClick={() => onDelay(delay - 5)}>-5s</button>
              <button type="button" className="grid size-6 place-items-center rounded-full hover:bg-white/12 touch:size-8" aria-label="字幕提前 0.5 秒" onClick={() => onDelay(delay - 0.5)}><MinusIcon size={12} /></button>
              <button type="button" className="w-11 rounded-full py-0.5 text-center font-mono text-[11.5px] tabular hover:bg-white/12" aria-label="字幕时间复位" onClick={() => onDelay(0)}>
                {delay > 0 ? "+" : ""}{delay.toFixed(1)}s
              </button>
              <button type="button" className="grid size-6 place-items-center rounded-full hover:bg-white/12 touch:size-8" aria-label="字幕推后 0.5 秒" onClick={() => onDelay(delay + 0.5)}><PlusIcon size={12} /></button>
              <button type="button" className="rounded-full px-1.5 py-0.5 font-mono text-[11px] hover:bg-white/12 touch:py-1" aria-label="字幕推后 5 秒" onClick={() => onDelay(delay + 5)}>+5s</button>
            </span>
          </div>
          {Math.abs(delay) >= 0.1 && onBakeDelay && (
            <button type="button" disabled={bakingDelay} className={`${row} text-accent disabled:opacity-50`} onClick={onBakeDelay}>
              <span className="flex items-center gap-2"><CloudArrowUpIcon size={14} />{bakingDelay ? "正在写入校准字幕…" : "将偏移写入网盘字幕"}</span>
            </button>
          )}
          {onStyle && current.format !== "ass" && (
            <div className="mt-1 space-y-1.5 px-3 pb-1.5 text-[12px] text-white/75">
              <div className="flex items-center justify-between gap-2">
                <span>字号</span>
                <div className="flex rounded-full bg-white/10 p-0.5 text-[11.5px]">
                  {([["sm", "小"], ["md", "中"], ["lg", "大"]] as const).map(([val, label]) => (
                    <button key={val} type="button" onClick={() => onStyle({ ...style, size: val })}
                      className={`rounded-full px-2.5 py-0.5 transition-colors ${style.size === val ? "bg-accent text-accent-ink font-medium" : "text-white/75 hover:text-white"}`}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span>位置</span>
                <div className="flex rounded-full bg-white/10 p-0.5 text-[11.5px]">
                  {([["low", "偏低"], ["mid", "标准"], ["high", "偏高"]] as const).map(([val, label]) => (
                    <button key={val} type="button" onClick={() => onStyle({ ...style, bottom: val })}
                      className={`rounded-full px-2.5 py-0.5 transition-colors ${style.bottom === val ? "bg-accent text-accent-ink font-medium" : "text-white/75 hover:text-white"}`}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
          {onStyle && (
            <button type="button" role="switch" aria-checked={style.bg} aria-label="半透明底衬"
              className={row} onClick={() => onStyle({ ...style, bg: !style.bg })}>
              <span>半透明底衬</span>
              <span aria-hidden className={`rounded-full px-3 py-1 text-[12px] ${style.bg ? "bg-accent text-accent-ink font-medium" : "bg-white/10 text-white/75"}`}>
                {style.bg ? "开启" : "关闭"}
              </span>
            </button>
          )}
        </>
      )}
    </>
  );

  return (
    <div className="relative">
      {onPickLocal && (
        <input ref={fileRef} type="file" accept=".srt,.vtt,.ass,.ssa,.sub" className="hidden"
          onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) onPickLocal(file);
          }} />
      )}
      <motion.button type="button" whileTap={{ scale: 0.9 }} onClick={() => onOpen(!open)} aria-label="字幕" aria-expanded={open}
        title={!current && embeddedHint ? `检测到内封字幕（${embeddedHint.label}）` : undefined}
        className={`relative grid size-8 place-items-center rounded-full transition-colors sm:size-9 sm:touch:size-11 hover:bg-white/12 ${current ? "text-accent" : "text-white"}`}>
        <Icon size={19} />
        {!current && embeddedHint && (
          <span aria-hidden="true" className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-accent" />
        )}
      </motion.button>
      {mobileSheet ? createPortal(
        <AnimatePresence>
          {open && (
            <motion.div className="fixed inset-0 z-[70] flex items-end bg-black/50 backdrop-blur-[2px]"
              initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
              onClick={() => onOpen(false)}>
              <motion.div
                className="max-h-[88dvh] overflow-y-auto w-full rounded-t-[22px] bg-[#141416]/96 p-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-white backdrop-blur-xl"
                style={{ boxShadow: "inset 0 1px 0 rgb(255 255 255 / 0.12)" }}
                initial={{ y: "100%" }} animate={{ y: 0 }} exit={{ y: "100%" }} transition={spring.snappy}
                onClick={e => e.stopPropagation()}
              >
                <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-white/20" aria-hidden />
                {body}
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      ) : (
        <AnimatePresence>
          {open && (
            <motion.div className="transport-captions absolute bottom-11 right-0 w-72 sm:touch:bottom-13 max-h-[min(70dvh,calc(100cqh-76px))] overflow-y-auto overscroll-contain rounded-[12px] bg-black/88 p-1.5 backdrop-blur-xl"
              style={{ boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.12)", transformOrigin: "100% 100%" }}
              initial={{ opacity: 0, scale: 0.85, y: 6 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.9 }} transition={spring.snappy}>
              {body}
            </motion.div>
          )}
        </AnimatePresence>
      )}
    </div>
  );
}

/**
 * Interactive subtitle transcript drawer: search dialogue lines, click to jump,
 * tap "对齐此刻" while listening to align subtitle timing to 0.1s precision,
 * and optionally bake the calibrated offset into a new versioned drive subtitle.
 */
export function TranscriptDrawer({
  open,
  onClose,
  track,
  url,
  localContent,
  currentTime,
  getLiveTime,
  delay,
  mobileSheet = false,
  onSeek,
  onDelay,
  onBakeDelay,
  bakingDelay = false,
}: {
  open: boolean;
  onClose: () => void;
  track: SubtitleTrack | null;
  url: string;
  localContent?: string;
  currentTime: number;
  getLiveTime?: () => number;
  delay: number;
  mobileSheet?: boolean;
  onSeek: (targetSec: number) => void;
  onDelay: (nextDelay: number, alignedCue?: Cue) => void;
  onBakeDelay?: (rawContent: string) => void;
  bakingDelay?: boolean;
}) {
  if (!open || !track) return null;
  return (
    <TranscriptDrawerInner
      open={open}
      onClose={onClose}
      track={track}
      url={url}
      localContent={localContent}
      currentTime={currentTime}
      getLiveTime={getLiveTime}
      delay={delay}
      mobileSheet={mobileSheet}
      onSeek={onSeek}
      onDelay={onDelay}
      onBakeDelay={onBakeDelay}
      bakingDelay={bakingDelay}
    />
  );
}

function TranscriptDrawerInner({
  open,
  onClose,
  track,
  url,
  localContent,
  currentTime,
  getLiveTime,
  delay,
  mobileSheet = false,
  onSeek,
  onDelay,
  onBakeDelay,
  bakingDelay = false,
}: {
  open: boolean;
  onClose: () => void;
  track: SubtitleTrack;
  url: string;
  localContent?: string;
  currentTime: number;
  getLiveTime?: () => number;
  delay: number;
  mobileSheet?: boolean;
  onSeek: (targetSec: number) => void;
  onDelay: (nextDelay: number, alignedCue?: Cue) => void;
  onBakeDelay?: (rawContent: string) => void;
  bakingDelay?: boolean;
}) {
  const textQuery = useSubtitleText(open ? url : "", localContent);
  const content = localContent ?? textQuery.data ?? "";
  const [query, setQuery] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const userScrolledAt = useRef(0);

  const cues = useMemo(() => {
    if (!open || !track || !content) return [];
    return parseTranscriptCues(content, track.format);
  }, [open, track, content]);

  const effectiveTime = currentTime - delay;
  const activeIndex = useMemo(() => {
    for (let i = cues.length - 1; i >= 0; i--) {
      if (effectiveTime >= cues[i].start && effectiveTime <= cues[i].end) return i;
      if (effectiveTime >= cues[i].start) return i;
    }
    return -1;
  }, [cues, effectiveTime]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return cues.map((cue, idx) => ({ cue, idx }));
    return cues
      .map((cue, idx) => ({ cue, idx }))
      .filter(({ cue }) => cue.text.toLowerCase().includes(q));
  }, [cues, query]);

  useEffect(() => {
    if (!open || query.trim() || activeIndex < 0) return;
    if (Date.now() - userScrolledAt.current < 3500) return;
    const container = listRef.current;
    if (!container) return;
    const activeEl = container.querySelector<HTMLElement>(`[data-cue-idx="${activeIndex}"]`);
    if (activeEl) {
      const targetTop = Math.max(0, activeEl.offsetTop - container.clientHeight / 2 + activeEl.clientHeight / 2);
      if (typeof container.scrollTo === "function") {
        container.scrollTo({ top: targetTop, behavior: "smooth" });
      } else {
        container.scrollTop = targetTop;
      }
    }
  }, [open, activeIndex, query]);

  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  if (!track) return null;

  const drawerBody = (
    <div className="flex h-full min-h-0 flex-col text-white">
      <div className="flex items-center justify-between gap-2 border-b border-white/10 px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="truncate text-[14.5px] font-semibold">台词时间轴</h3>
            <span className={`rounded-full px-2 py-0.5 font-mono text-[11px] tabular ${Math.abs(delay) >= 0.1 ? "bg-accent/20 text-accent" : "bg-white/10 text-white/75"}`}>
              {delay > 0 ? "+" : ""}{delay.toFixed(1)}s
            </span>
            {Math.abs(delay) >= 0.1 && (
              <button
                type="button"
                onClick={() => onDelay(0)}
                className="rounded-full px-2 py-0.5 text-[11.5px] text-white/75 hover:bg-white/12 hover:text-white"
              >
                复位
              </button>
            )}
          </div>
          <p className="mt-0.5 truncate text-[12px] text-white/60 [@container(max-height:480px)]:hidden">听到某句开口时点「对齐此刻」，自动校准时间轴</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭台词时间轴"
          className="grid size-8 shrink-0 place-items-center rounded-full text-white/75 hover:bg-white/12 hover:text-white"
        >
          <XIcon size={16} />
        </button>
      </div>

      <div className="border-b border-white/10 px-3 py-2">
        <label className="flex h-9 items-center gap-2 rounded-[10px] bg-white/8 px-2.5 text-white/70 focus-within:bg-white/12 focus-within:text-white">
          <MagnifyingGlassIcon size={14} className="shrink-0" />
          <input
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => e.stopPropagation()}
            placeholder="搜索台词…"
            aria-label="搜索台词"
            className="min-w-0 flex-1 bg-transparent text-[13px] text-white outline-none placeholder:text-white/45"
          />
          {query && (
            <button type="button" aria-label="清空搜索" onClick={() => setQuery("")} className="text-white/60 hover:text-white">
              <XIcon size={13} />
            </button>
          )}
        </label>
      </div>

      <div
        ref={listRef}
        onWheel={() => { userScrolledAt.current = Date.now(); }}
        onTouchStart={() => { userScrolledAt.current = Date.now(); }}
        onPointerDown={() => { userScrolledAt.current = Date.now(); }}
        className="relative min-h-0 flex-1 overflow-y-auto px-2 py-2"
      >
        {!localContent && textQuery.isPending ? (
          <div className="space-y-2 p-2">
            {[0, 1, 2, 3].map(i => <div key={i} className="h-12 rounded-[10px] bg-white/8 animate-pulse" />)}
          </div>
        ) : filtered.length === 0 ? (
          <p className="px-3 py-8 text-center text-[13px] text-white/60">
            {query ? "没有匹配的台词" : "当前字幕未解析出可对齐台词"}
          </p>
        ) : (
          <div className="space-y-1">
            {filtered.map(({ cue, idx }) => {
              const isActive = idx === activeIndex;
              return (
                <div
                  key={`${idx}-${cue.start}`}
                  data-cue-idx={idx}
                  className={`group flex items-start justify-between gap-2 rounded-[10px] px-2.5 py-2 transition-colors ${isActive ? "bg-accent/18 ring-1 ring-accent/45" : "hover:bg-white/8"}`}
                >
                  <button
                    type="button"
                    onClick={() => onSeek(Math.max(0, cue.start + delay))}
                    className="min-w-0 flex-1 text-left"
                  >
                    <span className={`font-mono text-[11px] tabular ${isActive ? "text-accent" : "text-white/55"}`}>
                      {formatClock(Math.max(0, cue.start + delay))}
                    </span>
                    <p className={`mt-0.5 whitespace-pre-line text-[13px] leading-snug ${isActive ? "font-medium text-white" : "text-white/85"}`}>
                      {cue.text}
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const now = getLiveTime ? getLiveTime() : currentTime;
                      const nextDelay = Math.round((now - cue.start) * 10) / 10;
                      onDelay(nextDelay, cue);
                    }}
                    title="将这句台词对齐到当前播放画面"
                    className="mt-0.5 inline-flex min-h-8 shrink-0 items-center gap-1 rounded-full bg-white/10 px-2.5 text-[11.5px] font-medium text-white/90 transition-colors hover:bg-accent hover:text-accent-ink"
                  >
                    <CrosshairIcon size={12} />
                    <span>对齐此刻</span>
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {Math.abs(delay) >= 0.1 && onBakeDelay && content && (
        <div className="border-t border-white/10 p-3">
          <button
            type="button"
            disabled={bakingDelay}
            onClick={() => onBakeDelay(content)}
            className="flex min-h-10 w-full items-center justify-center gap-2 rounded-[10px] bg-accent px-3 text-[13px] font-medium text-accent-ink transition-opacity disabled:opacity-50"
          >
            <CloudArrowUpIcon size={15} />
            <span>{bakingDelay ? "正在写入校准字幕…" : "写入网盘字幕（外部播放器同步生效）"}</span>
          </button>
        </div>
      )}
    </div>
  );

  if (mobileSheet) {
    return createPortal(
      <AnimatePresence>
        {open && (
          <motion.div
            className="fixed inset-0 z-[72] flex items-end bg-black/45"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
          >
            <motion.div
              role="dialog"
              aria-label="台词时间轴"
              className="flex h-[62dvh] w-full flex-col rounded-t-[22px] bg-[#141416]/96 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl"
              style={{ boxShadow: "inset 0 1px 0 rgb(255 255 255 / 0.12)" }}
              initial={{ y: "100%" }}
              animate={{ y: 0 }}
              exit={{ y: "100%" }}
              transition={spring.snappy}
              onClick={e => e.stopPropagation()}
            >
              <div className="mx-auto mt-2.5 h-1 w-9 shrink-0 rounded-full bg-white/20" aria-hidden />
              {drawerBody}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>,
      document.body,
    );
  }

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          role="dialog"
          aria-label="台词时间轴"
          className="absolute right-3 top-14 bottom-20 z-30 flex w-[min(360px,90vw)] flex-col overflow-hidden rounded-[16px] bg-[#121214]/90 backdrop-blur-xl [@container(max-height:480px)]:top-2 [@container(max-height:480px)]:bottom-14"
          style={{ boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.12), var(--shadow-float)" }}
          initial={{ opacity: 0, x: 20, scale: 0.98 }}
          animate={{ opacity: 1, x: 0, scale: 1 }}
          exit={{ opacity: 0, x: 16, scale: 0.98 }}
          transition={spring.snappy}
          onClick={e => e.stopPropagation()}
        >
          {drawerBody}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
