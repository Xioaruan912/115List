export interface VideoAudioGraph {
  ctx: AudioContext;
  source: MediaElementAudioSourceNode;
  gain: GainNode;
  limiter: DynamicsCompressorNode;
  boost: number;
  screamLimiter: boolean;
}

const audioGraphs = new WeakMap<HTMLVideoElement, VideoAudioGraph>();

export function isCrossOriginWithoutCors(v: HTMLVideoElement): boolean {
  const raw = v.currentSrc || v.src;
  if (!raw) return true;
  if (raw.startsWith("blob:") || raw.startsWith("data:")) return false;
  try {
    const resolved = new URL(raw, window.location.href);
    if (resolved.origin !== window.location.origin && !v.crossOrigin) return true;
    // OpenList /d/ and /p/ download endpoints 302-redirect to 115 CDN without CORS headers,
    // and Safari native HLS (.m3u8) outputs pure silence when attached to MediaElementAudioSourceNode.
    const path = resolved.pathname.toLowerCase();
    if (path.startsWith("/d/") || path.startsWith("/p/") || path.endsWith(".m3u8") || path.includes("/hls/")) {
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

function configureLimiter(node: DynamicsCompressorNode, screamLimiter: boolean): void {
  if (screamLimiter) {
    node.threshold.value = -18;
    node.knee.value = 8;
    node.ratio.value = 16;
    node.attack.value = 0.002;
    node.release.value = 0.22;
  } else {
    node.threshold.value = -3;
    node.knee.value = 6;
    node.ratio.value = 12;
    node.attack.value = 0.003;
    node.release.value = 0.15;
  }
}

function getOrCreateGraph(v: HTMLVideoElement): VideoAudioGraph | null {
  const existing = audioGraphs.get(v);
  if (existing) return existing;
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  try {
    const ctx = new AudioCtx();
    const source = ctx.createMediaElementSource(v);
    const gain = ctx.createGain();
    const limiter = ctx.createDynamicsCompressor();
    configureLimiter(limiter, false);
    source.connect(gain);
    gain.connect(limiter);
    limiter.connect(ctx.destination);
    const graph: VideoAudioGraph = { ctx, source, gain, limiter, boost: 1, screamLimiter: false };
    audioGraphs.set(v, graph);
    return graph;
  } catch {
    return null;
  }
}

/**
 * Shared single MediaElementAudioSourceNode graph per <video> element so PC
 * 0-300% audio boost and ordinary-space scream peak limiting compose cleanly
 * without double-binding the element or allocating AudioContext when idle.
 */
export function applyVideoAudioGraph(
  v: HTMLVideoElement,
  patch: { boost?: number; screamLimiter?: boolean },
): boolean {
  const existing = audioGraphs.get(v);
  const nextBoost = patch.boost ?? existing?.boost ?? 1;
  const nextLimiter = patch.screamLimiter ?? existing?.screamLimiter ?? false;
  if (nextBoost <= 1 && !nextLimiter) {
    if (existing) {
      existing.boost = 1;
      existing.screamLimiter = false;
      existing.gain.gain.value = 1;
      configureLimiter(existing.limiter, false);
    }
    return true;
  }
  if (isCrossOriginWithoutCors(v)) {
    if (existing) {
      existing.boost = 1;
      existing.screamLimiter = false;
      existing.gain.gain.value = 1;
      configureLimiter(existing.limiter, false);
    }
    return false;
  }
  const graph = existing ?? getOrCreateGraph(v);
  if (!graph) return false;
  graph.boost = nextBoost;
  graph.screamLimiter = nextLimiter;
  graph.gain.gain.value = nextBoost > 1 ? nextBoost : (nextLimiter ? 1.25 : 1);
  configureLimiter(graph.limiter, nextLimiter);
  void graph.ctx.resume().catch(() => undefined);
  return true;
}

export function hasVideoAudioGraph(v: HTMLVideoElement | null): boolean {
  return !!v && audioGraphs.has(v);
}

export function syncVideoScreamLimiter(v: HTMLVideoElement | null, active: boolean): boolean {
  if (!v) return false;
  return applyVideoAudioGraph(v, { screamLimiter: active });
}

export function releaseVideoAudioGraph(v: HTMLVideoElement | null): void {
  if (!v) return;
  const existing = audioGraphs.get(v);
  if (!existing) return;
  audioGraphs.delete(v);
  try { existing.source.disconnect(); } catch { /* ignore */ }
  try { existing.gain.disconnect(); } catch { /* ignore */ }
  try { existing.limiter.disconnect(); } catch { /* ignore */ }
  if (typeof existing.ctx.close === "function" && existing.ctx.state !== "closed") {
    void existing.ctx.close().catch(() => undefined);
  }
}
