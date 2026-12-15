import type { MediaKind } from "../core/types";

export interface SubtitleQueryParams {
  query: string;
  year?: number;
  season?: number;
  episode?: number;
  mediaKind: MediaKind;
}

export function buildSubtitleQuery(params: {
  mediaKind: MediaKind;
  title: string;
  year?: number;
  season?: number;
  episode?: number;
}): SubtitleQueryParams {
  const base: SubtitleQueryParams = {
    query: params.title.trim(),
    year: params.year,
    mediaKind: params.mediaKind,
  };
  if (params.mediaKind !== "movie" && params.mediaKind !== "collection") {
    base.season = params.season;
    base.episode = params.episode;
  }
  return base;
}
