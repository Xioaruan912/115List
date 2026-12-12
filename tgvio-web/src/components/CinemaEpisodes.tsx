import { CheckIcon, MagnifyingGlassIcon, PlayIcon } from "@phosphor-icons/react";
import { useState } from "react";
import type { SeriesEpisode } from "../api/series";
import { watched } from "../lib/progress";
import { join } from "../lib/path";

const pageSize = 12;
const filters = ["全部", "未看完", "缺集"] as const;

export function CinemaEpisodes({ episodes, dir, current, canFind, onFind, onPlay }: {
  episodes: SeriesEpisode[];
  dir: string;
  current?: string;
  canFind: boolean;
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
    <section aria-label="剧集列表" className="space-y-3">
      <div className="episode-tools flex flex-wrap items-center justify-between gap-2">
        <h3>选集</h3>
        {pages > 1 && <select aria-label="集数范围" className="h-11 rounded-lg bg-surface px-2 hairline"
          value={index} onChange={e => setPage(Number(e.target.value))}>
          {Array.from({ length: pages }, (_, i) => (
            <option key={i} value={i}>第 {results[i * pageSize].ep.episode} – {results[Math.min((i+1)*pageSize, results.length)-1].ep.episode} 集</option>
          ))}
        </select>}
        <div role="group" aria-label="剧集筛选" className="flex gap-1 rounded-xl bg-surface p-1 sm:ml-auto">
          {filters.map(label => (
            <button key={label} type="button" aria-pressed={filter === label}
              onClick={() => { setFilter(label); setPage(null); }}
              className="h-11 rounded-lg px-3 text-sm text-muted transition-colors aria-pressed:bg-raised aria-pressed:text-ink aria-pressed:shadow-sm">
              {label} <span className="tabular">{groups[label].length}</span>
            </button>
          ))}
        </div>
      </div>
      {!results.length && <p role="status" className="py-5 text-center text-sm text-muted">
        {filter === "缺集" ? "本季暂无缺集" : "没有未看完的已入库剧集"}
      </p>}
      <div key={filter + index} className="episode-grid grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {results.slice(index * pageSize, (index + 1) * pageSize).map(({ ep, seen, upcoming }, i) => {
          const search = !ep.file && !upcoming && canFind;
          const active = !!ep.file && ep.file === current;
          return (
            <button key={ep.episode} type="button" disabled={!ep.file && !search}
              style={{ animationDelay: i * 24 + "ms" }} aria-current={active || undefined}
              className="episode-row group flex min-w-0 items-center gap-3 rounded-xl bg-surface p-2 text-left transition-colors hover:bg-[var(--hover)] disabled:opacity-65"
              onClick={() => ep.file ? onPlay(ep.file) : search && onFind(ep.episode)}>
              <span className="relative grid h-14 w-20 shrink-0 place-items-center overflow-hidden rounded-lg bg-stage text-xl font-semibold text-white tabular">
                {String(ep.episode).padStart(2, "0")}
                {ep.still && <img className="absolute inset-0 size-full object-cover" src={ep.still} alt="" loading="lazy" onError={e => { e.currentTarget.hidden = true; }} />}
                {seen > 0 && <span className="absolute inset-x-0 bottom-0 h-1 origin-left bg-accent" style={{ transform: "scaleX(" + Math.min(1, seen) + ")" }} />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{ep.name || "第 " + ep.episode + " 集"}</span>
                <span className="mt-1 flex items-center gap-2 text-[13px] text-muted">
                  {ep.name && <span>第 {ep.episode} 集</span>}
                  {ep.file ? seen >= 1 ? "已看完" : seen > 0 ? Math.round(seen * 100) + "%" : ep.runtime ? ep.runtime + " 分钟" : "未看"
                    : upcoming ? ep.air + " 播出" : search ? "找本集" : "未下载"}
                </span>
              </span>
              <span className="mr-2 text-muted group-aria-current:text-accent-text">
                {ep.file ? seen >= 1 ? <CheckIcon /> : <PlayIcon weight="fill" /> : search ? <MagnifyingGlassIcon /> : null}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
