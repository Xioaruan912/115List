import { connectionHints, preloadLevel } from "./playbackHealth";
import type Hls from "hls.js";
import type { CloudQuality } from "../api/fs";
import { apiBase } from "./config";

let cachedHls: typeof Hls | null = null;
let hlsPromise: Promise<typeof Hls> | null = null;

/** Eagerly loads hls.js once so swiping or opening a video attaches synchronously. */
export function preloadHlsModule(): Promise<typeof Hls> {
  if (cachedHls) return Promise.resolve(cachedHls);
  if (!hlsPromise) {
    hlsPromise = import("hls.js").then(m => {
      cachedHls = m.default;
      return cachedHls;
    }).catch(error => {
      hlsPromise = null;
      throw error;
    });
  }
  return hlsPromise;
}

export function getCachedHls(): typeof Hls | null {
  return cachedHls;
}

export function createOptimizedHls(HlsCtor: typeof Hls, kind: "short" | "long", startPosition = -1): Hls {
  const limited = preloadLevel() !== "full";
  const downlink = connectionHints()?.downlink;
  const estimate = downlink && downlink > 0 ? Math.max(350_000, Math.min(4_500_000, downlink * 750_000)) : 4_500_000;
  return new HlsCtor({
    startPosition: startPosition > 0 ? startPosition : -1,
    startFragPrefetch: true,
    capLevelToPlayerSize: true,
    maxBufferLength: kind === "short" ? 45 : 60,
    maxMaxBufferLength: kind === "short" ? 90 : 120,
    backBufferLength: kind === "short" ? 20 : 30,
    abrEwmaDefaultEstimate: limited ? Math.min(1_200_000, estimate) : estimate,
    abrBandWidthFactor: 0.85,
    fragLoadingMaxRetry: 4,
    manifestLoadingMaxRetry: 3,
  });
}

export interface ResolvedCloudStream {
  mode: "abr" | "fixed" | "none";
  playlistUrl: string;
  seedQuality: CloudQuality | null;
}

export function qualityShortSide(q: Pick<CloudQuality, "width" | "height">): number {
  if (q.width > 0 && q.height > 0) return Math.min(q.width, q.height);
  return q.height;
}

export function resolveCloudStream(
  ticket?: string,
  qualities?: CloudQuality[],
  qualityPref = "",
): ResolvedCloudStream {
  if (!ticket || !qualities || qualities.length === 0 || qualityPref === "origin") {
    return { mode: "none", playlistUrl: "", seedQuality: null };
  }
  const sorted = [...qualities].sort((a, b) => qualityShortSide(b) - qualityShortSide(a));
  const best = sorted.find(q => qualityShortSide(q) > 0 && qualityShortSide(q) <= 1080) ?? sorted[sorted.length - 1];

  if (!qualityPref || qualityPref === "auto") {
    const abrCandidates = sorted.filter(q => qualityShortSide(q) <= 1080);
    if (abrCandidates.length > 1) {
      return {
        mode: "abr",
        playlistUrl: `${apiBase}/ppeelist/hls/${ticket}/auto/index.m3u8`,
        seedQuality: best,
      };
    }
    return {
      mode: "fixed",
      playlistUrl: `${apiBase}/ppeelist/hls/${ticket}/${encodeURIComponent(best.id)}/index.m3u8`,
      seedQuality: best,
    };
  }

  const exact = qualities.find(q => q.name === qualityPref) ?? best;
  return {
    mode: "fixed",
    playlistUrl: `${apiBase}/ppeelist/hls/${ticket}/${encodeURIComponent(exact.id)}/index.m3u8`,
    seedQuality: exact,
  };
}

export function parseM3u8Segments(m3u8Text: string, maxSegs: number): string[] {
  if (!m3u8Text || maxSegs <= 0) return [];
  const out: string[] = [];
  for (const raw of m3u8Text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    out.push(line);
    if (out.length >= maxSegs) break;
  }
  return out;
}

const prefetchedKeys = new Set<string>();

/**
 * Warms the browser HTTP memory cache with the target clip's HLS playlist(s) and
 * startup .ts segment bytes so switching to the next clip starts at 0ms stall.
 */
export async function prefetchHlsSegments(
  ticket?: string,
  qualities?: CloudQuality[],
  qualityPref = "",
  maxSegs = 2,
  signal?: AbortSignal,
): Promise<boolean> {
  const stream = resolveCloudStream(ticket, qualities, qualityPref);
  if (!stream.seedQuality || !ticket) return false;

  const cacheKey = `${ticket}:${stream.seedQuality.id}:${maxSegs}`;
  if (prefetchedKeys.has(cacheKey)) return true;

  try {
    if (stream.mode === "abr") {
      await fetch(stream.playlistUrl, { credentials: "same-origin", signal });
    }
    const variantBase = `${apiBase}/ppeelist/hls/${ticket}/${encodeURIComponent(stream.seedQuality.id)}/`;
    const plRes = await fetch(`${variantBase}index.m3u8`, { credentials: "same-origin", signal });
    if (!plRes.ok) return false;
    const text = await plRes.text();
    const segs = parseM3u8Segments(text, maxSegs);
    for (const seg of segs) {
      if (signal?.aborted) return false;
      const segUrl = seg.startsWith("http") || seg.startsWith("/") ? seg : `${variantBase}${seg}`;
      const segRes = await fetch(segUrl, { credentials: "same-origin", signal });
      if (!segRes.ok) return false;
      await segRes.arrayBuffer();
    }
    if (prefetchedKeys.size > 150) prefetchedKeys.clear();
    prefetchedKeys.add(cacheKey);
    return segs.length > 0;
  } catch {
    return false;
  }
}
