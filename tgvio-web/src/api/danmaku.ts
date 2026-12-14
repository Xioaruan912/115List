import { get, post } from "../lib/api";

export interface DanmakuComment {
  t: number;
  m?: number; // 1 = scroll, 4 = bottom, 5 = top
  c?: number; // 24-bit RGB integer
  text: string;
  src?: string; // "bili" | "dandan" | "custom" | "room" | "local"
  u?: string;
  self?: boolean;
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
  status: () => get<{ enabled: boolean }>("/tgvio/danmaku/status"),
  match: (path: string, password = "", signal?: AbortSignal) =>
    post<{ enabled: boolean; private?: boolean; matched?: DanmakuMatch; comments: DanmakuComment[] }>(
      "/tgvio/danmaku/match",
      { path, password },
      undefined,
      signal,
    ),
  search: (path: string, password = "", q = "") =>
    post<{ animes: DanmakuAnime[] }>("/tgvio/danmaku/search", { path, password, q }),
  comments: (path: string, password = "", key: string, bind = true) =>
    post<{ matched: DanmakuMatch; comments: DanmakuComment[] }>(
      "/tgvio/danmaku/comments",
      { path, password, key, bind },
    ),
  send: (req: { path: string; password?: string; t: number; m: number; c: number; text: string }) =>
    post<{ item: DanmakuComment }>("/tgvio/danmaku/send", req),
};

export const danmakuAdmin = {
  get: () => get<DanmakuAdminStatus>("/admin/tgvio/danmaku"),
  save: (patch: DanmakuPatch) => post<DanmakuAdminStatus>("/admin/tgvio/danmaku", patch),
  test: () => post<{ message: string }>("/admin/tgvio/danmaku/test"),
};
