import type { DetailProps } from "../core/detail";
import { Episodes, FileVersions } from "../shared/PlaybackOptions";

export function DocumentaryDetail(data: DetailProps) {
  return data.format === "movie"
    ? <FileVersions {...data} />
    : <Episodes data={data} kind="documentary" />;
}
