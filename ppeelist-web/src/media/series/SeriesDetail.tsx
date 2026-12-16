import type { DetailProps } from "../core/detail";
import { Episodes } from "../shared/PlaybackOptions";

export function SeriesDetail(data: DetailProps) {
  return <Episodes data={data} kind="series" />;
}
