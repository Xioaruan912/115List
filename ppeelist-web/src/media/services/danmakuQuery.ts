import { danmakuApi } from "../../api/danmaku";
import type { MediaKind } from "../core/types";

export interface DanmakuMatchParams {
  mediaKind: MediaKind;
  title: string;
  tmdbId?: number;
  season?: number;
  episode?: number;
}

export function buildDanmakuParams(params: DanmakuMatchParams): DanmakuMatchParams {
  return {
    mediaKind: params.mediaKind,
    title: params.title.trim(),
    tmdbId: params.tmdbId,
    season: params.mediaKind === "movie" ? undefined : params.season,
    episode: params.mediaKind === "movie" ? undefined : params.episode,
  };
}

// Keep the real file path as the server-side match key. Sidecar-only sessions
// must not perform remote matching, search or binding.
export function remoteDanmaku(path: string, password: string, sensitive: boolean) {
  if (sensitive || !path || !path.startsWith("/")) return null;
  return {
    match: (signal: AbortSignal, duration?: number) => danmakuApi.match(path, password, signal, duration),
    search: (query: string) => danmakuApi.search(path, password, query.trim()),
    bind: (key: string | string[]) =>
      Array.isArray(key)
        ? danmakuApi.comments(path, password, key[0] ?? "", true, key)
        : danmakuApi.comments(path, password, key, true),
  };
}
