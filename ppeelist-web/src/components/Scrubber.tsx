import {useId,useMemo,useRef,useState,type PointerEvent as ReactPointerEvent} from "react";
import {AnimatePresence,motion} from "motion/react";
import type {AdultBookmark} from "../api/adult";
import type {HighEnergyMarker} from "../api/danmaku";
import type {DanmakuHeatmap} from "../lib/danmaku";
import {nearestPreviewFrame,type PreviewFrame} from "../lib/playerPrefs";
import {formatClock} from "../lib/progress";
import {PreviewThumb} from "./SceneStrip";

export function Scrubber({ video, time, duration, buffered, bookmarks, segments = [], highlightRanges = [], highEnergy = [], previewFrames = [], heatmap = null, loopRange, rotated = false, enableWheelSeek = false, onWheelSeek, onSeek, onScrub, onPreview }: {
  video: HTMLVideoElement | null;
  time: number;
  duration: number;
  buffered: [number, number][];
  bookmarks: AdultBookmark[];
  segments?: Array<{ at: number; label: string }>;
  highlightRanges?: Array<{ start: number; end: number; kind: "intro" | "outro" }>;
  highEnergy?: HighEnergyMarker[];
  previewFrames?: PreviewFrame[];
  heatmap?: DanmakuHeatmap | null;
  loopRange?: { a: number | null; b: number | null };
  rotated?: boolean;
  enableWheelSeek?: boolean;
  onWheelSeek?: (deltaSeconds: number) => void;
  onSeek: (time: number) => void;
  onScrub: (active: boolean) => void;
  onPreview: (time: number | null) => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const dragRef = useRef<number | null>(null);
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
  const hoverSegment = tip !== null && duration > 0 && segments.length > 0
    ? segments.find(seg => Math.abs(seg.at - hoverTarget) <= Math.max(4, duration * 0.015))
    : undefined;
  const hoverMarker = tip !== null && duration > 0 && highEnergy.length > 0
    ? highEnergy.find(m => Math.abs(m.at - hoverTarget) <= Math.max(6, duration * 0.015))
    : undefined;
  const heatmapClipId = useId();
  const loopStart = loopRange?.a !== null && loopRange?.a !== undefined && duration > 0 ? Math.min(100, Math.max(0, (loopRange.a / duration) * 100)) : null;
  const loopEnd = loopRange?.b !== null && loopRange?.b !== undefined && duration > 0 ? Math.min(100, Math.max(0, (loopRange.b / duration) * 100)) : null;
  const highEnergyTicks = useMemo(() => {
    if (duration <= 0 || !highEnergy.length) return null;
    return highEnergy.map((m, idx) => {
      if (m.at <= 0 || m.at >= duration) return null;
      const left = Math.min(100, Math.max(0, (m.at / duration) * 100));
      const major = m.intensity === "major";
      return (
        <span
          key={`${m.source}-${m.at}-${idx}`}
          title={`${m.label || "高能预警"} ${formatClock(m.at)}`}
          aria-hidden
          style={{ left: `${left}%` }}
          className={`pointer-events-none absolute top-1/2 z-[1] -translate-x-1/2 -translate-y-1/2 rounded-full ring-1 ring-black/65 ${major ? "h-3 w-[3px] bg-[#ff6b57]" : "h-2.5 w-[2.5px] bg-[#ffb347]"}`}
        />
      );
    });
  }, [duration, highEnergy]);
  const segmentTicks = useMemo(() => {
    if (duration <= 0 || !segments.length) return null;
    return segments.map(seg => {
      if (seg.at <= 0 || seg.at >= duration) return null;
      const left = Math.min(100, Math.max(0, (seg.at / duration) * 100));
      return (
        <span
          key={`${seg.label}-${seg.at}`}
          title={`${seg.label} ${formatClock(seg.at)}`}
          aria-hidden
          style={{ left: `${left}%` }}
          className="pointer-events-none absolute top-1/2 z-[1] h-2.5 w-[2px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/80 ring-1 ring-black/65"
        />
      );
    });
  }, [duration, segments]);
  const bookmarkTicks = useMemo(() => {
    if (duration <= 0 || !bookmarks.length) return null;
    return bookmarks.map(bm => {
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
    });
  }, [duration, bookmarks, onSeek]);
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
        dragRef.current = v;
        setDrag(v);
        onScrub(true);
        onPreview(v * duration);
      }}
      onPointerMove={event => {
        const value = at(event);
        if (event.pointerType === "mouse") setHover(value);
        if (dragRef.current !== null) {
          dragRef.current = value;
          setDrag(value);
          onPreview(value * duration);
        }
      }}
      onPointerUp={event => {
        if (event.pointerType !== "mouse") setHover(null);
        if (dragRef.current !== null) {
          onSeek(at(event) * duration);
          dragRef.current = null;
          setDrag(null);
          onScrub(false);
          onPreview(null);
        }
      }}
      onPointerCancel={() => { dragRef.current = null; setHover(null); setDrag(null); onScrub(false); onPreview(null); }}
      onPointerLeave={() => setHover(null)}
      onWheel={event => {
        if (!enableWheelSeek || !duration || Math.abs(event.deltaY) < 2) return;
        event.preventDefault();
        event.stopPropagation();
        const delta = event.deltaY < 0 ? 5 : -5;
        if (onWheelSeek) onWheelSeek(delta);
        else onSeek(Math.max(0, Math.min(duration - 0.1, time + delta)));
      }}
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
        {duration > 0 && highlightRanges.map((rng, idx) => {
          const left = Math.min(100, Math.max(0, (rng.start / duration) * 100));
          const width = Math.min(100 - left, Math.max(0.6, ((rng.end - rng.start) / duration) * 100));
          return (
            <span
              key={`${rng.kind}-${idx}`}
              aria-hidden
              className={`absolute inset-y-0 ${rng.kind === "intro" ? "bg-[#c4ec5c]/45" : "bg-white/42"}`}
              style={{ left: `${left}%`, width: `${width}%` }}
            />
          );
        })}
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
      {/* High-energy jump-scare ticks */}
      {highEnergyTicks}
      {/* Saved bookmark ticks */}
      {segmentTicks}
      {bookmarkTicks}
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
                {hoverSegment && <span className="rounded bg-white/15 px-1.5 py-px font-sans text-[10px] font-medium text-white/95">{hoverSegment.label}</span>}
                {hoverMarker ? (
                  <span className={`rounded px-1.5 py-px font-sans text-[10px] font-semibold text-[#141518] ${hoverMarker.intensity === "major" ? "bg-[#ff6b57]" : "bg-[#ffb347]"}`}>
                    {hoverMarker.intensity === "major" ? "强高能" : "高能预警"}
                  </span>
                ) : peakAtHover ? (
                  <span className="rounded bg-accent px-1 py-px text-[9.5px] font-semibold text-accent-ink">高能</span>
                ) : null}
              </div>
            </motion.div>
          ) : (
            <motion.span className="pointer-events-none absolute bottom-7 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-md bg-black/75 px-2 py-1 font-mono text-[11.5px] text-white backdrop-blur-md tabular"
              style={{ left: `${Math.min(95, Math.max(5, tip * 100))}%` }} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.12 }}>
              {formatClock(hoverTarget)}
              {hoverSegment && <span className="rounded bg-white/15 px-1.5 py-px font-sans text-[10px] font-medium text-white/95">{hoverSegment.label}</span>}
              {hoverMarker ? (
                <span className={`rounded px-1.5 py-px font-sans text-[10px] font-semibold text-[#141518] ${hoverMarker.intensity === "major" ? "bg-[#ff6b57]" : "bg-[#ffb347]"}`}>
                  {hoverMarker.intensity === "major" ? "强高能" : "高能预警"}
                </span>
              ) : peakAtHover ? (
                <span className="rounded bg-accent px-1 py-px text-[9.5px] font-semibold text-accent-ink">高能</span>
              ) : null}
            </motion.span>
          )
        )}
      </AnimatePresence>
    </div>
  );
}
