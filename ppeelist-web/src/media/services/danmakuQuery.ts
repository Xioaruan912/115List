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
