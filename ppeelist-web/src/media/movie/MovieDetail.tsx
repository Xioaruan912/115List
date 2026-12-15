import { Hero } from "../shared/Hero";
import { useMediaArtwork } from "../hooks/useMediaArtwork";
import type { LibraryItem } from "../core/types";
import { MovieActions } from "./MovieActions";
import { MovieVersions, type MovieVersionItem } from "./MovieVersions";

export function MovieDetail({
  item,
  versions,
  selectedPath,
  onSelectVersion,
  onPlay,
  onSubtitle,
  opening,
}: {
  item: LibraryItem;
  versions: MovieVersionItem[];
  selectedPath?: string;
  onSelectVersion: (v: MovieVersionItem) => void;
  onPlay: () => void;
  onSubtitle?: () => void;
  opening?: boolean;
}) {
  const artwork = useMediaArtwork({
    mediaKind: "movie",
    role: "work",
    manualPoster: item.manual ? item.poster : undefined,
    moviePoster: item.poster,
  });

  return (
    <div className="space-y-4">
      <Hero
        title={item.title}
        kindLabel="电影"
        metaLine={[item.year, item.region, ...(item.genres ?? []).slice(0, 3)].filter(Boolean).join(" · ")}
        rating={item.rating}
        overview={item.overview}
        poster={artwork}
        actions={<MovieActions onPlay={onPlay} onSubtitle={onSubtitle} opening={opening} />}
      />
      <MovieVersions versions={versions} selectedPath={selectedPath} onSelect={onSelectVersion} />
    </div>
  );
}
