import { isAdultPath } from "../api/adult";
import { getProfileHeaders } from "./api";
import { formatClock } from "./progress";
import { useSession } from "../stores/session";

export interface OrdinaryBookmark {
  id: string;
  time: number;
  label: string;
  created_at: number;
}

const KEY = "ppeelist:ordinary-bookmarks";
const LIMIT_PATHS = 400;
const listeners = new Set<() => void>();
const pendingTimeSeeks = new Map<string, number>();
const pendingRatioSeeks = new Map<string, { ratio: number; fallback: number }>();

function isPrivateBookmarkPath(path: string): boolean {
  return isAdultPath(path) || /^\/@(?:private|adult)(?:\/|$)/.test(path);
}

function scopeKey(): string {
  const uid = String(useSession.getState().me?.id ?? "guest");
  const pid = getProfileHeaders().id || "default";
  return `${KEY}:${uid}:${pid}`;
}

function loadStore(): Record<string, OrdinaryBookmark[]> {
  try {
    const raw = localStorage.getItem(scopeKey());
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, OrdinaryBookmark[]>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveStore(next: Record<string, OrdinaryBookmark[]>): void {
  const keys = Object.keys(next);
  if (keys.length > LIMIT_PATHS) {
    keys.sort((a, b) => {
      const la = next[a]?.[0]?.created_at ?? 0;
      const lb = next[b]?.[0]?.created_at ?? 0;
      return la - lb;
    });
    for (const k of keys.slice(0, keys.length - LIMIT_PATHS)) delete next[k];
  }
  try {
    localStorage.setItem(scopeKey(), JSON.stringify(next));
  } catch {
    /* quota */
  }
  for (const fn of listeners) fn();
}

export function subscribeOrdinaryBookmarks(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function listOrdinaryBookmarks(path: string): OrdinaryBookmark[] {
  if (!path || isPrivateBookmarkPath(path)) return [];
  const store = loadStore();
  return [...(store[path] ?? [])].sort((a, b) => a.time - b.time);
}

export function listDirectoryOrdinaryBookmarks(dir: string): { path: string; fileName: string; bookmark: OrdinaryBookmark }[] {
  if (!dir || isPrivateBookmarkPath(dir)) return [];
  const store = loadStore();
  const prefix = dir === "/" ? "/" : `${dir}/`;
  const out: { path: string; fileName: string; bookmark: OrdinaryBookmark }[] = [];
  for (const [path, list] of Object.entries(store)) {
    if (!path.startsWith(prefix) || path.slice(prefix.length).includes("/")) continue;
    const fileName = path.slice(prefix.length);
    for (const bookmark of list) {
      out.push({ path, fileName, bookmark });
    }
  }
  return out.sort((a, b) => a.bookmark.time - b.bookmark.time);
}

export function toggleOrdinaryBookmark(
  path: string,
  time: number,
  duration: number,
  label?: string,
): { list: OrdinaryBookmark[]; added?: OrdinaryBookmark; removed?: OrdinaryBookmark } {
  if (!path || isPrivateBookmarkPath(path) || !Number.isFinite(time) || time < 0) {
    return { list: [] };
  }
  const rounded = Math.max(0, Math.round(time));
  const store = loadStore();
  const cur = [...(store[path] ?? [])];
  const nearIdx = cur.findIndex(bm => Math.abs(bm.time - rounded) <= 3);
  if (nearIdx >= 0) {
    const [removed] = cur.splice(nearIdx, 1);
    if (cur.length) store[path] = cur;
    else delete store[path];
    saveStore(store);
    return { list: cur, removed };
  }
  const autoLabel = Number.isFinite(duration) && duration >= 2400 && rounded >= duration * 0.88
    ? "片尾彩蛋"
    : "精彩片段";
  const added: OrdinaryBookmark = {
    id: `${rounded}-${Date.now().toString(36)}`,
    time: rounded,
    label: (label || autoLabel).trim(),
    created_at: Math.floor(Date.now() / 1000),
  };
  const nextList = [...cur, added].sort((a, b) => a.time - b.time);
  store[path] = nextList;
  saveStore(store);
  return { list: nextList, added };
}

export function removeOrdinaryBookmark(path: string, id: string): OrdinaryBookmark[] {
  if (!path || isPrivateBookmarkPath(path)) return [];
  const store = loadStore();
  const next = (store[path] ?? []).filter(bm => bm.id !== id);
  if (next.length) store[path] = next;
  else delete store[path];
  saveStore(store);
  return next;
}

export function formatBookmarkNotice(added?: OrdinaryBookmark, removed?: OrdinaryBookmark): string {
  if (removed) return `已移除书签 ${removed.label} (${formatClock(removed.time)})`;
  if (added) return `已标记${added.label} ${formatClock(added.time)}`;
  return "";
}

export function stageOrdinarySeek(path: string, timeSec: number): void {
  if (!path || isPrivateBookmarkPath(path) || !Number.isFinite(timeSec) || timeSec < 0) return;
  pendingTimeSeeks.set(path, Math.round(timeSec));
}

export function consumeOrdinarySeek(path: string): number | undefined {
  const hit = pendingTimeSeeks.get(path);
  if (hit !== undefined) pendingTimeSeeks.delete(path);
  return hit;
}

export function stageProportionalSeek(path: string, ratio: number, fallbackTimeSec = 0): void {
  if (!path || isPrivateBookmarkPath(path) || !Number.isFinite(ratio) || ratio <= 0 || ratio >= 1) return;
  pendingRatioSeeks.set(path, { ratio, fallback: Math.max(0, Math.round(fallbackTimeSec)) });
}

export function consumeProportionalSeek(path: string, duration?: number): number | undefined {
  const hit = pendingRatioSeeks.get(path);
  if (!hit) return undefined;
  pendingRatioSeeks.delete(path);
  if (duration && Number.isFinite(duration) && duration > 60) {
    return Math.max(0, Math.min(Math.round(duration - 5), Math.round(hit.ratio * duration)));
  }
  return hit.fallback;
}
