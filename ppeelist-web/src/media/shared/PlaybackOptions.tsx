import { CinemaEpisodes } from "../../components/CinemaEpisodes";
import { join } from "../../lib/path";
import type { DetailProps } from "../core/detail";
import type { MediaKind } from "../core/types";
import { VersionList } from "./VersionList";
import { extractTags } from "./versions";

export function FileVersions({ dir, files, videos, current, onSelect, onPlay }: DetailProps) {
  if (files.length < 2) return null;
  return <VersionList
    versions={videos.map(v => ({ path: join(dir, v.name), name: v.name, tags: extractTags(v.name), size: v.size }))}
    selectedPath={current ? join(dir, current) : undefined}
    onSelect={version => onSelect(version.path)}
    onPlay={version => onPlay(version.name)}
  />;
}

export function Episodes({ data, kind, unit = "集", role = "episode", activeSeason, onFindSeason }: {
  data: DetailProps;
  kind: MediaKind;
  unit?: "集" | "期";
  role?: "episode" | "issue";
  activeSeason?: number;
  onFindSeason?: (season: number) => void;
}) {
  if (!data.episodes.length) return null;
  return <CinemaEpisodes key={data.dir} episodes={data.episodes} dir={data.dir}
    current={data.current} canFind={data.canFind} backdrop={data.backdrop} mediaKind={kind}
    unit={unit} role={role} activeSeason={activeSeason}
    onSelectFile={data.onSelect} onFindSeason={onFindSeason}
    onPlay={data.onPlay} onFind={data.onFind} />;
}
