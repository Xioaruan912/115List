import { BookmarkSimpleIcon, DiscIcon, FilmStripIcon, MonitorPlayIcon, PlayIcon, XIcon } from "@phosphor-icons/react";
import { useSyncExternalStore } from "react";
import { formatBytes } from "../../lib/format";
import {
  listDirectoryOrdinaryBookmarks,
  removeOrdinaryBookmark,
  subscribeOrdinaryBookmarks,
} from "../../lib/ordinaryBookmarks";
import { join } from "../../lib/path";
import { formatClock, getProgress, watched } from "../../lib/progress";
import type { DetailProps } from "../core/detail";
import { VersionList, type VersionItem } from "../shared/VersionList";
import { partitionMovieDirectory } from "./movieFiles";
import { MovieFranchiseStrip } from "./MovieFranchiseStrip";

let bmTick = 0;
subscribeOrdinaryBookmarks(() => { bmTick++; });

export function MovieDetail(data: DetailProps) {
  useSyncExternalStore(subscribeOrdinaryBookmarks, () => bmTick);
  const mc = data.movieContext;
  const entries = data.rawEntries && data.rawEntries.length > 0
    ? data.rawEntries
    : data.videos.map(v => ({ name: v.name, is_dir: false, size: v.size }));
  const partition = partitionMovieDirectory(data.dir, entries);
  const selectedPath = data.current ? join(data.dir, data.current) : undefined;
  const currentIsIso = !!data.current && /\.iso$/i.test(data.current);
  const showDiscGuide = (currentIsIso || !!mc?.isBdmvStream) && !!mc?.onOpenExternal;

  // Build VersionItem list with watched ratios and cross-version proportional resume hints.
  const editionProgress = partition.editions.map(ed => {
    const partProgress = ed.parts.map(p => ({
      part: p,
      ratio: watched(p.path),
      entry: getProgress(p.path),
    }));
    const best = partProgress.find(x => x.ratio > 0 && x.ratio < 1)
      ?? partProgress.find(x => x.ratio >= 1);
    return {
      ed,
      partProgress,
      ratio: best ? best.ratio : 0,
      time: best?.entry?.time ?? 0,
    };
  });
  const activeSource = editionProgress.find(x => x.ratio > 0.01 && x.ratio < 1);

  const versionItems: VersionItem[] = editionProgress.map(({ ed, partProgress, ratio }) => ({
    path: ed.primaryPath,
    name: ed.primaryFile,
    tags: ed.tags,
    size: ed.totalSize,
    isIso: ed.isIso,
    watchedRatio: ratio,
    inheritFrom: ratio === 0 && activeSource && !ed.isIso
      ? { ratio: activeSource.ratio, fallbackTime: activeSource.time, sourceLabel: activeSource.ed.primaryFile }
      : undefined,
    parts: ed.parts.length > 1
      ? partProgress.map(({ part, ratio: pr }) => ({
          part: part.part,
          label: part.label,
          name: part.name,
          path: part.path,
          watchedRatio: pr,
        }))
      : undefined,
  }));

  const dirBookmarks = listDirectoryOrdinaryBookmarks(data.dir);

  return (
    <div className="space-y-5">
      {showDiscGuide && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] bg-surface px-4 py-3 hairline">
          <div className="flex min-w-0 items-center gap-2.5">
            <DiscIcon size={18} className="shrink-0 text-accent-text" />
            <div className="min-w-0">
              <p className="text-[13.5px] font-medium text-ink">
                {mc?.isBdmvStream ? "已定位蓝光 BDMV 主正片流" : "蓝光 ISO 原盘镜像"}
              </p>
              <p className="truncate text-[12.5px] text-muted">
                {currentIsIso ? "网页端对原盘导航兼容性有限，推荐使用 Infuse / VidHub / IINA 外部播放器" : "若网页端解码音轨异常，可一键切至外部播放器直连播放"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={mc!.onOpenExternal}
            className="btn btn-line h-10 shrink-0 px-3.5 text-[13px] font-medium"
          >
            <MonitorPlayIcon size={15} />外部播放器打开
          </button>
        </div>
      )}

      <VersionList
        versions={versionItems}
        selectedPath={selectedPath}
        onSelect={(version, partPath) => data.onSelect(partPath ?? version.path)}
        onPlay={(version, partFile) => data.onPlay(partFile ?? version.name)}
        onInheritPlay={mc?.onPlayProportional
          ? version => {
              if (!version.inheritFrom) return;
              mc.onPlayProportional!(version.name, version.inheritFrom.ratio, version.inheritFrom.fallbackTime);
            }
          : undefined}
      />

      {dirBookmarks.length > 0 && (
        <div className="space-y-2">
          <h3 className="flex items-center gap-1.5 text-[15px] font-semibold text-ink">
            <BookmarkSimpleIcon size={16} className="text-accent-text" />
            <span>精彩看点与片尾彩蛋</span>
          </h3>
          <div className="flex flex-wrap gap-2">
            {dirBookmarks.map(({ path, fileName, bookmark }) => (
              <div key={`${path}:${bookmark.id}`} className="inline-flex items-center overflow-hidden rounded-full bg-surface hairline">
                <button
                  type="button"
                  onClick={() => mc?.onPlayAtTime ? mc.onPlayAtTime(fileName, bookmark.time) : data.onPlay(fileName)}
                  className="inline-flex min-h-10 items-center gap-1.5 px-3.5 text-[13px] font-medium text-ink hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-text touch:min-h-11"
                >
                  <PlayIcon size={12} weight="fill" className="text-accent-text" />
                  <span>{bookmark.label}</span>
                  <span className="font-mono text-[12px] text-muted tabular">{formatClock(bookmark.time)}</span>
                </button>
                <button
                  type="button"
                  aria-label={`移除书签 ${bookmark.label}`}
                  onClick={() => removeOrdinaryBookmark(path, bookmark.id)}
                  className="grid size-10 place-items-center text-faint hover:bg-[var(--hover)] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-text touch:size-11"
                >
                  <XIcon size={13} />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {mc?.franchiseParts && mc.franchiseParts.length > 1 && (
        <MovieFranchiseStrip
          collectionName={mc.collectionName}
          parts={mc.franchiseParts}
          canFind={data.canFind}
          onSelectOwned={mc.onSwitchItem}
          onFindTitle={mc.onFindTitle}
        />
      )}

      {partition.extras.length > 0 && (
        <div className="space-y-2">
          <h3 className="flex items-center gap-1.5 text-[15px] font-semibold text-ink">
            <FilmStripIcon size={16} className="text-muted" />
            <span>花絮与特典 ({partition.extras.length})</span>
          </h3>
          <div className="divide-y divide-line rounded-[14px] bg-surface hairline">
            {partition.extras.map(extra => (
              <div key={extra.name} className="flex min-w-0 items-center justify-between gap-3 px-3.5 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13.5px] font-medium text-ink">{extra.name}</p>
                  {extra.size > 0 && (
                    <p className="mt-0.5 text-[12px] text-muted tabular">{formatBytes(extra.size)}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => data.onPlay(extra.name)}
                  className="btn btn-line h-9 shrink-0 px-3 text-[13px] touch:h-11"
                >
                  <PlayIcon size={13} weight="fill" />播放
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
