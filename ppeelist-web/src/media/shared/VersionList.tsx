import { CheckIcon, PlayIcon } from "@phosphor-icons/react";
import { formatBytes } from "../../lib/format";

export interface VersionPartItem {
  part: number;
  label: string;
  name: string;
  path: string;
  watchedRatio?: number;
}

export interface VersionItem {
  path: string;
  name: string;
  tags: string[];
  size?: number;
  isIso?: boolean;
  watchedRatio?: number;
  inheritFrom?: { ratio: number; fallbackTime: number; sourceLabel: string };
  parts?: VersionPartItem[];
}

export function VersionList({
  versions,
  selectedPath,
  onSelect,
  onPlay,
  onInheritPlay,
}: {
  versions: VersionItem[];
  selectedPath?: string;
  onSelect: (version: VersionItem, partPath?: string) => void;
  onPlay?: (version: VersionItem, partFile?: string) => void;
  onInheritPlay?: (version: VersionItem) => void;
}) {
  if (versions.length <= 1 && !versions.some(v => (v.parts?.length ?? 0) > 1)) return null;
  return (
    <div className="space-y-2">
      <h3 className="text-[15px] font-semibold text-ink">选择版本</h3>
      <div className="divide-y divide-line rounded-[14px] bg-surface hairline">
        {versions.map(v => {
          const partHit = v.parts?.find(p => p.path === selectedPath);
          const active = v.path === selectedPath || !!partHit;
          const playFile = partHit?.name ?? v.name;
          const seenPct = v.watchedRatio && v.watchedRatio > 0 ? Math.round(v.watchedRatio * 100) : 0;
          const inheritPct = v.inheritFrom && v.inheritFrom.ratio > 0 ? Math.round(v.inheritFrom.ratio * 100) : 0;

          return (
            <div key={v.path || v.name} className="space-y-2 py-2.5 pr-3">
              <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
                <button
                  type="button"
                  aria-pressed={active}
                  onClick={() => onSelect(v)}
                  className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-xl px-3 py-1.5 text-left focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-text hover:bg-[var(--hover)]"
                >
                  <span className={active ? "version-dot selected" : "version-dot"}>
                    {active && <CheckIcon size={13} weight="bold" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-balance break-all text-[14.5px] font-medium text-ink">{v.name}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[13px] text-muted tabular">
                      {v.size != null && v.size > 0 && <span>{formatBytes(v.size)}</span>}
                      {seenPct >= 100 ? (
                        <span className="rounded-[6px] bg-[var(--hover)] px-2 py-0.5 text-[12px] font-medium text-ink hairline">已看完</span>
                      ) : seenPct > 0 ? (
                        <span className="rounded-[6px] bg-accent-soft px-2 py-0.5 text-[12px] font-medium text-accent-text">已看 {seenPct}%</span>
                      ) : null}
                      {v.tags.map(t => (
                        <span key={t} className="rounded-[6px] bg-accent-soft px-2 py-0.5 text-[12px] font-medium text-accent-text">{t}</span>
                      ))}
                    </div>
                  </div>
                </button>
                <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5 pl-11 sm:pl-0">
                  {seenPct === 0 && inheritPct > 0 && inheritPct < 100 && v.inheritFrom && onInheritPlay && !v.isIso && (
                    <button
                      type="button"
                      className="btn btn-line h-11 shrink-0 px-3 text-[13px] text-accent-text"
                      title={`按「${v.inheritFrom.sourceLabel}」进度续播`}
                      onClick={() => onInheritPlay(v)}
                    >
                      按 {inheritPct}% 续播
                    </button>
                  )}
                  {onPlay && (
                    <button
                      type="button"
                      className="btn btn-line h-11 shrink-0 px-3 text-sm"
                      aria-label={"播放 " + playFile}
                      onClick={() => onPlay(v, playFile)}
                    >
                      <PlayIcon size={14} weight="fill" />播放
                    </button>
                  )}
                </div>
              </div>

              {v.parts && v.parts.length > 1 && (
                <div className="flex flex-wrap items-center gap-1.5 pl-11" role="group" aria-label="分卷选碟">
                  {v.parts.map(p => {
                    const partActive = p.path === selectedPath || (!partHit && p.part === v.parts![0].part && active);
                    const partPct = p.watchedRatio && p.watchedRatio > 0 ? Math.round(p.watchedRatio * 100) : 0;
                    return (
                      <button
                        key={p.path}
                        type="button"
                        aria-pressed={partActive}
                        onClick={() => onSelect(v, p.path)}
                        className={`inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-text touch:min-h-11 ${
                          partActive ? "bg-accent text-accent-ink" : "bg-[var(--hover)] text-ink hover:bg-raised hairline"
                        }`}
                      >
                        <span>{p.label}</span>
                        {partPct > 0 && partPct < 100 && <span className="font-mono text-[12px] opacity-80 tabular">{partPct}%</span>}
                        {partPct >= 100 && <CheckIcon size={11} weight="bold" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
