import {
  ArrowsClockwiseIcon, BroomIcon, CalendarBlankIcon, CheckCircleIcon, CheckSquareIcon, ClockCounterClockwiseIcon, EyeSlashIcon, FilmSlateIcon, FireIcon, HeartIcon, MagnifyingGlassIcon, PlayIcon, ShuffleIcon, StackIcon, TagIcon, TrashIcon, XIcon,
} from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { adultImageSrc } from "../api/adult";
import { prettyShortTag, shorts, sortShortTags, type ShortItem } from "../api/shorts";
import { apiBase } from "../lib/config";
import { formatBytes } from "../lib/format";
import { spring } from "../lib/motion";
import { formatClock } from "../lib/progress";
import { toast } from "../stores/toast";
import { ErrorState } from "./ErrorState";
import { Sheet } from "./Sheet";
import { ShortsFeed } from "./ShortsFeed";

type ShortsFilter = "all" | "unwatched" | "starred" | "batch" | "portrait" | "landscape" | "hd";
type ShortsSort = "recent" | "random" | "size" | "duration";

const FILTERS: [ShortsFilter, string][] = [
  ["all", "全部"],
  ["unwatched", "未看"],
  ["starred", "收藏"],
  ["batch", "合集"],
  ["portrait", "竖屏"],
  ["landscape", "横屏"],
  ["hd", "高清大体积"],
];

const SORTS: [ShortsSort, string][] = [
  ["recent", "最新"],
  ["random", "随机"],
  ["size", "体积大"],
  ["duration", "时长"],
];

const GROUP_BATCH_KEY = "tgvio-web:shorts-group-batch";

function readGroupBatch(): boolean {
  try { return localStorage.getItem(GROUP_BATCH_KEY) === "1"; } catch { return false; }
}

function ShortCardMedia({ item, thumb, hoverPreview }: { item: ShortItem; thumb: string; hoverPreview: boolean }) {
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [previewUrl, setPreviewUrl] = useState("");
  const timerRef = useRef(0);

  useEffect(() => {
    if (!hoverPreview) {
      clearTimeout(timerRef.current);
      setPreviewUrl("");
      return;
    }
    // Only hover-preview on fine pointer (desktop) after 480ms dwell
    if (typeof window === "undefined" || !window.matchMedia("(pointer: fine)").matches) return;
    let cancelled = false;
    timerRef.current = window.setTimeout(() => {
      void shorts.play(item.key).then(res => {
        if (cancelled) return;
        if (res.origin_url && (item.size ?? 0) < 60 * 1024 * 1024) {
          setPreviewUrl(`${apiBase}${res.origin_url}`);
        }
      }).catch(() => undefined);
    }, 480);
    return () => {
      cancelled = true;
      clearTimeout(timerRef.current);
      setPreviewUrl("");
    };
  }, [hoverPreview, item.key, item.size]);

  const url = attempt === 0 ? thumb : `${thumb}${thumb.includes("?") ? "&" : "?"}r=${attempt}`;
  return (
    <>
      {(!thumb || failed) ? (
        <span className="absolute inset-0 grid place-items-center text-faint"><FilmSlateIcon size={26} /></span>
      ) : (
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
      )}
      {previewUrl && (
        <video src={previewUrl} muted autoPlay loop playsInline
          className="absolute inset-0 size-full object-cover" />
      )}
    </>
  );
}

interface DisplayCard {
  lead: ShortItem;
  batchItems?: ShortItem[];
  sourceIndex: number;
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
  const [groupByBatch, setGroupByBatch] = useState(readGroupBatch);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [batchTagOpen, setBatchTagOpen] = useState(false);
  const [batchTagDraft, setBatchTagDraft] = useState("");
  const [batchBusy, setBatchBusy] = useState(false);
  const [hoveredKey, setHoveredKey] = useState("");
  const [feedState, setFeedState] = useState<{ items: ShortItem[]; start: number } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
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
      if (d.scanning || d.dedup_running || d.thumb_warming) return 3000;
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
  const allTags = useMemo(() => sortShortTags(data?.tags ?? []), [data?.tags]);
  const dates = data?.dates ?? [];
  const recentWatched = useMemo(() =>
    items
      .filter(i => (i.watched_at ?? 0) > 0)
      .sort((a, b) => (b.watched_at ?? 0) - (a.watched_at ?? 0))
      .slice(0, 60),
  [items]);
  const watchedCount = recentWatched.length;

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const out = items.filter(it => {
      if (filter === "unwatched" && (it.watched_at ?? 0) > 0) return false;
      if (filter === "starred" && !it.starred) return false;
      if (filter === "batch" && !(it.batch_total && it.batch_total > 1)) return false;
      if (filter === "portrait" && !(it.height && it.width && it.height > it.width)) return false;
      if (filter === "landscape" && !(it.width && it.height && it.width >= it.height)) return false;
      if (filter === "hd" && (it.size ?? 0) < 300 * 1024 * 1024) return false;
      if (tag && !(it.tags ?? []).includes(tag)) return false;
      if (dateFilter && it.date !== dateFilter) return false;
      if (needle) {
        const hay = `${it.title ?? ""} ${it.name} ${it.date ?? ""} ${(it.tags ?? []).map(prettyShortTag).join(" ")}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
    if (sortBy === "size") return [...out].sort((a, b) => (b.size ?? 0) - (a.size ?? 0));
    if (sortBy === "duration") return [...out].sort((a, b) => (b.duration ?? 0) - (a.duration ?? 0));
    if (sortBy === "random") {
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

  // Collapse same-batch clips into 1 card when "合集折叠" is ON
  const displayCards = useMemo<DisplayCard[]>(() => {
    if (!groupByBatch) {
      return filtered.map((it, idx) => ({ lead: it, sourceIndex: idx }));
    }
    const batchMap = new Map<string, ShortItem[]>();
    for (const it of filtered) {
      if (it.batch_id) {
        const arr = batchMap.get(it.batch_id);
        if (arr) arr.push(it);
        else batchMap.set(it.batch_id, [it]);
      }
    }
    const seenBatch = new Set<string>();
    const out: DisplayCard[] = [];
    for (let i = 0; i < filtered.length; i++) {
      const it = filtered[i];
      if (it.batch_id && (batchMap.get(it.batch_id)?.length ?? 0) > 1) {
        if (seenBatch.has(it.batch_id)) continue;
        seenBatch.add(it.batch_id);
        out.push({ lead: it, batchItems: batchMap.get(it.batch_id), sourceIndex: i });
      } else {
        out.push({ lead: it, sourceIndex: i });
      }
    }
    return out;
  }, [filtered, groupByBatch]);

  const toggleGroupBatch = (): void => {
    setGroupByBatch(prev => {
      const next = !prev;
      try { localStorage.setItem(GROUP_BATCH_KEY, next ? "1" : "0"); } catch { /* ignore */ }
      return next;
    });
  };

  const startScan = async (force = false): Promise<void> => {
    try {
      await shorts.scan(force);
      toast.info(force ? "已启动全量限速重扫" : "已启动增量限速扫描");
      void client.invalidateQueries({ queryKey: ["shorts-list"] });
    } catch (e) {
      toast.error("扫描启动失败", e);
    }
  };

  const clearWatched = async (): Promise<void> => {
    try {
      const r = await shorts.clearWatched();
      void client.invalidateQueries({ queryKey: ["shorts-list"] });
      toast.success("已清空已看记录", `重置了 ${r.cleared} 条`);
    } catch (e) {
      toast.error("清空失败", e);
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

  // Prioritize unwatched clips first so "随便刷" avoids repeating recently watched videos
  const openShuffleFeed = (): void => {
    if (!filtered.length) return;
    const shuffle = (arr: ShortItem[]): ShortItem[] => {
      const a = [...arr];
      for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
      }
      return a;
    };
    const unwatched = filtered.filter(i => !(i.watched_at ?? 0));
    const watched = filtered.filter(i => (i.watched_at ?? 0) > 0);
    const ordered = [...shuffle(unwatched), ...shuffle(watched)];
    setFeedState({ items: ordered, start: 0 });
  };

  const toggleSelectKey = (key: string): void => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const runBatch = async (action: "star" | "unstar" | "tag" | "delete", tags?: string[]): Promise<void> => {
    const keys = [...selected];
    if (!keys.length || batchBusy) return;
    setBatchBusy(true);
    try {
      const r = await shorts.batch(keys, action, tags);
      setSelected(new Set());
      setBatchTagOpen(false);
      setBatchTagDraft("");
      if (action === "delete") setSelectMode(false);
      void client.invalidateQueries({ queryKey: ["shorts-list"] });
      const label = action === "star" ? "批量收藏" : action === "tag" ? "批量打标签" : action === "delete" ? "批量删除" : "批量操作";
      toast.success(`${label}完成`, `已处理 ${r.done} 条`);
    } catch (e) {
      toast.error("批量操作失败", e);
    } finally {
      setBatchBusy(false);
    }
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
  const warmRunning = !!data?.thumb_warming;
  const warmDone = data?.thumb_warm_done ?? 0;
  const warmTotal = data?.thumb_warm_total ?? 0;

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
      {/* Top Action & Background Task Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" className="btn btn-primary h-9 px-3.5 text-[13px]" disabled={filtered.length === 0} onClick={openShuffleFeed}>
            <ShuffleIcon size={15} />随便刷（{filtered.length}）
          </button>
          <button type="button" onClick={toggleGroupBatch}
            className={`btn h-9 px-3 text-[12.5px] ${groupByBatch ? "bg-accent-soft text-accent-text font-medium" : "btn-line"}`}>
            <StackIcon size={14} />{groupByBatch ? "合集已折叠" : "合集折叠"}
          </button>
          <button type="button" onClick={() => { setSelectMode(m => !m); setSelected(new Set()); }}
            className={`btn h-9 px-3 text-[12.5px] ${selectMode ? "bg-accent text-accent-ink font-medium" : "btn-line"}`}>
            <CheckSquareIcon size={14} />{selectMode ? "退出多选" : "多选"}
          </button>
          <button type="button" className="btn btn-line h-9 px-3 text-[12.5px]" onClick={() => void startScan(false)} disabled={data?.scanning}>
            <ArrowsClockwiseIcon size={14} className={data?.scanning ? "animate-spin" : ""} />
            {data?.scanning ? `索引中 ${data.scanned_dirs}/${data.total_dirs || "?"}` : "增量扫描"}
          </button>
          {warmRunning && (
            <span className="inline-flex h-9 items-center gap-1 rounded-full bg-surface px-2.5 text-[11.5px] text-muted hairline tabular"
              title="服务器正在后台自动补全短视频封面，无需手动操作">
              <FireIcon size={13} className="animate-pulse text-accent-text" />
              自动补全封面 {warmDone}/{warmTotal}
            </span>
          )}
          <button type="button" className={`btn btn-ghost h-9 px-2.5 text-[12.5px] ${dedupRunning ? "text-accent-text" : "text-muted hover:text-ink"}`} onClick={() => setDupOpen(true)}>
            <BroomIcon size={14} className={dedupRunning ? "animate-pulse" : ""} />
            {dedupRunning ? `后台去重 ${dedupDone}/${dedupTotal}` : "去重"}
          </button>
          {watchedCount > 0 && (
            <button type="button" className="btn btn-ghost h-9 px-2.5 text-[12.5px] text-muted hover:text-ink tabular" onClick={() => setHistoryOpen(true)}>
              <ClockCounterClockwiseIcon size={14} />最近看过 ({watchedCount})
            </button>
          )}
        </div>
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

      {/* Beautified Tags strip */}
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
              #{prettyShortTag(t)}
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

      {!listQuery.isPending && !listQuery.isError && displayCards.length === 0 && (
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
      {displayCards.length > 0 && (
        <>
          <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {displayCards.slice(0, visibleCount).map((card, idx) => {
              const item = card.lead;
              const isCollapsedBatch = !!(card.batchItems && card.batchItems.length > 1);
              const thumb = item.thumb ? adultImageSrc(item.thumb) : "";
              const isSelected = selected.has(item.key);
              const watched = (item.watched_at ?? 0) > 0;
              return (
                <motion.div key={isCollapsedBatch ? `batch:${item.batch_id}` : item.key} role="button" tabIndex={0}
                  onMouseEnter={() => { if (!selectMode) setHoveredKey(item.key); }}
                  onMouseLeave={() => { if (hoveredKey === item.key) setHoveredKey(""); }}
                  onClick={() => {
                    if (selectMode) {
                      toggleSelectKey(item.key);
                    } else if (isCollapsedBatch && card.batchItems) {
                      setFeedState({ items: card.batchItems, start: 0 });
                    } else {
                      setFeedState({ items: filtered, start: card.sourceIndex });
                    }
                  }}
                  onKeyDown={e => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      if (selectMode) toggleSelectKey(item.key);
                      else if (isCollapsedBatch && card.batchItems) setFeedState({ items: card.batchItems, start: 0 });
                      else setFeedState({ items: filtered, start: card.sourceIndex });
                    }
                  }}
                  className={`tile group/card cursor-pointer text-left ${isSelected ? "ring-2 ring-accent rounded-[12px]" : ""}`}
                  initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ ...spring.soft, delay: Math.min(idx, 16) * 0.015 }}>
                  <div className="relative aspect-[16/10] overflow-hidden rounded-[12px] bg-surface transition-transform duration-300 group-hover/card:-translate-y-0.5"
                    style={{ boxShadow: "inset 0 0 0 1px var(--line), var(--shadow-lift)" }}>
                    <ShortCardMedia item={item} thumb={thumb} hoverPreview={!selectMode && hoveredKey === item.key} />
                    {!selectMode && (
                      <span className="pointer-events-none absolute inset-0 grid place-items-center bg-black/0 transition-colors group-hover/card:bg-black/20">
                        <span className="grid size-9 scale-90 place-items-center rounded-full bg-black/55 text-white opacity-0 backdrop-blur-md transition-all group-hover/card:scale-100 group-hover/card:opacity-100">
                          <PlayIcon size={16} weight="fill" className="translate-x-0.5" />
                        </span>
                      </span>
                    )}
                    {selectMode && (
                      <span className={`absolute right-2 top-2 grid size-6 place-items-center rounded-full backdrop-blur-md ${isSelected ? "bg-accent text-accent-ink" : "bg-black/55 text-white/75"}`}>
                        <CheckCircleIcon size={16} weight={isSelected ? "fill" : "regular"} />
                      </span>
                    )}
                    {isCollapsedBatch ? (
                      <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-[6px] bg-accent px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-accent-ink tabular">
                        <StackIcon size={11} weight="bold" />共 {card.batchItems!.length} 段
                      </span>
                    ) : item.batch_total && item.batch_total > 1 ? (
                      <span className="absolute left-2 top-2 inline-flex items-center gap-0.5 rounded-[6px] bg-black/65 px-1.5 py-0.5 font-mono text-[10.5px] text-white backdrop-blur-md tabular">
                        <StackIcon size={11} />{item.batch_index}/{item.batch_total}
                      </span>
                    ) : null}
                    {watched && !selectMode && (
                      <span className="absolute right-2 top-2 rounded-[5px] bg-black/65 px-1.5 py-px text-[10px] text-white/80 backdrop-blur-md">已看</span>
                    )}
                    {item.duration ? (
                      <span className="absolute bottom-2 left-2 rounded-[6px] bg-black/65 px-1.5 py-0.5 font-mono text-[10.5px] text-white backdrop-blur-md tabular">
                        {formatClock(item.duration)}
                      </span>
                    ) : null}
                    {!selectMode && (
                      <button type="button" onClick={e => void quickStar(e, item)} aria-label={item.starred ? "取消收藏" : "收藏"}
                        className={`absolute bottom-2 right-2 grid size-7 place-items-center rounded-full backdrop-blur-md transition-opacity ${item.starred ? "bg-accent text-accent-ink opacity-100" : "bg-black/50 text-white/85 opacity-0 group-hover/card:opacity-100"}`}>
                        <HeartIcon size={13} weight={item.starred ? "fill" : "regular"} />
                      </button>
                    )}
                  </div>
                  <p className={`mt-1.5 line-clamp-1 text-[13px] font-medium ${watched ? "text-muted" : "text-ink"}`}>
                    {isCollapsedBatch ? (item.title || item.name).replace(/\s*\(\d+\/\d+\)$/, "") : (item.title || item.name)}
                  </p>
                  <p className="mt-0.5 truncate text-[11.5px] text-faint tabular">
                    {[item.date, item.size ? formatBytes(item.size) : "", (item.tags ?? []).slice(0, 2).map(t => `#${prettyShortTag(t)}`).join(" ")].filter(Boolean).join(" · ")}
                  </p>
                </motion.div>
              );
            })}
          </div>
          {visibleCount < displayCards.length && (
            <div className="mt-6 flex justify-center">
              <button type="button" className="btn btn-line h-10 px-6 text-[13px] tabular"
                onClick={() => setVisibleCount(c => c + 60)}>
                加载更多（已显示 {visibleCount} / {displayCards.length}）
              </button>
            </div>
          )}
        </>
      )}

      {/* Floating Batch Action Dock when in multi-select mode */}
      {selectMode && (
        <div className="glass fixed inset-x-3 bottom-[max(1rem,env(safe-area-inset-bottom))] z-40 mx-auto flex max-w-[560px] flex-wrap items-center justify-between gap-2 rounded-[16px] px-3.5 py-2.5 hairline"
          style={{ boxShadow: "var(--shadow-float)" }}>
          <div className="flex items-center gap-2 text-[12.5px]">
            <span className="font-medium text-ink tabular">已选 {selected.size} 项</span>
            <button type="button" className="text-accent-text hover:underline"
              onClick={() => setSelected(new Set(displayCards.slice(0, visibleCount).map(c => c.lead.key)))}>
              全选当前
            </button>
            {selected.size > 0 && (
              <button type="button" className="text-muted hover:text-ink" onClick={() => setSelected(new Set())}>清空</button>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button type="button" className="btn btn-line h-8 px-2.5 text-[12px]" disabled={selected.size === 0 || batchBusy}
              onClick={() => void runBatch("star")}>
              <HeartIcon size={13} />收藏
            </button>
            <button type="button" className="btn btn-line h-8 px-2.5 text-[12px]" disabled={selected.size === 0 || batchBusy}
              onClick={() => setBatchTagOpen(true)}>
              <TagIcon size={13} />打标签
            </button>
            <button type="button" className="btn btn-ghost h-8 px-2.5 text-[12px] text-danger hover:bg-danger/10" disabled={selected.size === 0 || batchBusy}
              onClick={() => void runBatch("delete")}>
              <TrashIcon size={13} />删除
            </button>
            <button type="button" className="icon-btn size-8" onClick={() => { setSelectMode(false); setSelected(new Set()); }} aria-label="关闭多选">
              <XIcon size={15} />
            </button>
          </div>
        </div>
      )}

      {/* Batch Tag Picker Sheet */}
      {batchTagOpen && (
        <Sheet open onClose={() => setBatchTagOpen(false)} width={440} title={`批量打标签（已选 ${selected.size} 条）`}>
          <div className="flex flex-wrap gap-2">
            {allTags.map(t => (
              <button key={t} type="button" disabled={batchBusy} onClick={() => void runBatch("tag", [t])}
                className="rounded-full bg-surface px-3 py-1 text-[12.5px] text-ink hairline hover:border-[var(--accent)] hover:text-accent-text">
                #{prettyShortTag(t)}
              </button>
            ))}
          </div>
          <form className="mt-4 flex gap-2" onSubmit={e => {
            e.preventDefault();
            const clean = batchTagDraft.trim().replace(/^#/, "");
            if (clean) void runBatch("tag", [clean]);
          }}>
            <input className="field h-9 text-[13px]" value={batchTagDraft} onChange={e => setBatchTagDraft(e.target.value)} placeholder="或输入新标签名…" />
            <button type="submit" className="btn btn-primary h-9 shrink-0 px-3.5 text-[12.5px]" disabled={!batchTagDraft.trim() || batchBusy}>应用</button>
          </form>
        </Sheet>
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

      {/* Recently Watched Short Videos Drawer */}
      {historyOpen && (
        <Sheet open onClose={() => setHistoryOpen(false)} width={560} title={`最近看过（${recentWatched.length}）`}
          footer={
            <>
              <button type="button" className="btn btn-ghost text-muted hover:text-ink" onClick={() => { setHistoryOpen(false); void clearWatched(); }}>
                <EyeSlashIcon size={14} />清空已看记录
              </button>
              <button type="button" className="btn btn-line ml-auto" onClick={() => setHistoryOpen(false)}>关闭</button>
            </>
          }>
          {recentWatched.length === 0 ? (
            <p className="py-8 text-center text-[13.5px] text-muted">还没有观看记录。</p>
          ) : (
            <div className="max-h-[58dvh] space-y-2 overflow-y-auto pr-0.5">
              {recentWatched.map((it, idx) => {
                const thumb = it.thumb ? adultImageSrc(it.thumb) : "";
                return (
                  <button key={it.key} type="button"
                    onClick={() => { setHistoryOpen(false); setFeedState({ items: recentWatched, start: idx }); }}
                    className="flex w-full items-center gap-3 rounded-[10px] bg-surface/60 p-2 text-left hairline transition-colors hover:border-[var(--accent)]">
                    <div className="relative h-[46px] w-[74px] shrink-0 overflow-hidden rounded-[7px] bg-surface">
                      {thumb
                        ? <img src={thumb} alt="" loading="lazy" className="size-full object-cover" />
                        : <span className="grid size-full place-items-center text-faint"><FilmSlateIcon size={18} /></span>}
                      {it.duration ? (
                        <span className="absolute bottom-1 left-1 rounded-[4px] bg-black/70 px-1 py-px font-mono text-[9.5px] text-white tabular">
                          {formatClock(it.duration)}
                        </span>
                      ) : null}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-medium text-ink">{it.title || it.name}</p>
                      <p className="mt-0.5 truncate text-[11.5px] text-faint tabular">
                        {[it.date, it.size ? formatBytes(it.size) : "", (it.tags ?? []).slice(0, 2).map(t => `#${prettyShortTag(t)}`).join(" ")].filter(Boolean).join(" · ")}
                      </p>
                    </div>
                    <span className="grid size-8 shrink-0 place-items-center rounded-full bg-surface text-muted">
                      <PlayIcon size={14} weight="fill" className="translate-x-px" />
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </Sheet>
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
