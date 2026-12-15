import { Hero } from "../shared/Hero";
import { useMediaArtwork } from "../hooks/useMediaArtwork";
import type { LibraryItem } from "../core/types";
import { EpisodeList, type SeriesEpisodeItem } from "../series/EpisodeList";

export function DocumentaryDetail({
  item,
  episodes,
  onPlayEpisode,
}: {
  item: LibraryItem;
  episodes?: SeriesEpisodeItem[];
  onPlayEpisode?: (ep: SeriesEpisodeItem) => void;
}) {
  const artwork = useMediaArtwork({
    mediaKind: "documentary",
    role: "work",
    manualPoster: item.manual ? item.poster : undefined,
    moviePoster: item.poster,
    seriesPoster: item.poster,
  });

  return (
    <div className="space-y-4">
      <Hero
        title={item.title}
        kindLabel="纪录片"
        metaLine={[item.year, item.region].filter(Boolean).join(" · ")}
        rating={item.rating}
        overview={item.overview}
        poster={artwork}
      />
      {episodes && episodes.length > 0 && onPlayEpisode && (
        <EpisodeList episodes={episodes} backdrop={item.backdrop} onPlayEpisode={onPlayEpisode} />
      )}
    </div>
  );
}
