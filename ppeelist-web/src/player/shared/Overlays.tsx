import type { ReactNode } from "react";
import { ArrowClockwiseIcon, CaretLeftIcon, FastForwardIcon, LockOpenIcon, MoonIcon, PauseIcon, PlayIcon, ShieldCheckIcon, SunDimIcon, SunIcon, WarningIcon, XIcon } from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { PreviewThumb } from "../../components/SceneStrip";
import { ShortPreview } from "../../components/ShortPreview";
import { NextUp, type NextEpisode } from "../../components/NextUp";
import { apiBase } from "../../lib/config";
import { spring } from "../../lib/motion";
import { nearestPreviewFrame, type PreviewFrame } from "../../lib/playerPrefs";
import { formatClock } from "../../lib/progress";
import { watched } from "../../lib/progress";
import type { CloudQuality, CloudVideo } from "../../api/fs";
import type { HighEnergyMarker } from "../../api/danmaku";
import type { Phase, SleepMode, Source } from "./types";

export function IconButton({ label, onClick, children, active = false }: { label: string; onClick: () => void; children: ReactNode; active?: boolean }) {
  return (
    <motion.button type="button" aria-label={label} title={label} onClick={onClick} whileTap={{ scale: 0.86 }}
      className={`relative grid size-8 shrink-0 place-items-center rounded-full transition-colors sm:size-9 sm:touch:size-11 hover:bg-white/12 ${active ? "text-accent" : "text-white"}`}>
      {children}
    </motion.button>
  );
}

/** A big icon that pops in the centre and fades, like a tap acknowledgement. */
export function Flash({ flash }: { flash: { id: number; kind: "play" | "pause" } | null }) {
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

export function SeekPreviewHud({
  activePreview,
  duration,
  previewFrames,
  allowLiveDecoder,
  source,
  url,
  cloudInfo,
}: {
  activePreview: { target: number; delta: number | null } | null;
  duration: number;
  previewFrames: PreviewFrame[];
  allowLiveDecoder: boolean;
  source: Source | null;
  url: string;
  cloudInfo: CloudVideo | null | undefined;
}) {
  return (
    <AnimatePresence>
      {activePreview && duration > 0 && (() => {
        const frame = nearestPreviewFrame(previewFrames, activePreview.target);
        return (
          <motion.div key="seek-hud"
            initial={{ opacity: 0, scale: 0.92, y: 6 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.94 }}
            transition={{ duration: 0.14 }}
            className={`pointer-events-none absolute left-1/2 top-1/2 z-[5] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-[14px] bg-[#141518]/86 text-center text-white backdrop-blur-xl ${frame ? "w-56 p-2" : "w-48 px-4 py-3"}`}
            style={{ boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.14), 0 16px 36px -12px rgb(0 0 0 / 0.72)" }}>
            {!frame && allowLiveDecoder && source && !(navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData && (
              <ShortPreview inline time={activePreview.target} hls={source.kind !== "origin"}
                src={source.kind === "origin" ? url : cloudInfo?.ticket ? `${apiBase}/ppeelist/hls/${cloudInfo.ticket}/${source.kind === "abr" ? "auto" : encodeURIComponent(source.quality.id)}/index.m3u8` : ""} />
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
  );
}

/** Gesture brightness HUD rendered ONLY inside iPad and Phone workspaces. */
export function BrightnessHud({ brightnessHud }: { brightnessHud: number | null }) {
  return (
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
  );
}

export function HoldSpeedBadge({ hold2x, holdArrow3x, speed }: { hold2x: boolean; holdArrow3x: boolean; speed: number }) {
  return (
    <AnimatePresence>
      {(hold2x || holdArrow3x) && (
        <motion.div key="hold2x" className="pointer-events-none absolute left-1/2 top-16 -translate-x-1/2 flex items-center gap-1.5 rounded-full bg-black/75 px-3.5 py-1.5 text-[12.5px] font-medium text-accent backdrop-blur-xl"
          initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }}>
          <FastForwardIcon size={14} weight="fill" />{holdArrow3x ? `${Math.max(3, speed)}× 快进播放中` : `${Math.max(2, speed)}× 倍速播放中`}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function BufferingCapsule({
  show,
  phase,
  seeking,
  source,
  url,
  fallback,
}: {
  show: boolean;
  phase: Phase;
  seeking: boolean;
  source: Source | null;
  url: string;
  fallback: string;
}) {
  return (
    <AnimatePresence>
      {show && (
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
  );
}

export function PausedPlayOrbit({ show, time, duration, onResume }: { show: boolean; time: number; duration: number; onResume: () => void }) {
  return (
    <AnimatePresence>
      {show && (
        <motion.button key="paused" type="button" aria-label="播放" onClick={onResume}
          className="transport-orbit absolute left-1/2 top-1/2 -ml-9 -mt-9 grid size-18 place-items-center rounded-full bg-black/55 text-white backdrop-blur-xl transition-colors hover:bg-accent hover:text-accent-ink sm:size-14 sm:-ml-7 sm:-mt-7"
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
  );
}

export function SkipRipple({ skip, onClear }: { skip: { id: number; side: -1 | 1; secs: number } | null; onClear: (id: number) => void }) {
  return (
    <AnimatePresence>
      {skip && (
        <motion.span key={skip.id} className={`pointer-events-none absolute top-1/2 -mt-8 grid size-16 place-items-center rounded-full bg-white/12 text-[13px] font-semibold text-white backdrop-blur-md ${skip.side < 0 ? "left-[14%]" : "right-[14%]"}`}
          initial={{ opacity: 0, scale: 0.7, x: skip.side * -10 }} animate={{ opacity: 1, scale: 1, x: 0 }} exit={{ opacity: 0, scale: 1.2, x: skip.side * 16 }} transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
          onAnimationComplete={() => window.setTimeout(() => onClear(skip.id), 250)}>
          {skip.side < 0 ? "-" : "+"}{skip.secs}s
        </motion.span>
      )}
    </AnimatePresence>
  );
}

export function PlaybackErrorCard({
  phase,
  stuck,
  waitForNetwork,
  source,
  cloudInfo,
  bestCloudFn,
  players,
  onToggle,
  onSwitchTo,
  onDownload,
  onCopy,
  onContinueWaiting,
  onRetry,
}: {
  phase: Phase;
  stuck: boolean;
  waitForNetwork: boolean;
  source: Source | null;
  cloudInfo: CloudVideo | null | undefined;
  bestCloudFn: (qs: CloudQuality[]) => CloudQuality;
  players: { label: string; href: string }[];
  onToggle: () => void;
  onSwitchTo: (next: Source, msg?: string, remember?: boolean) => void;
  onDownload: () => void;
  onCopy: () => void;
  onContinueWaiting: () => void;
  onRetry: () => void;
}) {
  return (
    <AnimatePresence>
      {phase === "blocked" && (
        <motion.button key="blocked" className="absolute inset-0 grid place-items-center" onClick={onToggle} aria-label="播放"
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
                ? waitForNetwork ? "网络已断开，恢复连接后会自动重试。" : source && source.kind !== "origin" ? "云端视频未能播放，可以重新获取播放地址或切换原画。" : "原画未能播放，可以重试或用外部播放器打开。"
                : "可以继续等，也可以重试或换个播放器。"}
            </p>
            {cloudInfo && cloudInfo.qualities.length > 0 && source?.kind === "origin" && (
              <button className="btn btn-primary mt-4 w-full" onClick={() => onSwitchTo({ kind: "cloud", quality: bestCloudFn(cloudInfo.qualities) })}>
                <PlayIcon size={15} weight="fill" />用网盘云端 {bestCloudFn(cloudInfo.qualities).name} 播放
              </button>
            )}
            {source && source.kind !== "origin" && (
              <button className="btn btn-line mt-3 w-full text-white" onClick={() => onSwitchTo({ kind: "origin" }, "已尝试切换原画直连")}>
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
                <button className="rounded-full px-3 py-1.5 hover:bg-white/10" onClick={onContinueWaiting}>继续等</button>
              )}
              <button className="inline-flex items-center gap-1 rounded-full px-3 py-1.5 hover:bg-white/10" onClick={onRetry}><ArrowClockwiseIcon size={13} />重试</button>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function TopToastPills({
  notice,
  resumed,
  hidePills,
  onRestartFromBeginning,
  showNextUp,
  next,
  nextPrewarmed = false,
  onPlayNext,
  onCancelNextUp,
}: {
  notice: string;
  resumed: number;
  hidePills: boolean;
  onRestartFromBeginning: () => void;
  showNextUp: boolean;
  next?: NextEpisode;
  nextPrewarmed?: boolean;
  onPlayNext: () => void;
  onCancelNextUp: () => void;
}) {
  return (
    <>
      <AnimatePresence>
        {notice && !hidePills && (
          <motion.div key="notice" className="transport-floating pointer-events-none absolute left-1/2 top-3 z-[3] -translate-x-1/2 whitespace-nowrap rounded-full bg-black/72 px-3.5 py-1.5 text-[13px] text-white backdrop-blur-xl"
            initial={{ opacity: 0, y: -12, scale: 0.9 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -8 }} transition={spring.pop}>
            {notice}
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {resumed > 0 && !notice && !hidePills && (
          <motion.div key="resume" className="transport-floating w-max absolute left-1/2 top-3 z-[3] flex -translate-x-1/2 items-center gap-1 rounded-full bg-black/60 py-1 pl-3.5 pr-1 text-[13px] text-white backdrop-blur-xl"
            initial={{ opacity: 0, y: -12, scale: 0.9 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -8 }} transition={spring.pop}>
            <span className="tabular">从 {formatClock(resumed)} 继续</span>
            <button className="rounded-full px-2.5 py-1 text-accent hover:bg-white/10" onClick={onRestartFromBeginning}>从头播放</button>
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {showNextUp && next && <NextUp key="next" next={next} prewarmed={nextPrewarmed} onPlay={onPlayNext} onCancel={onCancelNextUp} />}
      </AnimatePresence>
    </>
  );
}

export function LockShield({ locked, lockHint, onFlash, onUnlock }: { locked: boolean; lockHint: boolean; onFlash: () => void; onUnlock: () => void }) {
  if (!locked) return null;
  return (
    <div
      className="absolute inset-0 z-[6] flex items-center justify-center"
      onClick={e => {
        e.stopPropagation();
        onFlash();
      }}
    >
      <AnimatePresence>
        {lockHint && (
          <motion.button type="button"
            onClick={e => { e.stopPropagation(); onUnlock(); }}
            initial={{ opacity: 0, scale: 0.92 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.95 }}
            className="inline-flex items-center gap-1.5 rounded-full bg-black/78 px-4 py-2 text-[13px] font-medium text-white backdrop-blur-md"
            style={{ boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.18), 0 16px 36px -12px rgb(0 0 0 / 0.75)" }}>
            <LockOpenIcon size={15} className="text-accent" />已锁定屏幕 · 点此解锁
          </motion.button>
        )}
      </AnimatePresence>
    </div>
  );
}

export function SkipIntroOutroPills({
  locked,
  next,
  suggestion,
  outroSecs,
  time,
  duration,
  introSkipped,
  canSkipIntro = true,
  phase,
  introSecs,
  introPill,
  outroPill,
  onPlayNext,
  onSkipIntro,
  onSeekTo,
}: {
  locked: boolean;
  next?: NextEpisode;
  suggestion: { intro: number; outro: number } | null;
  outroSecs: number;
  time: number;
  duration: number;
  introSkipped: boolean;
  canSkipIntro?: boolean;
  phase: Phase;
  introSecs: number;
  introPill?: { show: boolean; target: number; label: string; exact: boolean; sourceLabel?: string } | null;
  outroPill?: { show: boolean; mode: "next" | "post_credits"; target?: number; label: string; exact: boolean } | null;
  onPlayNext: () => void;
  onSkipIntro: () => void;
  onSeekTo?: (target: number) => void;
}) {
  const showOutro = outroPill !== undefined
    ? Boolean(outroPill?.show && !locked)
    : Boolean(!locked && next && suggestion?.outro && !outroSecs && time > duration - suggestion.outro && duration > 600);
  const outroLabel = outroPill?.label ?? "跳过片尾 · 下一集";
  const showIntro = introPill !== undefined
    ? Boolean(introPill?.show && canSkipIntro && !locked && !introSkipped && phase === "ready")
    : Boolean(canSkipIntro && !locked && !introSkipped && phase === "ready" && duration > 600 && time >= 2 && time < 210);
  const introLabel = introPill?.label ?? (suggestion?.intro && time < suggestion.intro ? "跳到 " + formatClock(suggestion.intro) : "跳过片头 +" + introSecs + "s");

  return (
    <>
      <AnimatePresence>
        {showOutro && (
          <motion.button key="skip-outro" type="button"
            onClick={() => {
              if (outroPill?.mode === "post_credits" && outroPill.target !== undefined && onSeekTo) {
                onSeekTo(outroPill.target);
              } else {
                onPlayNext();
              }
            }}
            initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 16 }} transition={spring.snappy}
            className="transport-skip absolute right-3 z-[2] inline-flex min-h-9 touch:min-h-11 items-center gap-1.5 whitespace-nowrap rounded-full bg-black/78 px-4 py-1.5 text-[12.5px] font-medium text-white backdrop-blur-md hover:bg-black/90 sm:right-5"
            style={{ boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.18), 0 10px 24px -10px rgb(0 0 0 / 0.72)" }}>
            <FastForwardIcon size={14} weight="fill" className="shrink-0 text-accent" />
            <span className="tabular">{outroLabel}</span>
          </motion.button>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {showIntro && (
          <motion.button key="skip-intro" type="button" onClick={onSkipIntro}
            initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 16 }} transition={spring.snappy}
            className="transport-skip absolute right-3 z-[2] inline-flex min-h-9 touch:min-h-11 items-center gap-1.5 whitespace-nowrap rounded-full bg-black/78 px-3.5 py-1.5 text-[12.5px] font-medium text-white backdrop-blur-md hover:bg-black/90 sm:right-5"
            style={{ boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.18), 0 10px 24px -10px rgb(0 0 0 / 0.72)" }}>
            <FastForwardIcon size={14} weight="fill" className="shrink-0 text-accent" />
            <span className="tabular">{introLabel}</span>
          </motion.button>
        )}
      </AnimatePresence>
    </>
  );
}

export function FullscreenTopBar({
  show,
  visible,
  title,
  backLabel,
  sleepMode,
  sleepRemain,
  onBack,
}: {
  show: boolean;
  visible: boolean;
  title: string;
  backLabel: string;
  sleepMode: SleepMode;
  sleepRemain: number;
  onBack: () => void;
}) {
  if (!show) return null;
  return (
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
        onClick={onBack}
        aria-label={backLabel}
        className="grid size-9 shrink-0 place-items-center rounded-full bg-white/12 text-white backdrop-blur-md hover:bg-white/20"
      >
        <CaretLeftIcon size={18} weight="bold" />
      </motion.button>
      <p className="min-w-0 flex-1 truncate text-[14px] font-medium">{title}</p>
      {sleepMode !== "off" && (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-black/55 px-2.5 py-1 font-mono text-[11px] text-accent tabular">
          <MoonIcon size={12} weight="fill" />
          {sleepMode === "episode" ? "本集完" : formatClock(sleepRemain)}
        </span>
      )}
    </motion.div>
  );
}

export function MicroProgressLine({ show, time, duration }: { show: boolean; time: number; duration: number }) {
  if (!show || duration <= 0) return null;
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 z-[1] h-[2px] bg-white/12" aria-hidden>
      <div className="h-full origin-left bg-accent/85" style={{ transform: `scaleX(${Math.min(1, time / duration)})` }} />
    </div>
  );
}

export function EpisodeDrawer({
  open,
  playlist,
  path,
  nextFileName,
  nextPrewarmState = "idle",
  onClose,
}: {
  open: boolean;
  playlist?: { items: Array<{ name: string; title: string; size: number }>; current: string; onSelect: (name: string) => void };
  path: string;
  nextFileName?: string;
  nextPrewarmState?: "idle" | "warming" | "ready";
  onClose: () => void;
}) {
  return (
    <AnimatePresence>
      {open && playlist && playlist.items.length > 1 && (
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
            <button type="button" aria-label="关闭选集" onClick={onClose}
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
                  onClick={() => { onClose(); if (!isCur) playlist.onSelect(ep.name); }}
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
                  {nextFileName === ep.name && nextPrewarmState === "ready" && (
                    <span className="shrink-0 whitespace-nowrap rounded-full bg-accent/18 px-1.5 py-0.5 text-[10px] font-medium text-accent">已预热</span>
                  )}
                  {nextFileName === ep.name && nextPrewarmState === "warming" && (
                    <span className="shrink-0 whitespace-nowrap rounded-full bg-white/10 px-1.5 py-0.5 text-[10px] text-white/65">预热中</span>
                  )}
                </button>
              );
            })}
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}

/** Non-intrusive jump-scare countdown pill displayed in ordinary space before high-energy moments. */
export function HighEnergyWarningPill({
  show,
  time,
  markers,
  shieldEnabled,
  onEnableShield,
  onSkip,
}: {
  show: boolean;
  time: number;
  markers: HighEnergyMarker[];
  shieldEnabled: boolean;
  onEnableShield: () => void;
  onSkip: (targetSec: number) => void;
}) {
  const active = show
    ? markers.find(m => time >= m.at - 5.5 && time <= m.at + 0.8)
    : undefined;
  const remain = active ? Math.max(0, Math.ceil(active.at - time)) : 0;
  return (
    <AnimatePresence>
      {active && (
        <motion.div
          key={`he-${active.at}`}
          role="status"
          data-testid="high-energy-pill"
          initial={{ opacity: 0, y: -10, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -8, scale: 0.96 }}
          transition={spring.snappy}
          className="absolute left-1/2 top-14 z-[6] flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-full bg-[#141518]/88 px-3.5 py-2 text-[12.5px] text-white backdrop-blur-xl sm:top-16"
          style={{
            boxShadow: active.intensity === "major"
              ? "inset 0 0 0 1px rgb(255 107 87 / 0.55), 0 14px 32px -10px rgb(0 0 0 / 0.78)"
              : "inset 0 0 0 1px rgb(255 179 71 / 0.5), 0 14px 32px -10px rgb(0 0 0 / 0.78)",
          }}
          onClick={e => e.stopPropagation()}
        >
          <WarningIcon
            size={15}
            weight="fill"
            className={active.intensity === "major" ? "shrink-0 text-[#ff6b57]" : "shrink-0 text-[#ffb347]"}
          />
          <span className="font-medium tabular">
            {remain > 0 ? `前方 ${remain}s 高能预警` : (active.intensity === "major" ? "强高能片段" : "高能片段")}
          </span>
          {!shieldEnabled && (
            <button
              type="button"
              onClick={onEnableShield}
              className="inline-flex h-7 items-center gap-1 rounded-full bg-white/12 px-2.5 text-[11.5px] font-medium text-accent transition-colors hover:bg-white/20"
            >
              <ShieldCheckIcon size={13} weight="fill" />
              开启护体
            </button>
          )}
          <button
            type="button"
            onClick={() => onSkip(active.at + 4)}
            className="inline-flex h-7 items-center rounded-full bg-accent px-2.5 text-[11.5px] font-semibold text-accent-ink transition-opacity hover:opacity-90"
          >
            跳过
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
