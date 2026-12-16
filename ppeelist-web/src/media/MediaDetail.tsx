import { AnimeDetail } from "./anime/AnimeDetail";
import type { DetailProps } from "./core/detail";
import type { MediaKind } from "./core/types";
import { DocumentaryDetail } from "./documentary/DocumentaryDetail";
import { MovieDetail } from "./movie/MovieDetail";
import { SeriesDetail } from "./series/SeriesDetail";
import { VarietyDetail } from "./variety/VarietyDetail";

const views = {
  movie: MovieDetail,
  series: SeriesDetail,
  documentary: DocumentaryDetail,
  anime: AnimeDetail,
  variety: VarietyDetail,
};

export function MediaDetail({ kind, ...data }: DetailProps & { kind: Exclude<MediaKind, "collection"> }) {
  const Detail = views[kind];
  return <Detail {...data} />;
}
