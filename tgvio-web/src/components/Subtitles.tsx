import { CheckIcon, CloudArrowUpIcon, FileArrowUpIcon, MagnifyingGlassIcon, MinusIcon, MonitorPlayIcon, PlusIcon, SubtitlesIcon, SubtitlesSlashIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { spring } from "../lib/motion";
import { DEFAULT_SUB_STYLE, type SubtitleBottom, type SubtitleSize, type SubtitleStyle } from "../lib/playerPrefs";
import { cuesAt, decodeSubtitle, parseCues, type Cue, type SubtitleTrack } from "../lib/subtitles";

function assClock(value: string): number {
  const parts = value.trim().split(":");
  if (parts.length !== 3) return NaN;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  const s = Number(parts[2]);
  return Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s) ? h * 3600 + m * 60 + s : NaN;
}

/** Lightweight plain-text dialogue cues from ASS [Events] for instant scrubbing/swiping preview. */
export function parseAssPreviewCues(text: string): Cue[] {
  const cues: Cue[] = [];
  for (const rawLine of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (!rawLine.startsWith("Dialogue:")) continue;
    const fields = rawLine.slice("Dialogue:".length).split(",");
    if (fields.length < 10) continue;
    const start = assClock(fields[1]);
    const end = assClock(fields[2]);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const body = fields.slice(9).join(",")
      .replace(/\{[^}]*\}/g, "")
      .replace(/\\N|\\n/g, "\n")
      .replace(/\\h/g, " ")
      .trim();
    if (body) cues.push({ start, end, text: body });
  }
  return cues.sort((a, b) => a.start - b.start);
}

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

export function SubtitleLayer({ video, track, url, localContent, delay, lifted, previewTime = null, style = DEFAULT_SUB_STYLE, onFailed }: {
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
  onFailed: () => void;
}) {
  const text = useQuery({
    queryKey: ["subtitle", url],
    queryFn: () => fetchSubtitle(url),
    enabled: !localContent && !!url,
    staleTime: Infinity,
    retry: 1,
  });
  useEffect(() => { if (!localContent && text.isError) onFailed(); }, [localContent, text.isError]); // eslint-disable-line react-hooks/exhaustive-deps
  const content = localContent ?? text.data;
  if (!content || !video) return null;
  return track.format === "ass"
    ? <AssLayer video={video} content={content} delay={delay} lifted={lifted} previewTime={previewTime} style={style} onFailed={onFailed} />
    : <CueLayer video={video} content={content} delay={delay} lifted={lifted} previewTime={previewTime} style={style} />;
}

function AssLayer({ video, content, delay, lifted, previewTime, style, onFailed }: {
  video: HTMLVideoElement;
  content: string;
  delay: number;
  lifted: boolean;
  previewTime: number | null;
  style: SubtitleStyle;
  onFailed: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const instance = useRef<{ delay: number; destroy: () => void } | null>(null);
  const previewCues = useMemo(() => parseAssPreviewCues(content), [content]);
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
        const ass = new ASS(content, video, { container: box.current, resampling: "video_height" });
        ass.delay = delay;
        instance.current = ass;
        resync();
        if (!video.paused) video.dispatchEvent(new Event("play"));
      } catch {
        onFailed();
      }
    }, onFailed);
    video.addEventListener("seeked", resync);
    video.addEventListener("canplay", resync);
    return () => {
      live = false;
      video.removeEventListener("seeked", resync);
      video.removeEventListener("canplay", resync);
      instance.current?.destroy();
      instance.current = null;
    };
  }, [video, content]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (instance.current) instance.current.delay = delay; }, [delay]);
  const previewLines = useMemo(
    () => (previewTime !== null ? cuesAt(previewCues, previewTime - delay).map(c => c.text) : []),
    [previewCues, previewTime, delay],
  );
  const pos = lifted ? BOTTOM_CLASS[style.bottom].lifted : BOTTOM_CLASS[style.bottom].rest;
  return (
    <>
      <div ref={box} className={`subtitle-ass pointer-events-none absolute inset-0 overflow-hidden ${previewTime !== null ? "invisible" : ""}`} />
      {previewTime !== null && previewLines.length > 0 && (
        <div className={`pointer-events-none absolute inset-x-0 flex flex-col items-center gap-1 px-[6%] text-center ${pos}`}>
          {previewLines.map((line, index) => (
            <p key={index} className={`subtitle-cue whitespace-pre-line font-medium leading-snug text-white ${SIZE_CLASS[style.size]}`}>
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

const BOTTOM_CLASS: Record<SubtitleBottom, { rest: string; lifted: string }> = {
  low: { rest: "bottom-[3.5%]", lifted: "bottom-[82px]" },
  mid: { rest: "bottom-[6.5%]", lifted: "bottom-[96px]" },
  high: { rest: "bottom-[13%]", lifted: "bottom-[118px]" },
};

function CueLayer({ video, content, delay, lifted, previewTime, style }: {
  video: HTMLVideoElement;
  content: string;
  delay: number;
  lifted: boolean;
  previewTime: number | null;
  style: SubtitleStyle;
}) {
  const cues = useMemo(() => parseCues(content), [content]);
  const [lines, setLines] = useState<string[]>([]);
  const previewRef = useRef<number | null>(previewTime);
  previewRef.current = previewTime;
  useEffect(() => {
    let frame = 0;
    let last = "";
    const syncNow = (): void => {
      const t = previewRef.current ?? video.currentTime;
      const now = cuesAt(cues, t - delay).map(cue => cue.text);
      const key = now.join("\u0000");
      if (key !== last) { last = key; setLines(now); }
    };
    const tick = (): void => {
      syncNow();
      frame = requestAnimationFrame(tick);
    };
    syncNow();
    video.addEventListener("seeked", syncNow);
    video.addEventListener("timeupdate", syncNow);
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      video.removeEventListener("seeked", syncNow);
      video.removeEventListener("timeupdate", syncNow);
    };
  }, [cues, video, delay, previewTime]);
  const pos = lifted ? BOTTOM_CLASS[style.bottom].lifted : BOTTOM_CLASS[style.bottom].rest;
  return (
    <div className={`pointer-events-none absolute inset-x-0 flex flex-col items-center gap-1 px-[6%] text-center transition-[bottom] duration-300 ease-[var(--ease-expo)] ${pos}`}>
      {lines.map((line, index) => (
        <p key={index}
          className={`subtitle-cue whitespace-pre-line font-medium leading-snug text-white ${SIZE_CLASS[style.size]} ${style.bg ? "rounded-[8px] bg-black/62 px-3 py-0.5 backdrop-blur-sm" : ""}`}>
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
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  if (!tracks.length && !onSearch && !onPickLocal && !embeddedHint) return null;
  const Icon = current ? SubtitlesIcon : SubtitlesSlashIcon;
  const row = "flex w-full items-center justify-between gap-3 rounded-[8px] px-3 py-1.5 text-left text-[13px] hover:bg-white/12 touch:py-2.5";

  const body = (
    <>
      <p className="px-3 pb-1 pt-1 text-[11px] text-white/45">字幕</p>
      <div className="max-h-44 overflow-y-auto">
        {tracks.map(track => {
          const active = current?.name === track.name && !localName;
          return (
            <button key={track.name} type="button" className={`${row} ${active ? "text-accent" : "text-white"}`} title={track.name} onClick={() => onPick(track)}>
              <span className="min-w-0 truncate">{track.label}</span>
              <span className="flex shrink-0 items-center gap-1.5 font-mono text-[10.5px] uppercase text-white/40">{track.format}{active && <CheckIcon size={12} className="text-accent" />}</span>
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
        {!tracks.length && !localName && (
          embeddedHint ? (
            <div className="mx-1.5 my-1 space-y-1.5 rounded-[9px] bg-white/8 p-2.5 text-[12px] text-white/80">
              <p className="font-medium text-accent">检测到内封字幕（{embeddedHint.label}）</p>
              <p className="leading-relaxed text-white/65">云端转码流无法直接渲染内封图形字幕，可在线匹配整季文字字幕，或用外部播放器直连播放。</p>
              {onOpenExternal && (
                <button type="button" onClick={onOpenExternal} className="inline-flex items-center gap-1 rounded-full bg-white/12 px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-white/20">
                  <MonitorPlayIcon size={12} />用外部播放器打开
                </button>
              )}
            </div>
          ) : (
            <p className="px-3 pb-1 text-[12.5px] text-white/55">当前目录没有同名字幕</p>
          )
        )}
      </div>

      {(onPickLocal || onSearch || (localName && onSaveLocal)) && (
        <>
          <div className="mx-2 my-1.5 h-px bg-white/10" />
          {onPickLocal && (
            <button type="button" className={`${row} text-white`} onClick={() => fileRef.current?.click()}>
              <span className="flex items-center gap-2"><FileArrowUpIcon size={14} />加载本地字幕 (.srt / .ass)</span>
            </button>
          )}
          {localName && onSaveLocal && (
            <button type="button" disabled={savingLocal} className={`${row} text-accent disabled:opacity-50`} onClick={onSaveLocal}>
              <span className="flex items-center gap-2"><CloudArrowUpIcon size={14} />{savingLocal ? "正在保存到网盘…" : "保存到网盘同目录"}</span>
            </button>
          )}
          {onSearch && (
            <button type="button" className={`${row} text-white`} onClick={onSearch}>
              <span className="flex items-center gap-2"><MagnifyingGlassIcon size={14} />在线搜索字幕…</span>
            </button>
          )}
        </>
      )}

      {current && (
        <>
          <div className="mx-2 my-1.5 h-px bg-white/10" />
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
              <div className="flex items-center justify-between gap-2">
                <span>半透明底衬</span>
                <button type="button" onClick={() => onStyle({ ...style, bg: !style.bg })}
                  className={`rounded-full px-3 py-0.5 text-[11.5px] transition-colors ${style.bg ? "bg-accent text-accent-ink font-medium" : "bg-white/10 text-white/75 hover:text-white"}`}>
                  {style.bg ? "开启" : "关闭"}
                </button>
              </div>
            </div>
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
                className="w-full rounded-t-[22px] bg-[#141416]/96 p-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-white backdrop-blur-xl"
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
            <motion.div className="absolute bottom-11 right-0 w-72 sm:touch:bottom-13 overflow-hidden rounded-[12px] bg-black/88 p-1.5 backdrop-blur-xl"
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
