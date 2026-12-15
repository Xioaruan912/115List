import { MusicNoteIcon, PauseIcon, PlayIcon, XIcon } from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { spring } from "../lib/motion";
import { formatClock } from "../lib/progress";
import { useAudio } from "../stores/audio";
import { useUi } from "../stores/ui";

export function MiniAudioPlayer() {
  const track = useAudio(s => s.track);
  const playing = useAudio(s => s.playing);
  const startTime = useAudio(s => s.startTime);
  const setPlaying = useAudio(s => s.setPlaying);
  const stop = useAudio(s => s.stop);
  const audioRef = useRef<HTMLAudioElement>(null);
  const [time, setTime] = useState(0);
  const [dur, setDur] = useState(0);

  useEffect(() => {
    const el = audioRef.current;
    if (!el || !track) return;
    el.src = track.src;
    const seekOnce = (): void => {
      if (startTime > 0 && Number.isFinite(el.duration) && startTime < el.duration) {
        el.currentTime = startTime;
      }
      el.removeEventListener("loadedmetadata", seekOnce);
    };
    el.addEventListener("loadedmetadata", seekOnce);
    void el.play().catch(() => setPlaying(false));
    return () => el.removeEventListener("loadedmetadata", seekOnce);
  }, [track, startTime, setPlaying]);

  const toggle = (): void => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) void el.play().catch(() => undefined);
    else el.pause();
  };

  return (
    <AnimatePresence>
      {track && (
        <motion.div
          className="glass fixed bottom-[max(4.6rem,calc(4.2rem+env(safe-area-inset-bottom)))] right-3 z-45 flex w-[min(calc(100vw-1.5rem),340px)] items-center gap-2.5 rounded-[14px] px-3 py-2 hairline sm:bottom-5 sm:right-5"
          style={{ boxShadow: "var(--shadow-float)" }}
          initial={{ opacity: 0, y: 20, scale: 0.94 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 16, scale: 0.94 }}
          transition={spring.snappy}
        >
          <audio
            ref={audioRef}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
            onTimeUpdate={e => setTime(e.currentTarget.currentTime)}
            onLoadedMetadata={e => setDur(e.currentTarget.duration || 0)}
          />
          <button type="button" onClick={toggle} aria-label={playing ? "暂停" : "播放"}
            className="grid size-8 shrink-0 place-items-center rounded-full bg-accent text-accent-ink">
            {playing ? <PauseIcon size={15} weight="fill" /> : <PlayIcon size={15} weight="fill" className="translate-x-px" />}
          </button>
          <button type="button" className="min-w-0 flex-1 text-left"
            onClick={() => useUi.getState().openViewer(track.dir, track.name, null)}>
            <p className="flex items-center gap-1 truncate text-[12.5px] font-medium text-ink">
              <MusicNoteIcon size={12} className="shrink-0 text-accent-text" />
              <span className="truncate">{track.name}</span>
            </p>
            <p className="mt-0.5 font-mono text-[10.5px] text-faint tabular">
              {formatClock(time)}{dur > 0 ? ` / ${formatClock(dur)}` : ""}
            </p>
          </button>
          <button type="button" onClick={stop} aria-label="关闭音频播放条"
            className="icon-btn size-7 text-muted hover:text-ink">
            <XIcon size={14} />
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
