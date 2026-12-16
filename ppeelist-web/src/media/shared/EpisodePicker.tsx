import type { SeriesEpisode, SeriesSeason } from "../../api/series";
import { Select } from "../../components/Select";
import { cnNumeral } from "../../components/SeriesPanel";
import { join } from "../../lib/path";
import { watched } from "../../lib/progress";

export function EpisodePicker({ seasons, seriesDir, seasonPaths, setPickedSeasonDir, setSelection,
  primaryVideoName, playbackPath, files, singleFile, playableEpisodes, unit }: {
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
  return (
    <div className="flex flex-wrap items-center gap-2">
      {seasons.length > 0 && (
        <Select
          tone="stage"
          label="选择季"
          heading="切换剧季"
          value={seriesDir}
          width={210}
          className="h-10 min-w-[126px] shrink-0 px-3.5 text-[13.5px] font-medium sm:w-40"
          onChange={val => { setPickedSeasonDir(val); setSelection(""); }}
          options={seasons.map((season, i) => ({
            value: seasonPaths[i],
            label: season.season ? `第${cnNumeral(season.season)}季` : "特别篇",
            hint: season.episodes ? `${season.episodes} ${unit}` : undefined,
          }))}
        />
      )}
      {primaryVideoName && (
        <Select
          tone="stage"
          label={`选择${unit}数`}
          heading={`快速选${unit}`}
          value={playbackPath}
          width={320}
          className="h-10 min-w-[180px] flex-1 px-3.5 text-[13.5px] sm:max-w-md"
          onChange={val => setSelection(val)}
          options={files.map((file, i) => {
            const ep = singleFile ? undefined : playableEpisodes[i];
            const p = join(seriesDir, file);
            const seen = watched(p);
            return {
              value: p,
              label: ep ? `第 ${ep.episode} ${unit}${ep.name ? " · " + ep.name : ""}` : file,
              hint: seen >= 1 ? "已看完" : seen > 0 ? `${Math.round(seen * 100)}%` : undefined,
            };
          })}
        />
      )}
    </div>
  );
}
