import { useEffect,useRef, type MouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { mapRotatedDelta, swipeSeekSeconds } from "../../lib/playerPrefs";
import type { Phase } from "./types";
import type { TouchBrightnessController } from "./useTouchBrightness";

interface TouchStageProps {
  precision?: {
    hold:number;
    badge:(text:string)=>void;
    lock:(rate:number)=>void;
    seek:(st:{fine?:{x:number;at:number}},x:number,y:number,coarse:number,start:number)=>number;
  };
  rotated: boolean;
  locked: boolean;
  phase: Phase;
  playing: boolean;
  duration: number;
  time: number;
  speed: number;
  visibleRef: React.MutableRefObject<boolean>;
  videoRef: React.MutableRefObject<HTMLVideoElement | null>;
  episodeDrawerOpen: boolean;
  anyMenuOpen: boolean;
  closeAllMenus: () => void;
  onCloseEpisodeDrawer: () => void;
  onTogglePlay: () => void;
  onToggleControls: () => void;
  onSeekBy: (delta: number) => void;
  onSeekTo: (target: number) => void;
  onSetHold2x: (on: boolean) => void;
  onSwipeHudChange: (hud: { target: number; delta: number } | null) => void;
  onToggleFullscreen: () => void;
  touchBrightness: TouchBrightnessController;
}

const DOUBLE_TAP_SEEK_SECS = 5;

/**
 * Interactive touch stage exclusively for iPad and Phone workspaces:
 * - Single tap toggles controls (or dismisses open menus/drawers)
 * - Double tap left/right seeks ±5s; center toggles play/pause
 * - Long-press (350ms) engages temporary 2x playback speed
 * - Horizontal swipe seeks continuously with centered time & thumbnail HUD
 * - Left-edge vertical swipe adjusts gesture brightness (no right-side volume swipe)
 */
export function TouchStage({
  precision,rotated,
  locked,
  phase,
  playing,
  duration,
  time,
  speed,
  visibleRef,
  videoRef,
  episodeDrawerOpen,
  anyMenuOpen,
  closeAllMenus,
  onCloseEpisodeDrawer,
  onTogglePlay,
  onToggleControls,
  onSeekBy,
  onSeekTo,
  onSetHold2x,
  onSwipeHudChange,
  onToggleFullscreen,
  touchBrightness,
}: TouchStageProps) {
  const taps = useRef({ at: 0, x: 0, timer: 0, touch: false, shown: true });
  const clickTimerRef = useRef(0);
  const holdRef = useRef<{ timer: number; active: boolean; prevSpeed: number }>({ timer: 0, active: false, prevSpeed: 1 });
  const swipeCommitAt = useRef(0);
  const swipeHudRef = useRef<{ target: number; delta: number } | null>(null);
  const swipeRef = useRef<{
    pointerId: number;
    x: number;
    y: number;
    startTime: number;
    target: number | null;
    active: boolean;
    adjust?: "light";
    level?: number;
    side: number;
    fine?:{x:number;at:number};
    lockRate?:number;
  } | null>(null);

  useEffect(() => {
    const reset = () => {
      clearTimeout(holdRef.current.timer);
      clearTimeout(taps.current.timer);
      clearTimeout(clickTimerRef.current);
      if (holdRef.current.active && videoRef.current) {
        videoRef.current.playbackRate = holdRef.current.prevSpeed || 1;
      }
      holdRef.current.active = false;
      swipeRef.current = null;
      swipeHudRef.current = null;
      onSetHold2x(false);
      onSwipeHudChange(null);
    };
    const onVis = () => { if (document.hidden) reset(); };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      reset();
    };
  }, [videoRef, onSetHold2x, onSwipeHudChange]);
  const startHold2x = (): void => {
    if (locked || phase !== "ready" || !playing) return;
    clearTimeout(holdRef.current.timer);
    holdRef.current.timer = window.setTimeout(() => {
      const v = videoRef.current;
      if (!v || v.paused || swipeRef.current?.active) return;
      holdRef.current.prevSpeed = v.playbackRate;
      holdRef.current.active = true;
      onSetHold2x(true);
      v.playbackRate = precision?.hold ?? Math.max(2, speed);
      precision?.badge(v.playbackRate + "×");
    }, 350);
  };

  const endHold2x = (): void => {
    clearTimeout(holdRef.current.timer);
    if (holdRef.current.active) {
      const v = videoRef.current;
      if (v) v.playbackRate = holdRef.current.prevSpeed || speed || 1;
      onSetHold2x(false);
      window.setTimeout(() => { holdRef.current.active = false; }, 60);
    }
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (locked) return;
    if(precision && !event.isPrimary){finishSwipe(false);return}
    const isTouch = event.pointerType !== "mouse";
    taps.current.touch = isTouch;
    taps.current.shown = visibleRef.current;
    if (isTouch) {
      const rect = event.currentTarget.getBoundingClientRect();
      const side = rotated
        ? (rect.height > 0 ? (event.clientY - rect.top) / rect.height : 0.5)
        : (rect.width > 0 ? (event.clientX - rect.left) / rect.width : 0.5);
      swipeRef.current = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        startTime: videoRef.current?.currentTime ?? time,
        target: null,
        active: false,
        side,
      };
    } else {
      swipeRef.current = null;
    }
    startHold2x();
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const st = swipeRef.current;
    if (!st || st.pointerId !== event.pointerId || (!precision && holdRef.current.active)) return;
    const dx = event.clientX - st.x;
    const dy = event.clientY - st.y;
    const { x: localX, y: localY } = mapRotatedDelta(dx, dy, rotated);
    if(precision && holdRef.current.active){
      const rate=Math.min(3,Math.max(1.25,precision.hold-Math.trunc(localY/36)*.25));
      if(videoRef.current)videoRef.current.playbackRate=rate;
      st.lockRate=localX>62?rate:undefined;
      precision.badge(rate+"×"+(st.lockRate?" · 松手锁定":""));
      return;
    }
    if (touchBrightness.sideGestures && !st.active && !st.adjust && Math.abs(localY) > 14 && Math.abs(localY) > Math.abs(localX) * 1.15 && (precision ? st.side>.055 && st.side<.17 : st.side < 0.28)) {
      clearTimeout(holdRef.current.timer);
      st.adjust = "light";
      st.level = touchBrightness.beginGesture();
      try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* pointer released */ }
    }
    if (st.adjust === "light") {
      const stageH = Math.max(160, event.currentTarget.clientHeight * 0.65);
      touchBrightness.moveGesture(st.level ?? 1, localY, stageH);
      return;
    }
    const dur = duration || videoRef.current?.duration || 0;
    if (!st.active) {
      if (dur > 0 && Math.abs(localX) > 14 && Math.abs(localX) > Math.abs(localY) * 1.2) {
        clearTimeout(holdRef.current.timer);
        st.active = true;
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* ignore */ }
      } else if (Math.abs(localY) > 18 && Math.abs(localY) > Math.abs(localX)) {
        // Right-side / center vertical swipe intentionally does nothing (no right-side volume gesture).
        clearTimeout(holdRef.current.timer);
        swipeRef.current = null;
        return;
      } else {
        return;
      }
    }
    if (dur <= 0) return;
    const delta = swipeSeekSeconds(dx, dy, rotated, dur);
    const target = Math.min(Math.max(0, dur - 0.5), Math.max(0, precision?precision.seek(st,localX,localY,st.startTime+delta,st.startTime):st.startTime + delta));
    st.target = target;
    const hud = { target, delta: Math.round(target - st.startTime) };
    swipeHudRef.current = hud;
    onSwipeHudChange(hud);
  };

  const finishSwipe = (commit: boolean): void => {
    const st = swipeRef.current;
    if(precision && holdRef.current.active){
      swipeCommitAt.current=Date.now();
      if(commit && st?.lockRate){holdRef.current.prevSpeed=st.lockRate;precision.lock(st.lockRate)}
    }
    endHold2x();
    swipeRef.current = null;
    if (st?.adjust === "light") {
      swipeCommitAt.current = Date.now();
      touchBrightness.endGesture();
    }
    if (st?.active) {
      const target = st.target ?? swipeHudRef.current?.target ?? null;
      if (commit && target !== null && (!precision || target!==st.startTime)) {
        onSeekTo(target);
      }
      swipeCommitAt.current = Date.now();
      swipeHudRef.current = null;
      onSwipeHudChange(null);
    }
  };

  const onClick = (event: MouseEvent<HTMLDivElement>): void => {
    if (locked || holdRef.current.active || Date.now() - swipeCommitAt.current < 180) return;
    if (phase !== "ready" && phase !== "loading") return;
    if (episodeDrawerOpen) {
      onCloseEpisodeDrawer();
      return;
    }
    if (anyMenuOpen) {
      closeAllMenus();
      return;
    }
    if (!taps.current.touch) {
      if (event.detail >= 2) {
        clearTimeout(clickTimerRef.current);
        return;
      }
      clearTimeout(clickTimerRef.current);
      clickTimerRef.current = window.setTimeout(() => { onTogglePlay(); }, 180);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const x = rotated
      ? (event.clientY - rect.top) / rect.height
      : (event.clientX - rect.left) / rect.width;
    const now = Date.now();
    const state = taps.current;
    if (now - state.at < 260) {
      clearTimeout(state.timer);
      state.at = 0;
      if (x < 0.35) onSeekBy(-DOUBLE_TAP_SEEK_SECS);
      else if (x > 0.65) onSeekBy(DOUBLE_TAP_SEEK_SECS);
      else onTogglePlay();
      return;
    }
    state.at = now;
    state.x = x;
    state.timer = window.setTimeout(() => {
      onToggleControls();
    }, 260);
  };

  return (
    <div
      className="absolute inset-0 touch-none"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={() => finishSwipe(true)}
      onPointerCancel={() => finishSwipe(false)}
      onPointerLeave={() => endHold2x()}
      onClick={onClick}
      onDoubleClick={event => {
        if (!taps.current.touch && !locked) {
          event.preventDefault();
          clearTimeout(clickTimerRef.current);
          onToggleFullscreen();
        }
      }}
    />
  );
}
