import { SpeakerHighIcon, SpeakerLowIcon, SpeakerSlashIcon } from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { spring } from "../../../lib/motion";

export function PcVolumeHud({
  show,
  volume,
  muted,
}: {
  show: boolean;
  volume: number;
  muted: boolean;
}) {
  const effective = muted ? 0 : volume;
  const pct = Math.round(effective * 100);
  const boosted = effective > 1.001;
  const Icon = effective === 0 ? SpeakerSlashIcon : effective < 0.5 ? SpeakerLowIcon : SpeakerHighIcon;
  const normalFill = Math.min(1, effective) * 33.333;
  const boostFill = Math.max(0, effective - 1) * 33.333;

  return (
    <AnimatePresence>
      {show && (
        <motion.div
          data-testid="pc-volume-hud"
          className="pointer-events-none absolute left-1/2 top-14 z-25 flex -translate-x-1/2 items-center gap-2.5 rounded-full bg-[#121316]/88 px-3.5 py-2 text-white backdrop-blur-xl"
          style={{ boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.12), var(--shadow-float)" }}
          initial={{ opacity: 0, y: -8, scale: 0.94 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -6, scale: 0.96 }}
          transition={spring.snappy}
        >
          <Icon size={16} className={boosted ? "text-accent" : effective === 0 ? "text-white/55" : "text-white"} />
          <div className="relative h-1.5 w-24 overflow-hidden rounded-full bg-white/15">
            <span
              className="absolute inset-y-0 left-0 bg-white/90"
              style={{ width: `${normalFill}%` }}
            />
            {boostFill > 0 && (
              <span
                className="absolute inset-y-0 bg-accent"
                style={{ left: "33.333%", width: `${Math.min(66.667, boostFill)}%` }}
              />
            )}
            <span
              aria-hidden
              className="absolute inset-y-0 w-px bg-black/70"
              style={{ left: "33.333%" }}
            />
          </div>
          <span className={`min-w-[3.2rem] text-right font-mono text-[12px] font-medium tabular ${boosted ? "text-accent" : "text-white/90"}`}>
            {effective === 0 ? "已静音" : `${pct}%`}
          </span>
          {boosted && (
            <span className="rounded bg-accent px-1.5 py-px text-[10px] font-semibold text-accent-ink">
              增强
            </span>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
