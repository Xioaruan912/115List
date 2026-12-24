import {
  ArrowClockwiseIcon, ArrowCounterClockwiseIcon, ArrowsOutSimpleIcon, PauseIcon, PlayIcon, SpeakerHighIcon, SpeakerSlashIcon, XIcon,
} from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { isAdultPath } from "../api/adult";
import { cloudVideo } from "../api/fs";
import { createOptimizedHls, preloadHlsModule } from "../lib/hlsPrewarm";
import { spring } from "../lib/motion";
import { formatClock, saveProgress } from "../lib/progress";
import { useMiniVideo } from "../stores/miniVideo";
import { useProfiles } from "../stores/profiles";
import { useSession } from "../stores/session";
import { useUi } from "../stores/ui";

export function MiniVideoPlayer() {
  const item = useMiniVideo(s => s.item);
  const stop = useMiniVideo(s => s.stop);
  const [location] = useLocation();
  const status = useSession(s => s.status);
  const activeLocked = useProfiles(s => s.activeLocked);

  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<{ destroy: () => void } | null>(null);
  const savedAtRef = useRef(0);
  const [playing, setPlaying] = useState(true);
  const [muted, setMuted] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [introReveal, setIntroReveal] = useState(true);

  useEffect(() => {
    if (!item) return;
    setIntroReveal(true);
    const timer = window.setTimeout(() => setIntroReveal(false), 1800);
    return () => window.clearTimeout(timer);
  }, [item]);

  // Privacy & session guard: never expose mini-player on private/locked/unauthenticated routes
  useEffect(() => {
    if (!item) return;
    if (
      status !== "ready"
      || activeLocked
      || isAdultPath(item.path)
      || location.startsWith("/@private")
      || location.startsWith("/@space")
      || location.startsWith("/@login")
    ) {
      stop();
    }
  }, [item, status, activeLocked, location, stop]);

  const flushCurrentProgress = useCallback(() => {
    const v = videoRef.current;
    if (!item || !v || isAdultPath(item.path)) return;
    if (v.currentTime > 0 && Number.isFinite(v.duration) && v.duration >= 60) {
      saveProgress(item.path, v.currentTime, v.duration);
    }
  }, [item]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v || !item) return;

    let cancelled = false;
    let fellBack = false;
    let activeSeekHandler: (() => void) | null = null;
    const clearSeekOnce = () => {
      if (activeSeekHandler) {
        v.removeEventListener("loadedmetadata", activeSeekHandler);
        activeSeekHandler = null;
      }
    };
    const registerSeekOnce = () => {
      clearSeekOnce();
      if (!(item.startTime > 0)) return;
      const seekOnce = () => {
        if (!cancelled && Number.isFinite(v.duration) && item.startTime < v.duration - 0.5) {
          v.currentTime = item.startTime;
        }
        clearSeekOnce();
      };
      activeSeekHandler = seekOnce;
      v.addEventListener("loadedmetadata", seekOnce);
    };

    const targetSpeed = item.speed || 1;
    savedAtRef.current = item.startTime;
    setPlaying(!item.paused);
    setMuted(item.muted);
    v.muted = item.muted;
    v.volume = Math.min(1, Math.max(0, item.volume));
    v.defaultPlaybackRate = targetSpeed;
    v.playbackRate = targetSpeed;
    setTime(item.startTime);

    const attachDirect = (url: string) => {
      if (cancelled) return;
      hlsRef.current?.destroy();
      hlsRef.current = null;
      registerSeekOnce();
      v.src = url;
      v.defaultPlaybackRate = targetSpeed;
      v.playbackRate = targetSpeed;
      if (!item.paused) void v.play().catch(() => setPlaying(false));
    };

    const attachHls = async (url: string) => {
      if (v.canPlayType("application/vnd.apple.mpegurl") !== "" && /Apple/.test(navigator.vendor)) {
        attachDirect(url);
        return;
      }
      const HlsCtor = await preloadHlsModule();
      if (cancelled || !HlsCtor.isSupported()) {
        if (!cancelled) attachDirect(item.fallback || item.src);
        return;
      }
      hlsRef.current?.destroy();
      const instance = createOptimizedHls(HlsCtor, "long", item.startTime > 1 ? item.startTime : -1);
      instance.on(HlsCtor.Events.ERROR, (_ev, data) => {
        if (cancelled || !data.fatal) return;
        if (!fellBack) {
          fellBack = true;
          attachDirect(item.fallback || item.src);
        }
      });
      registerSeekOnce();
      instance.loadSource(url);
      instance.attachMedia(v);
      hlsRef.current = instance;
      if (!item.paused) void v.play().catch(() => setPlaying(false));
    };

    if (item.isHls && item.activeUrl) {
      void attachHls(item.activeUrl);
    } else {
      attachDirect(item.activeUrl || item.src);
    }

    const onError = () => {
      if (cancelled || fellBack) return;
      fellBack = true;
      if (item.fallback) {
        attachDirect(item.fallback);
      } else if (item.cloudCapable && !item.isHls) {
        void cloudVideo(item.path, item.password).catch(() => undefined);
      }
    };
    v.addEventListener("error", onError);

    return () => {
      cancelled = true;
      clearSeekOnce();
      v.removeEventListener("error", onError);
      hlsRef.current?.destroy();
      hlsRef.current = null;
      v.removeAttribute("src");
      v.load();
    };
  }, [item]);

  const handleClose = () => {
    flushCurrentProgress();
    stop();
  };

  const handleExpand = () => {
    if (!item) return;
    const v = videoRef.current;
    const resume = v && v.readyState >= 1 ? v.currentTime : time;
    flushCurrentProgress();
    stop();
    useUi.getState().openViewer(item.dir, item.name, null, {
      time: resume, paused: v?.paused ?? item.paused, muted: v?.muted ?? item.muted,
    });
  };

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) void v.play().catch(() => undefined);
    else v.pause();
  };

  const seekBy = (delta: number) => {
    const v = videoRef.current;
    if (!v || !Number.isFinite(v.duration) || v.duration <= 0) return;
    v.currentTime = Math.max(0, Math.min(v.duration - 0.2, v.currentTime + delta));
    setTime(v.currentTime);
  };

  const toggleMute = () => {
    const v = videoRef.current;
    if (!v) return;
    const next = !v.muted;
    v.muted = next;
    setMuted(next);
  };

  const ratio = duration > 0 ? Math.min(1, Math.max(0, time / duration)) : 0;
  const showControls = hovered || !playing || introReveal;

  return (
    <AnimatePresence>
      {item && (
        <motion.aside
          data-testid="mini-video-player"
          aria-label={`小窗播放：${item.title}`}
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
          className="fixed bottom-5 right-5 z-50 aspect-video w-[min(calc(100vw-2rem),352px)] overflow-hidden rounded-[14px] bg-stage-deep text-white ring-1 ring-black/15 dark:ring-white/15"
          style={{ boxShadow: "var(--shadow-float)" }}
          initial={{ opacity: 0, y: 20, scale: 0.94 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 16, scale: 0.94 }}
          transition={spring.snappy}
        >
          <video
            ref={videoRef}
            playsInline
            poster={item.thumb || undefined}
            className="size-full cursor-pointer object-contain"
            onClick={togglePlay}
            onPlay={e => {
              e.currentTarget.playbackRate = item.speed || 1;
              setPlaying(true);
            }}
            onPause={() => {
              setPlaying(false);
              flushCurrentProgress();
            }}
            onEnded={() => {
              setPlaying(false);
              flushCurrentProgress();
            }}
            onLoadedMetadata={e => {
              e.currentTarget.playbackRate = item.speed || 1;
              setDuration(e.currentTarget.duration || 0);
            }}
            onDurationChange={e => setDuration(e.currentTarget.duration || 0)}
            onTimeUpdate={e => {
              const cur = e.currentTarget.currentTime;
              setTime(cur);
              if (Math.abs(cur - savedAtRef.current) >= 5) {
                savedAtRef.current = cur;
                flushCurrentProgress();
              }
            }}
          />

          <div
            className={`pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between gap-2 bg-gradient-to-b from-black/82 via-black/40 to-transparent px-3 pb-5 pt-2 transition-opacity duration-200 ${showControls ? "opacity-100" : "opacity-0"}`}
          >
            <p className="min-w-0 flex-1 truncate text-[12px] font-medium text-white/95">{item.title}</p>
            <div className="pointer-events-auto flex shrink-0 items-center gap-1">
              <button
                type="button"
                aria-label="返回大屏"
                title="返回大屏"
                onClick={handleExpand}
                className="grid size-7 place-items-center rounded-full bg-white/12 text-white transition-colors hover:bg-white/22"
              >
                <ArrowsOutSimpleIcon size={14} />
              </button>
              <button
                type="button"
                aria-label="关闭小窗"
                title="关闭小窗"
                onClick={handleClose}
                className="grid size-7 place-items-center rounded-full bg-white/12 text-white transition-colors hover:bg-white/22"
              >
                <XIcon size={14} />
              </button>
            </div>
          </div>

          <div
            className={`pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/88 via-black/55 to-transparent px-2.5 pb-2 pt-6 transition-opacity duration-200 ${showControls ? "opacity-100" : "opacity-0"}`}
          >
            <div
              role="slider"
              aria-label="小窗进度"
              aria-valuemin={0}
              aria-valuemax={Math.round(duration)}
              aria-valuenow={Math.round(time)}
              tabIndex={0}
              onClick={e => {
                const v = videoRef.current;
                if (!v || !duration) return;
                const rect = e.currentTarget.getBoundingClientRect();
                const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
                const maxPos = duration > 0.2 ? duration - 0.1 : duration;
                v.currentTime = Math.min(maxPos, frac * duration);
                setTime(v.currentTime);
              }}
              onKeyDown={e => {
                const v = videoRef.current;
                if (!v || !duration) return;
                if (e.key === "ArrowLeft") { e.preventDefault(); seekBy(-5); }
                else if (e.key === "ArrowRight") { e.preventDefault(); seekBy(5); }
                else if (e.key === "Home") { e.preventDefault(); v.currentTime = 0; setTime(0); }
                else if (e.key === "End") { e.preventDefault(); const t = Math.max(0, duration - 0.2); v.currentTime = t; setTime(t); }
              }}
              className="pointer-events-auto mb-1.5 flex h-3 cursor-pointer items-center"
            >
              <div className="relative h-[3px] w-full overflow-hidden rounded-full bg-white/22">
                <span className="absolute inset-y-0 left-0 bg-accent" style={{ width: `${ratio * 100}%` }} />
              </div>
            </div>

            <div className="pointer-events-auto flex items-center gap-1">
              <button
                type="button"
                aria-label={playing ? "暂停" : "播放"}
                onClick={togglePlay}
                className="grid size-7 shrink-0 place-items-center rounded-full bg-accent text-accent-ink"
              >
                {playing ? <PauseIcon size={13} weight="fill" /> : <PlayIcon size={13} weight="fill" className="translate-x-px" />}
              </button>
              <button
                type="button"
                aria-label="后退 5 秒"
                onClick={() => seekBy(-5)}
                className="grid size-7 place-items-center rounded-full text-white/85 transition-colors hover:bg-white/15"
              >
                <ArrowCounterClockwiseIcon size={14} />
              </button>
              <button
                type="button"
                aria-label="前进 5 秒"
                onClick={() => seekBy(5)}
                className="grid size-7 place-items-center rounded-full text-white/85 transition-colors hover:bg-white/15"
              >
                <ArrowClockwiseIcon size={14} />
              </button>
              <span className="ml-1 font-mono text-[11px] text-white/80 tabular">
                {formatClock(time)}{duration > 0 ? ` / ${formatClock(duration)}` : ""}
              </span>
              <span className="flex-1" />
              <button
                type="button"
                aria-label={muted ? "取消静音" : "静音"}
                onClick={toggleMute}
                className="grid size-7 place-items-center rounded-full text-white/85 transition-colors hover:bg-white/15"
              >
                {muted ? <SpeakerSlashIcon size={14} /> : <SpeakerHighIcon size={14} />}
              </button>
            </div>
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
