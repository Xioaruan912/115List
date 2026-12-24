import {
  BroomIcon, ChartBarIcon, CheckCircleIcon, FilmSlateIcon, FolderOpenIcon, HardDrivesIcon, PlayIcon, TrashIcon,
} from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { motion } from "motion/react";
import { useEffect, useState } from "react";
import * as fs from "../api/fs";
import { libraryInsights, type InsightVersionCopy } from "../api/insights";
import { posterSrc } from "../api/posters";
import { formatBytes } from "../lib/format";
import { spring } from "../lib/motion";
import { can, Perm } from "../lib/perm";
import { clearProgress, formatClock } from "../lib/progress";
import { useProfiles } from "../stores/profiles";
import { useSession } from "../stores/session";
import { toast } from "../stores/toast";
import { useUi } from "../stores/ui";
import { ErrorState } from "./ErrorState";
import { Sheet } from "./Sheet";

export function LibraryInsightsSheet({
  open,
  isKids,
  onClose,
  onOpenDir,
  onFilterGenre,
  onFilterStudio,
}: {
  open: boolean;
  isKids: boolean;
  onClose: () => void;
  onOpenDir: (dir: string) => void;
  onFilterGenre: (genre: string) => void;
  onFilterStudio: (studio: string) => void;
}) {
  const client = useQueryClient();
  const me = useSession(s => s.me);
  const activeProfileId = useProfiles(s => s.activeId);
  const canDelete = !isKids && can(me, Perm.Remove);
  const [tab, setTab] = useState<"footprint" | "storage">("footprint");
  const [confirmPath, setConfirmPath] = useState("");
  const [deletingPath, setDeletingPath] = useState("");
  useEffect(() => {
    if (!open) setConfirmPath("");
  }, [open]);

  const query = useQuery({
    queryKey: ["library-insights", me?.id, activeProfileId],
    queryFn: libraryInsights.get,
    enabled: open,
    staleTime: 60_000,
    retry: false,
  });

  const data = query.data;
  const fp = data?.footprint;
  const st = data?.storage;

  const removeCopy = async (copy: InsightVersionCopy): Promise<void> => {
    if (!canDelete || deletingPath) return;
    if (confirmPath !== copy.path) {
      setConfirmPath(copy.path);
      return;
    }
    setDeletingPath(copy.path);
    try {
      await fs.remove(copy.dir, [copy.name]);
      toast.success("已移入网盘回收站", copy.name);
      setConfirmPath("");
      void client.invalidateQueries({ queryKey: ["library-insights"] });
      void client.invalidateQueries({ queryKey: ["library-duplicates"] });
      void client.invalidateQueries({ queryKey: ["library"] });
    } catch (e) {
      toast.error("删除失败", e);
    } finally {
      setDeletingPath("");
    }
  };

  const maxGenre = fp?.top_genres[0]?.count || 1;
  const maxStudio = fp?.top_studios[0]?.count || 1;
  const totalBytes = st?.total_indexed_bytes || 0;
  const moviePct = totalBytes > 0 ? Math.round(((st?.movie_bytes ?? 0) / totalBytes) * 100) : 50;

  return (
    <Sheet open={open} onClose={onClose} width={680} title="观影足迹与空间洞察">
      <div className="space-y-5">
        <div role="tablist" aria-label="洞察分类" className="inline-flex max-w-full flex-wrap items-center gap-1 rounded-[12px] bg-surface p-1 hairline">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "footprint"}
            onClick={() => setTab("footprint")}
            className={`relative inline-flex h-9 items-center gap-1.5 rounded-[9px] px-3.5 text-[13px] font-medium transition-colors touch:h-11 ${tab === "footprint" ? "text-accent-ink" : "text-muted hover:text-ink"}`}
          >
            {tab === "footprint" && <motion.span layoutId="insights-tab-pill" className="absolute inset-0 rounded-[9px] bg-accent" transition={spring.snappy} />}
            <span className="relative inline-flex items-center gap-1.5">
              <ChartBarIcon size={15} />
              <span>观影足迹</span>
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "storage"}
            onClick={() => setTab("storage")}
            className={`relative inline-flex h-9 items-center gap-1.5 rounded-[9px] px-3.5 text-[13px] font-medium transition-colors touch:h-11 ${tab === "storage" ? "text-accent-ink" : "text-muted hover:text-ink"}`}
          >
            {tab === "storage" && <motion.span layoutId="insights-tab-pill" className="absolute inset-0 rounded-[9px] bg-accent" transition={spring.snappy} />}
            <span className="relative inline-flex items-center gap-1.5">
              <HardDrivesIcon size={15} />
              <span>空间与多版本瘦身</span>
              {st && st.reclaimable_bytes > 0 && (
                <span className={`rounded-full px-1.5 py-0.5 font-mono text-[10.5px] tabular ${tab === "storage" ? "bg-accent-ink/15 text-accent-ink" : "bg-accent-soft text-accent-text"}`}>
                  可省 {formatBytes(st.reclaimable_bytes)}
                </span>
              )}
            </span>
          </button>
        </div>

        {query.isPending ? (
          <div className="space-y-3">
            {[0, 1, 2].map(i => <div key={i} className="skeleton h-20 rounded-[14px]" />)}
          </div>
        ) : query.isError ? (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        ) : tab === "footprint" && fp ? (
          <div className="space-y-6">
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="rounded-[14px] bg-accent-soft px-4 py-3.5">
                <p className="text-[12px] text-muted">累计观影</p>
                <p className="mt-1 text-[24px] font-semibold leading-none tracking-[-0.03em] tabular">{fp.total_hours} <span className="text-[12px] font-normal text-muted">小时</span></p>
              </div>
              <div className="rounded-[14px] bg-surface px-4 py-3.5 hairline">
                <p className="text-[12px] text-muted">近 30 天完播</p>
                <p className="mt-1 text-[24px] font-semibold leading-none tracking-[-0.03em] tabular">{fp.month_completed}</p>
              </div>
              <div className="rounded-[14px] bg-surface px-4 py-3.5 hairline">
                <p className="text-[12px] text-muted">近一年完播</p>
                <p className="mt-1 text-[24px] font-semibold leading-none tracking-[-0.03em] tabular">{fp.year_completed}</p>
              </div>
              <div className="rounded-[14px] bg-surface px-4 py-3.5 hairline">
                <p className="text-[12px] text-muted">完播电影 / 剧集</p>
                <p className="mt-1 text-[20px] font-semibold leading-none tracking-[-0.02em] tabular">{fp.movies_completed} <span className="text-[12px] font-normal text-faint">/</span> {fp.episodes_completed} 集</p>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2.5 rounded-[14px] bg-surface p-4 hairline">
                <p className="text-[13.5px] font-medium text-ink">偏爱题材（点击筛选片库）</p>
                {fp.top_genres.length ? (
                  <div className="space-y-2">
                    {fp.top_genres.map(g => (
                      <button
                        key={g.name}
                        type="button"
                        onClick={() => { onFilterGenre(g.name); onClose(); }}
                        className="group block w-full text-left"
                      >
                        <div className="flex items-center justify-between text-[12.5px]">
                          <span className="text-ink group-hover:text-accent-text">{g.name}</span>
                          <span className="font-mono text-[11.5px] text-muted tabular">{g.count} 部</span>
                        </div>
                        <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[var(--hover)]">
                          <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${Math.max(10, Math.round((g.count / maxGenre) * 100))}%` }} />
                        </div>
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="text-[12.5px] text-faint">多看几部影片后将自动生成题材偏好。</p>
                )}
              </div>

              <div className="space-y-2.5 rounded-[14px] bg-surface p-4 hairline">
                <p className="text-[13.5px] font-medium text-ink">常看出品与厂牌</p>
                {fp.top_studios.length ? (
                  <div className="space-y-2">
                    {fp.top_studios.map(s => (
                      <button
                        key={s.name}
                        type="button"
                        onClick={() => { onFilterStudio(s.name); onClose(); }}
                        className="group block w-full text-left"
                      >
                        <div className="flex items-center justify-between text-[12.5px]">
                          <span className="truncate text-ink group-hover:text-accent-text">{s.name}</span>
                          <span className="font-mono text-[11.5px] text-muted tabular">{s.count} 部</span>
                        </div>
                        <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[var(--hover)]">
                          <div className="h-full rounded-full bg-accent/80 transition-all" style={{ width: `${Math.max(10, Math.round((s.count / maxStudio) * 100))}%` }} />
                        </div>
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="text-[12.5px] text-faint">暂无常看厂牌记录。</p>
                )}
              </div>
            </div>

            <div className="space-y-2.5">
              <div className="flex items-baseline justify-between">
                <h3 className="text-[14px] font-semibold text-ink">半途搁置清单</h3>
                <span className="text-[12px] text-faint">超过 14 天未继续观看</span>
              </div>
              {fp.stalled.length ? (
                <div className="space-y-2">
                  {fp.stalled.map(item => (
                    <div key={item.play_path} className="flex items-center gap-3 rounded-[14px] bg-surface p-2.5 hairline">
                      <div className="relative aspect-[2/3] w-11 shrink-0 overflow-hidden rounded-[8px] bg-[var(--hover)]">
                        {item.poster
                          ? <img src={posterSrc(item.poster, "w185")} alt="" className="thumb size-full object-cover" />
                          : <span className="grid size-full place-items-center text-faint"><FilmSlateIcon size={16} /></span>}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13.5px] font-medium text-ink">{item.title}{item.year ? ` (${item.year})` : ""}</p>
                        <p className="mt-0.5 font-mono text-[11.5px] text-muted tabular">
                          看到 {formatClock(item.position_sec)} / {formatClock(item.duration_sec)} ({item.progress_pct}%)
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          className="btn btn-primary h-8 px-2.5 text-[12px]"
                          onClick={() => {
                            const slash = item.play_path.lastIndexOf("/");
                            const dir = slash > 0 ? item.play_path.slice(0, slash) : "/";
                            const name = item.play_path.slice(slash + 1);
                            onClose();
                            useUi.getState().openViewer(dir, name, null);
                          }}
                        >
                          <PlayIcon size={13} weight="fill" />继续
                        </button>
                        <button
                          type="button"
                          title="移出搁置记录"
                          className="btn btn-ghost h-8 px-2 text-[12px] text-muted"
                          onClick={() => {
                            clearProgress([item.play_path]);
                            void query.refetch();
                            toast.info("已清除该片播放记录");
                          }}
                        >
                          清除
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="rounded-[14px] bg-surface px-4 py-5 text-center text-[13px] text-muted hairline">没有半途搁置的影片，保持得很好。</p>
              )}
            </div>
          </div>
        ) : st ? (
          <div className="space-y-6">
            <div className="space-y-3 rounded-[14px] bg-surface p-4 hairline">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <p className="text-[12px] text-muted">片库已索引总容量（零网盘请求统计）</p>
                  <p className="mt-1 text-[26px] font-semibold leading-none tracking-[-0.03em] tabular">{formatBytes(st.total_indexed_bytes)}</p>
                </div>
                <div className="text-right">
                  <p className="text-[12px] text-muted">4K 规格影片 · 可瘦身冗余</p>
                  <p className="mt-1 font-mono text-[13.5px] font-medium text-ink tabular">
                    {st.uhd_count} 部 4K · <span className="text-accent-text">{formatBytes(st.reclaimable_bytes)}</span>
                  </p>
                </div>
              </div>
              <div className="flex h-2 overflow-hidden rounded-full bg-[var(--hover)]">
                <div className="h-full bg-accent" style={{ width: `${moviePct}%` }} title={`电影 ${formatBytes(st.movie_bytes)}`} />
                <div className="h-full bg-ink/25" style={{ width: `${100 - moviePct}%` }} title={`剧集 ${formatBytes(st.tv_bytes)}`} />
              </div>
              <div className="flex items-center justify-between text-[12px] text-muted tabular">
                <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full bg-accent" />电影 {formatBytes(st.movie_bytes)}</span>
                <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full bg-ink/45" />剧集 {formatBytes(st.tv_bytes)}</span>
              </div>
            </div>

            <div className="space-y-2.5">
              <div className="flex items-baseline justify-between">
                <h3 className="inline-flex items-center gap-1.5 text-[14px] font-semibold text-ink">
                  <BroomIcon size={15} className="text-accent-text" />同片多版本空间瘦身
                </h3>
                <span className="text-[12px] text-muted tabular">{st.multi_version_count} 组可精简</span>
              </div>
              {st.version_groups.length ? (
                <div className="space-y-3">
                  {st.version_groups.map(group => (
                    <div key={group.key} className="space-y-2 rounded-[14px] bg-surface p-3.5 hairline">
                      <div className="flex items-center justify-between gap-2">
                        <p className="truncate text-[14px] font-medium text-ink">
                          {group.title}{group.year ? ` (${group.year})` : ""}{group.season ? ` · 第 ${group.season} 季` : ""}
                        </p>
                        {group.reclaimable_bytes > 0 && (
                          <span className="shrink-0 rounded-full bg-accent-soft px-2 py-0.5 font-mono text-[11px] font-medium text-accent-text tabular">
                            可省 {formatBytes(group.reclaimable_bytes)}
                          </span>
                        )}
                      </div>
                      <div className="space-y-1.5">
                        {group.copies.map(copy => {
                          const armed = confirmPath === copy.path;
                          const busy = deletingPath === copy.path;
                          return (
                            <div key={copy.path} className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] bg-bg/50 px-3 py-2 hairline">
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <p className="truncate text-[12.5px] font-medium text-ink">{copy.name}</p>
                                  {copy.recommended_keep && (
                                    <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-accent px-1.5 py-px text-[10.5px] font-semibold text-accent-ink">
                                      <CheckCircleIcon size={10} weight="fill" />推荐保留
                                    </span>
                                  )}
                                </div>
                                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11.5px] text-muted tabular">
                                  <span className="font-mono">{formatBytes(copy.size)}</span>
                                  {(copy.tags ?? []).map(t => (
                                    <span key={t} className="rounded bg-[var(--hover)] px-1.5 py-px text-[10.5px] text-ink/80">{t}</span>
                                  ))}
                                </div>
                              </div>
                              <div className="flex shrink-0 items-center gap-1.5">
                                <button type="button" className="btn btn-ghost h-8 px-2 text-[12px]" onClick={() => { onClose(); onOpenDir(copy.dir); }}>
                                  <FolderOpenIcon size={14} />目录
                                </button>
                                {!copy.recommended_keep && canDelete && (
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onBlur={() => { if (armed) setConfirmPath(""); }}
                                    onClick={() => void removeCopy(copy)}
                                    className={`btn h-8 px-2.5 text-[12px] ${armed ? "btn-danger" : "btn-line text-danger"}`}
                                  >
                                    <TrashIcon size={13} />
                                    <span>{busy ? "移除中…" : armed ? "确认移入回收站" : "移入回收站"}</span>
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="rounded-[14px] bg-surface px-4 py-5 text-center text-[13px] text-muted hairline">片库很整洁，暂未检测到同片多版本冗余。</p>
              )}
            </div>

            {st.largest_titles.length > 0 && (
              <div className="space-y-2.5">
                <h3 className="text-[14px] font-semibold text-ink">大体积影片排行</h3>
                <div className="divide-y divide-[var(--line)] rounded-[14px] bg-surface hairline">
                  {st.largest_titles.map((t, idx) => (
                    <button
                      key={t.key}
                      type="button"
                      onClick={() => { onClose(); onOpenDir(t.path); }}
                      className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left hover:bg-[var(--hover)]"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="w-5 shrink-0 font-mono text-[12px] text-faint tabular">{idx + 1}</span>
                        <span className="truncate text-[13px] font-medium text-ink">{t.title}{t.year ? ` (${t.year})` : ""}</span>
                      </div>
                      <span className="shrink-0 font-mono text-[12.5px] text-muted tabular">{formatBytes(t.size)}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}
