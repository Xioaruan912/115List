import { Hero } from "../shared/Hero";
import { useMediaArtwork } from "../hooks/useMediaArtwork";
import type { LibraryItem } from "../core/types";
import { EpisodeList, type SeriesEpisodeItem } from "../series/EpisodeList";
import { SeasonSelector } from "../series/SeasonSelector";

export function AnimeDetail({
  item,
  seasons,
  activeSeason,
  onSelectSeason,
  episodes,
  onPlayEpisode,
}: {
  item: LibraryItem;
  seasons: { season: number; name: string }[];
  activeSeason: number;
  onSelectSeason: (season: number) => void;
  episodes: SeriesEpisodeItem[];
  onPlayEpisode: (ep: SeriesEpisodeItem) => void;
}) {
  const artwork = useMediaArtwork({
    mediaKind: "anime",
    role: "work",
    manualPoster: item.manual ? item.poster : undefined,
    seriesPoster: item.poster,
  });

  return (
    <div className="space-y-4">
      <Hero
        title={item.title}
        kindLabel="动漫"
        metaLine={[item.year, item.region, ...(item.genres ?? []).slice(0, 3)].filter(Boolean).join(" · ")}
        rating={item.rating}
        overview={item.overview}
        poster={artwork}
      />
      <SeasonSelector seasons={seasons} activeSeason={activeSeason} onSelect={onSelectSeason} />
      <EpisodeList episodes={episodes} backdrop={item.backdrop} onPlayEpisode={onPlayEpisode} />
    </div>
  );
}
