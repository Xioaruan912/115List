import type { MediaKind } from "../core/types";

export interface PlaybackLaunchSpec {
  path: string;
  mediaKind: MediaKind;
  tmdbId?: number;
  season?: number;
  episode?: number;
  title?: string;
}

export function buildPlaybackSpec(spec: PlaybackLaunchSpec): PlaybackLaunchSpec {
  return { ...spec };
}
