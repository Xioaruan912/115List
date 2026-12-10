import { isAdultPath, setAdultPathHashes } from "../api/adult";
import { apiUrl, authHeaders, get, post } from "./api";

/**
 * Where each video was left off. Kept in this browser for instant reads and on
 * the server per account, so a film started on the phone resumes on the laptop:
 * changes go up a few seconds after they happen (and as the page closes), the
 * server's copy comes down when the site opens or the tab comes back. Entries
 * merge one by one, the newer winning. A finished video stays as a "done"
 * entry, so other devices learn it is finished and posters can say so.
 */
const KEY = "tgvio-web:progress";
const OWNER_KEY = "tgvio-web:progress-owner";
const LIMIT = 1000;
const UPLOAD_LIMIT = 500;
const FLUSH_INTERVAL_MS = 5000;
const RETRY_MS = 15000;
const KEEPALIVE_LIMIT_BYTES = 48 * 1024;
const OUTBOX_KEY = "tgvio-web:progress-outbox:";

export interface Progress { time: number; duration: number; at: number; done?: boolean }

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

/** A resume point worth offering: past the opening, not at the credits. */
export function resumeAt(path: string): number {
  const entry = store[path];
  if (!entry || entry.done || entry.time < 15 || entry.duration - entry.time < 25) return 0;
  return entry.time;
}

export function saveProgress(path: string, time: number, duration: number): void {
  if (!Number.isFinite(duration) || duration < 60) return;
  if (isAdultPath(path)) return;
  const done = duration - time < 25;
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
      if (mine && mine.at >= entry.at) continue;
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
          const response = await fetch(apiUrl("/tgvio/progress"), {
            method: "POST", keepalive: true,
            headers: authHeaders({ "Content-Type": "application/json" }),
            body,
          });
          const result = await response.json() as { code: number; data: ProgressReply };
          if (!response.ok || result.code !== 200 || !result.data) throw new Error("progress was not accepted");
          reply = result.data;
        } else {
          reply = await post<ProgressReply>("/tgvio/progress", { items });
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

async function pull(): Promise<void> {
  if (!syncing) return;
  const generation = accountGeneration;
  try {
    const reply = await get<ProgressReply>("/tgvio/progress");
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
  void flush().then(() => { if (generation === accountGeneration) return pull(); });
  if (wired) return;
  wired = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushOnExit();
    else if (syncing) void pull().then(() => flush());
  });
  window.addEventListener("online", () => { if (syncing) void pull().then(() => flush()); });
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

export type WatchStatus = "unwatched" | "watching" | "done";

/**
 * Resolve watch status ("unwatched" | "watching" | "done") and progress ratio
 * across both file items and folder/series items (matching any progress entry
 * at or under item.places / item.path) in O(P + N) time.
 */
export function watchStatusMap(items: { path: string; places?: string[] }[]): Map<string, { status: WatchStatus; ratio: number }> {
  const out = new Map<string, { status: WatchStatus; ratio: number }>();
  const entries = Object.entries(store);
  if (!entries.length) return out;

  // Map every prefix/exact path -> best matching progress entry for fast lookup.
  const exact = new Map<string, { at: number; ratio: number; done: boolean; watching: boolean }>();
  const dirBest = new Map<string, { at: number; ratio: number; done: boolean; watching: boolean }>();
  const record = (map: Map<string, { at: number; ratio: number; done: boolean; watching: boolean }>, key: string, cand: { at: number; ratio: number; done: boolean; watching: boolean }) => {
    const prev = map.get(key);
    if (!prev || (cand.watching && !prev.watching) || (cand.watching === prev.watching && cand.at > prev.at)) {
      map.set(key, cand);
    }
  };
  for (const [p, prog] of entries) {
    if (!p.startsWith("/")) continue;
    const done = !!prog.done || (prog.duration > 0 && prog.duration - prog.time < 25);
    const ratio = done ? 1 : prog.duration > 0 ? Math.min(1, prog.time / prog.duration) : 0;
    const watching = !done && prog.time >= 15;
    if (!done && !watching) continue;
    const cand = { at: prog.at, ratio, done, watching };
    record(exact, p, cand);
    let cur = p;
    while (cur.length > 1) {
      const slash = cur.lastIndexOf("/");
      if (slash <= 0) break;
      cur = cur.slice(0, slash);
      record(dirBest, cur, cand);
    }
  }

  for (const item of items) {
    let best: { at: number; ratio: number; done: boolean; watching: boolean } | undefined;
    for (const place of item.places ?? [item.path]) {
      const e = exact.get(place);
      const d = dirBest.get(place);
      for (const cand of [e, d]) {
        if (!cand) continue;
        if (!best || (cand.watching && !best.watching) || (cand.watching === best.watching && cand.at > best.at)) {
          best = cand;
        }
      }
    }
    if (best) {
      out.set(item.path, {
        status: best.watching ? "watching" : best.done ? "done" : "unwatched",
        ratio: best.ratio,
      });
    }
  }
  return out;
}
