import {
  ArrowsClockwiseIcon, BroomIcon, CalendarBlankIcon, FilmSlateIcon, HeartIcon, MagnifyingGlassIcon, PlayIcon, ShuffleIcon, StackIcon, TagIcon, TrashIcon,
} from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { motion } from "motion/react";
import { useMemo, useState } from "react";
import { adultImageSrc } from "../api/adult";
import { shorts, type ShortItem } from "../api/shorts";
import { ErrorState } from "./ErrorState";
import { Sheet } from "./Sheet";
import { ShortsFeed } from "./ShortsFeed";
import { formatBytes } from "../lib/format";
import { spring } from "../lib/motion";
import { formatClock } from "../lib/progress";
import { toast } from "../stores/toast";

type ShortsFilter = "all" | "starred" | "batch" | "hd";
type ShortsSort = "recent" | "random" | "size" | "duration";

const FILTERS: [ShortsFilter, string][] = [
  ["all", "全部"],
  ["starred", "收藏"],
  ["batch", "合集"],
  ["hd", "高清大体积"],
];

const SORTS: [ShortsSort, string][] = [
  ["recent", "最新"],
  ["random", "随机"],
  ["size", "体积大"],
  ["duration", "时长"],
];

function ShortThumb({ src }: { src: string }) {
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  if (!src || failed) {
    return <span className="absolute inset-0 grid place-items-center text-faint"><FilmSlateIcon size={26} /></span>;
  }
  const url = attempt === 0 ? src : `${src}${src.includes("?") ? "&" : "?"}r=${attempt}`;
  return (
    <>
      {!loaded && <span className="skeleton absolute inset-0" />}
      <img src={url} alt="" loading="lazy" decoding="async"
        onLoad={() => setLoaded(true)}
        onError={() => {
          if (attempt < 3) {
            window.setTimeout(() => setAttempt(a => a + 1), 2200 * (attempt + 1));
          } else {
            setFailed(true);
          }
        }}
        className={`thumb absolute inset-0 size-full object-cover transition-opacity duration-300 ${loaded ? "opacity-100" : "opacity-0"}`} />
    </>
  );
}

export function ShortsSection() {
  const client = useQueryClient();
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<ShortsFilter>("all");
  const [tag, setTag] = useState("");
  const [dateFilter, setDateFilter] = useState("");
  const [sortBy, setSortBy] = useState<ShortsSort>("recent");
  const [randSeed, setRandSeed] = useState(1);
  const [visibleCount, setVisibleCount] = useState(60);
  const [feedState, setFeedState] = useState<{ items: ShortItem[]; start: number } | null>(null);
  const [dupOpen, setDupOpen] = useState(false);
  const [deleting, setDeleting] = useState("");
  const [confirmDedupAll, setConfirmDedupAll] = useState(false);

  const listQuery = useQuery({
    queryKey: ["shorts-list"],
    queryFn: shorts.list,
    staleTime: 15_000,
    retry: false,
    refetchInterval: query => {
      const d = query.state.data;
      if (!d) return false;
      if (d.scanning || d.dedup_running) return 3000;
      return false;
    },
  });

  const dupQuery = useQuery({
    queryKey: ["shorts-duplicates"],
    queryFn: shorts.duplicates,
    enabled: dupOpen,
    staleTime: 0,
  });

  const data = listQuery.data;
  const items = data?.items ?? [];
  const allTags = data?.tags ?? [];
  const dates = data?.dates ?? [];

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const out = items.filter(it => {
      if (filter === "starred" && !it.starred) return false;
      if (filter === "batch" && !(it.batch_total && it.batch_total > 1)) return false;
      if (filter === "hd" && (it.size ?? 0) < 300 * 1024 * 1024) return false;
      if (tag && !(it.tags ?? []).includes(tag)) return false;
      if (dateFilter && it.date !== dateFilter) return false;
      if (needle) {
        const hay = `${it.title ?? ""} ${it.name} ${it.date ?? ""} ${(it.tags ?? []).join(" ")}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
    if (sortBy === "size") return [...out].sort((a, b) => (b.size ?? 0) - (a.size ?? 0));
    if (sortBy === "duration") return [...out].sort((a, b) => (b.duration ?? 0) - (a.duration ?? 0));
    if (sortBy === "random") {
      // Deterministic shuffle keyed by randSeed
      const copy = [...out];
      let s = randSeed * 9301 + 49297;
      for (let i = copy.length - 1; i > 0; i--) {
        s = (s * 9301 + 49297) % 233280;
        const j = s % (i + 1);
        [copy[i], copy[j]] = [copy[j], copy[i]];
      }
      return copy;
    }
    return out;
  }, [items, q, filter, tag, dateFilter, sortBy, randSeed]);

  const startScan = async (force = false): Promise<void> => {
    try {
      await shorts.scan(force);
      toast.info(force ? "已启动全量限速重扫" : "已启动增量限速扫描");
      void client.invalidateQueries({ queryKey: ["shorts-list"] });
    } catch (e) {
      toast.error("扫描启动失败", e);
    }
  };

  const quickStar = async (e: React.MouseEvent, it: ShortItem): Promise<void> => {
    e.stopPropagation();
    try {
      await shorts.star(it.key, !it.starred);
      void client.invalidateQueries({ queryKey: ["shorts-list"] });
    } catch (err) {
      toast.error("操作失败", err);
    }
  };

  const openShuffleFeed = (): void => {
    if (!filtered.length) return;
    const shuffled = [...filtered];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    setFeedState({ items: shuffled, start: 0 });
  };

  const removeDup = async (it: ShortItem): Promise<void> => {
    setDeleting(it.key);
    try {
      await shorts.remove(it.key);
      toast.success("已删除重复短视频");
      void client.invalidateQueries({ queryKey: ["shorts-duplicates"] });
      void client.invalidateQueries({ queryKey: ["shorts-list"] });
    } catch (e) {
      toast.error("删除失败", e);
    } finally {
      setDeleting("");
    }
  };

  const dupGroups = dupQuery.data?.groups ?? [];
  const dupToRemove = useMemo(() => dupGroups.flatMap(g => g.slice(1)), [dupGroups]);

  const dedupRunning = !!(data?.dedup_running || dupQuery.data?.dedup_running);
  const dedupDone = data?.dedup_done ?? dupQuery.data?.dedup_done ?? 0;
  const dedupTotal = data?.dedup_total ?? dupQuery.data?.dedup_total ?? 0;

  const dedupAll = async (): Promise<void> => {
    if (!dupToRemove.length || dedupRunning) return;
    if (!confirmDedupAll) { setConfirmDedupAll(true); return; }
    setConfirmDedupAll(false);
    try {
      const r = await shorts.dedupAll();
      setDupOpen(false);
      void client.invalidateQueries({ queryKey: ["shorts-list"] });
      void client.invalidateQueries({ queryKey: ["shorts-duplicates"] });
      toast.success("已转入后台自动去重", `共 ${r.total || dupToRemove.length} 份，关掉页面或锁屏也会继续清理`);
    } catch (e) {
      toast.error("启动后台去重失败", e);
    }
  };

  return (
    <div>
      {/* Top Action & Scan Status Row */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn btn-primary h-9 px-3.5 text-[13px]" disabled={filtered.length === 0} onClick={openShuffleFeed}>
            <ShuffleIcon size={15} />随便刷（{filtered.length}）
          </button>
          <button type="button" className="btn btn-line h-9 px-3 text-[12.5px]" onClick={() => void startScan(false)} disabled={data?.scanning}>
            <ArrowsClockwiseIcon size={14} className={data?.scanning ? "animate-spin" : ""} />
            {data?.scanning
              ? `限速索引中 ${data.scanned_dirs}/${data.total_dirs || "?"}`
              : "增量扫描"}
          </button>
          <button type="button" className={`btn btn-ghost h-9 px-2.5 text-[12.5px] ${dedupRunning ? "text-accent-text" : "text-muted hover:text-ink"}`} onClick={() => setDupOpen(true)}>
            <BroomIcon size={14} className={dedupRunning ? "animate-pulse" : ""} />
            {dedupRunning ? `后台去重 ${dedupDone}/${dedupTotal}` : "去重"}
          </button>
        </div>
        {data?.scanning && (
          <p className="text-[12px] text-muted tabular">已入库 {items.length} 条 · 后台温和限速防风控，边扫边看</p>
        )}
      </div>

      {/* Search + Filter + Sort */}
      <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative max-w-[340px] flex-1">
          <MagnifyingGlassIcon size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-faint" />
          <input className="field h-10 pl-9 pr-3 text-[14px]" value={q} onChange={e => setQ(e.target.value)}
            placeholder="搜标题、日期或标签…" aria-label="筛选短视频" />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {FILTERS.map(([k, lbl]) => (
            <button key={k} type="button" onClick={() => setFilter(k)}
              className={`rounded-full px-3 py-1 text-[12.5px] transition-colors ${filter === k ? "bg-accent text-accent-ink font-medium" : "text-muted hairline hover:text-ink"}`}>
              {lbl}
            </button>
          ))}
          <span className="mx-1 h-4 w-px bg-line max-sm:hidden" />
          {SORTS.map(([k, lbl]) => (
            <button key={k} type="button" onClick={() => { setSortBy(k); if (k === "random") setRandSeed(s => s + 1); }}
              className={`rounded-[8px] px-2 py-1 text-[12px] transition-colors ${sortBy === k ? "bg-accent-soft font-medium text-accent-text" : "text-faint hover:text-ink"}`}>
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {/* Tags strip */}
      {allTags.length > 0 && (
        <div className="mt-3 flex items-center gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none]">
          <span className="inline-flex shrink-0 items-center gap-1 text-[12px] text-faint"><TagIcon size={13} />标签</span>
          {tag && (
            <button type="button" onClick={() => setTag("")} className="shrink-0 rounded-full bg-surface px-2.5 py-0.5 text-[12px] text-muted hairline hover:text-ink">
              全部
            </button>
          )}
          {allTags.map(t => (
            <button key={t} type="button" onClick={() => setTag(cur => cur === t ? "" : t)}
              className={`shrink-0 rounded-full px-2.5 py-0.5 text-[12px] transition-colors ${tag === t ? "bg-accent text-accent-ink font-medium" : "text-muted hairline hover:text-ink"}`}>
              #{t}
            </button>
          ))}
        </div>
      )}

      {/* Dates strip */}
      {dates.length > 1 && (
        <div className="mt-2 flex items-center gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none]">
          <span className="inline-flex shrink-0 items-center gap-1 text-[12px] text-faint"><CalendarBlankIcon size={13} />日期</span>
          {dateFilter && (
            <button type="button" onClick={() => setDateFilter("")} className="shrink-0 rounded-full bg-surface px-2.5 py-0.5 text-[12px] text-muted hairline hover:text-ink">
              全部
            </button>
          )}
          {dates.slice(0, 16).map(d => (
            <button key={d} type="button" onClick={() => setDateFilter(cur => cur === d ? "" : d)}
              className={`shrink-0 rounded-full px-2.5 py-0.5 font-mono text-[11.5px] transition-colors tabular ${dateFilter === d ? "bg-accent text-accent-ink font-medium" : "text-muted hairline hover:text-ink"}`}>
              {d.slice(5)}
            </button>
          ))}
        </div>
      )}

      {/* Loading / Error / Empty */}
      {listQuery.isPending && (
        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {Array.from({ length: 8 }, (_, i) => <div key={i} className="skeleton aspect-[16/10] rounded-[12px]" />)}
        </div>
      )}
      {listQuery.isError && <div className="mt-8"><ErrorState error={listQuery.error} onRetry={() => listQuery.refetch()} /></div>}

      {!listQuery.isPending && !listQuery.isError && filtered.length === 0 && (
        <div className="mt-16 text-center">
          <p className="text-[15px] font-medium text-ink">
            {items.length === 0
              ? (data?.scanning ? "正在后台限速扫描短视频目录，首批入库后会自动展示…" : "短视频库还没有入库内容")
              : "没有符合当前筛选条件的短视频"}
          </p>
          {items.length === 0 && !data?.scanning && (
            <button type="button" className="btn btn-primary mt-4 h-9 px-4 text-[13px]" onClick={() => void startScan(true)}>
              立即扫描短视频目录
            </button>
          )}
        </div>
      )}

      {/* Cover Grid (progressively sliced for 60fps on 5,000+ clips) */}
      {filtered.length > 0 && (
        <>
          <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {filtered.slice(0, visibleCount).map((item, idx) => {
              const thumb = item.thumb ? adultImageSrc(item.thumb) : "";
              return (
                <motion.div key={item.key} role="button" tabIndex={0}
                  onClick={() => setFeedState({ items: filtered, start: idx })}
                  onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setFeedState({ items: filtered, start: idx }); } }}
                  className="tile group/card cursor-pointer text-left"
                  initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ ...spring.soft, delay: Math.min(idx, 16) * 0.015 }}>
                  <div className="relative aspect-[16/10] overflow-hidden rounded-[12px] bg-surface transition-transform duration-300 group-hover/card:-translate-y-0.5"
                    style={{ boxShadow: "inset 0 0 0 1px var(--line), var(--shadow-lift)" }}>
                    <ShortThumb src={thumb} />
                    <span className="absolute inset-0 grid place-items-center bg-black/0 transition-colors group-hover/card:bg-black/25">
                      <span className="grid size-9 scale-90 place-items-center rounded-full bg-black/55 text-white opacity-0 backdrop-blur-md transition-all group-hover/card:scale-100 group-hover/card:opacity-100">
                        <PlayIcon size={16} weight="fill" className="translate-x-0.5" />
                      </span>
                    </span>
                    {item.batch_total && item.batch_total > 1 && (
                      <span className="absolute left-2 top-2 inline-flex items-center gap-0.5 rounded-[6px] bg-black/65 px-1.5 py-0.5 font-mono text-[10.5px] text-white backdrop-blur-md tabular">
                        <StackIcon size={11} />{item.batch_index}/{item.batch_total}
                      </span>
                    )}
                    {item.duration ? (
                      <span className="absolute bottom-2 left-2 rounded-[6px] bg-black/65 px-1.5 py-0.5 font-mono text-[10.5px] text-white backdrop-blur-md tabular">
                        {formatClock(item.duration)}
                      </span>
                    ) : null}
                    <button type="button" onClick={e => void quickStar(e, item)} aria-label={item.starred ? "取消收藏" : "收藏"}
                      className={`absolute bottom-2 right-2 grid size-7 place-items-center rounded-full backdrop-blur-md transition-opacity ${item.starred ? "bg-accent text-accent-ink opacity-100" : "bg-black/50 text-white/85 opacity-0 group-hover/card:opacity-100"}`}>
                      <HeartIcon size={13} weight={item.starred ? "fill" : "regular"} />
                    </button>
                  </div>
                  <p className="mt-1.5 line-clamp-1 text-[13px] font-medium text-ink">{item.title || item.name}</p>
                  <p className="mt-0.5 truncate text-[11.5px] text-faint tabular">
                    {[item.date, item.size ? formatBytes(item.size) : "", (item.tags ?? []).slice(0, 2).map(t => `#${t}`).join(" ")].filter(Boolean).join(" · ")}
                  </p>
                </motion.div>
              );
            })}
          </div>
          {visibleCount < filtered.length && (
            <div className="mt-6 flex justify-center">
              <button type="button" className="btn btn-line h-10 px-6 text-[13px] tabular"
                onClick={() => setVisibleCount(c => c + 60)}>
                加载更多（已显示 {visibleCount} / {filtered.length}）
              </button>
            </div>
          )}
        </>
      )}

      {/* Full-Screen Immersive Shorts Feed */}
      {feedState && (
        <ShortsFeed
          items={feedState.items}
          allItems={items}
          allTags={allTags}
          startIndex={feedState.start}
          onClose={() => setFeedState(null)}
          onMutate={() => void client.invalidateQueries({ queryKey: ["shorts-list"] })}
        />
      )}

      {/* Duplicate Short Videos Cleanup Sheet */}
      {dupOpen && (
        <Sheet open onClose={() => { setConfirmDedupAll(false); setDupOpen(false); }} width={600} title="短视频去重清理"
          footer={(dupToRemove.length > 0 || dedupRunning) ? (
            <>
              <button type="button" className="btn btn-ghost" onClick={() => { setConfirmDedupAll(false); setDupOpen(false); }}>关闭</button>
              <button type="button" disabled={dedupRunning} onClick={() => void dedupAll()}
                className={`btn ml-auto ${confirmDedupAll ? "bg-danger text-white hover:opacity-90" : "btn-primary"}`}>
                <TrashIcon size={14} />
                {dedupRunning
                  ? `后台正在去重 ${dedupDone} / ${dedupTotal}（可关闭）`
                  : confirmDedupAll
                    ? `确认后台删除 ${dupToRemove.length} 份重复文件`
                    : `后台一键去重（删 ${dupToRemove.length} 份，各留第 1 份）`}
              </button>
            </>
          ) : undefined}>
          {dupQuery.isPending && <div className="skeleton h-32 rounded-[12px]" />}
          {dupQuery.isError && <ErrorState compact error={dupQuery.error} onRetry={() => dupQuery.refetch()} />}
          {!dupQuery.isPending && !dupQuery.isError && (dupQuery.data?.groups ?? []).length === 0 && (
            <p className="py-8 text-center text-[13.5px] text-muted">没有检测到重复的短视频。</p>
          )}
          {(dupQuery.data?.groups ?? []).length > 0 && (
            <div className="max-h-[55dvh] space-y-3 overflow-y-auto pr-0.5">
              {(dupQuery.data?.groups ?? []).map((group, gi) => (
                <div key={gi} className="rounded-[12px] p-3 hairline">
                  <p className="text-[12.5px] font-medium text-muted tabular">
                    重复组 #{gi + 1} · {group.length} 份 · {group[0].size ? formatBytes(group[0].size) : ""}
                  </p>
                  <ul className="mt-2 space-y-1.5">
                    {group.map((it, idx) => (
                      <li key={it.key} className="flex items-center justify-between gap-2 rounded-[8px] bg-surface/60 px-2.5 py-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            {idx === 0 && <span className="rounded-[6px] bg-accent px-1.5 py-px text-[10.5px] font-medium text-accent-ink">建议保留</span>}
                            <span className="truncate text-[12.5px] font-medium text-ink">{it.title || it.name}</span>
                          </div>
                          <p className="mt-0.5 truncate font-mono text-[11px] text-faint">{it.path}</p>
                        </div>
                        <button type="button" disabled={deleting === it.key} onClick={() => void removeDup(it)}
                          className="btn btn-ghost h-8 shrink-0 px-2.5 text-[12px] text-danger hover:bg-danger/10">
                          <TrashIcon size={14} />{deleting === it.key ? "删除中…" : "删除"}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </Sheet>
      )}
    </div>
  );
}
