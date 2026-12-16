import { CheckIcon, MagnifyingGlassIcon, PlayIcon } from "@phosphor-icons/react";
import { useState } from "react";
import type { SeriesEpisode } from "../api/series";
import type { MediaKind } from "../media/core/types";
import { resolveArtwork } from "../media/hooks/useMediaArtwork";
import { watched } from "../lib/progress";
import { join } from "../lib/path";
import { Select } from "./Select";

const pageSize = 12;
const filters = ["全部", "未看完", "缺集"] as const;

export function CinemaEpisodes({ episodes, dir, current, canFind, backdrop, mediaKind = "series", unit = "集", role = "episode", onFind, onPlay }: {
  episodes: SeriesEpisode[];
  dir: string;
  current?: string;
  canFind: boolean;
  backdrop?: string;
  mediaKind?: MediaKind;
  unit?: "期" | "集";
  role?: "issue" | "episode";
  onFind: (number: number) => void;
  onPlay: (file: string) => void;
}) {
  const [filter, setFilter] = useState<typeof filters[number]>("全部");
  const [page, setPage] = useState<number | null>(null);
  const today = new Date().toISOString().slice(0, 10);
  const rows = episodes.map(ep => ({
    ep, seen: ep.file ? watched(join(dir, ep.file)) : 0,
    upcoming: !ep.file && !!ep.air && ep.air > today,
  }));
  const groups = {
    全部: rows,
    未看完: rows.filter(row => row.ep.file && row.seen < 1),
    缺集: rows.filter(row => !row.ep.file && !row.upcoming),
  };
  const results = groups[filter];
  const pages = Math.ceil(results.length / pageSize);
  const selected = current ? results.findIndex(row => row.ep.file === current) : -1;
  const index = Math.max(0, Math.min(pages - 1, page ?? Math.floor(selected / pageSize)));

  return (
    <section aria-label={unit === "期" ? "节目列表" : "剧集列表"} className="space-y-3">
      <div className="episode-tools flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5">
          <h3>{"选" + unit}</h3>
          {pages > 1 && (
            <Select
              variant="pill"
              label={unit + "数范围"}
              value={String(index)}
              width={168}
              className="h-9 rounded-[10px] bg-surface px-3 text-[13px] font-medium text-ink hairline"
              onChange={v => setPage(Number(v))}
              options={Array.from({ length: pages }, (_, i) => [
                String(i),
                `第 ${results[i * pageSize].ep.episode} - ${results[Math.min((i + 1) * pageSize, results.length) - 1].ep.episode} ${unit}`,
              ] as const)}
            />
          )}
        </div>
        <div role="group" aria-label={unit === "期" ? "节目筛选" : "剧集筛选"} className="flex gap-1 rounded-[11px] bg-surface p-1 hairline sm:ml-auto">
          {filters.map(label => (
            <button key={label} type="button" aria-pressed={filter === label}
              onClick={() => { setFilter(label); setPage(null); }}
              className="h-8 rounded-[8px] px-3 text-[13px] text-muted transition-colors touch:h-10 aria-pressed:bg-raised aria-pressed:font-medium aria-pressed:text-ink aria-pressed:shadow-xs">
              {label === "缺集" ? "缺" + unit : label} <span className="tabular">{groups[label].length}</span>
            </button>
          ))}
        </div>
      </div>
      {!results.length && <p role="status" className="py-5 text-center text-sm text-muted">
        {filter === "缺集" ? "本季暂无缺" + unit : "没有未看完的已入库内容"}
      </p>}
      <div key={filter + index} className="episode-grid grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {results.slice(index * pageSize, (index + 1) * pageSize).map(({ ep, seen, upcoming }, i) => {
          const search = !ep.file && !upcoming && canFind;
          const active = !!ep.file && ep.file === current;
          const art = resolveArtwork({
            mediaKind,
            role,
            episodeStill: ep.still,
            issueStill: ep.still,
            seriesBackdrop: backdrop,
            showBackdrop: backdrop,
          });
          const thumbSrc = art.src;
          return (
            <button key={ep.file || [ep.episode, ep.air, ep.name].join(":")} type="button" disabled={!ep.file && !search}
              style={{ animationDelay: i * 24 + "ms" }} aria-current={active || undefined}
              className="episode-row group flex min-w-0 items-center gap-3 rounded-[14px] bg-surface p-2 text-left hairline transition-colors hover:bg-[var(--hover)] disabled:opacity-65"
              onClick={() => ep.file ? onPlay(ep.file) : search && onFind(ep.episode)}>
              <span className="relative grid aspect-video w-24 shrink-0 place-items-center overflow-hidden rounded-[9px] bg-stage text-base font-semibold text-white tabular sm:w-26">
                {String(ep.episode).padStart(2, "0")}
                {thumbSrc && <img className={`absolute inset-0 size-full object-cover transition-transform duration-300 group-hover:scale-105 ${art.kind === "backdrop" ? "opacity-55" : ""}`} src={thumbSrc} alt="" loading="lazy" onError={e => { e.currentTarget.hidden = true; }} />}
                {thumbSrc && (
                  <span className="absolute bottom-1 left-1 rounded-[5px] bg-black/68 px-1.5 py-px font-mono text-[10.5px] font-semibold text-white backdrop-blur-sm tabular">
                    {String(ep.episode).padStart(2, "0")}
                  </span>
                )}
                {ep.file && (
                  <span className={`absolute inset-0 grid place-items-center bg-black/30 transition-opacity ${active ? "opacity-100" : "opacity-0 group-hover:opacity-100"}`}>
                    <span className={`grid size-7 place-items-center rounded-full ${active ? "bg-accent text-accent-ink" : "bg-black/60 text-white backdrop-blur-sm"}`}>
                      <PlayIcon size={12} weight="fill" className="translate-x-px" />
                    </span>
                  </span>
                )}
                {seen > 0 && <span className="absolute inset-x-0 bottom-0 h-1 origin-left bg-accent" style={{ transform: "scaleX(" + Math.min(1, seen) + ")" }} />}
              </span>
              <span className="min-w-0 flex-1">
                <span className={`block truncate text-[14px] font-medium ${active ? "text-accent-text" : "text-ink"}`}>{ep.name || "第 " + ep.episode + " " + unit}</span>
                <span className="mt-1 flex items-center gap-2 text-[12.5px] text-muted tabular">
                  {ep.name && <span>第 {ep.episode} {unit}</span>}
                  {ep.file ? seen >= 1 ? "已看完" : seen > 0 ? Math.round(seen * 100) + "%" : ep.runtime ? ep.runtime + " 分钟" : "未看"
                    : upcoming ? ep.air + " 播出" : search ? "找本" + unit : "未下载"}
                </span>
              </span>
              <span className="mr-1.5 shrink-0 text-muted group-aria-current:text-accent-text">
                {ep.file ? seen >= 1 ? <CheckIcon size={15} weight="bold" /> : null : search ? <MagnifyingGlassIcon size={15} /> : null}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
