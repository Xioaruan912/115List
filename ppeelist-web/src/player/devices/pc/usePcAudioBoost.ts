import { useCallback, useEffect, useRef, useState } from "react";
import type { MediaCore } from "../../shared/useMediaCore";

interface AudioGraph {
  ctx: AudioContext;
  source: MediaElementAudioSourceNode;
  gain: GainNode;
  limiter: DynamicsCompressorNode;
}

const audioGraphs = new WeakMap<HTMLVideoElement, AudioGraph>();

function isCrossOriginWithoutCors(v: HTMLVideoElement): boolean {
  const raw = v.currentSrc || v.src;
  if (!raw || raw.startsWith("blob:") || raw.startsWith("data:")) return false;
  try {
    const resolved = new URL(raw, window.location.href);
    return resolved.origin !== window.location.origin && !v.crossOrigin;
  } catch {
    return false;
  }
}

function getOrCreateAudioGraph(v: HTMLVideoElement): AudioGraph | null {
  const existing = audioGraphs.get(v);
  if (existing) return existing;
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  try {
    const ctx = new AudioCtx();
    const source = ctx.createMediaElementSource(v);
    const gain = ctx.createGain();
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -3;
    limiter.knee.value = 6;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.15;
    source.connect(gain);
    gain.connect(limiter);
    limiter.connect(ctx.destination);
    const graph: AudioGraph = { ctx, source, gain, limiter };
    audioGraphs.set(v, graph);
    return graph;
  } catch {
    return null;
  }
}

/**
 * PC-only audio boost (0% to 300%) + frosted Volume HUD controller.
 * Keeps 0%-100% as pure native <video>.volume passthrough with zero Web Audio
 * overhead, and lazily attaches a WeakMap-cached GainNode + limiter only when
 * boosting past 100% on CORS-safe streams.
 */
export function usePcAudioBoost(core: MediaCore) {
  const [boost, setBoost] = useState(1);
  const [hudOpen, setHudOpen] = useState(false);
  const hudTimerRef = useRef(0);

  const showVolumeHud = useCallback((): void => {
    setHudOpen(true);
    clearTimeout(hudTimerRef.current);
    hudTimerRef.current = window.setTimeout(() => setHudOpen(false), 1150);
  }, []);

  useEffect(() => () => clearTimeout(hudTimerRef.current), []);

  // Reset boost to 100% if stream switches to a cross-origin URL without CORS
  useEffect(() => {
    const v = core.ref.current;
    if (!v) return;
    if (boost > 1 && isCrossOriginWithoutCors(v)) {
      setBoost(1);
      const existing = audioGraphs.get(v);
      if (existing) existing.gain.gain.value = 1;
    }
  }, [core.url, core.ref, boost]);

  const effectiveVolume = core.muted ? 0 : (core.volume < 1 ? core.volume : boost);

  const setPcVolume = useCallback((rawTarget: number, showHud = true): void => {
    const clamped = Math.round(Math.min(3, Math.max(0, rawTarget)) * 100) / 100;
    const v = core.ref.current;
    if (clamped <= 1) {
      setBoost(1);
      if (v) {
        const existing = audioGraphs.get(v);
        if (existing) existing.gain.gain.value = 1;
      }
      core.setVolume({ volume: clamped, muted: clamped === 0 });
      if (showHud) showVolumeHud();
      return;
    }

    if (v && isCrossOriginWithoutCors(v)) {
      setBoost(1);
      core.setVolume({ volume: 1, muted: false });
      core.setNotice("当前直链受浏览器跨域保护限制，最高 100%，切至云端转码后可开启 300% 增强");
      if (showHud) showVolumeHud();
      return;
    }

    if (v) {
      const graph = getOrCreateAudioGraph(v);
      if (!graph) {
        setBoost(1);
        core.setVolume({ volume: 1, muted: false });
        core.setNotice("当前环境不支持音量增强，已设为 100%");
        if (showHud) showVolumeHud();
        return;
      }
      void graph.ctx.resume().catch(() => undefined);
      graph.gain.gain.value = clamped;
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
    core.setVolume({ muted: !core.muted });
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
