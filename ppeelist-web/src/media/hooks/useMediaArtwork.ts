import { useMemo } from "react";
import { posterSrc } from "../../api/posters";
import type { MediaKind, NodeRole } from "../core/types";

export interface ArtworkInput {
  mediaKind: MediaKind;
  role: NodeRole;
  manualPoster?: string;
  moviePoster?: string;
  seriesPoster?: string;
  seasonPoster?: string;
  collectionPoster?: string;
  localCover?: string;
  episodeStill?: string;
  issueStill?: string;
  videoThumb?: string;
  seriesBackdrop?: string;
  showBackdrop?: string;
  childPosters?: string[];
}

export interface ArtworkDecision {
  kind: "poster" | "still" | "thumb" | "backdrop" | "mosaic" | "folder_icon";
  src?: string;
  mosaic?: string[];
}

/** Resolves artwork priority strictly by (mediaKind, role) without type guessing. */
export function resolveArtwork(input: ArtworkInput): ArtworkDecision {
  if (input.role === "aux_dir" || input.role === "aux_file") {
    return { kind: "folder_icon" };
  }
  if (input.role === "episode" || input.role === "special") {
    if (input.episodeStill) return { kind: "still", src: posterSrc(input.episodeStill, "w342") };
    if (input.videoThumb) return { kind: "thumb", src: input.videoThumb };
    if (input.seriesBackdrop) return { kind: "backdrop", src: posterSrc(input.seriesBackdrop, "w780") };
    return { kind: "folder_icon" };
  }
  if (input.role === "issue") {
    if (input.issueStill) return { kind: "still", src: posterSrc(input.issueStill, "w342") };
    if (input.videoThumb) return { kind: "thumb", src: input.videoThumb };
    if (input.showBackdrop) return { kind: "backdrop", src: posterSrc(input.showBackdrop, "w780") };
    return { kind: "folder_icon" };
  }
  if (input.role === "collection_dir" || input.role === "category_dir" || input.mediaKind === "collection") {
    if (input.manualPoster) return { kind: "poster", src: posterSrc(input.manualPoster, "w342") };
    if (input.collectionPoster) return { kind: "poster", src: posterSrc(input.collectionPoster, "w342") };
    if (input.childPosters?.length) {
      return { kind: "mosaic", mosaic: input.childPosters.slice(0, 4).map(p => posterSrc(p, "w185")) };
    }
    return { kind: "folder_icon" };
  }
  if (input.role === "season") {
    if (input.manualPoster) return { kind: "poster", src: posterSrc(input.manualPoster, "w342") };
    if (input.seasonPoster) return { kind: "poster", src: posterSrc(input.seasonPoster, "w342") };
    if (input.seriesPoster) return { kind: "poster", src: posterSrc(input.seriesPoster, "w342") };
    return { kind: "folder_icon" };
  }
  if (input.mediaKind === "movie") {
    if (input.manualPoster) return { kind: "poster", src: posterSrc(input.manualPoster, "w342") };
    if (input.moviePoster) return { kind: "poster", src: posterSrc(input.moviePoster, "w342") };
    if (input.localCover) return { kind: "poster", src: input.localCover };
    return { kind: "folder_icon" };
  }
  if (input.manualPoster) return { kind: "poster", src: posterSrc(input.manualPoster, "w342") };
  if (input.seriesPoster) return { kind: "poster", src: posterSrc(input.seriesPoster, "w342") };
  return { kind: "folder_icon" };
}

export function useMediaArtwork(input: ArtworkInput): ArtworkDecision {
  return useMemo(() => resolveArtwork(input), [
    input.mediaKind,
    input.role,
    input.manualPoster,
    input.moviePoster,
    input.seriesPoster,
    input.seasonPoster,
    input.collectionPoster,
    input.localCover,
    input.episodeStill,
    input.issueStill,
    input.videoThumb,
    input.seriesBackdrop,
    input.showBackdrop,
    input.childPosters,
  ]);
}
