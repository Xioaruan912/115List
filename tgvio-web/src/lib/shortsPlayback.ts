import type { CloudQuality } from "../api/fs";
import type { ShortItem } from "../api/shorts";
import { ApiError } from "./api";
import { qualityShortSide } from "./hlsPrewarm";

// This preference is not a record of the user's private library or viewing.
export const SHORTS_SAVER_KEY = "tgvio-web:shorts-data-saver";
export function loadShortsSaver(): boolean {
  try { return localStorage.getItem(SHORTS_SAVER_KEY) === "1"; } catch { return false; }
}
export function saveShortsSaver(enabled: boolean): void {
  try { localStorage.setItem(SHORTS_SAVER_KEY, enabled ? "1" : "0"); } catch { /* leave in memory */ }
}

export function cheapestShortQuality(qualities?: CloudQuality[]): CloudQuality | undefined {
  return qualities?.filter(q => qualityShortSide(q) > 0 && qualityShortSide(q) <= 720)
    .sort((a, b) => qualityShortSide(a) - qualityShortSide(b))[0];
}

export function mayRefreshShortTicket(error: unknown): boolean {
  return error instanceof TypeError || error instanceof ApiError && (error.code === 408 || error.code >= 500);
}

export function shortIdentity(item: ShortItem): string {
  return JSON.stringify([item.key, item.sha256, item.sha1, item.size, item.mod_time]);
}

// Only combine clips when every supplied digest agrees, just like the server.
function contentKey(item: ShortItem): string {
  const a = item.sha1 || "", b = item.sha256 || "";
  if (!item.size || item.size <= 0 || (!a && !b) || (a && !/^[a-f0-9]{40}$/i.test(a))
    || (b && !/^[a-f0-9]{64}$/i.test(b))) return shortIdentity(item);
  return [item.size, a.toLowerCase(), b.toLowerCase()].join(":");
}

export function discoverShorts(pool: ShortItem[], library: ShortItem[], signals: Map<string, number>, random = Math.random) {
  const affinity = new Map<string, number>();
  const recent = new Set<string>();
  for (const item of library) {
    const signal = signals.get(item.key);
    if (signal !== undefined || (item.watched_at ?? 0) > Date.now() - 86400000) recent.add(contentKey(item));
    const weight = (item.starred ? 2 : 0) + (signal ?? 0);
    if (weight) for (const t of item.tags ?? []) affinity.set(t, (affinity.get(t) ?? 0) + weight);
  }
  const ranked = pool.map(item => {
    const key = contentKey(item);
    const match = (item.tags ?? []).reduce((v, t) => v + (affinity.get(t) ?? 0), 0);
    const score = (recent.has(key) ? -20 : item.watched_at ? -10 : 0) + Math.min(3, Math.max(-3, match)) + 3 * random();
    return { item, key, score };
  }).sort((a,b) => b.score - a.score);
  const used = new Set<string>();
  const result: ShortItem[] = [];
  for (const { item, key } of ranked) {
    if (used.has(key)) continue;
    used.add(key);
    result.push(item);
  }
  return result;
}

export function warmPlan(length: number, index: number, direction: number) {
  const order = new Set<number>();
  for (const offset of [direction, -direction, 2 * direction]) {
    const next = (index + offset + length) % length;
    if (next !== index && length > 1) order.add(next);
  }
  return [...order];
}
