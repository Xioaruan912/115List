import { aired } from "../media/services/airDate";
import { CheckIcon, EyeIcon, EyeSlashIcon, MagnifyingGlassIcon, MagnetIcon, PlayIcon, StarIcon } from "@phosphor-icons/react";
import { motion } from "motion/react";
import { useState, useSyncExternalStore } from "react";
import type { SeriesEpisode } from "../api/series";
import type { MediaKind } from "../media/core/types";
import { resolveArtwork } from "../media/hooks/useMediaArtwork";
import { extractTags } from "../media/shared/versions";
import { spring } from "../lib/motion";
import { clearProgress, markPathsWatched, subscribeProgress, watched } from "../lib/progress";
import { join } from "../lib/path";
import { useToasts } from "../stores/toast";
import { Select } from "./Select";

const pageSize = 12;
const filters = ["全部", "未看完", "缺集"] as const;
const SPOILER_KEY = "ppeelist:episode-spoiler-guard";

let progressTick = 0;
subscribeProgress(() => { progressTick++; });

function loadSpoilerGuard(): boolean {
  try { return localStorage.getItem(SPOILER_KEY) === "1"; } catch { return false; }
}

export function CinemaEpisodes({ episodes, dir, current, canFind, backdrop, mediaKind = "series", unit = "集", role = "episode", activeSeason, onSelectFile, onFindSeason, onFind, onPlay }: {
  episodes: SeriesEpisode[];
  dir: string;
  current?: string;
  canFind: boolean;
  backdrop?: string;
  mediaKind?: MediaKind;
  unit?: "期" | "集";
  role?: "issue" | "episode";
  activeSeason?: number;
  onSelectFile?: (path: string) => void;
  onFindSeason?: (season: number) => void;
  onFind: (number: number) => void;
  onPlay: (file: string) => void;
}) {
  useSyncExternalStore(subscribeProgress, () => progressTick);
  const [filter, setFilter] = useState<typeof filters[number]>("全部");
  const [page, setPage] = useState<number | null>(null);
  const [spoilerGuard, setSpoilerGuard] = useState<boolean>(loadSpoilerGuard);
  const [showOverview, setShowOverview] = useState(false);
  const hasOverview = episodes.some(ep => !!ep.overview?.trim());

  const toggleSpoilerGuard = () => {
    setSpoilerGuard(prev => {
      const next = !prev;
      try { localStorage.setItem(SPOILER_KEY, next ? "1" : "0"); } catch { /* ignore */ }
      return next;
    });
  };

  const today = new Date().toISOString().slice(0, 10);
  const rows = episodes.map(ep => ({
    ep,
    seen: ep.file ? watched(join(dir, ep.file)) : 0,
    upcoming: !ep.file && !!ep.air && ep.air > today,
  }));
  const groups = {
    全部: rows,
    未看完: rows.filter(row => row.ep.file && row.seen < 1),
    缺集: rows.filter(row => !row.ep.file && activeSeason !== 0 && aired(row.ep.air, today)),
  };
  const results = groups[filter];
  const pages = Math.ceil(results.length / pageSize);
  const selected = current ? results.findIndex(row => row.ep.file === current) : -1;
  const index = Math.max(0, Math.min(pages - 1, page ?? Math.floor(selected / pageSize)));

  const playableRows = rows.filter(r => !!r.ep.file);
  const allPlayablePaths = Array.from(new Set(playableRows.map(r => join(dir, r.ep.file!))));
  const hasUnwatched = playableRows.some(r => r.seen < 1);
  const hasWatched = playableRows.some(r => r.seen > 0);

  const markSeasonWatched = () => {
    if (!allPlayablePaths.length) return;
    const undo = markPathsWatched(allPlayablePaths);
    useToasts.getState().push({ tone: "success", title: "已将本季标为已看", action: { label: "撤销", run: undo } }, 6000);
  };

  const resetSeasonProgress = () => {
    if (!allPlayablePaths.length) return;
    const undo = clearProgress(allPlayablePaths);
    useToasts.getState().push({ tone: "info", title: "已重置本季观看进度", action: { label: "撤销", run: undo } }, 6000);
  };

  const markUpToEpisode = (epNum: number) => {
    const paths = Array.from(new Set(
      playableRows.filter(r => r.ep.episode <= epNum).map(r => join(dir, r.ep.file!)),
    ));
    if (!paths.length) return;
    const undo = markPathsWatched(paths);
    useToasts.getState().push({
      tone: "success",
      title: `已标记看到第 ${epNum} ${unit}`,
      action: { label: "撤销", run: undo },
    }, 6000);
  };

  return (
    <section aria-label={unit === "期" ? "节目列表" : "剧集列表"} className="space-y-3">
      <div className="episode-tools flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <h3>{"选" + unit}</h3>
          {pages > 1 && (
            <Select
              variant="pill"
              label={unit + "数范围"}
              heading={"切换" + unit + "数区间"}
              value={String(index)}
              width={184}
              className="h-8 rounded-full bg-surface px-3 text-[12.5px] font-medium text-ink hairline touch:h-11"
              onChange={v => setPage(Number(v))}
              options={Array.from({ length: pages }, (_, i) => [
                String(i),
                `第 ${results[i * pageSize].ep.episode} - ${results[Math.min((i + 1) * pageSize, results.length) - 1].ep.episode} ${unit}`,
              ] as const)}
            />
          )}
          <button
            type="button"
            aria-pressed={spoilerGuard}
            onClick={toggleSpoilerGuard}
            className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] transition-colors touch:h-11 ${
              spoilerGuard ? "bg-accent font-medium text-accent-ink" : "text-muted hairline hover:bg-[var(--hover)] hover:text-ink"
            }`}
            title="开启后模糊未看单集剧照并隐藏剧透简介"
          >
            {spoilerGuard ? <EyeSlashIcon size={13} /> : <EyeIcon size={13} />}
            <span>防剧透</span>
          </button>
          {hasOverview && (
            <button
              type="button"
              aria-pressed={showOverview}
              onClick={() => setShowOverview(v => !v)}
              className={`inline-flex h-8 items-center gap-1 rounded-full px-3 text-[12.5px] transition-colors touch:h-11 ${
                showOverview ? "bg-accent-soft font-medium text-accent-text" : "text-muted hairline hover:bg-[var(--hover)] hover:text-ink"
              }`}
              title="显示或收起单集剧情简介"
            >
              <span>简介</span>
            </button>
          )}
          {playableRows.length > 0 && (
            hasUnwatched ? (
              <button
                type="button"
                onClick={markSeasonWatched}
                className="inline-flex h-8 items-center gap-1 rounded-full px-3 text-[12.5px] text-muted hairline transition-colors hover:bg-[var(--hover)] hover:text-ink touch:h-11"
              >
                <CheckIcon size={13} />
                <span>标记本季已看</span>
              </button>
            ) : hasWatched ? (
              <button
                type="button"
                onClick={resetSeasonProgress}
                className="inline-flex h-8 items-center gap-1 rounded-full px-3 text-[12.5px] text-muted hairline transition-colors hover:bg-[var(--hover)] hover:text-ink touch:h-11"
              >
                <span>重置本季</span>
              </button>
            ) : null
          )}
          {groups.缺集.length > 0 && canFind && onFindSeason && (activeSeason ?? 0) > 0 && (
            <button
              type="button"
              onClick={() => onFindSeason(activeSeason!)}
              className="inline-flex h-8 items-center gap-1 rounded-full px-3 text-[12.5px] text-accent-text hairline transition-colors hover:bg-[var(--hover)] touch:h-11"
            >
              <MagnetIcon size={13} />
              <span>搜本季缺集</span>
            </button>
          )}
        </div>
        <div role="group" aria-label={unit === "期" ? "节目筛选" : "剧集筛选"} className="flex gap-1 rounded-[11px] bg-surface p-1 hairline sm:ml-auto">
          {filters.map(label => {
            const active = filter === label;
            return (
              <button key={label} type="button" aria-pressed={active}
                onClick={() => { setFilter(label); setPage(null); }}
                className={`relative h-8 rounded-[8px] px-3 text-[13px] transition-colors touch:h-11 ${active ? "font-medium text-ink" : "text-muted hover:text-ink"}`}>
                {active && <motion.span layoutId={`ep-filter-${unit}`} className="absolute inset-0 rounded-[8px] bg-raised shadow-xs" transition={spring.snappy} />}
                <span className="relative">{label === "缺集" ? "缺" + unit : label} <span className="tabular">{groups[label].length}</span></span>
              </button>
            );
          })}
        </div>
      </div>
      {!results.length && <p role="status" className="py-5 text-center text-sm text-muted">
        {filter === "缺集" ? "本季暂无缺" + unit : "没有未看完的已入库内容"}
      </p>}
      <div key={filter + index} className="episode-grid grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {results.slice(index * pageSize, (index + 1) * pageSize).map(({ ep, seen, upcoming }, i) => {
          const search = !ep.file && activeSeason !== 0 && aired(ep.air, today) && canFind;
          const active = !!ep.file && ep.file === current;
          const hideSpoiler = spoilerGuard && seen < 1;
          const art = resolveArtwork({
            mediaKind,
            role,
            episodeStill: ep.still,
            issueStill: ep.still,
            seriesBackdrop: backdrop,
            showBackdrop: backdrop,
          });
          const thumbSrc = art.src;
          const multiSpan = ep.end_episode && ep.end_episode > ep.episode;
          const spanBadge = multiSpan
            ? `E${String(ep.start_episode ?? ep.episode).padStart(2, "0")}-E${String(ep.end_episode).padStart(2, "0")} 合集`
            : "";
          const showFooter = Boolean(ep.versions && ep.versions.length > 1);
          const canMarkUpTo = Boolean(ep.file && seen < 1 && ep.episode > 1);

          return (
            <div
              key={ep.file || [ep.episode, ep.air, ep.name].join(":")}
              data-active={active ? "" : undefined}
              style={{ animationDelay: i * 24 + "ms" }}
              className={`episode-row group/ep relative flex min-w-0 flex-col rounded-[14px] bg-surface hairline transition-colors ${
                active ? "ring-1 ring-accent/50" : ""
              }`}
            >
              <button
                type="button"
                disabled={!ep.file && !search}
                aria-current={active || undefined}
                className={`group flex w-full min-w-0 flex-1 items-center gap-3 rounded-[14px] p-2 text-left transition-colors hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-text disabled:opacity-65 ${
                  canMarkUpTo ? "pr-9" : ""
                }`}
                onClick={() => ep.file ? onPlay(ep.file) : search && onFind(ep.episode)}
              >
                <span className="relative grid aspect-video w-24 shrink-0 place-items-center overflow-hidden rounded-[9px] bg-stage text-base font-semibold text-white tabular sm:w-26">
                  {String(ep.episode).padStart(2, "0")}
                  {thumbSrc && (
                    <img
                      className={`absolute inset-0 size-full object-cover transition-transform duration-300 [@media(hover:hover)]:group-hover:scale-105 ${
                        art.kind === "backdrop" ? "opacity-55" : ""
                      } ${hideSpoiler ? "scale-110 blur-md" : ""}`}
                      src={thumbSrc}
                      alt=""
                      loading="lazy"
                      onError={e => { e.currentTarget.hidden = true; }}
                    />
                  )}
                  {thumbSrc && (
                    <span className="absolute bottom-1 left-1 rounded-[5px] bg-black/68 px-1.5 py-px font-mono text-[12px] font-semibold text-white backdrop-blur-sm tabular">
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
                <span className="min-w-0 flex-1 py-0.5">
                  <span className={`block truncate text-[14px] font-medium ${active ? "text-accent-text" : "text-ink"}`}>
                    {hideSpoiler ? `第 ${ep.episode} ${unit}` : (ep.name || `第 ${ep.episode} ${unit}`)}
                  </span>
                  <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-muted tabular">
                    {ep.name && !hideSpoiler && <span>第 {ep.episode} {unit}</span>}
                    {spanBadge && (
                      <span className="rounded-[5px] bg-accent-soft px-1.5 py-px font-medium text-accent-text">
                        {spanBadge}
                      </span>
                    )}
                    {ep.file
                      ? seen >= 1 ? "已看完" : seen > 0 ? Math.round(seen * 100) + "%" : ep.runtime ? ep.runtime + " 分钟" : "未看"
                      : upcoming ? ep.air + " 播出" : search ? "找本" + unit : "未下载"}
                    {ep.rating && ep.rating > 0 ? (
                      <span className="inline-flex items-center gap-0.5 text-muted">
                        <StarIcon size={10} weight="fill" className="text-accent-text" />{ep.rating.toFixed(1)}
                      </span>
                    ) : null}
                  </span>
                  {showOverview && ep.overview && !hideSpoiler && (
                    <span className="mt-1 line-clamp-2 text-[12px] leading-snug text-muted">
                      {ep.overview}
                    </span>
                  )}
                </span>
                {!canMarkUpTo && (
                  <span className="mr-1 shrink-0 text-muted group-aria-current:text-accent-text">
                    {ep.file ? seen >= 1 ? <CheckIcon size={15} weight="bold" /> : null : search ? <MagnifyingGlassIcon size={15} /> : null}
                  </span>
                )}
              </button>

              {canMarkUpTo && (
                <button
                  type="button"
                  aria-label={`标记看到第 ${ep.episode} ${unit}`}
                  title={`标记看到第 ${ep.episode} ${unit}`}
                  onClick={() => markUpToEpisode(ep.episode)}
                  className="absolute right-2 top-2.5 grid size-7 place-items-center rounded-full text-faint opacity-0 transition-opacity hover:bg-[var(--hover)] hover:text-accent-text focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent group-hover/ep:opacity-100 [@media(hover:none)]:opacity-70"
                >
                  <CheckIcon size={14} weight="bold" />
                </button>
              )}

              {showFooter && (
                <div className="flex flex-wrap items-center gap-1 border-t border-line px-2.5 py-1.5">
                  {ep.versions && ep.versions.length > 1 && ep.versions.map((v, idx) => {
                    const tags = extractTags(v.file);
                    const label = tags.slice(0, 2).join(" ") || `版本 ${idx + 1}`;
                    const vActive = current === v.file || (!current && idx === 0);
                    return (
                      <button
                        key={v.file}
                        type="button"
                        onClick={() => {
                          if (onSelectFile) onSelectFile(join(dir, v.file));
                          onPlay(v.file);
                        }}
                        className={`rounded-[6px] px-2 py-0.5 text-[12px] font-medium transition-colors ${
                          vActive ? "bg-accent-soft text-accent-text" : "bg-[var(--hover)] text-muted hover:text-ink"
                        }`}
                        title={v.file}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
