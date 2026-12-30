import { get, post } from "../lib/api";
import type { MediaSegments } from "./segments";

export interface DanmakuComment {
  t: number;
  m?: number; // 1 = scroll, 4 = bottom, 5 = top
  c?: number; // 24-bit RGB integer
  text: string;
  src?: string; // "bili" | "dandan" | "custom" | "room" | "local"
  u?: string;
  self?: boolean;
}

export interface HighEnergyMarker {
  at: number;
  intensity: "major" | "minor";
  source: string;
  label: string;
}

export interface DanmakuMatch {
  key: string;
  anime: string;
  episode_title: string;
  source: string;
  count: number;
}

export interface DanmakuEpisode {
  key: string;
  title: string;
  episode?: number;
  duration_sec?: number;
  danmaku_count?: number;
}

export interface DanmakuAnime {
  title: string;
  source: string;
  episodes: DanmakuEpisode[];
}

export interface DanmakuAdminStatus {
  enabled: boolean;
  bilibili_enabled: boolean;
  custom_api_url?: string;
  dandan_app_id?: string;
  dandan_secret_set: boolean;
  dandan_secret_hint?: string;
  ch_convert: number;
}

export interface DanmakuPatch {
  enabled?: boolean;
  bilibili_enabled?: boolean;
  custom_api_url?: string;
  dandan_app_id?: string;
  dandan_app_secret?: string;
  ch_convert?: number;
}

export const danmakuApi = {
  status: () => get<{ enabled: boolean }>("/ppeelist/danmaku/status"),
  match: (path: string, password = "", signal?: AbortSignal, duration?: number) =>
    post<{
      enabled: boolean;
      private?: boolean;
      matched?: DanmakuMatch;
      comments: DanmakuComment[];
      horror_mode?: boolean;
      high_energy?: HighEnergyMarker[];
      segments?: MediaSegments;
    }>(
      "/ppeelist/danmaku/match",
      duration && duration > 0 ? { path, password, duration } : { path, password },
      undefined,
      signal,
    ),
  search: (path: string, password = "", q = "") =>
    post<{ animes: DanmakuAnime[] }>("/ppeelist/danmaku/search", { path, password, q }),
  comments: (path: string, password = "", key: string, bind = true, keys?: string[]) =>
    post<{
      matched: DanmakuMatch;
      comments: DanmakuComment[];
      horror_mode?: boolean;
      high_energy?: HighEnergyMarker[];
      segments?: MediaSegments;
    }>(
      "/ppeelist/danmaku/comments",
      keys && keys.length > 0 ? { path, password, keys, bind } : { path, password, key, bind },
    ),
  send: (req: { path: string; password?: string; t: number; m: number; c: number; text: string }) =>
    post<{ item: DanmakuComment }>("/ppeelist/danmaku/send", req),
};

export const danmakuAdmin = {
  get: () => get<DanmakuAdminStatus>("/admin/ppeelist/danmaku"),
  save: (patch: DanmakuPatch) => post<DanmakuAdminStatus>("/admin/ppeelist/danmaku", patch),
  test: () => post<{ message: string }>("/admin/ppeelist/danmaku/test"),
};
