import type { LibraryItem } from "../api/posters";
import { isAdultPath, setAdultPathHashes } from "../api/adult";
import { apiUrl, authHeaders, get, post } from "./api";
import { migrateLegacyWebStorage } from "./storageCompat";

migrateLegacyWebStorage();

/**
 * Where each video was left off. Kept in this browser for instant reads and on
 * the server per account, so a film started on the phone resumes on the laptop:
 * changes go up a few seconds after they happen (and as the page closes), the
 * server's copy comes down when the site opens or the tab comes back. Entries
 * merge one by one, the newer winning. A finished video stays as a "done"
 * entry, so other devices learn it is finished and posters can say so.
 */
const KEY = "ppeelist:progress";
const OWNER_KEY = "ppeelist:progress-owner";
const LIMIT = 1000;
const UPLOAD_LIMIT = 500;
const FLUSH_INTERVAL_MS = 5000;
const RETRY_MS = 15000;
const KEEPALIVE_LIMIT_BYTES = 48 * 1024;
const OUTBOX_KEY = "ppeelist:progress-outbox:";

export interface Progress { time: number; duration: number; at: number; done?: boolean; via?: string; approx?: boolean }

type Store = Record<string, Progress>;

function storageKeyFor(account: string | null): string {
  if (!account || !account.includes("@")) return KEY;
  return `${KEY}:${account}`;
}

function load(account: string | null = null): Store {
  try { return JSON.parse(localStorage.getItem(storageKeyFor(account)) ?? "{}") as Store; } catch { return {}; }
}

let store = load();
const listeners = new Set<() => void>();

function commit(next: Store, account: string | null = activeAccount): void {
  const keys = Object.keys(next);
  if (keys.length > LIMIT) {
    for (const key of keys.sort((a, b) => next[a].at - next[b].at).slice(0, keys.length - LIMIT)) delete next[key];
  }
  store = next;
  try { localStorage.setItem(storageKeyFor(account), JSON.stringify(store)); } catch { /* quota: progress is a nicety */ }
  for (const listener of listeners) listener();
}

export function getProgress(path: string): Progress | undefined {
  const entry = store[path];
  return entry && !entry.done ? entry : undefined;
}

/** Fraction watched, 0 when unknown, 1 once finished. */
export function watched(path: string): number {
  const entry = store[path];
  if (!entry) return 0;
  if (entry.done) return 1;
  return entry.duration > 0 ? Math.min(1, entry.time / entry.duration) : 0;
}

/** Whether a playback position counts as finished (final 25s or >= 90% on >= 5 min videos). */
export function isPlaybackComplete(time: number, duration: number): boolean {
  return Number.isFinite(duration) && duration > 0 && (duration - time < 25 || (duration >= 300 && time / duration >= 0.9));
}

/** A resume point worth offering: past the opening, not at the credits. */
export function resumeAt(path: string): number {
  const entry = store[path];
  if (!entry || entry.done || entry.time < 15 || isPlaybackComplete(entry.time, entry.duration)) return 0;
  return entry.time;
}

export function saveProgress(path: string, time: number, duration: number): void {
  if (!Number.isFinite(duration) || duration < 60) return;
  if (isAdultPath(path)) return;
  const done = isPlaybackComplete(time, duration);
  const entry: Progress = done
    ? { time: Math.round(duration), duration: Math.round(duration), at: Date.now(), done: true }
    : { time: Math.round(time), duration: Math.round(duration), at: Date.now() };
  commit({ ...store, [path]: entry });
  queue(path, entry);
}

/** Videos in this folder that were started and not finished, most recent first. */
export function inProgress(dir: string): { name: string; progress: Progress }[] {
  const prefix = dir === "/" ? "/" : `${dir}/`;
  return Object.entries(store)
    .filter(([path, progress]) => started(progress) && path.startsWith(prefix) && !path.slice(prefix.length).includes("/"))
    .map(([path, progress]) => ({ name: path.slice(prefix.length), progress }))
    .sort((a, b) => b.progress.at - a.progress.at);
}

/** Started and not finished: what 继续观看 offers (a cleared entry is back at 0). */
function started(progress: Progress): boolean {
  return !progress.done && progress.time >= 15;
}

/**
 * Takes videos off 继续观看 everywhere: their position goes back to the start
 * (not "finished", so nothing claims they were watched). Returns what to put
 * back for an undo.
 */
export function clearProgress(paths: string[]): () => void {
  const generation = accountGeneration;
  const before: Store = {};
  const next: Store = { ...store };
  const now = Date.now();
  for (const path of paths) {
    const entry = store[path];
    if (!entry) continue;
    before[path] = entry;
    next[path] = { time: 0, duration: entry.duration, at: now };
    queue(path, next[path]);
  }
  commit(next);
  return () => {
    if (generation !== accountGeneration) return;
    const restored: Store = { ...store };
    const at = Date.now();
    for (const [path, entry] of Object.entries(before)) {
      restored[path] = { ...entry, at };
      queue(path, restored[path]);
    }
    commit(restored);
  };
}

/**
 * Batch-marks ordinary media paths as watched (done: true) and returns an undo callback.
 * Preserves any existing duration >= 60s, otherwise records a nominal feature/episode duration.
 */
export function markPathsWatched(paths: readonly string[], defaultDurationSec = 2700): () => void {
  const generation = accountGeneration;
  const before: Record<string, Progress | undefined> = {};
  const next: Store = { ...store };
  const now = Date.now();
  let changed = false;
  for (const path of paths) {
    if (!path || isAdultPath(path)) continue;
    const prev = store[path];
    if (prev?.done) continue;
    before[path] = prev;
    const dur = prev && prev.duration >= 60 ? prev.duration : defaultDurationSec;
    next[path] = { time: Math.round(dur), duration: Math.round(dur), at: now, done: true };
    queue(path, next[path]);
    changed = true;
  }
  if (changed) commit(next);
  return () => {
    if (!changed || generation !== accountGeneration) return;
    const restored: Store = { ...store };
    const at = Date.now();
    for (const [path, prev] of Object.entries(before)) {
      if (prev) {
        restored[path] = { ...prev, at };
        queue(path, restored[path]);
      } else {
        delete restored[path];
        restored[path] = { time: 0, duration: 0, at };
        queue(path, restored[path]);
        delete restored[path];
      }
    }
    commit(restored);
  };
}

/** Most recent playback activity (in-progress or finished) under any of the given directory prefixes. */
export function latestActivityUnder(prefixes: readonly string[]): { path: string; progress: Progress } | undefined {
  let best: { path: string; progress: Progress } | undefined;
  for (const [path, progress] of Object.entries(store)) {
    if (!progress.done && progress.time < 15) continue;
    if (!prefixes.some(p => p && (path === p || path.startsWith(p === "/" ? "/" : p + "/")))) continue;
    if (!best || progress.at > best.progress.at) {
      best = { path, progress };
    }
  }
  return best;
}

/** Count finished episodes directly inside a directory. */
export function countCompletedInDir(dir: string): number {
  const prefix = dir === "/" ? "/" : `${dir}/`;
  let count = 0;
  for (const [path, progress] of Object.entries(store)) {
    if (!progress.done) continue;
    if (path.startsWith(prefix) && !path.slice(prefix.length).includes("/")) {
      count++;
    }
  }
  return count;
}

export function subscribeProgress(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

/* ---------------------------------------------------------------- sync */

let syncing = false; // signed in as a real account; guests keep progress local
let activeAccount: string | null = null;
let accountGeneration = 0;
let hasSynced = false;
let pending: Store = {};
let timer: number | undefined;
let scheduledRetry = false;
let inFlight: { generation: number; promise: Promise<void> } | undefined;

function outboxKey(account: string): string {
  return OUTBOX_KEY + encodeURIComponent(account);
}

function loadPending(account: string): Store {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(outboxKey(account)) ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter(([path, entry]) =>
      path.startsWith("/") && !isAdultPath(path) && entry &&
      Number.isFinite(entry.time) && Number.isFinite(entry.duration) && Number.isFinite(entry.at),
    ));
  } catch {
    return {};
  }
}

function savePending(): void {
  if (!activeAccount) return;
  try {
    const key = outboxKey(activeAccount);
    if (Object.keys(pending).length) localStorage.setItem(key, JSON.stringify(pending));
    else localStorage.removeItem(key);
  } catch { /* browser quota or unavailable storage: keep the in-memory queue */ }
}

export function discardPendingProgress(account: string): void {
  try { localStorage.removeItem(outboxKey(account)); } catch { /* ignore */ }
  if (account === activeAccount) {
    accountGeneration++;
    pending = {};
    clearScheduledFlush();
  }
}

function clearScheduledFlush(): void {
  window.clearTimeout(timer);
  timer = undefined;
  scheduledRetry = false;
}

function scheduleFlush(delay = FLUSH_INTERVAL_MS): void {
  if (timer !== undefined || !syncing || !Object.keys(pending).length) return;
  scheduledRetry = delay === RETRY_MS;
  timer = window.setTimeout(() => {
    timer = undefined;
    scheduledRetry = false;
    void flush();
  }, delay);
}

function queue(path: string, entry: Progress): void {
  // A share's videos keep their place in this browser only.
  if (!syncing || !path.startsWith("/") || isAdultPath(path)) return;
  pending[path] = entry;
  savePending();
  if (scheduledRetry) clearScheduledFlush(); // a new update can retry sooner
  scheduleFlush();
}

/** Server entries newer than ours replace ours, while scrubbing private/locked paths. */
function adopt(items: Store | null | undefined, excludeHashes?: string[]): void {
  if (Array.isArray(excludeHashes) && excludeHashes.length > 0) {
    setAdultPathHashes(excludeHashes);
  }
  let next: Store | null = null;
  // Purge any private/locked keys from both local cache and pending queue.
  let pendingChanged = false;
  for (const key of Object.keys(pending)) {
    if (!key.startsWith("share:") && isAdultPath(key)) {
      delete pending[key];
      pendingChanged = true;
    }
  }
  if (pendingChanged) savePending();
  for (const key of Object.keys(store)) {
    if (!key.startsWith("share:") && isAdultPath(key)) {
      next ??= { ...store };
      delete next[key];
    }
  }
  if (items) {
    for (const [path, entry] of Object.entries(items)) {
      if (!path.startsWith("share:") && isAdultPath(path)) continue;
      const base = next ?? store;
      const mine = base[path];
      if (mine && mine.at >= entry.at) {
        // Allow an exact Web/Emby/Trakt update in the same second to upgrade a passive approx mark.
        if (!(mine.approx && !entry.approx && entry.at >= mine.at - 1000)) continue;
      }
      next ??= { ...store };
      next[path] = entry;
    }
  }
  if (next) commit(next);
}

interface ProgressReply { items: Store; exclude_hashes?: string[] }

function acknowledge(items: Store): void {
  for (const [path, entry] of Object.entries(items)) {
    // Do not remove a more recent local update made while this request was in flight.
    if (pending[path] === entry) delete pending[path];
  }
  savePending();
}

function flush(keepalive = false): Promise<void> {
  clearScheduledFlush();
  if (inFlight?.generation === accountGeneration) return inFlight.promise;
  const entries = Object.entries(pending);
  if (!syncing || !entries.length) return Promise.resolve();

  const generation = accountGeneration;
  let failure = false;
  const promise = (async () => {
    for (let n = 0; n < entries.length; n += UPLOAD_LIMIT) {
      if (generation !== accountGeneration || !syncing) return;
      const items = Object.fromEntries(entries.slice(n, n + UPLOAD_LIMIT)
        .filter(([path, entry]) => pending[path] === entry && !isAdultPath(path)));
      if (!Object.keys(items).length) continue;
      try {
        let reply: ProgressReply;
        if (keepalive) {
          const body = JSON.stringify({ items });
          if (new TextEncoder().encode(body).byteLength > KEEPALIVE_LIMIT_BYTES) return;
          const response = await fetch(apiUrl("/ppeelist/progress"), {
            method: "POST", keepalive: true,
            headers: authHeaders({ "Content-Type": "application/json" }),
            body,
          });
          const result = await response.json() as { code: number; data: ProgressReply };
          if (!response.ok || result.code !== 200 || !result.data) throw new Error("progress was not accepted");
          reply = result.data;
        } else {
          reply = await post<ProgressReply>("/ppeelist/progress", { items });
        }
        if (generation !== accountGeneration) return;
        acknowledge(items);
        adopt(reply.items, reply.exclude_hashes);
      } catch {
        failure = true;
        return;
      }
      if (keepalive) return; // Browser keepalive budgets are shared; leave the rest queued.
    }
  })().finally(() => {
    if (inFlight?.generation !== generation) return;
    inFlight = undefined;
    if (generation === accountGeneration && !keepalive) scheduleFlush(failure ? RETRY_MS : FLUSH_INTERVAL_MS);
  });
  inFlight = { generation, promise };
  return promise;
}

/** A background upload is best effort, but the local copy survives until acknowledged. */
function flushOnExit(): void {
  void flush(true);
}

export async function pullProgress(): Promise<void> {
  if (!syncing) return;
  const generation = accountGeneration;
  try {
    const reply = await get<ProgressReply>("/ppeelist/progress");
    if (generation === accountGeneration) adopt(reply.items, reply.exclude_hashes);
  } catch { /* offline: local copy stands */ }
}

let wired = false;

/**
 * Start syncing for the signed-in account (null: signed out or a guest). A
 * browser that switches accounts drops the previous one's local copy; the first
 * sync sends up what this browser recorded before syncing existed.
 */
export async function flushProgress(): Promise<void> {
  await flush();
}

export function syncProgress(account: string | null): void {
  if (account !== activeAccount) {
    accountGeneration++;
    clearScheduledFlush();
    pending = account ? loadPending(account) : {};
    if (account && account.includes("@")) {
      commit(load(account), account);
    } else if (activeAccount || hasSynced) {
      commit({}, account);
    }
    activeAccount = account;
  }
  syncing = !!account;
  if (!account) return;
  let owner = "";
  const isSub = account.includes("@");
  if (!isSub) {
    try { owner = localStorage.getItem(OWNER_KEY) ?? ""; localStorage.setItem(OWNER_KEY, account); } catch { /* ignore */ }
    if (owner && owner !== account) commit({}, account);
    else if (!owner && !hasSynced) {
      for (const [path, entry] of Object.entries(store)) {
        if (path.startsWith("/") && !isAdultPath(path) && !pending[path]) pending[path] = entry;
      }
      savePending();
    }
  }
  hasSynced = true;
  const generation = accountGeneration;
  void flush().then(() => { if (generation === accountGeneration) return pullProgress(); });
  if (wired) return;
  wired = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushOnExit();
    else if (syncing) void pullProgress().then(() => flush());
  });
  window.addEventListener("online", () => { if (syncing) void pullProgress().then(() => flush()); });
  window.addEventListener("pagehide", flushOnExit);
}

/** Videos started and not finished anywhere, most recent first. */
export function recentProgress(limit = 16): { path: string; progress: Progress }[] {
  return Object.entries(store)
    .filter(([, progress]) => started(progress))
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, limit)
    .map(([path, progress]) => ({ path, progress }));
}

/** Most recent finished videos (done: true), used to keep active TV series ready for next episode. */
export function recentCompletedSeriesEntries(limit = 32): { path: string; progress: Progress }[] {
  return Object.entries(store)
    .filter(([path, progress]) => !!progress.done && path.startsWith("/"))
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, limit)
    .map(([path, progress]) => ({ path, progress }));
}

const SEASON_FOLDER_RE = /^(?:season\s*\d+|s\d{1,2}|specials?|第\s*[0-9一二三四五六七八九十百]+\s*季)$/i;

/** Extracts a concise episode badge (e.g. "S02E04", "第12集", "E08") from a video file name. */
export function extractEpisodeLabel(filename: string): string {
  const sxe = /S(\d{1,2})\s*[._-]*E(\d{1,4})(?!\d)/i.exec(filename);
  if (sxe) return `S${sxe[1].padStart(2, "0")}E${sxe[2].padStart(2, "0")}`;
  const cn = /第\s*(\d{1,4})\s*([集话話期])/.exec(filename);
  if (cn) return `第${cn[1]}${cn[2] === "話" ? "话" : cn[2]}`;
  const ep = /(?:^|[ ._(-])ep?(\d{1,4})(?!\d)/i.exec(filename);
  if (ep) return `E${ep[1].padStart(2, "0")}`;
  return "";
}

/**
 * Computes the deduplication key for 继续观看 cards so multiple unfinished
 * episodes of the same TV series merge into one card while distinct movies
 * in a franchise remain separate.
 */
export function continueGroupKey(path: string, owner?: Pick<LibraryItem, "kind" | "id" | "path">): string {
  if (owner) {
    if (owner.kind === "tv") {
      return owner.id > 0 ? `tv:${owner.id}` : `tv-path:${owner.path}`;
    }
    return owner.id > 0 ? `movie:${owner.id}` : `path:${path}`;
  }
  const slash = path.lastIndexOf("/");
  const file = slash >= 0 ? path.slice(slash + 1) : path;
  const dir = slash > 0 ? path.slice(0, slash) : "/";
  const epMatch = /(?:S\d{1,2}\s*[._-]*E\d{1,4}|第\s*\d{1,4}\s*[集话話期]|(?:^|[ ._(-])EP?\d{1,4}(?!\d))/i.exec(file);
  if (!epMatch) return `path:${path}`;

  const dirName = dir.slice(dir.lastIndexOf("/") + 1);
  const seriesDir = SEASON_FOLDER_RE.test(dirName) && dir.lastIndexOf("/") > 0
    ? dir.slice(0, dir.lastIndexOf("/"))
    : dir;
  const rawPrefix = file.slice(0, epMatch.index)
    .replace(/[\s._\-–—【】\[\]()（）]+$/g, "")
    .replace(/^(?:\[[^\]]+\]\s*)+/, "")
    .trim()
    .toLowerCase();
  if (rawPrefix) return `unmatched:${seriesDir}::${rawPrefix}`;
  if (SEASON_FOLDER_RE.test(dirName)) return `unmatched-dir:${seriesDir}`;
  return `unmatched-dir:${dir}`;
}

/** Merges entries sharing the same groupKey, keeping the first (most recent) entry and collecting allPaths. */
export function dedupeContinueEntries<T extends { path: string; groupKey: string }>(entries: T[]): Array<T & { allPaths: string[] }> {
  const out: Array<T & { allPaths: string[] }> = [];
  const byKey = new Map<string, T & { allPaths: string[] }>();
  for (const entry of entries) {
    const existing = byKey.get(entry.groupKey);
    if (existing) {
      existing.allPaths.push(entry.path);
      continue;
    }
    const merged = { ...entry, allPaths: [entry.path] };
    byKey.set(entry.groupKey, merged);
    out.push(merged);
  }
  return out;
}

export type WatchStatus = "unwatched" | "watching" | "done";

type WatchTarget = Pick<LibraryItem, "path" | "places" | "episode_counts" | "seasons"> & { kind?: LibraryItem["kind"] };
type WatchInfo = { status: WatchStatus; ratio: number };

// Only count explicit episode tags; e.g. a release year or a trailer numbered
// "02" is not evidence of watching episode 2. Editions share a season/episode.
function episodeKey(path: string, counts: number[]): string | null {
  const file = path.slice(path.lastIndexOf("/") + 1);
  const tag = /s(\d{1,3})[ ._-]*e(\d{1,4})(?!\d)/i.exec(file);
  const episode = Number(tag?.[2] ?? /第\s*(\d{1,4})\s*[集话話]/.exec(file)?.[1]
    ?? /(?:^|[ ._(-])ep?(\d{1,4})(?!\d)/i.exec(file)?.[1]);
  if (!episode) return null;
  const folder = path.slice(0, path.lastIndexOf("/")).split("/").pop() ?? "";
  const season = Number(tag?.[1] ?? /(?:第\s*(\d{1,3})\s*季)/.exec(file + "/" + folder)?.[1]
    ?? /(?:^|[ ._(-])s(?:eason)?\s*(\d{1,3})(?!\d)/i.exec(folder)?.[1] ?? (counts.length === 1 ? 1 : 0));
  return season > 0 && episode <= counts[season - 1] ? season + "/" + episode : null;
}

/** Match progress to files and their ancestor folders once, without listing the drive. */
export function watchStatusMap(items: WatchTarget[]): Map<string, WatchInfo> {
  const out = new Map<string, WatchInfo>();
  const byPlace = new Map<string, WatchTarget[]>();
  for (const item of items) {
    for (const place of new Set([item.path, ...(item.places ?? [])])) {
      const targets = byPlace.get(place);
      if (targets) targets.push(item);
      else byPlace.set(place, [item]);
    }
  }
  const best = new Map<string, { at: number; done: boolean; ratio: number }>();
  const series = new Map<string, Map<string, number>>();
  for (const [path, prog] of Object.entries(store)) {
    if (!path.startsWith("/")) continue;
    const done = !!prog.done || isPlaybackComplete(prog.time, prog.duration);
    if (!done && prog.time < 15) continue;
    const ratio = done ? 1 : prog.duration > 0 ? Math.min(1, prog.time / prog.duration) : 0;
    for (let cur = path; cur; cur = cur.slice(0, cur.lastIndexOf("/"))) {
      for (const item of byPlace.get(cur) ?? []) {
        if (item.kind === "tv") {
          let seen = series.get(item.path);
          if (!seen) series.set(item.path, seen = new Map());
          const counts = item.episode_counts;
          if (!counts?.length || counts.length < (item.seasons ?? 0)) continue;
          const key = episodeKey(path, counts);
          if (key) seen.set(key, Math.max(ratio, seen.get(key) ?? 0));
        } else {
          const prev = best.get(item.path);
          if (!prev || (!done && prev.done) || (done === prev.done && prog.at > prev.at)) {
            best.set(item.path, { at: prog.at, done, ratio });
          }
        }
      }
    }
  }
  for (const [path, info] of best) {
    out.set(path, { status: info.done ? "done" : "watching", ratio: info.ratio });
  }
  for (const item of items) {
    const seen = series.get(item.path);
    if (!seen) continue;
    const total = item.episode_counts?.reduce((a, n) => a + n, 0) ?? 0;
    const watched = Array.from(seen.values()).reduce((a, n) => a + n, 0);
    // With no trustworthy denominator, keep the watching filter but hide
    // the ratio instead of implying a single finished episode is the show.
    out.set(item.path, { status: total > 0 && watched === total ? "done" : "watching", ratio: total > 0 ? watched / total : 0 });
  }
  return out;
}
