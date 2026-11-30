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
  sha256?: string;
  starred?: boolean;
  tags?: string[];
  thumb?: string;
  added_at?: number;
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
  dedup_running?: boolean;
  dedup_done?: number;
  dedup_total?: number;
  dedup_failed?: number;
}

export interface ShortsPlayResp {
  dir: string;
  name: string;
  password?: string;
  ticket?: string;
  qualities?: CloudQuality[];
  origin_url?: string;
}

export const shorts = {
  list: () => get<ShortsListResp>("/tgvio/shorts/list", shortsQuery()),
  scan: (force = false) =>
    post<{ started: boolean; scanning: boolean; scanned_dirs: number; total_dirs: number }>("/tgvio/shorts/scan", { force }, shortsQuery()),
  star: (key: string, starred: boolean) =>
    post<{ item: ShortItem }>("/tgvio/shorts/star", { key, starred }, shortsQuery()),
  tags: (key: string, tags: string[]) =>
    post<{ item: ShortItem; all_tags: string[] }>("/tgvio/shorts/tags", { key, tags }, shortsQuery()),
  remove: (key: string) =>
    post<{ removed: string }>("/tgvio/shorts/delete", { key }, shortsQuery()),
  duplicates: () =>
    get<{ groups: ShortItem[][]; dedup_running?: boolean; dedup_done?: number; dedup_total?: number; dedup_failed?: number }>("/tgvio/shorts/duplicates", shortsQuery()),
  dedupAll: () =>
    post<{ started: boolean; running: boolean; done: number; total: number; failed: number }>("/tgvio/shorts/dedup", {}, shortsQuery()),
  play: (key: string) =>
    get<ShortsPlayResp>("/tgvio/shorts/play", { ...shortsQuery(), key }),
};

export interface ShortsAdminResp {
  config: { paths: string[] };
  stats: { total: number; scanning: boolean; scanned_dirs: number; total_dirs: number };
}

export const shortsAdmin = {
  get: () => get<ShortsAdminResp>("/admin/tgvio/shorts"),
  save: (paths: string[]) => post<ShortsAdminResp>("/admin/tgvio/shorts", { paths }),
};
