import type { DetailProps } from "../core/detail";
import { FileVersions } from "../shared/PlaybackOptions";

export function MovieDetail(data: DetailProps) {
  return <FileVersions {...data} />;
}
