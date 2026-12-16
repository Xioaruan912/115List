import type { DetailProps } from "../core/detail";
import { Episodes, FileVersions } from "../shared/PlaybackOptions";

export function AnimeDetail(data: DetailProps) {
  return data.format === "movie"
    ? <FileVersions {...data} />
    : <Episodes data={data} kind="anime" />;
}
