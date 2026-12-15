import {
  AppWindowIcon, CameraIcon, CheckIcon, ClockIcon, CopyIcon, CornersOutIcon, DownloadSimpleIcon, FlipHorizontalIcon, KeyboardIcon, MonitorPlayIcon, PulseIcon,
} from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, type ReactNode } from "react";
import { spring } from "../../../lib/motion";
import type { VideoFit } from "../../../lib/playerPrefs";
import { formatClock } from "../../../lib/progress";

export function PcContextMenu({
  pos,
  containerWidth,
  containerHeight,
  time,
  fitMode,
  mirrored,
  statsOpen,
  activeSubtitleText,
  primaryPlayer,
  canMinimize,
  onClose,
  onCopyFrame,
  onDownloadFrame,
  onCopyTimestamp,
  onCopySubtitle,
  onToggleFit,
  onToggleMirror,
  onMinimize,
  onToggleStats,
  onOpenShortcuts,
}: {
  pos: { x: number; y: number } | null;
  containerWidth: number;
  containerHeight: number;
  time: number;
  fitMode: VideoFit;
  mirrored: boolean;
  statsOpen: boolean;
  activeSubtitleText: string;
  primaryPlayer?: { label: string; href: string };
  canMinimize: boolean;
  onClose: () => void;
  onCopyFrame: () => void;
  onDownloadFrame: () => void;
  onCopyTimestamp: () => void;
  onCopySubtitle: () => void;
  onToggleFit: () => void;
  onToggleMirror: () => void;
  onMinimize?: () => void;
  onToggleStats: () => void;
  onOpenShortcuts: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!pos) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      onClose();
    };
    const onScroll = () => onClose();
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [pos, onClose]);

  const menuW = 224;
  const menuH = 340;
  const clampedX = pos ? Math.max(8, Math.min(pos.x, Math.max(8, containerWidth - menuW - 8))) : 0;
  const clampedY = pos ? Math.max(8, Math.min(pos.y, Math.max(8, containerHeight - menuH - 8))) : 0;

  const row = (
    label: string,
    icon: ReactNode,
    onClick: () => void,
    hint?: string,
    active?: boolean,
  ) => (
    <button
      type="button"
      role="menuitem"
      onClick={() => { onClick(); onClose(); }}
      className="flex min-h-9 w-full items-center justify-between gap-2 rounded-[10px] px-2.5 py-1.5 text-left text-[12.5px] text-white transition-colors hover:bg-white/12 focus-visible:bg-white/16 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/60"
    >
      <span className="flex min-w-0 items-center gap-2">
        <span className={`shrink-0 ${active ? "text-accent" : "text-white/75"}`}>{icon}</span>
        <span className="truncate">{label}</span>
      </span>
      {active ? (
        <CheckIcon size={13} className="shrink-0 text-accent" />
      ) : hint ? (
        <span className="shrink-0 font-mono text-[10.5px] text-white/45 tabular">{hint}</span>
      ) : null}
    </button>
  );

  return (
    <AnimatePresence>
      {pos && (
        <motion.div
          ref={menuRef}
          role="menu"
          aria-label="播放器右键菜单"
          className="absolute z-35 w-56 rounded-[14px] bg-[#121316]/92 p-1.5 text-white backdrop-blur-2xl"
          style={{
            left: clampedX,
            top: clampedY,
            boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.12), var(--shadow-float)",
            transformOrigin: "0 0",
          }}
          initial={{ opacity: 0, scale: 0.92 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.94 }}
          transition={spring.snappy}
          onClick={e => e.stopPropagation()}
          onContextMenu={e => { e.preventDefault(); e.stopPropagation(); }}
        >
          {row("复制当前画面", <CameraIcon size={15} />, onCopyFrame, "Shift+S")}
          {row("保存画面截图", <DownloadSimpleIcon size={15} />, onDownloadFrame, "S")}
          {row(`复制时间点 ${formatClock(time)}`, <ClockIcon size={15} />, onCopyTimestamp)}
          {activeSubtitleText && row("复制当前台词", <CopyIcon size={15} />, onCopySubtitle)}
          <div className="mx-2 my-1 h-px bg-white/10" />
          {row(fitMode === "cover" ? "画面填充：适应" : "画面填充：铺满", <CornersOutIcon size={15} />, onToggleFit, "Z")}
          {row("水平镜像", <FlipHorizontalIcon size={15} />, onToggleMirror, undefined, mirrored)}
          {canMinimize && onMinimize && row("小窗播放", <AppWindowIcon size={15} />, onMinimize)}
          {primaryPlayer && (
            <a
              role="menuitem"
              href={primaryPlayer.href}
              onClick={onClose}
              className="flex min-h-9 w-full items-center gap-2 rounded-[10px] px-2.5 py-1.5 text-left text-[12.5px] text-white transition-colors hover:bg-white/12 focus-visible:bg-white/16 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/60"
            >
              <span className="shrink-0 text-white/75"><MonitorPlayIcon size={15} /></span>
              <span className="truncate">用 {primaryPlayer.label} 打开</span>
            </a>
          )}
          <div className="mx-2 my-1 h-px bg-white/10" />
          {row("统计信息", <PulseIcon size={15} />, onToggleStats, undefined, statsOpen)}
          {row("快捷键一览", <KeyboardIcon size={15} />, onOpenShortcuts, "?")}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
