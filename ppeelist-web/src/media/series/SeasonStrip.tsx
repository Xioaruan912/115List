import { CheckIcon, FilmSlateIcon, MagnetIcon } from "@phosphor-icons/react";
import { posterSrc } from "../../api/posters";
import type { SeriesSeason } from "../../api/series";
import { cnNumeral } from "../../components/SeriesPanel";
import { join } from "../../lib/path";
import { countCompletedInDir } from "../../lib/progress";

export function SeasonStrip({
  allSeasons,
  seasonsWithFolders,
  seasonPaths,
  activeDir,
  activeSeason,
  seriesPoster,
  canFind,
  onPickSeasonDir,
  onPickVirtualSeason,
  onFindSeason,
}: {
  allSeasons: SeriesSeason[];
  seasonsWithFolders: SeriesSeason[];
  seasonPaths: string[];
  activeDir: string;
  activeSeason?: number;
  seriesPoster?: string;
  canFind?: boolean;
  onPickSeasonDir?: (dir: string) => void;
  onPickVirtualSeason?: (season: number) => void;
  onFindSeason?: (season: number) => void;
}) {
  const today = new Date().toISOString().slice(0, 10);
  const visible = allSeasons.filter(s => s.season > 0 || !!s.folder || !!s.virtual);
  if (visible.length <= 1) return null;

  const ownedCount = visible.filter(s => !!s.folder || !!s.virtual).length;

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[15px] font-semibold text-ink">分季总览</h3>
        <span className="text-[12.5px] text-muted tabular">已入库 {ownedCount}/{visible.length} 季</span>
      </div>
      <div className="flex gap-3 overflow-x-auto pb-1 [scrollbar-width:none]">
        {visible.map(season => {
          const folderIdx = seasonsWithFolders.findIndex(x => x.season === season.season && x.folder === season.folder);
          const seasonDir = folderIdx >= 0 ? seasonPaths[folderIdx] : undefined;
          const owned = !!seasonDir || !!season.virtual;
          const isCurrent = activeSeason !== undefined && activeSeason === season.season;
          const label = season.season > 0 ? `第${cnNumeral(season.season)}季` : "特别篇";
          const aired = !season.air || season.air <= today;
          const findable = !owned && aired && season.season > 0 && !!canFind && !!onFindSeason;
          const clickable = (owned && !isCurrent && (!!(seasonDir && onPickSeasonDir) || !!(season.virtual && onPickVirtualSeason))) || findable;

          const doneCount = seasonDir ? countCompletedInDir(seasonDir) : 0;
          const totalEps = season.episodes || 0;
          const ratio = totalEps > 0 && doneCount > 0 ? Math.min(1, doneCount / totalEps) : 0;
          const art = season.poster || seriesPoster;

          const ariaLabel = isCurrent
            ? `当前：${label}`
            : owned
              ? `切换至${label}`
              : findable
                ? `搜索${label}整季资源`
                : label;

          return (
            <button
              key={`${season.season}-${season.folder ?? "virtual"}`}
              type="button"
              aria-label={ariaLabel}
              disabled={!clickable}
              onClick={() => {
                if (owned && !isCurrent) {
                  if (seasonDir && onPickSeasonDir) onPickSeasonDir(seasonDir);
                  else if (season.virtual && onPickVirtualSeason) onPickVirtualSeason(season.season);
                } else if (findable) {
                  onFindSeason!(season.season);
                }
              }}
              className={`group/sn w-[104px] shrink-0 rounded-[10px] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                isCurrent ? "" : owned ? "hover:opacity-95" : "opacity-65 enabled:hover:opacity-95"
              }`}
            >
              <div
                className={`relative aspect-[2/3] overflow-hidden rounded-[10px] bg-surface transition-transform duration-300 [@media(hover:hover)]:group-enabled/sn:group-hover/sn:-translate-y-0.5 ${
                  isCurrent ? "ring-2 ring-accent" : "hairline"
                }`}
              >
                {art ? (
                  <img src={posterSrc(art, "w185")} alt="" loading="lazy" className="size-full object-cover" />
                ) : (
                  <span className="grid size-full place-items-center text-faint"><FilmSlateIcon size={22} /></span>
                )}
                {isCurrent && (
                  <span className="absolute left-1.5 top-1.5 rounded-full bg-accent px-2 py-0.5 text-[12px] font-semibold text-accent-ink">
                    当前
                  </span>
                )}
                {owned && ratio >= 1 && (
                  <span className="absolute right-1.5 top-1.5 grid size-5 place-items-center rounded-full bg-accent text-accent-ink">
                    <CheckIcon size={11} weight="bold" />
                  </span>
                )}
                {!owned && (
                  <span className="absolute inset-x-1.5 bottom-1.5 flex items-center justify-center gap-1 rounded-full bg-black/75 px-2 py-0.5 text-[12px] font-medium text-white backdrop-blur-md">
                    {findable ? <><MagnetIcon size={11} />搜整季</> : aired ? "未入库" : season.air ? season.air.slice(0, 7) : "待播"}
                  </span>
                )}
                {owned && ratio > 0 && ratio < 1 && (
                  <span className="absolute inset-x-0 bottom-0 h-1 bg-black/45">
                    <span className="block h-full origin-left bg-accent" style={{ transform: `scaleX(${ratio})` }} />
                  </span>
                )}
              </div>
              <p className={`mt-1.5 truncate text-[12.5px] font-medium ${isCurrent ? "text-accent-text" : "text-ink"}`}>
                {label}
              </p>
              <p className="mt-0.5 text-[12px] text-muted tabular">
                {totalEps > 0 ? `${totalEps} 集` : owned ? "已入库" : join(activeDir, "") ? "待更新" : ""}
              </p>
            </button>
          );
        })}
      </div>
    </div>
  );
}
