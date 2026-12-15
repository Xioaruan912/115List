import { FolderEditor, folderNames, usePrivatePrivacy } from "./ShortTools";
import {
  FolderIcon, ShieldCheckIcon, ArrowsClockwiseIcon, ArrowUpIcon, BroomIcon, CalendarBlankIcon, CheckCircleIcon, CheckSquareIcon,
  ClockCounterClockwiseIcon, EyeSlashIcon, FilmSlateIcon, FireIcon, HeartIcon, MagnifyingGlassIcon,
  PlayIcon, RectangleIcon, ShuffleIcon, SlidersHorizontalIcon, SquareHalfIcon, StackIcon, TagIcon,
  TrashIcon, XIcon,
} from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PrivatePhone,PhoneOptions,budget } from "../player/devices/phone/private/Session";
import { diversify } from "../player/devices/phone/private/policy";
import { useContext,useCallback, useEffect, useMemo, useRef, useState } from "react";
import { adultImageSrc } from "../api/adult";
import {
  formatShortTitle, prettyShortTag, shortOrientation, shorts, sortShortTags, type ShortItem, type ShortsListResp,
} from "../api/shorts";
import { apiBase } from "../lib/config";
import { formatBytes } from "../lib/format";
import { preloadHlsModule } from "../lib/hlsPrewarm";
import { QUALITY_KEY, loadShortsCardAspect, saveShortsCardAspect, type ShortsCardAspect } from "../lib/playerPrefs";
import { formatClock } from "../lib/progress";
import { discoverShorts, loadShortsSaver, saveShortsSaver, shortIdentity } from "../lib/shortsPlayback";
import { toast, useToasts } from "../stores/toast";
import { ErrorState } from "./ErrorState";
import { Menu } from "./Menu";
import { Sheet } from "./Sheet";
import { PrivateShortsPlayer } from "../player/spaces/private-short/PrivateShortsPlayer";

type ShortsFilter = "all" | "unwatched" | "starred" | "portrait" | "landscape" | "batch" | "hd";
type ShortsSort = "recent" | "random" | "duration" | "size";

const FILTERS: [ShortsFilter, string][] = [
  ["all", "全部"],
  ["unwatched", "未看"],
  ["starred", "收藏"],
  ["portrait", "竖屏"],
  ["landscape", "横屏"],
  ["batch", "合集"],
  ["hd", "高清"],
];

const SORTS: [ShortsSort, string][] = [
  ["recent", "最新"],
  ["random", "随机"],
  ["duration", "时长"],
  ["size", "体积"],
];

const GROUP_BATCH_KEY = "ppeelist:shorts-group-batch";

function readGroupBatch(): boolean {
  try { return localStorage.getItem(GROUP_BATCH_KEY) === "1"; } catch { return false; }
}

function ShortCardMedia({
  item,
  thumb,
  hoverPreview,
  cardAspect,
}: {
  item: ShortItem;
  thumb: string;
  hoverPreview: boolean;
  cardAspect: ShortsCardAspect;
}) {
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
    if (typeof window === "undefined" || !window.matchMedia("(pointer: fine)").matches) return;
    let cancelled = false;
    const ctrl = new AbortController();
    timerRef.current = window.setTimeout(() => {
      void shorts.play(item.key, "origin", { signal: ctrl.signal }).then(res => {
        if (cancelled) return;
        if (res.origin_url && (item.size ?? 0) < 60 * 1024 * 1024) {
          setPreviewUrl(`${apiBase}${res.origin_url}`);
        }
      }).catch(() => undefined);
    }, 480);
    return () => {
      cancelled = true;
      ctrl.abort();
      clearTimeout(timerRef.current);
      setPreviewUrl("");
    };
  }, [hoverPreview, item.key, item.size]);

  const ori = shortOrientation(item);
  const fitContain = cardAspect === "portrait" && ori === "landscape";
  const url = attempt === 0 ? thumb : `${thumb}${thumb.includes("?") ? "&" : "?"}r=${attempt}`;

  return (
    <>
      {(!thumb || failed) ? (
        <span className="absolute inset-0 grid place-items-center text-faint"><FilmSlateIcon size={28} /></span>
      ) : (
        <>
          {!loaded && <span className="skeleton absolute inset-0" />}
          {fitContain && loaded && (
            <img src={url} alt="" aria-hidden className="pointer-events-none absolute inset-0 size-full scale-110 object-cover opacity-40 blur-xl" />
          )}
          <img
            src={url}
            alt=""
            loading="lazy"
            decoding="async"
            onLoad={() => setLoaded(true)}
            onError={() => {
              if (attempt < 3) {
                window.setTimeout(() => setAttempt(a => a + 1), 2200 * (attempt + 1));
              } else {
                setFailed(true);
              }
            }}
            className={`thumb absolute inset-0 size-full transition-opacity duration-300 ${fitContain ? "object-contain" : "object-cover"} ${loaded ? "opacity-100" : "opacity-0"}`}
          />
        </>
      )}
      {previewUrl && (
        <video
          src={previewUrl}
          muted
          autoPlay
          loop
          playsInline
          className={`absolute inset-0 size-full ${fitContain ? "object-contain" : "object-cover"}`}
        />
      )}
    </>
  );
}

interface DisplayCard {
  lead: ShortItem;
  batchItems?: ShortItem[];
  sourceIndex: number;
}

export function ShortsSection({ onLock }: { onLock?: () => void } = {}) {
  const mobile=useContext(PrivatePhone);
  const phone=mobile?.session;
  const standard=usePrivatePrivacy(onLock,!phone);
  const privacy=mobile?.privacy??standard;
  const restricted=!!phone&&(privacy.incognito||mobile?.covered);
  const draft=phone?.draft??{};
  const [panel, setPanel] = useState<"privacy" | "folders" | "add" | null>(null);
  const [folder, setFolder] = useState(String(draft.folder??""));
  const signals = useRef(phone?.scores??new Map<string, number>());
  const onSignal = useCallback((key: string, ratio: number) => {
    if(phone){
      const prior=signals.current.get(key)??0;
      if(prior>-5)signals.current.set(key,ratio>=.75?Math.min(4,Math.max(0,prior)+2):ratio<.15?-1:0);
      return;
    }
    signals.current.set(key, ratio >= .75 ? 2 : ratio < .15 ? -1 : 0);
  }, [phone]);
  const client = useQueryClient();
  const [q, setQ] = useState(String(draft.q??""));
  const [filter, setFilter] = useState<ShortsFilter>((draft.filter as ShortsFilter)??"all");
  const [tag, setTag] = useState(String(draft.tag??""));
  const [dateFilter, setDateFilter] = useState(String(draft.dateFilter??""));
  const [sortBy, setSortBy] = useState<ShortsSort>((draft.sortBy as ShortsSort)??"recent");
  const [randSeed, setRandSeed] = useState(Number(draft.randSeed??1));
  const [visibleCount, setVisibleCount] = useState(60);
  const [groupByBatch, setGroupByBatch] = useState(readGroupBatch);
  const [cardAspect, setCardAspect] = useState<ShortsCardAspect>(loadShortsCardAspect);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [batchTagOpen, setBatchTagOpen] = useState(false);
  const [batchTagDraft, setBatchTagDraft] = useState("");
  const [batchBusy, setBatchBusy] = useState(false);
  const [hoveredKey, setHoveredKey] = useState("");
  const [dataSaver, setDataSaver] = useState(()=>phone?.get().saver??loadShortsSaver());
  const [feedState, setFeedState] = useState<{ items: ShortItem[]; start: number; seconds?: number } | null>(null);
  type Resume = { identity: string; key: string; seconds: number };
  const pointInFeed = useRef<Resume | null>(null);
  const [resume, setResume] = useState<(Resume & { queue: string[] }) | null>((draft.resume as Resume & {queue:string[]})??null);
  useEffect(()=>{
    if(phone && !privacy.incognito) phone.draft={q,tag,folder,dateFilter,filter,sortBy,randSeed,resume};
    if(phone && privacy.incognito)setResume(null);
  },[phone,privacy.incognito,q,tag,folder,dateFilter,filter,sortBy,randSeed,resume]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [dupOpen, setDupOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<Array<{ key: string; path: string }> | null>(null);
  const [manageMenu, setManageMenu] = useState<{ x: number; y: number } | null>(null);
  const [showTop, setShowTop] = useState(false);
  const [flashKey, setFlashKey] = useState("");

  const sentinelRef = useRef<HTMLDivElement>(null);
  const lastActiveKeyRef = useRef("");
  const warmedCardKeysRef = useRef<Set<string>>(new Set());
  const hoverWarmTimerRef = useRef(0);
  const cardWarmCtrl = useRef<AbortController | null>(null);
  const setSaver = (enabled: boolean): void => {
    if (enabled) {
      cardWarmCtrl.current?.abort();
      clearTimeout(hoverWarmTimerRef.current);
    }
    if(phone)phone.set({saver:enabled});else saveShortsSaver(enabled);
    setDataSaver(enabled);
  };
  useEffect(() => {
    const clearPrivateResume = () => {
      pointInFeed.current = null;
      setResume(null);
      setFeedState(null);
    };
    window.addEventListener("pagehide", clearPrivateResume);
    return () => {
      window.removeEventListener("pagehide", clearPrivateResume);
      clearTimeout(hoverWarmTimerRef.current);
      cardWarmCtrl.current?.abort();
    };
  }, []);
  const recordResume = useCallback((item: ShortItem, seconds: number) => {
    if (!Number.isFinite(seconds) || seconds < 0) return;
    pointInFeed.current = { key: item.key, identity: shortIdentity(item), seconds };
  }, []);
  const updateActiveKey = useCallback((key: string) => {
    lastActiveKeyRef.current = key;
  }, []);

  useEffect(() => {
    try { if (localStorage.getItem(QUALITY_KEY) === "origin") return; } catch { /* default: cloud */ }
    void preloadHlsModule().catch(() => undefined);
  }, []);

  useEffect(()=>{if(restricted){cardWarmCtrl.current?.abort();warmedCardKeysRef.current.clear()}},[restricted]);
  const warmCard = useCallback((item?: ShortItem) => {
    if (restricted || (phone && (phone.shield || budget()!=="full")) || dataSaver || !item || warmedCardKeysRef.current.has(item.key)) return;
    if (warmedCardKeysRef.current.size > 100) warmedCardKeysRef.current.clear();
    warmedCardKeysRef.current.add(item.key);
    let qPref = "";
    try { qPref = localStorage.getItem(QUALITY_KEY) ?? ""; } catch { /* ignore */ }
    if (qPref !== "origin") {
      if (!cardWarmCtrl.current || cardWarmCtrl.current.signal.aborted) cardWarmCtrl.current = new AbortController();
      void shorts.play(item.key, qPref, { signal: cardWarmCtrl.current.signal }).catch(() => { warmedCardKeysRef.current.delete(item.key); });
    }
  }, [dataSaver,phone,restricted]);

  const listQuery = useQuery({
    queryKey: ["shorts-list"],
    queryFn: shorts.list,
    staleTime: 15_000,
    retry: false,
    refetchInterval: query => {
      const d = query.state.data;
      if (!d) return false;
      if (d.scanning || d.thumb_warming) return 3000;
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
  const folders = useMemo(() => folderNames(items), [items]);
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
      if (folder && !it.folders?.includes(folder)) return false;
      if (filter === "unwatched" && (it.watched_at ?? 0) > 0) return false;
      if (filter === "starred" && !it.starred) return false;
      if (filter === "batch" && !(it.batch_total && it.batch_total > 1)) return false;
      if (filter === "portrait" && shortOrientation(it) !== "portrait") return false;
      if (filter === "landscape" && shortOrientation(it) !== "landscape") return false;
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
  }, [items, q, filter, tag, dateFilter, sortBy, randSeed, folder]);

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

  // Prewarm the lead card once the list settles so "顺序播" or card #1 starts instantly.
  useEffect(() => {
    if (dataSaver || displayCards.length === 0 || feedState) return;
    const t = window.setTimeout(() => warmCard(displayCards[0]?.lead), 320);
    return () => clearTimeout(t);
  }, [dataSaver, displayCards, feedState, warmCard]);

  // Infinite scroll sentinel for 5,000+ clips
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || visibleCount >= displayCards.length) return;
    const io = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) {
        setVisibleCount(c => Math.min(displayCards.length, c + 60));
      }
    }, { rootMargin: "600px" });
    io.observe(el);
    return () => io.disconnect();
  }, [visibleCount, displayCards.length]);

  useEffect(() => {
    const onScroll = (): void => setShowTop(window.scrollY > 900);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const hasActiveFilters = !!(folder || q.trim() || filter !== "all" || tag || dateFilter);
  const resetFilters = (): void => {
    setFolder("");
    setQ("");
    setFilter("all");
    setTag("");
    setDateFilter("");
  };

  const toggleGroupBatch = (): void => {
    setGroupByBatch(prev => {
      const next = !prev;
      try { if(!phone || !privacy.incognito)localStorage.setItem(GROUP_BATCH_KEY, next ? "1" : "0"); } catch { /* ignore */ }
      return next;
    });
  };

  const toggleCardAspect = (): void => {
    setCardAspect(prev => {
      const next: ShortsCardAspect = prev === "portrait" ? "landscape" : "portrait";
      if(!phone || !privacy.incognito)saveShortsCardAspect(next);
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
    const nextStarred = !it.starred;
    const prev = client.getQueryData<ShortsListResp>(["shorts-list"]);
    client.setQueryData<ShortsListResp>(["shorts-list"], old => {
      if (!old) return old;
      return {
        ...old,
        items: old.items.map(x => (x.key === it.key ? { ...x, starred: nextStarred } : x)),
      };
    });
    try {
      await shorts.star(it.key, nextStarred);
    } catch (err) {
      if (prev) client.setQueryData(["shorts-list"], prev);
      toast.error("操作失败", err);
    }
  };

  const openShuffleFeed = (): void => {
    if (!filtered.length) return;
    const ranked=discoverShorts(filtered,items,signals.current);
    const ordered=phone?diversify(ranked,phone.skip):ranked;
    if(!ordered.length){toast.info("已略过全部候选，可在隐私设置重置推荐");return}
    pointInFeed.current = null;
    lastActiveKeyRef.current = ordered[0]?.key ?? "";
    setFeedState({ items: ordered, start: 0 });
  };

  const openSequentialFeed = (start = 0, list = filtered, seconds = 0): void => {
    const clip = list[start];
    if (!clip) return;
    pointInFeed.current = { key: clip.key, identity: shortIdentity(clip), seconds };
    lastActiveKeyRef.current = clip.key;
    setFeedState({ items: list, start, seconds });
  };
  // Keep the exact session order, but resolve fresh metadata and skip deleted or replaced clips.
  const resumeQueue = useMemo(() => {
    if (!resume || !listQuery.isSuccess) return [];
    const available = new Map(items.map(it => [shortIdentity(it), it]));
    return resume.queue.map(id => available.get(id)).filter((it): it is ShortItem => !!it);
  }, [resume, items, listQuery.isSuccess]);
  const resumeIndex = resumeQueue.findIndex(it => it.key === resume?.key);
  const resumeItem = resumeQueue[resumeIndex];

  const handleCloseFeed = (queue: ShortItem[]): void => {
    const activeKey = lastActiveKeyRef.current;
    const point = pointInFeed.current;
    const active = queue.find(it => it.key === activeKey);
    if (active && !privacy.incognito) {
      const identity = shortIdentity(active);
      setResume({ key: active.key, identity, seconds: point?.identity === identity ? point.seconds : 0, queue: queue.map(shortIdentity) });
    } else setResume(null);
    setFeedState(null);
    if (privacy.incognito) { pointInFeed.current = null; lastActiveKeyRef.current = ""; return; }
    if (!activeKey) return;
    const idx = displayCards.findIndex(c => c.lead.key === activeKey || c.batchItems?.some(b => b.key === activeKey));
    if (idx >= 0 && idx + 12 > visibleCount) {
      setVisibleCount(idx + 24);
    }
    const cardKey = displayCards[idx]?.lead.key ?? activeKey;
    requestAnimationFrame(() => {
      const cardEl = document.querySelector<HTMLElement>(`[data-short-key="${CSS.escape(cardKey)}"]`);
      if (cardEl) {
        cardEl.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
        setFlashKey(cardKey);
        window.setTimeout(() => setFlashKey(cur => (cur === cardKey ? "" : cur)), 1600);
      }
    });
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
    // Use the exact keys displayed by the confirmation, not a later selection.
    const keys = action === "delete" ? pendingDelete?.map(it => it.key) : [...selected];
    if (!keys?.length || batchBusy) return;
    setPendingDelete(null);
    setBatchBusy(true);
    try {
      const r = await shorts.batch(keys, action, tags, action === "delete");
      if (action === "delete") {
        void client.invalidateQueries({ queryKey: ["shorts-duplicates"] });
        if (!Array.isArray(r.deleted_keys)) {
          setSelected(new Set());
          toast.info("请刷新核对删除结果", "服务端未返回逐项删除明细，请核对后重新选择。");
          return;
        }
        const deleted = new Set(r.deleted_keys);
        const remaining = keys.filter(k => !deleted.has(k));
        setSelected(new Set(remaining));
        if (remaining.length === 0) setSelectMode(false);
        const detail = `已删除 ${r.done} 条，失败 ${r.failed ?? 0} 条，未处理 ${r.unprocessed ?? 0} 条`;
        if (remaining.length || r.failed || r.unprocessed) useToasts.getState().push({ tone: "error", title: "部分文件未确认删除", detail });
        else toast.success("已删除所选文件", detail);
      } else {
        setSelected(new Set());
        setBatchTagOpen(false);
        setBatchTagDraft("");
        toast.success("批量操作完成", `已处理 ${r.done} 条`);
      }
    } catch (e) {
      if (action === "delete") toast.error("删除结果未确认，请刷新核对后再操作", e);
      else toast.error("批量操作失败", e);
    } finally {
      void client.invalidateQueries({ queryKey: ["shorts-list"] });
      setBatchBusy(false);
    }
  };

  const warmRunning = !!data?.thumb_warming;
  const warmDone = data?.thumb_warm_done ?? 0;
  const warmTotal = data?.thumb_warm_total ?? 0;
  const effectiveAspect: ShortsCardAspect = filter === "landscape" ? "landscape" : cardAspect;

  return (
    <div>
      {/* Row 1: Primary Playback Actions + Search + Compact Tools */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn btn-primary h-10 px-3 text-[14px] font-medium tabular" title="优先未看与感兴趣的视频，跳过重复文件" disabled={filtered.length === 0} onClick={openShuffleFeed}>
            <ShuffleIcon size={16} />推荐刷
          </button>
          <button type="button" className="btn btn-line h-10 px-3.5 text-[13.5px]" disabled={filtered.length === 0} onClick={() => openSequentialFeed(0)}>
            <PlayIcon size={15} weight="fill" />顺序播
          </button>
          <button type="button" className="btn btn-line size-10 px-0" aria-label="收藏夹" title="收藏夹" onClick={() => setPanel("folders")}><FolderIcon size={19} /></button>
          <button type="button" className={`btn size-10 px-0 ${privacy.incognito ? "btn-primary" : "btn-line"}`} aria-label="隐私设置" title="隐私设置" onClick={() => setPanel("privacy")}><ShieldCheckIcon size={19} /></button>
          <div className="flex w-full items-center gap-2 sm:w-auto sm:flex-1">
            <div className="relative min-w-0 flex-1 sm:min-w-[150px] sm:max-w-[260px]">
              <MagnifyingGlassIcon size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-faint" />
              <input
                className="field h-10 pl-9 pr-8 text-[14px]"
                value={q}
                onChange={e => setQ(e.target.value)}
                placeholder="搜标题、日期或标签…"
                aria-label="筛选短视频"
              />
              {q && (
                <button type="button" onClick={() => setQ("")} aria-label="清空搜索"
                  className="absolute right-2 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded-full text-faint hover:bg-[var(--hover)] hover:text-ink">
                  <XIcon size={14} />
                </button>
              )}
            </div>
            <button
              type="button"
              className={`btn h-10 px-3 text-[13px] ${selectMode ? "bg-accent font-medium text-accent-ink" : "btn-line"}`}
              onClick={e => {
                if (selectMode) {
                  setSelectMode(false);
                  setSelected(new Set());
                  return;
                }
                const r = e.currentTarget.getBoundingClientRect();
                setManageMenu({ x: r.right, y: r.bottom + 6 });
              }}
            >
              <SlidersHorizontalIcon size={15} />{selectMode ? "退出多选" : "管理"}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 max-sm:[&>button]:px-2 max-sm:[&>button]:gap-1 max-[360px]:[&>button>svg]:hidden">
          {data?.scanning && (
            <span className="inline-flex h-9 items-center gap-1.5 rounded-full bg-surface px-3 text-[12.5px] text-muted hairline tabular">
              <ArrowsClockwiseIcon size={14} className="animate-spin text-accent-text" />
              索引 {data.scanned_dirs}/{data.total_dirs || "?"}
            </span>
          )}
          {warmRunning && (
            <span className="inline-flex h-9 items-center gap-1.5 rounded-full bg-surface px-3 text-[12.5px] text-muted hairline tabular">
              <FireIcon size={14} className="animate-pulse text-accent-text" />
              补封 {warmDone}/{warmTotal}
            </span>
          )}
          <button type="button" aria-pressed={dataSaver} onClick={() => setSaver(!dataSaver)} className="btn btn-line h-9 px-3 text-[13px]"
            title="只加载当前视频，不预热邻近视频，不自动回退原画">省流模式</button>
          <button type="button" onClick={toggleGroupBatch}
            className={`btn h-9 px-3 text-[13px] ${groupByBatch ? "bg-accent-soft font-medium text-accent-text" : "btn-line"}`}>
            <StackIcon size={15} />{groupByBatch ? "合集已折叠" : "合集折叠"}
          </button>
          <button type="button" onClick={toggleCardAspect} title="切换卡片比例"
            className="btn btn-line h-9 px-3 text-[13px]">
            {effectiveAspect === "portrait" ? <SquareHalfIcon size={15} /> : <RectangleIcon size={15} />}
            {effectiveAspect === "portrait" ? "竖版" : "横版"}
          </button>
          {watchedCount > 0 && (
            <button type="button" className="btn btn-line h-9 px-3 text-[13px] tabular" onClick={() => setHistoryOpen(true)}>
              <ClockCounterClockwiseIcon size={15} />看过 ({watchedCount})
            </button>
          )}
        </div>
      </div>

      {!phone && privacy.curtain}
      {(folder || privacy.incognito) && <div className="mt-3 flex flex-wrap gap-2">
        {folder && <button type="button" className="btn btn-line max-w-full" onClick={() => setFolder("")}><FolderIcon /><span className="truncate">{folder}</span><XIcon /></button>}
        {privacy.incognito && <button type="button" className="btn btn-line" onClick={() => setPanel("privacy")}><ShieldCheckIcon />无痕播放中</button>}
      </div>}
      {panel && <Sheet open onClose={() => setPanel(null)} title={panel === "privacy" ? "隐私设置" : panel === "add" ? "加入收藏夹" : "收藏夹"}>
        {panel === "privacy" ? <div className="space-y-4">
          <label className="flex min-h-11 items-center justify-between gap-2">无痕播放
            <input type="checkbox" className="size-5" checked={privacy.incognito} onChange={e => {
              privacy.setIncognito(e.target.checked);
              setResume(null);
              pointInFeed.current = null;
              setFlashKey("");
            }} />
          </label>
          <p className="text-sm text-muted">不新增已看记录、续播位置或推荐偏好。主动收藏和打标签仍会保存。</p>
          <label className="flex items-center justify-between">切到后台后上锁
            <select className="field h-11 max-w-36" value={privacy.delay} onChange={e => privacy.changeDelay(Number(e.target.value))}>
              {phone && <option value={-1}>立即上锁</option>}<option value={30}>30 秒</option><option value={60}>1 分钟</option><option value={300}>5 分钟</option><option value={0}>仅遮挡</option>
            </select>
          </label>
          <PhoneOptions/>
          {phone && !privacy.incognito && <button type="button" className="btn btn-line h-11 w-full" onClick={()=>{phone.scores.clear();phone.skip.clear();toast.info("已重置本次推荐")}}>重置本次推荐</button>}
        </div> : panel === "add" ? <FolderEditor items={items} keys={[...selected]} onDone={() => { setPanel(null); setSelectMode(false); setSelected(new Set()); }} />
        : <div className="space-y-2">
          {!folders.length && <p className="py-3 text-sm text-muted">多选视频后点「收藏夹」，或从播放队列创建。</p>}
          {folders.map(name => <button key={name} type="button" className="btn btn-line min-h-11 w-full justify-start" onClick={() => { resetFilters(); setFolder(name); setPanel(null); }}>
            <FolderIcon /><span className="truncate">{name}</span>
          </button>)}
          <button className="btn btn-primary h-11 w-full" onClick={() => { setPanel(null); setSelectMode(true); }}>选择视频整理</button>
        </div>}
      </Sheet>}

      {resume && resumeItem && !selectMode && (
        <div className="mt-3 flex items-center gap-1 rounded-2xl bg-surface p-1.5 hairline">
          <button type="button" aria-label="继续本次播放" title="继续本次播放" aria-describedby="short-resume-info"
            className="flex min-w-0 flex-1 items-center gap-2 rounded-xl px-1 text-left hover:bg-accent-soft"
            onClick={() => openSequentialFeed(resumeIndex, resumeQueue, resume.seconds)}>
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-accent text-accent-ink"><PlayIcon size={18} weight="fill" /></span>
            <span id="short-resume-info" className="min-w-0">
              <span className="block truncate text-sm font-medium">{formatShortTitle(resumeItem)}</span>
              <span className="block text-xs text-muted tabular">继续 {formatClock(resume.seconds)} · {resumeIndex + 1}/{resumeQueue.length}</span>
            </span>
          </button>
          {resume.seconds > 0 && <button type="button" aria-label="从头播放" className="btn btn-line h-10 px-3" onClick={() => openSequentialFeed(resumeIndex, resumeQueue)}>从头</button>}
          <button type="button" className="icon-btn size-10" aria-label="移除本次续播" title="移除本次续播" onClick={() => { pointInFeed.current = null; setResume(null); }}><XIcon size={16} /></button>
        </div>
      )}

      {/* Row 2: Clean Filter & Sort Strip */}
      <div className="mt-3.5 flex items-center gap-2 overflow-x-auto pb-1 [scrollbar-width:none]">
        <div className="flex shrink-0 items-center gap-1.5">
          {FILTERS.map(([k, lbl]) => (
            <button key={k} type="button" onClick={() => setFilter(k)}
              className={`h-9 shrink-0 rounded-full px-3.5 text-[13.5px] transition-colors ${filter === k ? "bg-accent font-medium text-accent-ink" : "text-muted hairline hover:text-ink"}`}>
              {lbl}
            </button>
          ))}
        </div>
        <span className="mx-1 h-4 w-px shrink-0 bg-line" />
        <div className="flex shrink-0 items-center gap-1">
          {SORTS.map(([k, lbl]) => (
            <button key={k} type="button" onClick={() => { setSortBy(k); if (k === "random") setRandSeed(s => s + 1); }}
              className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-[10px] px-3 text-[13px] transition-colors ${sortBy === k ? "bg-accent-soft font-medium text-accent-text" : "text-muted hover:text-ink"}`}>
              {k === "random" && sortBy === "random" && <ArrowsClockwiseIcon size={13} />}
              {lbl}
            </button>
          ))}
        </div>
        {hasActiveFilters && (
          <button type="button" onClick={resetFilters}
            className="ml-auto inline-flex h-8 shrink-0 items-center gap-1 rounded-full bg-surface px-3 text-[12.5px] text-muted hairline hover:text-ink">
            <XIcon size={13} />重置筛选
          </button>
        )}
      </div>

      {/* Tags strip */}
      {allTags.length > 0 && (
        <div className="mt-2.5 flex items-center gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none]">
          <span className="inline-flex shrink-0 items-center gap-1 text-[13px] text-faint"><TagIcon size={14} />标签</span>
          {tag && (
            <button type="button" onClick={() => setTag("")} className="h-8 shrink-0 rounded-full bg-surface px-3 text-[13px] text-muted hairline hover:text-ink">
              全部
            </button>
          )}
          {allTags.map(t => (
            <button key={t} type="button" onClick={() => setTag(cur => cur === t ? "" : t)}
              className={`h-8 shrink-0 rounded-full px-3 text-[13px] transition-colors ${tag === t ? "bg-accent font-medium text-accent-ink" : "text-muted hairline hover:text-ink"}`}>
              #{prettyShortTag(t)}
            </button>
          ))}
        </div>
      )}

      {/* Dates strip */}
      {dates.length > 1 && (
        <div className="mt-2 flex items-center gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none]">
          <span className="inline-flex shrink-0 items-center gap-1 text-[13px] text-faint"><CalendarBlankIcon size={14} />日期</span>
          {dateFilter && (
            <button type="button" onClick={() => setDateFilter("")} className="h-8 shrink-0 rounded-full bg-surface px-3 text-[13px] text-muted hairline hover:text-ink">
              全部
            </button>
          )}
          {dates.slice(0, 16).map(d => (
            <button key={d} type="button" onClick={() => setDateFilter(cur => cur === d ? "" : d)}
              className={`h-8 shrink-0 rounded-full px-3 font-mono text-[12.5px] transition-colors tabular ${dateFilter === d ? "bg-accent font-medium text-accent-ink" : "text-muted hairline hover:text-ink"}`}>
              {d.slice(5)}
            </button>
          ))}
        </div>
      )}

      {/* Loading / Error / Empty */}
      {listQuery.isPending && (
        <div className={`mt-5 grid gap-3 ${effectiveAspect === "portrait" ? "grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6" : "grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5"}`}>
          {Array.from({ length: 12 }, (_, i) => (
            <div key={i} className={`skeleton rounded-[14px] ${effectiveAspect === "portrait" ? "aspect-[3/4]" : "aspect-[16/10]"}`} />
          ))}
        </div>
      )}
      {listQuery.isError && <div className="mt-8"><ErrorState error={listQuery.error} onRetry={() => listQuery.refetch()} /></div>}

      {!listQuery.isPending && !listQuery.isError && displayCards.length === 0 && (
        <div className="mt-16 text-center">
          <p className="text-[16px] font-medium text-ink">
            {items.length === 0
              ? (data?.scanning ? "正在后台限速扫描短视频目录，首批入库后会自动展示…" : "短视频库还没有入库内容")
              : "没有符合当前筛选条件的短视频"}
          </p>
          <div className="mt-4 flex justify-center gap-2">
            {items.length === 0 && !data?.scanning && (
              <button type="button" className="btn btn-primary h-10 px-5 text-[14px]" onClick={() => void startScan(true)}>
                立即扫描短视频目录
              </button>
            )}
            {items.length > 0 && hasActiveFilters && (
              <button type="button" className="btn btn-line h-10 px-5 text-[14px]" onClick={resetFilters}>
                重置筛选条件
              </button>
            )}
          </div>
        </div>
      )}

      {/* Adaptive Cover Grid */}
      {displayCards.length > 0 && (
        <>
          <div className={`mt-5 grid ${effectiveAspect === "portrait" ? "grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6" : "grid-cols-2 gap-3.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5"}`}>
            {displayCards.slice(0, visibleCount).map(card => {
              const item = card.lead;
              const isCollapsedBatch = !!(card.batchItems && card.batchItems.length > 1);
              const thumb = item.thumb ? adultImageSrc(item.thumb) : "";
              const isSelected = selected.has(item.key);
              const isHighlighted = flashKey === item.key || !!card.batchItems?.some(b => b.key === flashKey);
              const watched = (item.watched_at ?? 0) > 0;
              const titleText = formatShortTitle({
                ...item,
                title: isCollapsedBatch ? (item.title || item.name).replace(/\s*\(\d+\/\d+\)$/, "") : item.title,
                batch_index: isCollapsedBatch ? undefined : item.batch_index,
                batch_total: isCollapsedBatch ? undefined : item.batch_total,
              });
              const metaParts = [
                item.date ? item.date.slice(5) : "",
                (item.tags ?? [])[0] ? `#${prettyShortTag(item.tags![0])}` : "",
                item.size ? formatBytes(item.size) : "",
              ].filter(Boolean);

              return (
                <div
                  key={isCollapsedBatch ? `batch:${item.batch_id}` : item.key}
                  data-short-key={item.key}
                  role="button"
                  tabIndex={0}
                  onPointerEnter={e => {
                    if (selectMode || dataSaver) return;
                    if (e.pointerType === "mouse") {
                      setHoveredKey(item.key);
                      clearTimeout(hoverWarmTimerRef.current);
                      hoverWarmTimerRef.current = window.setTimeout(() => warmCard(item), 160);
                    }
                  }}
                  onPointerLeave={() => {
                    clearTimeout(hoverWarmTimerRef.current);
                    if (hoveredKey === item.key) setHoveredKey("");
                  }}
                  onTouchStart={() => { if (!selectMode) warmCard(item); }}
                  onClick={() => {
                    if (selectMode) {
                      toggleSelectKey(item.key);
                    } else if (isCollapsedBatch && card.batchItems) {
                      openSequentialFeed(0, card.batchItems);
                    } else {
                      openSequentialFeed(card.sourceIndex, filtered);
                    }
                  }}
                  onKeyDown={e => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      if (selectMode) toggleSelectKey(item.key);
                      else if (isCollapsedBatch && card.batchItems) openSequentialFeed(0, card.batchItems);
                      else openSequentialFeed(card.sourceIndex, filtered);
                    }
                  }}
                  className={`tile group/card cursor-pointer text-left ${isSelected || isHighlighted ? "rounded-[14px] ring-2 ring-accent" : ""}`}
                >
                  <div
                    className={`relative overflow-hidden rounded-[14px] bg-surface transition-transform duration-200 [@media(hover:hover)_and_(pointer:fine)]:group-hover/card:-translate-y-0.5 ${effectiveAspect === "portrait" ? "aspect-[3/4]" : "aspect-[16/10]"}`}
                    style={{ boxShadow: "inset 0 0 0 1px var(--line), var(--shadow-lift)" }}
                  >
                    <ShortCardMedia
                      item={item}
                      thumb={thumb}
                      hoverPreview={!restricted && !dataSaver && !selectMode && hoveredKey === item.key}
                      cardAspect={effectiveAspect}
                    />
                    <span className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/75 via-black/20 to-transparent" />
                    {!selectMode && (
                      <span className="pointer-events-none absolute inset-0 grid place-items-center bg-black/0 transition-colors group-hover/card:bg-black/20">
                        <span className="grid size-10 scale-90 place-items-center rounded-full bg-black/60 text-white opacity-0 backdrop-blur-md transition-all group-hover/card:scale-100 group-hover/card:opacity-100">
                          <PlayIcon size={18} weight="fill" className="translate-x-0.5" />
                        </span>
                      </span>
                    )}
                    {selectMode && (
                      <span className={`absolute right-2 top-2 grid size-7 place-items-center rounded-full backdrop-blur-md ${isSelected ? "bg-accent text-accent-ink" : "bg-black/60 text-white/80"}`}>
                        <CheckCircleIcon size={18} weight={isSelected ? "fill" : "regular"} />
                      </span>
                    )}
                    {isCollapsedBatch ? (
                      <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-[8px] bg-accent px-2 py-0.5 font-mono text-[12px] font-semibold text-accent-ink tabular">
                        <StackIcon size={13} weight="bold" />共 {card.batchItems!.length} 段
                      </span>
                    ) : item.batch_total && item.batch_total > 1 ? (
                      <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-[8px] bg-black/70 px-2 py-0.5 font-mono text-[12px] text-white backdrop-blur-md tabular">
                        <StackIcon size={13} />{item.batch_index}/{item.batch_total}
                      </span>
                    ) : null}
                    {watched && !selectMode && (
                      <span className="absolute right-2 top-2 rounded-[7px] bg-black/70 px-2 py-0.5 text-[12px] text-white/90 backdrop-blur-md">已看</span>
                    )}
                    {item.duration ? (
                      <span className="absolute bottom-2 left-2 rounded-[7px] bg-black/70 px-2 py-0.5 font-mono text-[12px] text-white backdrop-blur-md tabular">
                        {formatClock(item.duration)}
                      </span>
                    ) : null}
                    {!selectMode && (
                      <button
                        type="button"
                        onClick={e => void quickStar(e, item)}
                        aria-label={item.starred ? "取消收藏" : "收藏"}
                        className={`absolute bottom-2 right-2 grid size-8 place-items-center rounded-full backdrop-blur-md transition-opacity ${item.starred ? "bg-accent text-accent-ink opacity-100" : "bg-black/55 text-white/90 opacity-0 group-hover/card:opacity-100 max-sm:opacity-85"}`}
                      >
                        <HeartIcon size={15} weight={item.starred ? "fill" : "regular"} />
                      </button>
                    )}
                  </div>
                  <p className={`mt-2 line-clamp-1 text-[14px] font-medium leading-snug ${watched ? "text-muted" : "text-ink"}`}>
                    {titleText}
                  </p>
                  <p className="mt-0.5 truncate text-[12.5px] text-muted tabular">
                    {metaParts.join(" · ") || "短视频"}
                  </p>
                </div>
              );
            })}
          </div>
          {visibleCount < displayCards.length && (
            <div ref={sentinelRef} className="mt-7 flex justify-center">
              <button type="button" className="btn btn-line h-10 px-6 text-[13.5px] tabular"
                onClick={() => setVisibleCount(c => c + 60)}>
                继续加载（已显示 {visibleCount} / {displayCards.length}）
              </button>
            </div>
          )}
        </>
      )}

      {/* Floating Scroll-to-Top Button */}
      {showTop && !selectMode && !feedState && (
        <button
          type="button"
          onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
          aria-label="回到顶部"
          className="glass fixed bottom-[max(1.25rem,env(safe-area-inset-bottom))] right-4 z-30 inline-flex h-10 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium text-ink hairline sm:right-6"
          style={{ boxShadow: "var(--shadow-float)" }}
        >
          <ArrowUpIcon size={15} />顶部
        </button>
      )}

      {/* Manage Dropdown / Bottom Sheet */}
      <Menu
        open={!!manageMenu}
        x={manageMenu?.x ?? 0}
        y={manageMenu?.y ?? 0}
        onClose={() => setManageMenu(null)}
        entries={[
          { label: "多选批量操作", icon: <CheckSquareIcon size={16} />, run: () => { setSelectMode(true); setSelected(new Set()); } },
          "divider",
          { label: data?.scanning ? "正在扫描目录…" : "增量扫描新内容", icon: <ArrowsClockwiseIcon size={16} />, disabled: !!data?.scanning, run: () => void startScan(false) },
          { label: "全量重新扫描", icon: <ArrowsClockwiseIcon size={16} />, disabled: !!data?.scanning, run: () => void startScan(true) },
          { label: "查看疑似重复视频", icon: <BroomIcon size={16} />, run: () => setDupOpen(true) },
        ]}
      />

      {/* Floating Batch Action Dock when in multi-select mode */}
      {selectMode && (
        <div className="glass fixed inset-x-3 bottom-[max(1rem,env(safe-area-inset-bottom))] z-40 mx-auto flex max-w-[580px] flex-wrap items-center justify-between gap-2 rounded-[16px] px-4 py-3 hairline"
          style={{ boxShadow: "var(--shadow-float)" }}>
          <div className="flex items-center gap-2.5 text-[13.5px]">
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
            <button type="button" className="btn btn-line h-9 px-3" disabled={!selected.size || batchBusy} onClick={() => setPanel("add")}>收藏夹</button>
            <button type="button" className="btn btn-line h-9 px-3 text-[13px]" disabled={selected.size === 0 || batchBusy}
              onClick={() => void runBatch("star")}>
              <HeartIcon size={14} />收藏
            </button>
            <button type="button" className="btn btn-line h-9 px-3 text-[13px]" disabled={selected.size === 0 || batchBusy}
              onClick={() => setBatchTagOpen(true)}>
              <TagIcon size={14} />打标签
            </button>
            <button type="button" className="btn btn-ghost h-9 px-3 text-[13px] text-danger hover:bg-danger/10" disabled={selected.size === 0 || batchBusy}
              onClick={() => setPendingDelete(items.filter(it => selected.has(it.key)).map(({ key, path }) => ({ key, path })))}>
              <TrashIcon size={14} />删除
            </button>
            <button type="button" className="icon-btn size-9" onClick={() => { setSelectMode(false); setSelected(new Set()); }} aria-label="关闭多选">
              <XIcon size={16} />
            </button>
          </div>
        </div>
      )}

      {pendingDelete && (
        <Sheet open onClose={() => setPendingDelete(null)} width={440} title={`删除所选的 ${pendingDelete.length} 个文件？`}
          footer={<>
            <button type="button" className="btn btn-line" onClick={() => setPendingDelete(null)}>取消</button>
            <button type="button" className="btn bg-danger text-white" onClick={() => void runBatch("delete")}>确认删除</button>
          </>}>
          <p className="mb-2 text-sm">将从网盘删除以下文件，不只是移出短视频列表。</p>
          <ul className="space-y-1 break-all text-xs text-muted">{pendingDelete.map(it =>
            <li key={it.key}>{it.path}</li>)}</ul>
        </Sheet>
      )}

      {/* Batch Tag Picker Sheet */}
      {batchTagOpen && (
        <Sheet open onClose={() => setBatchTagOpen(false)} width={440} title={`批量打标签（已选 ${selected.size} 条）`}>
          <div className="flex flex-wrap gap-2">
            {allTags.map(t => (
              <button key={t} type="button" disabled={batchBusy} onClick={() => void runBatch("tag", [t])}
                className="rounded-full bg-surface px-3.5 py-1.5 text-[13px] text-ink hairline hover:border-[var(--accent)] hover:text-accent-text">
                #{prettyShortTag(t)}
              </button>
            ))}
          </div>
          <form className="mt-4 flex gap-2" onSubmit={e => {
            e.preventDefault();
            const clean = batchTagDraft.trim().replace(/^#/, "");
            if (clean) void runBatch("tag", [clean]);
          }}>
            <input className="field h-10 text-[14px]" value={batchTagDraft} onChange={e => setBatchTagDraft(e.target.value)} placeholder="或输入新标签名…" />
            <button type="submit" className="btn btn-primary h-10 shrink-0 px-4 text-[13.5px]" disabled={!batchTagDraft.trim() || batchBusy}>应用</button>
          </form>
        </Sheet>
      )}

      {/* Full-Screen Immersive Shorts Feed */}
      {feedState && (
        <PrivateShortsPlayer
          items={feedState.items}
          allItems={items}
          allTags={allTags}
          startIndex={feedState.start}
          onClose={handleCloseFeed}
          onActiveKeyChange={updateActiveKey}
          dataSaver={dataSaver}
          onDataSaverChange={setSaver}
          initialTime={feedState.seconds}
          incognito={privacy.incognito}
          onLock={onLock}
          onSignal={privacy.incognito ? undefined : onSignal}
          onResumePoint={privacy.incognito ? undefined : recordResume}
          onMutate={() => void client.invalidateQueries({ queryKey: ["shorts-list"] })}
        />
      )}

      {/* Recently Watched Short Videos Drawer */}
      {historyOpen && (
        <Sheet open onClose={() => setHistoryOpen(false)} width={560} title={`最近看过（${recentWatched.length}）`}
          footer={
            <>
              <button type="button" className="btn btn-ghost text-[13.5px] text-muted hover:text-ink" onClick={() => { setHistoryOpen(false); void clearWatched(); }}>
                <EyeSlashIcon size={15} />清空已看记录
              </button>
              <button type="button" className="btn btn-line ml-auto text-[13.5px]" onClick={() => setHistoryOpen(false)}>关闭</button>
            </>
          }>
          {recentWatched.length === 0 ? (
            <p className="py-8 text-center text-[14px] text-muted">还没有观看记录。</p>
          ) : (
            <div className="max-h-[58dvh] space-y-2 overflow-y-auto pr-0.5">
              {recentWatched.map((it, idx) => {
                const thumb = it.thumb ? adultImageSrc(it.thumb) : "";
                return (
                  <button key={it.key} type="button"
                    onClick={() => { setHistoryOpen(false); openSequentialFeed(idx, recentWatched); }}
                    className="flex w-full items-center gap-3 rounded-[12px] bg-surface/60 p-2.5 text-left hairline transition-colors hover:border-[var(--accent)]">
                    <div className="relative h-[52px] w-[82px] shrink-0 overflow-hidden rounded-[8px] bg-surface">
                      {thumb
                        ? <img src={thumb} alt="" loading="lazy" className="size-full object-cover" />
                        : <span className="grid size-full place-items-center text-faint"><FilmSlateIcon size={20} /></span>}
                      {it.duration ? (
                        <span className="absolute bottom-1 left-1 rounded-[5px] bg-black/75 px-1.5 py-px font-mono text-[12px] text-white tabular">
                          {formatClock(it.duration)}
                        </span>
                      ) : null}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[14px] font-medium text-ink">{formatShortTitle(it)}</p>
                      <p className="mt-0.5 truncate text-[12.5px] text-muted tabular">
                        {[it.date, it.size ? formatBytes(it.size) : "", (it.tags ?? []).slice(0, 2).map(t => `#${prettyShortTag(t)}`).join(" ")].filter(Boolean).join(" · ")}
                      </p>
                    </div>
                    <span className="grid size-9 shrink-0 place-items-center rounded-full bg-surface text-muted">
                      <PlayIcon size={15} weight="fill" className="translate-x-px" />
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
        <Sheet open onClose={() => setDupOpen(false)} width={600} title="疑似重复视频">
          <p className="mb-3 text-sm text-muted">仅按索引中的文件大小和摘要列出候选，不会删除文件。旧索引可通过全量扫描更新。</p>
          {dupQuery.isPending && <div className="skeleton h-32 rounded-[12px]" />}
          {dupQuery.isError && <ErrorState compact error={dupQuery.error} onRetry={() => dupQuery.refetch()} />}
          {!dupQuery.isPending && !dupQuery.isError && (dupQuery.data?.groups ?? []).length === 0 && (
            <p className="py-8 text-center text-[14px] text-muted">当前索引没有可确认的候选组。</p>
          )}
          {(dupQuery.data?.groups ?? []).length > 0 && (
            <div className="max-h-[55dvh] space-y-3 overflow-y-auto pr-0.5">
              {(dupQuery.data?.groups ?? []).map((group, gi) => (
                <div key={gi} className="rounded-[12px] p-3.5 hairline">
                  <p className="text-[13px] font-medium text-muted tabular">
                    候选组 #{gi + 1} · {group.length} 份 · {group[0].size ? formatBytes(group[0].size) : ""}
                  </p>
                  <ul className="mt-2.5 space-y-2">
                    {group.map(it => (
                      <li key={it.key} className="flex items-center justify-between gap-2 rounded-[10px] bg-surface/60 px-3 py-2.5">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-[13.5px] font-medium text-ink">{formatShortTitle(it)}</span>
                          </div>
                          <p className="mt-0.5 truncate font-mono text-[12px] text-faint">{it.path}</p>
                        </div>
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
