import { pathHash64 } from "../api/adult";
import { danmakuApi, type DanmakuComment, type DanmakuMatch, type HighEnergyMarker } from "../api/danmaku";
import { cloudTracks, cloudVideo, type CloudVideo } from "../api/fs";
import { fetchVideoSegments, type MediaSegments } from "../api/segments";
import { useProfiles } from "../stores/profiles";
import { useSession } from "../stores/session";
import { getProfileHeaders } from "./api";
import { apiBase } from "./config";
import { clearPrefetchedHlsKeys, prefetchHlsSegments } from "./hlsPrewarm";
import { isSaveDataEnabled, preloadLevel } from "./playbackHealth";
import { isEpisodicPlayback } from "./playbackPolicy";
import { loadAutoSkipIntro, loadDanmakuPrefs } from "./playerPrefs";
import { resumeAt } from "./progress";
import { queryClient } from "./query";
import { decodeSubtitle, subtitlesOff } from "./subtitles";

export const PREWARM_TTL_MS = 8 * 60_000;
const MAX_CACHE_ENTRIES = 12;

export interface PrewarmedDanmaku {
  enabled: boolean;
  private?: boolean;
  matched?: DanmakuMatch;
  comments: DanmakuComment[];
  horror_mode?: boolean;
  high_energy?: HighEnergyMarker[];
  segments?: MediaSegments;
}

interface CacheEntry<T> {
  value: T;
  at: number;
}

interface InFlight<T> {
  promise: Promise<T>;
  ctrl: AbortController;
  waiters: number;
  settled: boolean;
}

const cloudCache = new Map<string, CacheEntry<CloudVideo>>();
const cloudFlights = new Map<string, InFlight<CloudVideo>>();

const segmentCache = new Map<string, CacheEntry<MediaSegments>>();
const segmentFlights = new Map<string, InFlight<MediaSegments>>();

const danmakuCache = new Map<string, CacheEntry<PrewarmedDanmaku>>();
const danmakuFlights = new Map<string, InFlight<PrewarmedDanmaku>>();

function buildPrewarmScope(password = "", privateSpace = false): string {
  const uid = String(useSession.getState().me?.id ?? "guest");
  const pid = getProfileHeaders().id || "default";
  const space = privateSpace ? "priv" : "ord";
  const pwHash = password ? pathHash64(password) : "";
  return `${uid}:${pid}:${space}:${pwHash}`;
}

function entryKey(path: string, password = "", privateSpace = false): string {
  return `${buildPrewarmScope(password, privateSpace)}\0${path}`;
}

function readCache<T>(map: Map<string, CacheEntry<T>>, key: string): T | undefined {
  const hit = map.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.at > PREWARM_TTL_MS) {
    map.delete(key);
    return undefined;
  }
  return hit.value;
}

function writeCache<T>(map: Map<string, CacheEntry<T>>, key: string, value: T): void {
  map.delete(key);
  map.set(key, { value, at: Date.now() });
  while (map.size > MAX_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function abortError(): DOMException {
  return new DOMException("Aborted", "AbortError");
}

function attachWaiter<T>(
  flights: Map<string, InFlight<T>>,
  key: string,
  flight: InFlight<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) return Promise.reject(abortError());
  flight.waiters += 1;
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const release = () => {
      if (done) return;
      done = true;
      signal?.removeEventListener("abort", onAbort);
      flight.waiters = Math.max(0, flight.waiters - 1);
    };
    const onAbort = () => {
      release();
      if (!flight.settled && flight.waiters === 0) {
        flights.delete(key);
        flight.ctrl.abort();
      }
      reject(abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    flight.promise.then(
      val => {
        if (done) return;
        release();
        resolve(val);
      },
      err => {
        if (done) return;
        release();
        reject(err);
      },
    );
  });
}

function coalesce<T>(
  cache: Map<string, CacheEntry<T>>,
  flights: Map<string, InFlight<T>>,
  key: string,
  runner: (ctrlSignal: AbortSignal) => Promise<T>,
  opts: { signal?: AbortSignal; forceRefresh?: boolean; shouldCache?: (val: T) => boolean },
): Promise<T> {
  if (opts.forceRefresh) {
    cache.delete(key);
    const prev = flights.get(key);
    if (prev && !prev.settled) {
      flights.delete(key);
      prev.ctrl.abort();
    }
  } else {
    const cached = readCache(cache, key);
    if (cached !== undefined) return Promise.resolve(cached);
    const existing = flights.get(key);
    if (existing && !existing.settled) {
      return attachWaiter(flights, key, existing, opts.signal);
    }
  }

  if (opts.signal?.aborted) return Promise.reject(abortError());

  const ctrl = new AbortController();
  const flight: InFlight<T> = {
    promise: Promise.resolve(undefined as T),
    ctrl,
    waiters: 0,
    settled: false,
  };
  flight.promise = runner(ctrl.signal).then(
    val => {
      flight.settled = true;
      if (flights.get(key) === flight) flights.delete(key);
      if (!ctrl.signal.aborted && (!opts.shouldCache || opts.shouldCache(val))) {
        writeCache(cache, key, val);
      }
      return val;
    },
    err => {
      flight.settled = true;
      if (flights.get(key) === flight) flights.delete(key);
      throw err;
    },
  );
  flights.set(key, flight);
  return attachWaiter(flights, key, flight, opts.signal);
}

function abortAllFlights<T>(flights: Map<string, InFlight<T>>): void {
  for (const flight of flights.values()) {
    if (!flight.settled) flight.ctrl.abort();
  }
  flights.clear();
}

export function clearEpisodePrewarmCache(): void {
  cloudCache.clear();
  abortAllFlights(cloudFlights);
  segmentCache.clear();
  abortAllFlights(segmentFlights);
  danmakuCache.clear();
  abortAllFlights(danmakuFlights);
  clearPrefetchedHlsKeys();
}

// Clear prewarm caches immediately on account switch, profile switch/lock, or private hide.
let lastUserKey = `${useSession.getState().me?.id ?? "guest"}:${useSession.getState().status}`;
useSession.subscribe(state => {
  const nextKey = `${state.me?.id ?? "guest"}:${state.status}`;
  if (nextKey !== lastUserKey) {
    lastUserKey = nextKey;
    clearEpisodePrewarmCache();
  }
});

let lastProfileKey = `${useProfiles.getState().activeId}:${useProfiles.getState().activeLocked}`;
useProfiles.subscribe(state => {
  const nextKey = `${state.activeId}:${state.activeLocked}`;
  if (nextKey !== lastProfileKey) {
    lastProfileKey = nextKey;
    clearEpisodePrewarmCache();
  }
});

if (typeof window !== "undefined") {
  window.addEventListener("private-hide", clearEpisodePrewarmCache);
}

export function peekPrewarmedCloudVideo(
  path: string,
  password = "",
  privateSpace = false,
): CloudVideo | undefined {
  if (!path) return undefined;
  return readCache(cloudCache, entryKey(path, password, privateSpace));
}

export function evictPrewarmedCloudVideo(
  path: string,
  password = "",
  privateSpace = false,
): void {
  if (!path) return;
  const key = entryKey(path, password, privateSpace);
  cloudCache.delete(key);
  const flight = cloudFlights.get(key);
  if (flight && !flight.settled) {
    cloudFlights.delete(key);
    flight.ctrl.abort();
  }
}

export function loadOrPrewarmCloudVideo(opts: {
  path: string;
  password?: string;
  prewarm?: boolean;
  quality?: string;
  privateSpace?: boolean;
  forceRefresh?: boolean;
  signal?: AbortSignal;
}): Promise<CloudVideo> {
  const password = opts.password ?? "";
  const privateSpace = Boolean(opts.privateSpace);
  const key = entryKey(opts.path, password, privateSpace);
  return coalesce(
    cloudCache,
    cloudFlights,
    key,
    ctrlSignal => cloudVideo(opts.path, password, opts.prewarm, opts.quality, ctrlSignal),
    {
      signal: opts.signal,
      forceRefresh: opts.forceRefresh,
      shouldCache: val => Boolean(val && (val.ticket || val.qualities.length === 0)),
    },
  );
}

export function peekPrewarmedSegments(path: string): MediaSegments | null {
  if (!path || !path.startsWith("/")) return null;
  return readCache(segmentCache, entryKey(path, "", false)) ?? null;
}

export function loadOrPrewarmSegments(
  params: {
    path: string;
    password?: string;
    share?: string;
    share_pwd?: string;
    ticket?: string;
    duration?: number;
  },
  signal?: AbortSignal,
): Promise<MediaSegments> {
  if (!params.path.startsWith("/") || params.password || params.share) {
    return fetchVideoSegments(params, signal);
  }
  const key = entryKey(params.path, "", false);
  return coalesce(
    segmentCache,
    segmentFlights,
    key,
    ctrlSignal => fetchVideoSegments(params, ctrlSignal),
    {
      signal,
      shouldCache: val => Boolean(val && !val.private),
    },
  );
}

export function peekPrewarmedDanmaku(path: string): PrewarmedDanmaku | null {
  if (!path || !path.startsWith("/")) return null;
  return readCache(danmakuCache, entryKey(path, "", false)) ?? null;
}

export function loadOrPrewarmDanmaku(
  path: string,
  password = "",
  signal?: AbortSignal,
  duration?: number,
): Promise<PrewarmedDanmaku> {
  if (!path.startsWith("/") || password) {
    return danmakuApi.match(path, password, signal, duration);
  }
  const key = entryKey(path, "", false);
  return coalesce(
    danmakuCache,
    danmakuFlights,
    key,
    ctrlSignal => danmakuApi.match(path, "", ctrlSignal, duration),
    {
      signal,
      shouldCache: val => Boolean(val && val.enabled && !val.private),
    },
  );
}

function preloadThumb(thumb?: string): void {
  if (!thumb || typeof Image === "undefined") return;
  try {
    const img = new Image();
    img.referrerPolicy = "no-referrer";
    img.src = thumb;
  } catch { /* ignore */ }
}

export interface PrewarmNextEpisodeOptions {
  path: string;
  password?: string;
  qualityPref?: string;
  thumb?: string;
  cloudCapable: boolean;
  privateSpace?: boolean;
  sensitive?: boolean;
  sidecarSubUrls?: string[];
  sidecarXmlUrl?: string;
  force?: boolean;
  provenHealthy?: boolean;
  signal?: AbortSignal;
}

export async function prewarmNextEpisode(opts: PrewarmNextEpisodeOptions): Promise<boolean> {
  const {
    path,
    password = "",
    qualityPref = "",
    thumb,
    cloudCapable,
    privateSpace = false,
    sensitive = false,
    sidecarSubUrls = [],
    sidecarXmlUrl,
    force = false,
    provenHealthy = false,
    signal,
  } = opts;
  if (!path || signal?.aborted) return false;
  const level = preloadLevel();
  if (!force && isSaveDataEnabled()) return false;

  preloadThumb(thumb);

  let cloudInfo: CloudVideo | undefined;
  if (cloudCapable) {
    try {
      cloudInfo = await loadOrPrewarmCloudVideo({
        path,
        password,
        prewarm: true,
        quality: qualityPref || undefined,
        privateSpace,
        forceRefresh: false,
        signal,
      });
    } catch {
      if (signal?.aborted) return false;
    }
  }
  if (signal?.aborted) return false;

  const isPriv = privateSpace || sensitive || Boolean(password) || Boolean(cloudInfo?.private);
  let prewarmedSegments: MediaSegments | null = null;

  if (!isPriv && path.startsWith("/")) {
    const tasks: Array<Promise<unknown>> = [];

    if (isEpisodicPlayback(path, true)) {
      tasks.push(
        loadOrPrewarmSegments(
          { path, password: "", ticket: cloudInfo?.ticket },
          signal,
        )
          .then(res => {
            if (res && !res.private) prewarmedSegments = res;
          })
          .catch(() => undefined),
      );
    }

    if (cloudInfo?.ticket && !cloudInfo.subtitles) {
      const targetInfo = cloudInfo;
      const ticket = cloudInfo.ticket;
      tasks.push(
        cloudTracks(ticket, signal ?? new AbortController().signal)
          .then(res => {
            if (signal?.aborted) return;
            const subs = res.subtitles ?? [];
            targetInfo.subtitles = subs;
            const cacheKey = entryKey(path, password, privateSpace);
            const existing = readCache(cloudCache, cacheKey);
            if (existing && existing.ticket === ticket) {
              writeCache(cloudCache, cacheKey, { ...existing, subtitles: subs });
            }
          })
          .catch(() => undefined),
      );
    }

    if (loadDanmakuPrefs().enabled) {
      if (sidecarXmlUrl) {
        tasks.push(
          fetch(sidecarXmlUrl, { signal }).catch(() => undefined),
        );
      } else {
        tasks.push(
          loadOrPrewarmDanmaku(path, "", signal).catch(() => undefined),
        );
      }
    }

    if (tasks.length > 0) {
      await Promise.allSettled(tasks);
    }
    if (signal?.aborted) return false;

    if (!subtitlesOff()) {
      const preferredSubUrl =
        sidecarSubUrls[0] ||
        (cloudInfo?.ticket && cloudInfo.subtitles?.length
          ? `${apiBase}/ppeelist/hls/${encodeURIComponent(cloudInfo.ticket)}/sub/${encodeURIComponent(cloudInfo.subtitles[0].id)}`
          : "");
      if (preferredSubUrl) {
        void queryClient
          .prefetchQuery({
            queryKey: ["subtitle", preferredSubUrl],
            queryFn: async () => {
              const res = await fetch(preferredSubUrl, { signal });
              if (!res.ok) throw new Error(`subtitle: HTTP ${res.status}`);
              return decodeSubtitle(await res.arrayBuffer());
            },
            staleTime: Infinity,
          })
          .catch(() => undefined);
      }
    }
  }

  if (
    cloudInfo?.ticket &&
    cloudInfo.qualities.length > 0 &&
    qualityPref !== "origin" &&
    !signal?.aborted
  ) {
    let targetStartSec = 0;
    if (!isPriv) {
      const savedPos = resumeAt(path);
      if (savedPos > 5) {
        targetStartSec = savedPos;
      } else if (loadAutoSkipIntro()) {
        const segs = prewarmedSegments as MediaSegments | null;
        const intro = segs?.intro;
        if (intro && intro.start <= 5 && intro.end > intro.start + 8) {
          targetStartSec = intro.end;
        }
      }
    }
    const maxSegs = force || provenHealthy || level === "full" ? 2 : 1;
    try {
      await prefetchHlsSegments(
        cloudInfo.ticket,
        cloudInfo.qualities,
        qualityPref,
        maxSegs,
        signal,
        targetStartSec,
      );
    } catch {
      if (signal?.aborted) return false;
    }
  }

  return !signal?.aborted;
}
