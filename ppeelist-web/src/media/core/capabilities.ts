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

export function capabilitiesFor(kind: MediaKind): MediaCapabilities {
  return CAPABILITIES[kind];
}
