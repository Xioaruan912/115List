import { get, post } from "../lib/api";
import { getAdultToken } from "./adult";
import type { CloudQuality } from "./fs";

function shortsQuery(): Record<string, string> | undefined {
  const tok = getAdultToken();
  return tok ? { at: tok } : undefined;
}

export interface ShortItem {
  key: string;
  dir: string;
  name: string;
  path: string;
  title?: string;
  date?: string;
  batch_id?: string;
  batch_index?: number;
  batch_total?: number;
  size?: number;
  mod_time?: number;
  width?: number;
  height?: number;
  duration?: number;
  sha1?: string;
  sha256?: string;
  starred?: boolean;
  folders?: string[];
  tags?: string[];
  thumb?: string;
  watched_at?: number;
  added_at?: number;
}

export function prettyShortTag(raw: string): string {
  return raw.replace(/--\d+$/, "").trim() || raw;
}

export function sortShortTags(tags: string[]): string[] {
  const numOf = (t: string): number => {
    const m = /--(\d+)$/.exec(t);
    return m ? Number(m[1]) : 9999;
  };
  return [...tags].sort((a, b) => {
    const na = numOf(a);
    const nb = numOf(b);
    if (na !== nb) return na - nb;
    return a.localeCompare(b, "zh-Hans-CN");
  });
}

export function shortOrientation(it: Pick<ShortItem, "width" | "height">): "portrait" | "landscape" | "unknown" {
  if (it.width && it.height) {
    return it.height > it.width ? "portrait" : "landscape";
  }
  return "unknown";
}

export function formatShortTitle(it: Pick<ShortItem, "title" | "name" | "date" | "batch_index" | "batch_total">): string {
  let raw = (it.title || it.name || "").trim();
  raw = raw.replace(/\.(mp4|mkv|mov|webm|m4v|ts|avi|flv)$/i, "");
  raw = raw.replace(/^(?:[\[【(（][a-z0-9.-]+\.[a-z]{2,6}[\]】)）]\s*)+/i, "");
  raw = raw.replace(/^(?:www\.)?[a-z0-9-]+\.(?:com|net|org|xyz|top|cc|tv|me|vip)[_\-\s]+/i, "");
  raw = raw.trim();

  const hexFallback = /^(?:\d{4}-\d{2}-\d{2}\s*·\s*)?(?:短视频\s*)?#[0-9a-f_-]{6,}(?:\s*\((\d+\/\d+)\))?$/i.exec(raw);
  const bareHex = /^[0-9a-f]{12,}$/i.test(raw);
  if (hexFallback || bareHex || !raw) {
    const shortDate = it.date && it.date.length >= 10 ? it.date.slice(5) : "";
    const part = hexFallback?.[1] ?? (it.batch_total && it.batch_total > 1 && it.batch_index ? `${it.batch_index}/${it.batch_total}` : "");
    const base = shortDate ? `${shortDate} 收录短片` : "收录短片";
    return part ? `${base} · ${part}` : base;
  }
  return raw;
}

export interface ShortsListResp {
  paths: string[];
  items: ShortItem[];
  tags: string[];
  dates: string[];
  scanning: boolean;
  scanned_dirs: number;
  total_dirs: number;
  scan_error?: string;
  pending_thumbs?: number;
  thumb_warming?: boolean;
  thumb_warm_done?: number;
  thumb_warm_total?: number;
}

export interface ShortsPlayResp {
  dir: string;
  name: string;
  password?: string;
  ticket?: string;
  qualities?: CloudQuality[];
  origin_url?: string;
}

// Share successful ticket lookups across short swipes, not across known
// replacements, expired sessions, or transient network failures.
export class ShortPlayCache {
  private readonly items = new Map<string, { revision: string; at: number; signal?: AbortSignal; result: Promise<ShortsPlayResp> }>();

  get(item: ShortItem, load: () => Promise<ShortsPlayResp>, originOnly = false, signal?: AbortSignal): Promise<ShortsPlayResp> {
    const revision = JSON.stringify([item.size, item.mod_time, item.sha1, item.sha256, originOnly]);
    const cached = this.items.get(item.key);
    const now = Date.now();
    if (cached?.revision === revision && !cached.signal?.aborted && now - cached.at < 5 * 60_000) return cached.result;
    const result = load().catch(error => {
      if (this.items.get(item.key)?.result === result) this.delete(item.key);
      throw error;
    });
    if (this.items.size >= 60) this.items.delete(this.items.keys().next().value!);
    const record = { revision, at: now, result, signal };
    this.items.set(item.key, record);
    void result.then(() => { record.signal = undefined; }, () => undefined);
    return result;
  }

  delete(key: string): void { this.items.delete(key); }
}

export const shorts = {
  list: () => get<ShortsListResp>("/ppeelist/shorts/list", shortsQuery()),
  scan: (force = false) =>
    post<{ started: boolean; scanning: boolean; scanned_dirs: number; total_dirs: number }>("/ppeelist/shorts/scan", { force }, shortsQuery()),
  star: (key: string, starred: boolean) =>
    post<{ item: ShortItem }>("/ppeelist/shorts/star", { key, starred }, shortsQuery()),
  tags: (key: string, tags: string[]) =>
    post<{ item: ShortItem; all_tags: string[] }>("/ppeelist/shorts/tags", { key, tags }, shortsQuery()),
  remove: (key: string, confirmDelete: boolean) =>
    post<{ removed: string }>("/ppeelist/shorts/delete", { key, confirm_delete: confirmDelete }, shortsQuery()),
  duplicates: () =>
    get<{ groups: ShortItem[][]; preview_only?: boolean }>("/ppeelist/shorts/duplicates", shortsQuery()),
  markWatched: (key: string, extra?: { meta_only?: boolean; width?: number; height?: number; duration?: number }) =>
    post<{ ok: boolean }>("/ppeelist/shorts/watched", { key, ...extra }, shortsQuery()),
  clearWatched: () =>
    post<{ cleared: number }>("/ppeelist/shorts/watched", { clear: true }, shortsQuery()),
  batch: (keys: string[], action: "star" | "unstar" | "tag" | "folder-add" | "folder-remove" | "delete", tags?: string[], confirmDelete = false) =>
    post<{ done: number; failed?: number; unprocessed?: number; deleted_keys?: string[]; all_tags?: string[] }>(
      "/ppeelist/shorts/batch", { keys, action, tags, ...(action === "delete" ? { confirm_delete: confirmDelete } : {}) }, shortsQuery()),
  warmThumbs: (stop = false) =>
    post<{ running: boolean; done: number; total: number }>("/ppeelist/shorts/thumbs/warm", { stop }, shortsQuery()),
  play: (key: string, q?: string, options?: { signal?: AbortSignal; fresh?: boolean; saver?: boolean }) =>
    get<ShortsPlayResp>("/ppeelist/shorts/play", {
      ...shortsQuery(), key, q: q || undefined,
      fresh: options?.fresh ? 1 : undefined,
      saver: options?.saver ? 1 : undefined,
    }, options?.signal),
};

export interface ShortsAdminResp {
  config: { paths: string[] };
  stats: { total: number; scanning: boolean; scanned_dirs: number; total_dirs: number };
}

export const shortsAdmin = {
  get: () => get<ShortsAdminResp>("/admin/ppeelist/shorts"),
  save: (paths: string[]) => post<ShortsAdminResp>("/admin/ppeelist/shorts", { paths }),
};
