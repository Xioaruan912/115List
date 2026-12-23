import { useEffect, useRef } from "react";
import { LONG_SPEEDS } from "../../lib/playerPrefs";
import { formatClock } from "../../lib/progress";
import { setSubtitlesOff } from "../../lib/subtitles";
import { useUi } from "../../stores/ui";
import type { MediaCore } from "./useMediaCore";
import type { SpaceAdapter } from "./types";

/**
 * Keyboard shortcuts for PC (and external keyboards on iPad).
 * Handles Space/K, ArrowLeft/ArrowRight (+ hold 3x), J/L, ArrowUp/ArrowDown volume,
 * M, F, W/T web-fullscreen, Z fit, [/] speed, 0-9/Home/End seek, Shift+N, S screenshot,
 * C captions, plus space-provided D (danmaku) and B (private bookmark).
 */
export function useKeyboardShortcuts(
  core: MediaCore,
  space: SpaceAdapter,
  options: {
    toggleFullscreen: () => void;
    onToggleWebFullscreen?: () => void;
    onResetHoverTimers?: () => void;
    shortcutsOpen?: boolean;
    onToggleShortcuts?: () => void;
    statsOpen?: boolean;
    onCloseStats?: () => void;
    contextMenuOpen?: boolean;
    onCloseContextMenu?: () => void;
    onStepFrame?: (dir: -1 | 1) => void;
    onVolumeStep?: (delta: number) => void;
    onToggleMute?: () => void;
  },
): void {
  const arrowHoldRef = useRef<{ timer: number; pending: boolean; active: boolean; prevSpeed: number }>({ timer: 0, pending: false, active: false, prevSpeed: 1 });
  const latest = useRef({ core, space, options });
  latest.current = { core, space, options };

  useEffect(() => {
    const endArrowBoost = (seekIfShort: boolean): void => {
      clearTimeout(arrowHoldRef.current.timer);
      const wasPending = arrowHoldRef.current.pending;
      arrowHoldRef.current.pending = false;
      const { core: c } = latest.current;
      const v = c.ref.current;
      if (arrowHoldRef.current.active) {
        if (v) v.playbackRate = arrowHoldRef.current.prevSpeed || c.speed || 1;
        arrowHoldRef.current.active = false;
        c.setHoldArrow3x(false);
      } else if (seekIfShort && wasPending && v && !v.paused && c.phase === "ready" && !c.locked) {
        c.seekBy(5);
      }
    };

    const onKey = (event: KeyboardEvent): void => {
      const { core: c, space: s, options: opts } = latest.current;
      if (c.episodeDrawerOpen) {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopImmediatePropagation();
          c.setEpisodeDrawerOpen(false);
        }
        return;
      }
      if (c.queueOpen) {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopImmediatePropagation();
          c.setQueueOpen(false);
        } else if (event.key.startsWith("Arrow")) event.stopImmediatePropagation();
        return;
      }
      if (useUi.getState().dialog || event.metaKey || event.ctrlKey || event.altKey) return;
      const key = event.key.toLowerCase();
      const handled = () => { event.preventDefault(); event.stopImmediatePropagation(); };
      if (opts.shortcutsOpen) {
        if (key === "escape" || event.key === "?" || (key === "/" && event.shiftKey)) {
          handled();
          opts.onToggleShortcuts?.();
        }
        return;
      }
      if (opts.contextMenuOpen && key === "escape") {
        handled();
        opts.onCloseContextMenu?.();
        return;
      }
      if (key === "escape" && (c.speedMenu || c.qualityMenu || c.subMenu || c.danmakuMenu || c.toolsMenu || c.volumeMenu || c.transcriptOpen)) {
        handled();
        c.closeAllMenus();
        return;
      }
      if (opts.statsOpen && key === "escape") {
        handled();
        opts.onCloseStats?.();
        return;
      }
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      const v = c.ref.current;
      if (!v) return;
      if (c.locked) {
        handled();
        if (key === "escape") { c.setLocked(false); c.setLockHint(false); c.setNotice("已解锁屏幕"); }
        else c.flashLockHint(2000);
        return;
      }
      if (key === " " && event.target instanceof HTMLButtonElement && event.target.matches(":focus-visible")) return;
      if (Number.isFinite(v.duration) && v.duration > 0 && !event.shiftKey &&
          (/^[0-9]$/.test(key) || key === "home" || key === "end")) {
        handled();
        const fraction = key === "home" ? 0 : key === "end" ? 1 : Number(key) / 10;
        v.currentTime = Math.max(0, Math.min(v.duration - 0.1, v.duration * fraction));
        c.setTime(v.currentTime);
        c.setNotice(formatClock(v.currentTime) + " · " + Math.round(fraction * 100) + "%");
      } else if (key === " " || key === "k") {
        handled();
        c.toggle();
      } else if (key === "arrowleft" && !event.shiftKey) {
        handled();
        c.seekBy(-5);
      } else if (key === "arrowright" && !event.shiftKey) {
        handled();
        if (v.paused || c.phase !== "ready") {
          c.seekBy(5);
        } else if (!event.repeat && !arrowHoldRef.current.active) {
          clearTimeout(arrowHoldRef.current.timer);
          arrowHoldRef.current.pending = true;
          arrowHoldRef.current.timer = window.setTimeout(() => {
            const cur = c.ref.current;
            if (!cur || cur.paused) return;
            arrowHoldRef.current.prevSpeed = cur.playbackRate;
            arrowHoldRef.current.active = true;
            c.setHoldArrow3x(true);
            cur.playbackRate = Math.max(3, latest.current.core.speed);
          }, 220);
        }
      } else if (key === "j") {
        handled();
        c.seekBy(-10);
      } else if (key === "l") {
        handled();
        c.seekBy(10);
      } else if (key === "m") {
        handled();
        if (opts.onToggleMute) opts.onToggleMute();
        else c.setVolume({ muted: !v.muted });
      } else if (key === "f") {
        handled();
        opts.toggleFullscreen();
      } else if ((key === "w" || key === "t") && opts.onToggleWebFullscreen) {
        handled();
        opts.onToggleWebFullscreen();
      } else if (key === "z") {
        handled();
        c.toggleFit();
      } else if (key === "b" && s.onAddBookmarkKey) {
        handled();
        s.onAddBookmarkKey();
      } else if (key === "[" || key === "]") {
        handled();
        const curIdx = LONG_SPEEDS.indexOf(c.speed as (typeof LONG_SPEEDS)[number]);
        const baseIdx = curIdx >= 0 ? curIdx : LONG_SPEEDS.indexOf(1);
        const nextIdx = Math.min(LONG_SPEEDS.length - 1, Math.max(0, baseIdx + (key === "]" ? 1 : -1)));
        const nextSpd = LONG_SPEEDS[nextIdx];
        c.applySpeed(nextSpd);
        c.setNotice(`播放速度 ${nextSpd}×`);
      } else if (key === "n" && event.shiftKey) {
        handled();
        c.playNext();
      } else if (key === "s" && event.shiftKey) {
        handled();
        c.captureScreenshot("clipboard");
      } else if (key === "s" && !event.shiftKey) {
        handled();
        c.captureScreenshot("download");
      } else if ((event.key === "," || event.key === ".") && !event.shiftKey && opts.onStepFrame) {
        handled();
        opts.onStepFrame(event.key === "." ? 1 : -1);
      } else if ((event.key === "?" || (key === "/" && event.shiftKey)) && opts.onToggleShortcuts) {
        handled();
        opts.onToggleShortcuts();
      } else if (key === "c" && c.tracks.length) {
        handled();
        c.setTrackName(name => {
          const on = name ? null : c.tracks[0].name;
          setSubtitlesOff(!on);
          return on;
        });
      } else if (key === "d" && s.onToggleDanmakuKey) {
        handled();
        s.onToggleDanmakuKey();
      } else if (key === "arrowup") {
        handled();
        if (opts.onVolumeStep) opts.onVolumeStep(0.1);
        else c.setVolume({ volume: Math.min(1, c.volume + 0.1), muted: false });
      } else if (key === "arrowdown") {
        handled();
        if (opts.onVolumeStep) opts.onVolumeStep(-0.1);
        else c.setVolume({ volume: Math.max(0, c.volume - 0.1) });
      }
    };

    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      if (event.key.toLowerCase() === "arrowright") endArrowBoost(true);
    };
    const onBlur = (): void => endArrowBoost(false);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      endArrowBoost(false);
      options.onResetHoverTimers?.();
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [core.queueOpen, core.episodeDrawerOpen]); // eslint-disable-line react-hooks/exhaustive-deps
}
