import { PulseIcon, XIcon } from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState, type RefObject } from "react";
import type { CloudVideo } from "../../../api/fs";
import { qualityShortSide } from "../../../lib/hlsPrewarm";
import { spring } from "../../../lib/motion";
import { bufferAhead, PlaybackClock } from "../../../lib/playbackHealth";
import type { VideoFit } from "../../../lib/playerPrefs";
import type { Source } from "../../shared/types";

export function PcStatsOverlay({
  open,
  onClose,
  videoRef,
  clock,
  source,
  cloudInfo,
  abrHeight,
  fitMode,
  speed,
  effectiveVolume,
}: {
  open: boolean;
  onClose: () => void;
  videoRef: RefObject<HTMLVideoElement | null>;
  clock: PlaybackClock;
  source: Source | null;
  cloudInfo: CloudVideo | null | undefined;
  abrHeight: number;
  fitMode: VideoFit;
  speed: number;
  effectiveVolume: number;
}) {
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!open) return;
    const id = window.setInterval(() => setTick(t => t + 1), 1000);
    return () => window.clearInterval(id);
  }, [open]);

  const v = videoRef.current;
  const q = v?.getVideoPlaybackQuality?.();
  const qualityLabel =
    source?.kind === "abr"
      ? `自动${abrHeight ? ` · ${abrHeight}P` : ""}`
      : source?.kind === "cloud"
        ? source.quality.name
        : "原画";
  const bitrate =
    source?.kind === "cloud"
      ? source.quality.bandwidth
      : source?.kind === "abr"
        ? cloudInfo?.qualities.find(item => qualityShortSide(item) === abrHeight)?.bandwidth ?? source.seed.bandwidth
        : 0;
  const rows: Array<[string, string]> = [
    ["播放线路", bitrate > 0 ? `${qualityLabel} · ${(bitrate / 1e6).toFixed(2)} Mbps` : qualityLabel],
    ["画面尺寸", `${v?.videoWidth ? `${v.videoWidth} × ${v.videoHeight}` : "未知"} · ${fitMode === "cover" ? "铺满" : "适应"}`],
    ["可播缓冲", `${v ? bufferAhead(v).toFixed(1) : "0.0"} 秒`],
    ["首帧 / 卡顿", `${clock.firstFrame === null ? "未记录" : `${(clock.firstFrame / 1000).toFixed(2)}s`} · ${clock.stalls} 次`],
    ["丢帧 / 总帧", q ? `${q.droppedVideoFrames} / ${q.totalVideoFrames}` : "不支持"],
    ["速率 / 音量", `${speed}× · ${Math.round(effectiveVolume * 100)}%`],
  ];

  return (
    <AnimatePresence>
      {open && (
        <motion.aside
          data-testid="pc-stats-overlay"
          aria-label="统计信息"
          className="absolute left-4 top-14 z-30 w-[276px] rounded-[14px] bg-[#121316]/88 p-3 text-[12px] text-white backdrop-blur-xl"
          style={{ boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.12), var(--shadow-float)" }}
          initial={{ opacity: 0, x: -10, scale: 0.96 }}
          animate={{ opacity: 1, x: 0, scale: 1 }}
          exit={{ opacity: 0, x: -8, scale: 0.96 }}
          transition={spring.snappy}
          onClick={e => e.stopPropagation()}
        >
          <div className="mb-2 flex items-center justify-between gap-2 border-b border-white/10 pb-1.5">
            <span className="flex items-center gap-1.5 font-medium text-white">
              <PulseIcon size={14} className="text-accent" />
              <span>统计信息</span>
            </span>
            <button
              type="button"
              aria-label="关闭统计信息"
              onClick={onClose}
              className="grid size-6 place-items-center rounded-full text-white/65 transition-colors hover:bg-white/12 hover:text-white"
            >
              <XIcon size={13} />
            </button>
          </div>
          <dl className="space-y-1.5 tabular">
            {rows.map(([label, value]) => (
              <div key={label} className="flex items-baseline justify-between gap-2">
                <dt className="shrink-0 text-white/60">{label}</dt>
                <dd className="truncate text-right font-mono text-[11.5px] text-white/95">{value}</dd>
              </div>
            ))}
          </dl>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
