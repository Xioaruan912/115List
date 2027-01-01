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

export interface M3u8TimedSegment {
  uri: string;
  start: number;
  duration: number;
}

export function parseM3u8TimedSegments(m3u8Text: string): M3u8TimedSegment[] {
  if (!m3u8Text) return [];
  const out: M3u8TimedSegment[] = [];
  let cursor = 0;
  let pendingDur = 0;
  for (const raw of m3u8Text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#EXTINF:")) {
      const durStr = line.slice("#EXTINF:".length).split(",", 1)[0].trim();
      const dur = Number.parseFloat(durStr);
      pendingDur = Number.isFinite(dur) && dur > 0 ? dur : 0;
      continue;
    }
    if (line.startsWith("#")) continue;
    out.push({ uri: line, start: cursor, duration: pendingDur });
    cursor += pendingDur;
    pendingDur = 0;
  }
  return out;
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

/**
 * Picks the startup segment (0.ts) plus, when targetStartSec > 5 (resume position or
 * cold-open intro end), the segment covering targetStartSec and the next segment.
 * Deduplicates and caps total segments at 3.
 */
export function pickStartupAndTargetSegments(
  m3u8Text: string,
  maxSegs: number,
  targetStartSec = 0,
): string[] {
  if (!m3u8Text || maxSegs <= 0) return [];
  const timed = parseM3u8TimedSegments(m3u8Text);
  const totalDur = timed.reduce((acc, s) => acc + s.duration, 0);
  if (targetStartSec <= 5 || timed.length === 0 || totalDur <= 0) {
    return parseM3u8Segments(m3u8Text, maxSegs);
  }
  const picked: string[] = [];
  const pushUnique = (uri: string | undefined) => {
    if (!uri || picked.includes(uri) || picked.length >= 3) return;
    picked.push(uri);
  };
  pushUnique(timed[0].uri);
  let targetIdx = timed.findIndex(s => s.start + s.duration > targetStartSec);
  if (targetIdx < 0) targetIdx = timed.length - 1;
  pushUnique(timed[targetIdx].uri);
  if (maxSegs >= 2 && targetIdx + 1 < timed.length) {
    pushUnique(timed[targetIdx + 1].uri);
  }
  return picked;
}

const prefetchedKeys = new Set<string>();
const prefetchedSegUrls = new Set<string>();

export function clearPrefetchedHlsKeys(): void {
  prefetchedKeys.clear();
  prefetchedSegUrls.clear();
}

/**
 * Warms the browser HTTP memory cache with the target clip's HLS playlist(s) and
 * startup/target .ts segment bytes so switching to the next clip starts with minimal stall.
 */
export async function prefetchHlsSegments(
  ticket?: string,
  qualities?: CloudQuality[],
  qualityPref = "",
  maxSegs = 2,
  signal?: AbortSignal,
  targetStartSec = 0,
): Promise<boolean> {
  const stream = resolveCloudStream(ticket, qualities, qualityPref);
  if (!stream.seedQuality || !ticket || signal?.aborted) return false;

  const targetBucket = targetStartSec > 5 ? Math.floor(targetStartSec / 5) : 0;
  const cacheKey = `${ticket}:${stream.seedQuality.id}:${maxSegs}:${targetBucket}`;
  if (prefetchedKeys.has(cacheKey)) return true;

  try {
    if (stream.mode === "abr") {
      const master = await fetch(stream.playlistUrl, { credentials: "same-origin", signal });
      if (!master.ok) return false;
    }
    const variantBase = `${apiBase}/ppeelist/hls/${ticket}/${encodeURIComponent(stream.seedQuality.id)}/`;
    const plRes = await fetch(`${variantBase}index.m3u8`, { credentials: "same-origin", signal });
    if (!plRes.ok) return false;
    const text = await plRes.text();
    const segs = pickStartupAndTargetSegments(text, maxSegs, targetStartSec);
    if (!segs.length) return false;
    for (const seg of segs) {
      if (signal?.aborted) return false;
      const segUrl = seg.startsWith("http") || seg.startsWith("/") ? seg : `${variantBase}${seg}`;
      if (prefetchedSegUrls.has(segUrl)) continue;
      const segRes = await fetch(segUrl, {
        credentials: "same-origin",
        headers: { "X-Ppeelist-Prewarm": "1" },
        signal,
      });
      if (!segRes.ok) return false;
      const bytes = await segRes.arrayBuffer();
      if (signal?.aborted || !bytes.byteLength) return false;
      if (prefetchedSegUrls.size > 300) prefetchedSegUrls.clear();
      prefetchedSegUrls.add(segUrl);
    }
    if (prefetchedKeys.size > 150) prefetchedKeys.clear();
    prefetchedKeys.add(cacheKey);
    return true;
  } catch {
    return false;
  }
}
