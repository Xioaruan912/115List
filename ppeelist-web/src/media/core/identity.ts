import type { MediaIdentity, MediaKind } from "./types";

/** Builds a stable path-scoped key for frontend cache & progress isolation. */
export function mediaInstanceKey(space: MediaIdentity["space"], path: string): string {
  const clean = path.startsWith("/") ? path : `/${path}`;
  return `${space}:${clean}`;
}

/** Builds a progress storage key respecting per-type rules without cross-space leakage. */
export function mediaProgressKey(identity: Pick<MediaIdentity, "space" | "kind" | "path" | "season" | "episode">, shareSid?: string): string {
  if (identity.space === "share" && shareSid) {
    return `share:${shareSid}${identity.path}`;
  }
  return identity.path;
}

export function mediaKindLabel(kind: MediaKind): string {
  switch (kind) {
    case "movie":
      return "电影";
    case "series":
      return "剧集";
    case "variety":
      return "综艺";
    case "anime":
      return "动漫";
    case "documentary":
      return "纪录片";
    case "collection":
      return "合集";
  }
}
