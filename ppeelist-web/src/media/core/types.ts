import type { Category, LibraryItem, Poster } from "../../api/posters";

export type MediaKind = "movie" | "series" | "variety" | "anime" | "documentary" | "collection";

export type NodeRole =
  | "work"
  | "version"
  | "season"
  | "episode"
  | "special"
  | "issue"
  | "collection_dir"
  | "category_dir"
  | "aux_dir"
  | "aux_file"
  | "unknown";

export interface MediaIdentity {
  space: "ordinary" | "share";
  kind: MediaKind;
  id: number;
  path: string;
  season?: number;
  episode?: number;
}

export interface MediaCapabilities {
  kind: MediaKind;
  hasSeasons: boolean;
  hasVersions: boolean;
  hasIssueDates: boolean;
  hasAbsoluteEpisodes: boolean;
  supportsCollectionMembers: boolean;
}

export function resolveMediaKind(item: Pick<Poster, "kind" | "cat">): Exclude<MediaKind, "collection">;
export function resolveMediaKind(item: { kind: "collection" }): "collection";
export function resolveMediaKind(item: Pick<Poster, "kind" | "cat"> | { kind: "collection" }): MediaKind {
  if (item.kind === "collection") return "collection";
  const cat: Category | undefined = item.cat;
  if (cat === "variety" && item.kind === "tv") return "variety";
  if (cat === "anime") return "anime";
  if (cat === "documentary") return "documentary";
  return item.kind === "tv" ? "series" : "movie";
}

export type { LibraryItem, Poster };
