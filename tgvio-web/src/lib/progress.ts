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
let timer = 0;

function queue(path: string, entry: Progress): void {
  // A share's videos keep their place in this browser only: a visitor may have
  // no account, and a signed-in visitor's own progress should stay their own.
  if (!syncing || path.startsWith("share:")) return;
  pending[path] = entry;
  clearTimeout(timer);
  timer = window.setTimeout(() => void flush(), 5000);
}

/** Server entries newer than ours replace ours, while scrubbing private/locked paths. */
function adopt(items: Store | null | undefined, excludeHashes?: string[]): void {
  if (Array.isArray(excludeHashes) && excludeHashes.length > 0) {
    setAdultPathHashes(excludeHashes);
  }
  let next: Store | null = null;
  // Purge any private/locked keys from both local cache and pending queue.
  for (const key of Object.keys(pending)) {
    if (!key.startsWith("share:") && isAdultPath(key)) delete pending[key];
  }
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

async function flush(): Promise<void> {
  clearTimeout(timer);
  const items = pending;
  if (!syncing || !Object.keys(items).length) return;
  const generation = accountGeneration;
  pending = {};
  try {
    const reply = await post<ProgressReply>("/tgvio/progress", { items });
    if (generation === accountGeneration) adopt(reply.items, reply.exclude_hashes);
  } catch {
    if (generation === accountGeneration) pending = { ...items, ...pending }; // offline: try again with the next change
  }
}

/** The page is going away: send what is left without waiting for an answer. */
function flushOnExit(): void {
  if (!syncing || !Object.keys(pending).length) return;
  try {
    void fetch(apiUrl("/tgvio/progress"), {
      method: "POST", keepalive: true,
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ items: pending }),
    });
    pending = {};
  } catch { /* best effort */ }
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
    clearTimeout(timer);
    pending = {};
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
    else if (!owner && !hasSynced) Object.assign(pending, store);
  }
  hasSynced = true;
  const generation = accountGeneration;
  void flush().then(() => { if (generation === accountGeneration) return pull(); });
  if (wired) return;
  wired = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushOnExit();
    else if (syncing) void pull();
  });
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
