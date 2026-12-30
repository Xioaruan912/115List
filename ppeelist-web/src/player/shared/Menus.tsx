import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  CameraIcon, FlipHorizontalIcon, FrameCornersIcon, MoonIcon, PictureInPictureIcon, RepeatIcon, SlidersHorizontalIcon, SpeakerHighIcon, SunIcon,
} from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { PlaybackDiagnostics, type usePlaybackClock } from "../../components/PlaybackDiagnostics";
type PlaybackClock = ReturnType<typeof usePlaybackClock>;
import type { CloudQuality, CloudVideo } from "../../api/fs";
import { qualityShortSide } from "../../lib/hlsPrewarm";
import { spring } from "../../lib/motion";
import { LONG_SPEEDS, type VideoFit } from "../../lib/playerPrefs";
import { formatClock } from "../../lib/progress";
import { segmentSourceLabel } from "../../lib/segments";
import type { MediaSegments } from "../../api/segments";
import { IconButton } from "./Overlays";
import type { AudioTrackOption, SleepMode, Source } from "./types";
import type { TouchBrightnessController } from "./useTouchBrightness";

export function BottomSheetPortal({ open, onClose, label, children }: { open: boolean; onClose: () => void; label?: string; children: ReactNode }) {
  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-[70] flex items-end bg-black/50 backdrop-blur-[2px]"
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
          onClick={onClose}>
          <motion.div
            role={label ? "region" : undefined}
            aria-label={label}
            className="max-h-[88dvh] w-full overflow-y-auto rounded-t-[22px] bg-[#141416]/96 p-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-[13px] text-white backdrop-blur-xl"
            style={{ boxShadow: "inset 0 1px 0 rgb(255 255 255 / 0.12)" }}
            initial={{ y: "100%" }} animate={{ y: 0 }} exit={{ y: "100%" }} transition={spring.snappy}
            onClick={e => e.stopPropagation()}
          >
            <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-white/20" aria-hidden />
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}

export function QualityMenuControl({
  cloudInfo,
  source,
  abrHeight,
  size,
  open,
  mobileSheet,
  allowHover,
  onOpenHover,
  onCloseHover,
  onToggleOpen,
  onClose,
  onSwitchTo,
  bestCloudFn,
}: {
  cloudInfo: CloudVideo | null | undefined;
  source: Source | null;
  abrHeight: number;
  size: string;
  open: boolean;
  mobileSheet: boolean;
  allowHover: boolean;
  onOpenHover: () => void;
  onCloseHover: () => void;
  onToggleOpen: () => void;
  onClose: () => void;
  onSwitchTo: (next: Source) => void;
  bestCloudFn: (qs: CloudQuality[]) => CloudQuality;
}) {
  if (!cloudInfo || cloudInfo.qualities.length === 0) {
    return size ? <span className="mr-1 rounded-md bg-white/10 px-1.5 py-0.5 font-mono text-[10.5px] text-white/70 max-sm:hidden">{size.split("×")[1]}p</span> : null;
  }
  const body = (
    <>
      <p className="px-3 pb-1.5 pt-1 text-[11.5px] text-white/45">网盘云端转码</p>
      {cloudInfo.qualities.filter(q => qualityShortSide(q) <= 1080).length > 1 && (
        <button type="button" className={`flex w-full items-center justify-between rounded-[10px] px-3 py-2 text-left text-[13.5px] sm:py-1.5 sm:text-[13px] hover:bg-white/12 ${source?.kind === "abr" ? "text-accent font-medium" : "text-white"}`}
          onClick={() => { if (source?.kind !== "abr") onSwitchTo({ kind: "abr", seed: bestCloudFn(cloudInfo.qualities) }); else onClose(); }}>
          自动<span className="text-[11px] text-white/45">智能流畅</span>
        </button>
      )}
      {[...cloudInfo.qualities].sort((a, b) => b.height - a.height).map(q => {
        const activeQ = source?.kind === "cloud" && source.quality.id === q.id;
        return (
          <button key={q.id} type="button" className={`flex w-full items-center justify-between rounded-[10px] px-3 py-2 text-left text-[13.5px] sm:py-1.5 sm:text-[13px] hover:bg-white/12 ${activeQ ? "text-accent font-medium" : "text-white"}`}
            onClick={() => { if (!activeQ) onSwitchTo({ kind: "cloud", quality: q }); else onClose(); }}>
            {q.name}<span className="font-mono text-[11px] text-white/45 tabular">{(q.bandwidth / 1e6).toFixed(1)}M</span>
          </button>
        );
      })}
      <div className="mx-2 my-1.5 h-px bg-white/10" />
      <button type="button" className={`flex w-full items-center justify-between rounded-[10px] px-3 py-2 text-left text-[13.5px] sm:py-1.5 sm:text-[13px] hover:bg-white/12 ${source?.kind === "origin" ? "text-accent font-medium" : "text-white"}`}
        onClick={() => { if (source?.kind !== "origin") onSwitchTo({ kind: "origin" }); else onClose(); }}>
        原画<span className="text-[11px] text-white/45">原文件</span>
      </button>
    </>
  );
  return (
    <div className="relative"
      onMouseEnter={allowHover ? onOpenHover : undefined}
      onMouseLeave={allowHover ? onCloseHover : undefined}>
      <motion.button type="button" whileTap={{ scale: 0.9 }} onClick={onToggleOpen} aria-label="清晰度"
        className="flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 sm:touch:h-11 text-[12.5px] font-medium text-white transition-colors hover:bg-white/12">
        {source?.kind !== "origin" && <span className="size-1.5 rounded-full bg-accent" aria-hidden />}
        {source?.kind === "abr" ? `自动${abrHeight ? ` · ${abrHeight}P` : ""}` : source?.kind === "cloud" ? source.quality.name : "原画"}
      </motion.button>
      {mobileSheet ? (
        <BottomSheetPortal open={open} onClose={onClose}>{body}</BottomSheetPortal>
      ) : (
        <AnimatePresence>
          {open && (
            <motion.div className="transport-quality absolute bottom-9 right-0 pb-2 sm:touch:bottom-11" style={{ transformOrigin: "100% 100%" }}
              initial={{ opacity: 0, scale: 0.9, y: 6 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.94 }} transition={spring.snappy}>
              <div className="max-h-[min(65vh,calc(100cqh-76px))] w-44 overflow-y-auto overscroll-contain rounded-[12px] bg-[#141518]/92 p-1 backdrop-blur-2xl" style={{ boxShadow: "inset 0 1px 0 rgb(255 255 255 / 0.14), inset 0 0 0 1px rgb(255 255 255 / 0.1)" }}>
                {body}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      )}
    </div>
  );
}

export function SpeedMenuControl({
  speed,
  open,
  mobileSheet,
  allowHover,
  onOpenHover,
  onCloseHover,
  onToggleOpen,
  onClose,
  onApplySpeed,
}: {
  speed: number;
  open: boolean;
  mobileSheet: boolean;
  allowHover: boolean;
  onOpenHover: () => void;
  onCloseHover: () => void;
  onToggleOpen: () => void;
  onClose: () => void;
  onApplySpeed: (value: number) => void;
}) {
  return (
    <div className="relative"
      onMouseEnter={allowHover ? onOpenHover : undefined}
      onMouseLeave={allowHover ? onCloseHover : undefined}>
      <motion.button type="button" whileTap={{ scale: 0.9 }} onClick={onToggleOpen} aria-label="播放速度"
        className={`h-9 shrink-0 whitespace-nowrap rounded-full px-2.5 sm:touch:h-11 text-[12.5px] font-medium transition-colors hover:bg-white/12 ${speed !== 1 ? "font-mono text-accent tabular" : "text-white"}`}>
        {speed === 1 ? "倍速" : `${speed}×`}
      </motion.button>
      {mobileSheet ? (
        <BottomSheetPortal open={open} onClose={onClose}>
          <p className="mb-2.5 px-1 text-[12px] text-white/55">播放倍速</p>
          <div className="grid grid-cols-4 gap-2">
            {LONG_SPEEDS.map(value => (
              <button key={value} type="button"
                className={`rounded-[10px] py-2.5 text-center font-mono text-[13.5px] transition-colors ${value === speed ? "bg-accent text-accent-ink font-semibold" : "bg-white/8 text-white hover:bg-white/15"}`}
                onClick={() => { onApplySpeed(value); onClose(); }}>
                {value}×
              </button>
            ))}
          </div>
        </BottomSheetPortal>
      ) : (
        <AnimatePresence>
          {open && (
            <motion.div className="transport-rate absolute bottom-9 right-0 pb-2 sm:touch:bottom-11" style={{ transformOrigin: "100% 100%" }}
              initial={{ opacity: 0, scale: 0.9, y: 6 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.94 }} transition={spring.snappy}>
              <div className="max-h-[min(65vh,calc(100cqh-76px))] w-24 overflow-y-auto overscroll-contain rounded-[12px] bg-[#141518]/92 p-1 text-center backdrop-blur-2xl" style={{ boxShadow: "inset 0 1px 0 rgb(255 255 255 / 0.14), inset 0 0 0 1px rgb(255 255 255 / 0.1)" }}>
                {[...LONG_SPEEDS].reverse().map(value => (
                  <button key={value} type="button"
                    className={`block w-full rounded-[8px] px-3 py-1.5 font-mono text-[12.5px] transition-colors hover:bg-white/12 ${value === speed ? "text-accent font-semibold" : "text-white"}`}
                    onClick={() => { onApplySpeed(value); onClose(); }}>
                    {value}×
                  </button>
                ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      )}
    </div>
  );
}

export function ToolsMenuControl({
  videoRef,
  clock,
  source,
  cloudInfo,
  abrHeight,
  prepared = false,
  open,
  mobileSheet,
  showPipInSheet,
  pipActive,
  fitMode,
  mirrored,
  sleepMode,
  loopRange,
  outroSecs,
  introSecs,
  duration,
  time,
  hasNext,
  audioTracks,
  touchBrightness,
  onToggleOpen,
  onClose,
  onSetFitMode,
  onToggleMirrored,
  onTogglePiP,
  onScreenshot,
  onSwitchAudioTrack,
  onSetLoopRange,
  onApplySleep,
  onUpdateIntroSecs,
  onUpdateOutroSecs,
  onSeekTo,
  onNotice,
  canSkipIntro = false,
  segments = null,
  autoSkipIntro = false,
  onToggleAutoSkipIntro,
  canMarkSegment = false,
  onMarkSegment,
  prewarmNext = true,
  nextPrewarmState = "idle",
  onTogglePrewarmNext,
  onManualPrewarmNext,
}: {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  clock: PlaybackClock;
  source: Source | null;
  cloudInfo: CloudVideo | null | undefined;
  abrHeight: number;
  prepared?: boolean;
  open: boolean;
  mobileSheet: boolean;
  showPipInSheet: boolean;
  pipActive: boolean;
  fitMode: VideoFit;
  mirrored: boolean;
  sleepMode: SleepMode;
  loopRange: { a: number | null; b: number | null };
  outroSecs: number;
  introSecs: number;
  duration: number;
  time: number;
  hasNext: boolean;
  audioTracks: AudioTrackOption[];
  /** Strictly omitted on PC so desktop never shows brightness UI. */
  touchBrightness?: TouchBrightnessController;
  onToggleOpen: () => void;
  onClose: () => void;
  onSetFitMode: (mode: VideoFit) => void;
  onToggleMirrored: () => void;
  onTogglePiP: () => void;
  onScreenshot: () => void;
  onSwitchAudioTrack: (index: number) => void;
  onSetLoopRange: (next: { a: number | null; b: number | null }) => void;
  onApplySleep: (mode: SleepMode) => void;
  onUpdateIntroSecs: (secs: number) => void;
  onUpdateOutroSecs: (secs: number) => void;
  onSeekTo: (target: number) => void;
  onNotice: (msg: string) => void;
  canSkipIntro?: boolean;
  segments?: MediaSegments | null;
  autoSkipIntro?: boolean;
  onToggleAutoSkipIntro?: (on: boolean) => void;
  canMarkSegment?: boolean;
  onMarkSegment?: (kind: "intro" | "outro" | "clear") => void;
  prewarmNext?: boolean;
  nextPrewarmState?: "idle" | "warming" | "ready";
  onTogglePrewarmNext?: (on: boolean) => void;
  onManualPrewarmNext?: () => void;
}) {
  const isActive = open
    || fitMode === "cover"
    || mirrored
    || (touchBrightness ? touchBrightness.brightness < 0.99 : false)
    || sleepMode !== "off"
    || loopRange.a !== null
    || outroSecs > 0
    || audioTracks.some((t, i) => i > 0 && t.active);

  const liveTime = () => {
    const t = videoRef.current?.currentTime;
    return typeof t === "number" && Number.isFinite(t) ? t : time;
  };

  const toolsBody = (
    <>
      <PlaybackDiagnostics video={videoRef} clock={clock} prepared={prepared}
        quality={!source ? "" : source.kind === "origin" ? "原画" : source.kind === "abr" ? "自动" : source.quality.name}
        bitrate={source?.kind === "cloud" ? source.quality.bandwidth : source?.kind === "abr"
          ? cloudInfo?.qualities.find(q => qualityShortSide(q) === abrHeight)?.bandwidth : undefined} />
      <div className="flex items-center justify-between gap-2 px-1 py-1.5">
        <span className="inline-flex items-center gap-1.5 text-white/75"><FrameCornersIcon size={15} />画面填充</span>
        <div className="flex rounded-full bg-white/10 p-0.5 text-[12px]">
          {(["contain", "cover"] as const).map(mode => (
            <button key={mode} type="button" onClick={() => onSetFitMode(mode)}
              className={`rounded-full px-3 py-1 transition-colors ${fitMode === mode ? "bg-accent text-accent-ink font-medium" : "text-white/75 hover:text-white"}`}>
              {mode === "contain" ? "适应" : "铺满"}
            </button>
          ))}
        </div>
      </div>
      <div className="mt-1 flex items-center justify-between gap-2 px-1 py-1.5">
        <span className="inline-flex items-center gap-1.5 text-white/75"><FlipHorizontalIcon size={15} />水平镜像</span>
        <button type="button" onClick={onToggleMirrored}
          className={`rounded-full px-3 py-1 text-[12px] transition-colors ${mirrored ? "bg-accent text-accent-ink font-medium" : "bg-white/10 text-white/75 hover:text-white"}`}>
          {mirrored ? "已开启" : "关闭"}
        </button>
      </div>
      {touchBrightness && (
        <div className="mt-1 border-t border-white/10 px-1 py-2">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-white/75"><SunIcon size={15} />左侧竖滑调节亮度</span>
            <button type="button" onClick={touchBrightness.toggleSideGestures}
              className={`rounded-full px-3 py-0.5 text-[11.5px] transition-colors ${touchBrightness.sideGestures ? "bg-accent text-accent-ink font-medium" : "bg-white/10 text-white/75 hover:text-white"}`}>
              {touchBrightness.sideGestures ? "已开启" : "关闭"}
            </button>
          </div>
          {touchBrightness.brightness < 0.99 && (
            <div className="mt-1.5 flex items-center justify-between gap-2 text-[11.5px] text-white/60">
              <span>当前亮度 <span className="font-mono text-accent tabular">{Math.round(touchBrightness.brightness * 100)}%</span></span>
              <button type="button" onClick={touchBrightness.resetBrightness}
                className="rounded-full bg-white/10 px-2.5 py-0.5 text-white/85 hover:bg-white/18">重置 100%</button>
            </div>
          )}
        </div>
      )}
      {showPipInSheet && (
        <div className="mt-1 flex items-center justify-between gap-2 px-1 py-1.5">
          <span className="inline-flex items-center gap-1.5 text-white/75"><PictureInPictureIcon size={15} />画中画</span>
          <button type="button" onClick={onTogglePiP}
            className="min-h-10 rounded-full bg-white/10 px-3 text-[12px] text-white/85 transition-colors hover:bg-white/18">
            {pipActive ? "退出画中画" : "开启画中画"}
          </button>
        </div>
      )}
      <div className="mt-1 flex items-center justify-between gap-2 px-1 py-1.5">
        <span className="inline-flex items-center gap-1.5 text-white/75"><CameraIcon size={15} />画面截图</span>
        <button type="button" onClick={() => { onScreenshot(); onClose(); }}
          className="rounded-full bg-white/10 px-3 py-1 text-[12px] text-white/85 transition-colors hover:bg-white/18">
          保存当前帧
        </button>
      </div>
      {audioTracks.length > 1 && (
        <div className="mt-2 border-t border-white/10 pt-2.5">
          <p className="mb-1.5 flex items-center gap-1.5 px-1 text-[12px] text-white/60"><SpeakerHighIcon size={13} />音轨切换</p>
          <div className="flex flex-wrap gap-1.5">
            {audioTracks.map(tr => (
              <button key={tr.index} type="button" onClick={() => onSwitchAudioTrack(tr.index)}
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
              <button type="button" onClick={() => {
                const a = Math.round(liveTime() * 10) / 10;
                onSetLoopRange({ a, b: null });
                onNotice(`已设起点 A：${formatClock(a)}`);
              }}
                className="rounded-full bg-white/10 px-2.5 py-1 text-[11.5px] text-white/85 hover:bg-white/18">设 A 点</button>
            ) : loopRange.b === null ? (
              <>
                <button type="button" onClick={() => {
                  const b = Math.round(liveTime() * 10) / 10;
                  if (b <= loopRange.a! + 0.6) { onNotice("B 点需要晚于 A 点"); return; }
                  onSetLoopRange({ a: loopRange.a, b });
                  onSeekTo(loopRange.a!);
                  onNotice(`A-B 循环已开启：${formatClock(loopRange.a!)} 至 ${formatClock(b)}`);
                }} className="rounded-full bg-accent px-2.5 py-1 text-[11.5px] font-medium text-accent-ink">设 B 点</button>
                <button type="button" onClick={() => onSetLoopRange({ a: null, b: null })}
                  className="rounded-full bg-white/10 px-2 py-1 text-[11.5px] text-white/70 hover:text-white">取消</button>
              </>
            ) : (
              <button type="button" onClick={() => { onSetLoopRange({ a: null, b: null }); onNotice("已关闭 A-B 循环"); }}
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
            <button key={String(val)} type="button" onClick={() => onApplySleep(val)}
              className={`rounded-[9px] py-1.5 text-center text-[11.5px] transition-colors ${sleepMode === val ? "bg-accent text-accent-ink font-medium" : "bg-white/8 text-white/80 hover:bg-white/15"}`}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {(hasNext || (canSkipIntro && duration > 600)) && (
        <div className="mt-2.5 border-t border-white/10 pt-2.5">
          {canSkipIntro && duration > 600 && (
            <>
              {(segments?.intro || segments?.outro) && (
                <div className="mb-2 rounded-[10px] bg-white/6 px-2.5 py-1.5 text-[11.5px] leading-snug text-white/80">
                  {segments.intro && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate">片头 <span className="font-mono text-accent tabular">{formatClock(segments.intro.start)} - {formatClock(segments.intro.end)}</span></span>
                      <span className="shrink-0 text-white/50">{segmentSourceLabel(segments.intro.source)}</span>
                    </div>
                  )}
                  {segments.outro && (
                    <div className={`flex items-center justify-between gap-2 ${segments.intro ? "mt-0.5" : ""}`}>
                      <span className="truncate">片尾 <span className="font-mono text-accent tabular">{formatClock(segments.outro.start)}</span></span>
                      <span className="shrink-0 text-white/50">{segmentSourceLabel(segments.outro.source)}</span>
                    </div>
                  )}
                </div>
              )}
              {onToggleAutoSkipIntro && (
                <div className="mb-2 flex items-center justify-between gap-2 px-1">
                  <span className="text-[12px] text-white/75">自动跳过已识别片头</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autoSkipIntro}
                    aria-label="自动跳过已识别片头"
                    onClick={() => onToggleAutoSkipIntro(!autoSkipIntro)}
                    className="switch focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  />
                </div>
              )}
              <div className="flex items-center justify-between px-1">
                <span className="text-[12px] text-white/60">兜底跳过片头</span>
                <span className="font-mono text-[12px] text-accent tabular">{introSecs}s</span>
              </div>
              <div className="mt-1.5 flex items-center gap-1.5">
                <button type="button" onClick={() => onUpdateIntroSecs(introSecs - 15)} className="min-w-12 rounded-[9px] bg-white/8 px-2 py-1.5 text-[12px] hover:bg-white/15">-15s</button>
                <button type="button" onClick={() => onUpdateIntroSecs(introSecs + 15)} className="min-w-12 rounded-[9px] bg-white/8 px-2 py-1.5 text-[12px] hover:bg-white/15">+15s</button>
                {time >= 15 && time <= Math.min(600, duration * 0.48) && (
                  <button
                    type="button"
                    onClick={() => (canMarkSegment && onMarkSegment ? onMarkSegment("intro") : onUpdateIntroSecs(Math.round(liveTime())))}
                    className="flex-1 whitespace-nowrap rounded-[9px] bg-accent/20 px-2 py-1.5 text-[12px] font-medium text-accent hover:bg-accent/30"
                  >
                    标记片头结束
                  </button>
                )}
              </div>
              {canMarkSegment && onMarkSegment && (segments?.intro?.source === "manual" || segments?.outro?.source === "manual") && (
                <button
                  type="button"
                  onClick={() => onMarkSegment("clear")}
                  className="mt-1.5 w-full rounded-[9px] bg-white/6 py-1 text-[11.5px] text-white/65 hover:bg-white/12 hover:text-white"
                >
                  重置手动片头片尾标记
                </button>
              )}
            </>
          )}
          {hasNext && (
            <div className={canSkipIntro && duration > 600 ? "mt-2.5 border-t border-white/10 pt-2.5" : ""}>
              {onTogglePrewarmNext && (
                <div className={`flex items-center justify-between gap-2 px-1 ${canSkipIntro && duration > 600 ? "mb-2" : ""}`}>
                  <div className="min-w-0">
                    <span className="block text-[12px] text-white/80">提前预热下一集</span>
                    {nextPrewarmState === "ready" && (
                      <span className="block text-[11px] text-accent">下一集已就绪</span>
                    )}
                    {nextPrewarmState === "warming" && (
                      <span className="block text-[11px] text-white/55">正在预热…</span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {nextPrewarmState === "idle" && prewarmNext && onManualPrewarmNext && (
                      <button
                        type="button"
                        onClick={onManualPrewarmNext}
                        className="inline-flex min-h-7 touch:min-h-9 items-center rounded-full bg-white/10 px-2.5 text-[11px] font-medium text-white/85 transition-colors hover:bg-white/18 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                      >
                        立即预热
                      </button>
                    )}
                    <button
                      type="button"
                      role="switch"
                      aria-checked={prewarmNext}
                      aria-label="提前预热下一集"
                      onClick={() => onTogglePrewarmNext(!prewarmNext)}
                      className="switch focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    />
                  </div>
                </div>
              )}
              {canSkipIntro && duration > 600 && (
                <>
                  <div className="flex items-center justify-between px-1">
                    <span className="text-[12px] text-white/60">自动跳过片尾</span>
                    <span className="font-mono text-[12px] text-accent tabular">{outroSecs > 0 ? `剩余 ${outroSecs}s` : "智能"}</span>
                  </div>
                  <div className="mt-1.5 grid grid-cols-5 gap-1">
                    {[0, 30, 60, 90, 120].map(sec => (
                      <button key={sec} type="button" onClick={() => onUpdateOutroSecs(sec)}
                        className={`rounded-[9px] py-1 text-center text-[11.5px] transition-colors ${outroSecs === sec ? "bg-accent text-accent-ink font-medium" : "bg-white/8 text-white/80 hover:bg-white/15"}`}>
                        {sec === 0 ? "关" : `${sec}s`}
                      </button>
                    ))}
                  </div>
                  {duration - time >= 15 && duration - time <= 300 && (
                    <button type="button"
                      onClick={() => (canMarkSegment && onMarkSegment ? onMarkSegment("outro") : onUpdateOutroSecs(Math.round(duration - liveTime())))}
                      className="mt-1.5 w-full rounded-[9px] bg-accent/20 py-1 text-[11.5px] text-accent hover:bg-accent/30">
                      标记片尾开始（剩余 {Math.round(duration - time)}s）
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );

  return (
    <div className="relative">
      <IconButton label="画面与播放选项" active={isActive} onClick={onToggleOpen}>
        <SlidersHorizontalIcon size={18} />
      </IconButton>
      {mobileSheet ? (
        <BottomSheetPortal open={open} onClose={onClose} label="画面与播放选项">{toolsBody}</BottomSheetPortal>
      ) : (
        <AnimatePresence>
          {open && (
            <motion.div
              className="transport-tools absolute bottom-11 right-0 z-[20] sm:touch:bottom-13 w-64 overflow-y-auto overscroll-contain max-h-[min(74dvh,calc(100cqh-76px))] rounded-[14px] bg-black/88 p-2.5 text-[12.5px] text-white backdrop-blur-xl"
              style={{ boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.12)", transformOrigin: "100% 100%" }}
              initial={{ opacity: 0, scale: 0.88, y: 6 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.92 }} transition={spring.snappy}
            >
              {toolsBody}
            </motion.div>
          )}
        </AnimatePresence>
      )}
    </div>
  );
}
