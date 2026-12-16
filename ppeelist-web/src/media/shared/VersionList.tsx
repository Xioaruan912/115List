import { CheckIcon, PlayIcon } from "@phosphor-icons/react";
import { formatBytes } from "../../lib/format";

export interface VersionItem {
  path: string;
  name: string;
  tags: string[];
  size?: number;
}

export function VersionList({
  versions,
  selectedPath,
  onSelect,
  onPlay,
}: {
  versions: VersionItem[];
  selectedPath?: string;
  onSelect: (version: VersionItem) => void;
  onPlay?: (version: VersionItem) => void;
}) {
  if (versions.length <= 1) return null;
  return (
    <div className="space-y-2">
      <h3 className="text-[15px] font-semibold text-ink">选择版本</h3>
      <div className="divide-y divide-line rounded-[14px] bg-surface hairline">
        {versions.map(v => {
          const active = v.path === selectedPath;
          return (
            <div key={v.path || v.name} className="flex min-w-0 items-center gap-2 pr-3">
              <button
                type="button"
                aria-pressed={active}
                onClick={() => onSelect(v)}
                className="flex min-h-12 min-w-0 flex-1 items-center gap-3 rounded-xl px-3 py-3 text-left focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-text hover:bg-[var(--hover)]"
              >
                <span className={active ? "version-dot selected" : "version-dot"}>
                  {active && <CheckIcon size={13} weight="bold" />}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-balance break-all text-[14.5px] font-medium text-ink">{v.name}</p>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-[13px] text-muted tabular">
                    {v.size != null && <span>{formatBytes(v.size)}</span>}
                    {v.tags.map(t => (
                      <span key={t} className="rounded-[6px] bg-accent-soft px-2 py-0.5 text-[12px] font-medium text-accent-text">{t}</span>
                    ))}
                  </div>
                </div>
              </button>
              {onPlay && (
                <button
                  type="button"
                  className="btn btn-line h-11 shrink-0 px-3 text-sm"
                  aria-label={"播放 " + v.name}
                  onClick={() => onPlay(v)}
                >
                  <PlayIcon size={14} weight="fill" />播放
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
