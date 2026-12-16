import type { MediaCapabilities, MediaKind } from "./types";

const CAPABILITIES: Record<MediaKind, MediaCapabilities> = {
  movie: {
    kind: "movie",
    hasSeasons: false,
    hasVersions: true,
    hasIssueDates: false,
    hasAbsoluteEpisodes: false,
    supportsCollectionMembers: false,
  },
  series: {
    kind: "series",
    hasSeasons: true,
    hasVersions: false,
    hasIssueDates: false,
    hasAbsoluteEpisodes: false,
    supportsCollectionMembers: false,
  },
  variety: {
    kind: "variety",
    hasSeasons: true,
    hasVersions: false,
    hasIssueDates: true,
    hasAbsoluteEpisodes: false,
    supportsCollectionMembers: false,
  },
  anime: {
    kind: "anime",
    hasSeasons: true,
    hasVersions: false,
    hasIssueDates: false,
    hasAbsoluteEpisodes: true,
    supportsCollectionMembers: false,
  },
  documentary: {
    kind: "documentary",
    hasSeasons: true,
    hasVersions: true,
    hasIssueDates: false,
    hasAbsoluteEpisodes: false,
    supportsCollectionMembers: false,
  },
  collection: {
    kind: "collection",
    hasSeasons: false,
    hasVersions: false,
    hasIssueDates: false,
    hasAbsoluteEpisodes: false,
    supportsCollectionMembers: true,
  },
};

// TMDB's movie/tv format owns playback. Category owns the labels and filters.
export function capabilitiesFor(kind: MediaKind, format?: "movie" | "tv"): MediaCapabilities {
  const defaults = CAPABILITIES[kind];
  if (!format || kind === "collection") return defaults;
  return {
    ...defaults,
    hasVersions: format === "movie",
    hasSeasons: format === "tv",
    hasIssueDates: format === "tv" && defaults.hasIssueDates,
    hasAbsoluteEpisodes: format === "tv" && defaults.hasAbsoluteEpisodes,
  };
}
