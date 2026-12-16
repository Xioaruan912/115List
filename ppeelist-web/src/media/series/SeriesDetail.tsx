import { FilmStripIcon, PlayIcon } from "@phosphor-icons/react";
import { formatBytes } from "../../lib/format";
import type { DetailProps } from "../core/detail";
import { Episodes } from "../shared/PlaybackOptions";
import { SeasonStrip } from "./SeasonStrip";
import { SeriesRelatedStrip } from "./SeriesRelatedStrip";

export function SeriesDetail(data: DetailProps) {
  const sc = data.seriesContext;
  const extras = sc?.extraFiles ?? [];
  return (
    <div className="space-y-5">
      {sc && sc.allSeasons.length > 0 && (
        <SeasonStrip
          allSeasons={sc.allSeasons}
          seasonsWithFolders={sc.seasonsWithFolders}
          seasonPaths={sc.seasonPaths}
          activeDir={sc.activeDir}
          activeSeason={sc.activeSeason}
          seriesPoster={sc.seriesPoster}
          canFind={data.canFind}
          onPickSeasonDir={sc.onPickSeasonDir}
          onPickVirtualSeason={sc.onPickVirtualSeason}
          onFindSeason={sc.onFindSeason}
        />
      )}

      <Episodes
        data={data}
        kind="series"
        activeSeason={sc?.activeSeason}
        onFindSeason={sc?.onFindSeason}
      />

      {extras.length > 0 && (
        <div className="space-y-2">
          <h3 className="flex items-center gap-1.5 text-[15px] font-semibold text-ink">
            <FilmStripIcon size={16} className="text-muted" />
            <span>本季花絮与特典 ({extras.length})</span>
          </h3>
          <div className="divide-y divide-line rounded-[14px] bg-surface hairline">
            {extras.map(extra => (
              <div key={extra.file} className="flex min-w-0 items-center justify-between gap-3 px-3.5 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13.5px] font-medium text-ink">{extra.file}</p>
                  {extra.size != null && extra.size > 0 && (
                    <p className="mt-0.5 text-[12px] text-muted tabular">{formatBytes(extra.size)}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => data.onPlay(extra.file)}
                  className="btn btn-line h-9 shrink-0 px-3 text-[13px] touch:h-11"
                >
                  <PlayIcon size={13} weight="fill" />播放
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {sc?.relatedSeries && sc.relatedSeries.length > 0 && (
        <SeriesRelatedStrip items={sc.relatedSeries} onSwitchItem={sc.onSwitchItem} />
      )}
    </div>
  );
}
