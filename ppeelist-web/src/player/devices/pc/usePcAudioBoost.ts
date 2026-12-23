import { useCallback, useEffect, useRef, useState } from "react";
import type { MediaCore } from "../../shared/useMediaCore";
import { applyVideoAudioGraph, isCrossOriginWithoutCors, releaseVideoAudioGraph } from "../../shared/videoAudioGraph";

/**
 * PC-only audio boost (0% to 300%) + frosted Volume HUD controller.
 * Keeps 0%-100% as pure native <video>.volume passthrough with zero Web Audio
 * overhead unless boosting past 100% or scream limiter is active.
 */
export function usePcAudioBoost(core: MediaCore) {
  const [boost, setBoost] = useState(1);
  const [hudOpen, setHudOpen] = useState(false);
  const hudTimerRef = useRef(0);
  const lastAudibleRef = useRef(core.volume > 0 ? core.volume : 0.5);
  if (core.volume > 0) lastAudibleRef.current = core.volume;

  const showVolumeHud = useCallback((): void => {
    setHudOpen(true);
    clearTimeout(hudTimerRef.current);
    hudTimerRef.current = window.setTimeout(() => setHudOpen(false), 1150);
  }, []);

  useEffect(() => {
    const videoRef = core.ref;
    return () => {
      clearTimeout(hudTimerRef.current);
      releaseVideoAudioGraph(videoRef.current);
    };
  }, [core.ref]);

  // Reset boost to 100% if stream switches to a cross-origin URL without CORS.
  useEffect(() => {
    const v = core.ref.current;
    if (!v || boost <= 1) return;
    if (isCrossOriginWithoutCors(v) || (core.source?.kind === "origin" && (/\/[dp]\//i.test(core.url)))) {
      setBoost(1);
      applyVideoAudioGraph(v, { boost: 1 });
    }
  }, [core.url, core.source, core.ref, boost]);

  const effectiveVolume = core.muted ? 0 : (core.volume < 1 ? core.volume : boost);

  const setPcVolume = useCallback((rawTarget: number, showHud = true): void => {
    const clamped = Math.round(Math.min(3, Math.max(0, rawTarget)) * 100) / 100;
    const v = core.ref.current;
    if (clamped <= 1) {
      setBoost(1);
      if (v) applyVideoAudioGraph(v, { boost: 1 });
      core.setVolume({ volume: clamped, muted: clamped === 0 });
      if (showHud) showVolumeHud();
      return;
    }

    if (v && isCrossOriginWithoutCors(v)) {
      setBoost(1);
      applyVideoAudioGraph(v, { boost: 1 });
      core.setVolume({ volume: 1, muted: false });
      core.setNotice("当前直链受浏览器跨域保护限制，最高 100%，切至云端转码后可开启 300% 增强");
      if (showHud) showVolumeHud();
      return;
    }

    if (v && !applyVideoAudioGraph(v, { boost: clamped })) {
      setBoost(1);
      core.setVolume({ volume: 1, muted: false });
      core.setNotice("当前环境不支持音量增强，已设为 100%");
      if (showHud) showVolumeHud();
      return;
    }

    setBoost(clamped);
    core.setVolume({ volume: 1, muted: false });
    if (showHud) showVolumeHud();
  }, [core, showVolumeHud]);

  const stepPcVolume = useCallback((delta: number): void => {
    const next = Math.round(Math.min(3, Math.max(0, effectiveVolume + delta)) * 100) / 100;
    setPcVolume(next, true);
  }, [effectiveVolume, setPcVolume]);

  const togglePcMute = useCallback((): void => {
    if (core.muted && core.volume <= 0) {
      core.setVolume({ volume: Math.max(0.5, lastAudibleRef.current), muted: false });
    } else {
      core.setVolume({ muted: !core.muted });
    }
    showVolumeHud();
  }, [core, showVolumeHud]);

  return {
    effectiveVolume,
    boost,
    hudOpen,
    showVolumeHud,
    setPcVolume,
    stepPcVolume,
    togglePcMute,
  };
}
