import type { SeriesEpisode, SeriesSeason } from "../api/series";
import { AnimeDetail } from "./anime/AnimeDetail";
import type { DetailProps } from "./core/detail";
import type { MediaKind } from "./core/types";
import { DocumentaryDetail } from "./documentary/DocumentaryDetail";
import { MovieDetail } from "./movie/MovieDetail";
import { SeriesDetail } from "./series/SeriesDetail";
import { EpisodePicker } from "./shared/EpisodePicker";
import { VarietyDetail } from "./variety/VarietyDetail";

const views = {
  movie: MovieDetail,
  series: SeriesDetail,
  documentary: DocumentaryDetail,
  anime: AnimeDetail,
  variety: VarietyDetail,
};

export function MediaHeroControls({ hasSeasons, seasons, seriesDir, seasonPaths, setPickedSeasonDir, setSelection,
  primaryVideoName, playbackPath, files, singleFile, playableEpisodes, unit }: {
  hasSeasons: boolean;
  seasons: SeriesSeason[];
  seriesDir: string;
  seasonPaths: string[];
  setPickedSeasonDir: (path: string) => void;
  setSelection: (path: string) => void;
  primaryVideoName?: string;
  playbackPath: string;
  files: string[];
  singleFile: boolean;
  playableEpisodes: SeriesEpisode[];
  unit: "集" | "期";
}) {
  if (!hasSeasons || (!seasons.length && !primaryVideoName)) return null;
  return (
    <EpisodePicker
      seasons={seasons}
      seriesDir={seriesDir}
      seasonPaths={seasonPaths}
      setPickedSeasonDir={setPickedSeasonDir}
      setSelection={setSelection}
      primaryVideoName={primaryVideoName}
      playbackPath={playbackPath}
      files={files}
      singleFile={singleFile}
      playableEpisodes={playableEpisodes}
      unit={unit}
    />
  );
}

export function MediaDetail({ kind, ...data }: DetailProps & { kind: Exclude<MediaKind, "collection"> }) {
  const Detail = views[kind];
  return <Detail {...data} />;
}
