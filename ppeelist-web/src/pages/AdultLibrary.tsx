import { PrivateCinema, MovieQueue, type Cinema } from "../components/PrivateCinema";
import { usePrivatePrivacy } from "../components/ShortTools";
import { Sheet } from "../components/Sheet";
import { prewarmNextEpisode } from "../lib/episodePrewarm";
import { FolderIcon, ListBulletsIcon, ShieldCheckIcon } from "@phosphor-icons/react";
import { usePlayerDevice } from "../player/shared/device";
import { PrivatePhone, usePrivateSession, PhoneOptions, budget } from "../player/devices/phone/private/Session";
import { resumeAt } from "../player/devices/phone/private/policy";
import { privatePicks, isFinished, isInProgress, startTime } from "../lib/privatePlayback";
import "../styles/vault.css";
import { EyeIcon, EyeSlashIcon, FunnelIcon } from "@phosphor-icons/react";
import { useLite } from "../lib/lite";
import {
  ArrowLeftIcon, ArrowsClockwiseIcon, BellIcon, CardsIcon, ClockCounterClockwiseIcon, CloudArrowDownIcon, DotsThreeIcon, FilmSlateIcon, KeyIcon, LockSimpleIcon, MagnetIcon, MagnifyingGlassIcon, PlayIcon, RectangleIcon, ShuffleIcon, SparkleIcon, SquareHalfIcon, SquaresFourIcon, StarIcon, UserIcon, UsersIcon, XIcon,
} from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { motion } from "motion/react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "wouter";
import { tasks } from "../api/admin";
import { adult, adultImageSrc, cancelPrivateProgress, getAdultToken, setAdultPaths, setSeekTarget, type AdultItem } from "../api/adult";
import { AdultActorWorksSheet, AdultDetailSheet, AdultFollowsSheet, AdultOrganizeSheet, AdultResourceSheet } from "../components/AdultSheets";
import { ErrorState } from "../components/ErrorState";
import { Menu } from "../components/Menu";
import { ShortsSection } from "../components/ShortsSection";
import { ThemeButton } from "../components/TopBar";
import { passwordFor, rememberPassword } from "../hooks/useDir";
import { formatBytes } from "../lib/format";
import { spring } from "../lib/motion";
import { join } from "../lib/path";
import { formatClock } from "../lib/progress";
import { useSession } from "../stores/session";
import { toast } from "../stores/toast";
import { useUi } from "../stores/ui";

const Viewer = lazy(() => import("../components/Viewer").then(m => ({ default: m.Viewer })));

type AdultFilter = "watching" | "all" | "starred" | "unwatched" | "watched" | "unscraped" | "中字" | "4K" | "破解" | "无码";
type AdultSort = "recent" | "date" | "rating" | "code" | "runtime";

const BASE_FILTERS: [AdultFilter, string][] = [
  ["all", "全部"],
  ["starred", "收藏"],
  ["watching", "在看"],
  ["unwatched", "未看"],
  ["watched", "历史"],
  ["中字", "中字"],
  ["4K", "4K"],
  ["破解", "破解"],
  ["无码", "无码"],
];

const quickFilters = new Set<AdultFilter>(["all", "starred", "watching", "unwatched", "watched"]);

const SORTS: [AdultSort, string][] = [
  ["recent", "最近添加"],
  ["date", "发行日期"],
  ["rating", "评分最高"],
  ["code", "番号"],
  ["runtime", "片长"],
];

const CONTINUE_KEY = "ppeelist:adult-continue-watching";

function readShowContinue(): boolean {
  try { return localStorage.getItem(CONTINUE_KEY) === "1"; } catch { return false; }
}

function VaultGate({ onUnlocked }: { onUnlocked: () => void }) {
  const [, navigate] = useLocation();
  const [pwd, setPwd] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const submit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (!pwd.trim() || busy) return;
    setBusy(true);
    setErr("");
    try {
      await adult.unlock(pwd);
      setPwd("");
      onUnlocked();
    } catch {
      setErr("口令不正确，请重试");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid min-h-dvh place-items-center px-4">
      <motion.div className="vault-gate w-full max-w-[380px] rounded-[var(--radius-sheet)] bg-surface p-6 hairline"
        style={{ boxShadow: "var(--shadow-float)" }}
        initial={{ opacity: 0, y: 18, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={spring.soft}>
        <div className="flex items-center justify-between">
          <span className="grid size-11 place-items-center rounded-[12px] bg-accent-soft text-accent-text">
            <KeyIcon size={22} weight="fill" />
          </span>
          <button type="button" className="btn btn-ghost h-9 px-2.5 text-[13px]" onClick={() => navigate("/")}>
            <ArrowLeftIcon size={15} />返回文件
          </button>
        </div>
        <h1 className="mt-6 text-[25px] font-semibold tracking-[-0.02em]">输入访问口令</h1>
        <form className="mt-5 space-y-3" onSubmit={e => void submit(e)}>
          <input type="password" className="field h-12 text-base" placeholder="访问口令"
            value={pwd} onChange={e => { setPwd(e.target.value); setErr(""); }} autoFocus aria-label="访问口令" />
          {err && <p role="alert" className="text-[12.5px] text-danger">{err}</p>}
          <button type="submit" className="btn btn-primary h-11 w-full text-[14px]" disabled={!pwd.trim() || busy}>
            {busy ? "验证中…" : "继续"}
          </button>
        </form>
      </motion.div>
    </div>
  );
}

export default function AdultLibrary() {
  const [, navigate] = useLocation();
  const client = useQueryClient();

  const statusQuery = useQuery({
    queryKey: ["adult-status"],
    queryFn: adult.status,
    refetchOnWindowFocus: "always",
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  useEffect(()=>{
    const hide=()=>{
      document.querySelectorAll("video,audio").forEach(el=>(el as HTMLMediaElement).pause());
      cancelPrivateProgress();
      if(useUi.getState().viewer) useUi.getState().closeViewer();
      navigate("/",{replace:true});
    };
    const shortcut=(e:KeyboardEvent)=>{
      if(e.altKey && e.code==="KeyH"){e.preventDefault();hide();}
    };
    window.addEventListener("private-hide",hide);
    window.addEventListener("keydown",shortcut,true);
    return ()=>{window.removeEventListener("private-hide",hide);window.removeEventListener("keydown",shortcut,true);};
  },[navigate]);

  // Always re-lock when leaving /@private or closing/reloading the page so reopening prompts for password.
  useEffect(() => {
    const lockQuietly = (): void => {
      cancelPrivateProgress();
      if (!getAdultToken()) return;
      client.setQueryData(["adult-status"], (status: Awaited<ReturnType<typeof adult.status>> | undefined) => status && { ...status, unlocked: false, paths: [] });
      void adult.lock().catch(() => undefined);
    };
    window.addEventListener("pagehide", lockQuietly);
    return () => {
      window.removeEventListener("pagehide", lockQuietly);
      lockQuietly();
      client.removeQueries({predicate:q=>/^(adult-|shorts-|subtitle-search|subtitle-files)/.test(String(q.queryKey[0]))});
      try { sessionStorage.removeItem("tgvio_seek_to"); } catch { /* unavailable */ }
    };
  }, [client]);

  const enabled = statusQuery.data?.enabled ?? false;
  const unlocked = !!statusQuery.data?.unlocked && (!statusQuery.data.has_password || !!getAdultToken());

  const libQuery = useQuery({
    queryKey: ["adult-library"],
    queryFn: adult.library,
    enabled: enabled && unlocked,
    staleTime: 60_000,
    refetchOnWindowFocus: "always",
    retry: false,
    refetchInterval: q => {
      const data = q.state.data;
      return data && (data.pending_thumbs ?? 0) > 0 && q.state.dataUpdateCount < 25 ? 4000 : useUi.getState().viewer ? false : 60_000;
    },
  });

  const followsQuery = useQuery({
    queryKey: ["adult-follows"],
    queryFn: adult.follows,
    enabled: enabled && unlocked,
    staleTime: 5 * 60_000,
    retry: false,
  });

  const actorsQuery = useQuery({
    queryKey: ["adult-actors"],
    queryFn: adult.actors,
    enabled: enabled && unlocked,
    staleTime: 5 * 60_000,
    retry: false,
  });

  const wishlistQuery = useQuery({
    queryKey: ["adult-wishlist"],
    queryFn: adult.wishlist,
    enabled: enabled && unlocked,
    staleTime: 60_000,
    retry: false,
  });

  // Live offline download progress pill for private library
  const prevOfflineCount = useRef(0);
  const offlineQuery = useQuery({
    queryKey: ["adult-offline-undone"],
    queryFn: () => tasks.undone("offline_download").catch(() => []),
    enabled: enabled && unlocked,
    staleTime: 5_000,
    retry: false,
    refetchInterval: q => ((q.state.data?.length ?? 0) > 0 ? 5000 : 30_000),
  });

  const [section, setSection] = useState<"long" | "shorts">(() => {
    try {
      return sessionStorage.getItem("ppeelist:space-section") === "shorts" ? "shorts" : "long";
    } catch {
      return "long";
    }
  });
  const [folder,setFolder] = useState("");
  const [panel,setPanel] = useState<"queue" | "folders" | "privacy" | null>(null);
  const [order,setOrder] = useState<string[]>([]);
  const [autoplay,setAutoplay] = useState(false);
  const [currentKey,setCurrentKey] = useState("");
  const suggested = useRef(new Set<string>());
  const phone = usePlayerDevice().device === "phone";
  const privacy = usePrivatePrivacy(() => void lockNow(), unlocked && (phone || section === "long"), phone ? "ppeelist:phone-lock" : "long-lock");
  const mobile=usePrivateSession(phone && unlocked,privacy);
  const [previousKey,setPreviousKey]=useState("");
  const [mode,setMode]=useState<"order"|"shuffle"|"single">("order");
  useEffect(()=>{
    if(!unlocked && phone)privacy.setIncognito(false);
    if(phone && privacy.incognito){cancelPrivateProgress();setPreviousKey("");suggested.current.clear()}
  },[phone,unlocked,privacy.incognito,privacy.setIncognito]);
  useEffect(() => {
    if (!unlocked) cancelPrivateProgress();
    if (unlocked && section === "long") return;
    setPreviousKey("");setMode("order");
    setPanel(null);
    setFolder("");
    setOrder([]);
    setCurrentKey("");
    setAutoplay(false);
    suggested.current.clear();
  }, [unlocked, section]);
  const switchSection = (next: "long" | "shorts"): void => {
    setSection(next);
    if(phone && privacy.incognito)return;
    try { sessionStorage.setItem("ppeelist:space-section", next); } catch { /* ignore */ }
  };
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<AdultFilter>("all");
  const [actor, setActor] = useState("");
  const [actorMatchNames, setActorMatchNames] = useState<string[]>([]);
  const [tagFilter, setTagFilter] = useState<{ kind: "studio" | "series" | "genre"; value: string } | null>(null);
  const [sortBy, setSortBy] = useState<AdultSort>("recent");
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [aspectOverride, setAspectOverride] = useState<"landscape" | "portrait" | null>(null);
  const [viewMode, setViewMode] = useState<"grid" | "deck" | "actors">("grid");
  const lite = useLite();
  const [advanced, setAdvanced] = useState(false);
  const [maskOverride, setMaskOverride] = useState<boolean | null>(null);
  const masked = maskOverride ?? (libQuery.data?.blur ?? statusQuery.data?.blur ?? false);
  const [scanning, setScanning] = useState(false);
  const [activeItem, setActiveItem] = useState<AdultItem | null>(null);
  const [finderQuery, setFinderQuery] = useState<string | null>(null);
  const [playlistTarget, setPlaylistTarget] = useState("");
  const [actorWorksTarget, setActorWorksTarget] = useState<string | null>(null);
  const [organizeOpen, setOrganizeOpen] = useState(false);
  const [followsOpen, setFollowsOpen] = useState(false);
  const [mobileMenu, setMobileMenu] = useState(false);
  const [showContinue, setShowContinue] = useState(readShowContinue);
  const toggleShowContinue = (): void => {
    setShowContinue(prev => {
      const next = !prev;
      try { if(!phone || !privacy.incognito)localStorage.setItem(CONTINUE_KEY, next ? "1" : "0"); } catch { /* ignore */ }
      return next;
    });
  };
  const clearContinue = async (keys?: string[]): Promise<void> => {
    try {
      cancelPrivateProgress();
      await adult.clearProgress(keys);
      void client.invalidateQueries({ queryKey: ["adult-library"] });
      toast.info(keys && keys.length === 1 ? "已移出继续观看" : "已清空继续观看");
    } catch (e) {
      toast.error("清空失败", e);
    }
  };
  const viewerOpen = useUi(state => !!state.viewer);
  const [viewerWanted, setViewerWanted] = useState(viewerOpen);
  if (viewerOpen && !viewerWanted) setViewerWanted(true);

  const [opening, setOpening] = useState("");
  const launch = useRef<symbol | null>(null);
  const cancelLaunch = () => { launch.current = null; setOpening(""); };
  useEffect(() => () => { launch.current = null; }, []);

  const playItem = async (item: AdultItem, at?: number): Promise<void> => {
    if (launch.current) return;
    const request = Symbol();
    const token = getAdultToken();
    const previous = useUi.getState().viewer;
    launch.current = request;
    setOpening(item.key);
    try {
      const target = await adult.play(item.key);
      if (launch.current !== request || getAdultToken() !== token || useUi.getState().viewer !== previous || document.hidden) return;
      if (target.password) rememberPassword(target.dir, target.password);
      const fullPath = join(target.dir, target.name);
      if(mobile.value?.session.shield)return;
      setSeekTarget(fullPath, phone ? resumeAt(startTime(item,at),at) : startTime(item, at));
      if(phone && currentKey!==item.key && !privacy.incognito)setPreviousKey(currentKey);
      setCurrentKey(item.key);
      setPanel(null);
      setActiveItem(null);
      useUi.getState().openViewer(target.dir, target.name, null);
    } catch (e) {
      if (launch.current === request) toast.error("打开播放失败", e);
    } finally {
      if (launch.current === request) cancelLaunch();
    }
  };

  const siteTitle = useSession(s => s.settings.site_title) || "OpenList";
  useEffect(() => { document.title = siteTitle; }, [siteTitle]);

  const paths = libQuery.data?.paths ?? statusQuery.data?.paths ?? [];
  useEffect(() => {
    if (paths.length > 0) setAdultPaths(paths);
  }, [paths]);

  const activeOffline = useMemo(() => {
    const list = Array.isArray(offlineQuery.data) ? offlineQuery.data : [];
    if (!paths.length) return [];
    return list.filter(t => paths.some(p => t.name.includes(p) || (t.status ?? "").includes(p)));
  }, [offlineQuery.data, paths]);

  useEffect(() => {
    if (prevOfflineCount.current > 0 && activeOffline.length === 0) {
      void adult.scan().then(() => client.invalidateQueries({ queryKey: ["adult-library"] })).catch(() => undefined);
    }
    prevOfflineCount.current = activeOffline.length;
  }, [activeOffline.length, client]);

  const items = libQuery.data?.items ?? [];
  const folders = useMemo(() => [...new Set(items.flatMap(it => it.folders ?? []))].sort((a,b) => a.localeCompare(b,"zh")), [items]);
  const queue = useMemo(() => {
    const byKey = new Map(items.map(it => [it.key,it]));
    return order.map(id => byKey.get(id)).filter((it): it is AdultItem => !!it);
  }, [items, order]);
  const aspect = aspectOverride ?? (libQuery.data?.aspect ?? statusQuery.data?.aspect ?? "landscape");
  const defaultDir = paths[0] ?? "";

  const currentActiveItem = useMemo(() => {
    if (!activeItem) return null;
    return items.find(i => i.key === activeItem.key) ?? activeItem;
  }, [activeItem, items]);

  const unscrapedCount = useMemo(() => items.filter(it => !it.scraped).length, [items]);
  const filterOptions = useMemo<[AdultFilter, string][]>(() => {
    if (unscrapedCount > 0) {
      return [...BASE_FILTERS, ["unscraped", `待补全 ${unscrapedCount}`]];
    }
    return BASE_FILTERS;
  }, [unscrapedCount]);

  const topGenres = useMemo(() => {
    const counts = new Map<string, number>();
    for (const it of items) {
      for (const g of it.genres ?? []) {
        if (g) counts.set(g, (counts.get(g) ?? 0) + 1);
      }
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
  }, [items]);

  useEffect(() => {
    if (section !== "long") return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      if (activeItem || finderQuery !== null || actorWorksTarget || organizeOpen || followsOpen || viewerOpen) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (e.target as HTMLElement | null)?.isContentEditable) return;
      e.preventDefault();
      searchInputRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [section, activeItem, finderQuery, actorWorksTarget, organizeOpen, followsOpen, viewerOpen]);

  const continueWatching = useMemo(() =>
    items.filter(isInProgress).sort((a, b) => (b.watched_at ?? 0) - (a.watched_at ?? 0)).slice(0, 8),
  [items]);

  const unseenFollowReleases = useMemo(() => {
    const out: { actor: string; code: string; title: string; date?: string }[] = [];
    for (const f of followsQuery.data?.follows ?? []) {
      for (const r of f.releases ?? []) {
        if (!r.in_library) out.push({ actor: f.actor, code: r.code, title: r.title, date: r.date });
      }
    }
    return out.slice(0, 10);
  }, [followsQuery.data]);

  const queuedWishCount = useMemo(() =>
    (wishlistQuery.data?.items ?? []).filter(w => w.status === "queued").length,
  [wishlistQuery.data]);
  const bellBadgeCount = unseenFollowReleases.length + queuedWishCount;

  const topActors = useMemo(() => {
    if (actorsQuery.data?.actors?.length) {
      return actorsQuery.data.actors.slice(0, 12).map(a => [a.name, a.count, a.match_names] as const);
    }
    const counts = new Map<string, number>();
    for (const it of items) {
      for (const a of it.actors ?? []) counts.set(a, (counts.get(a) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([n, c]) => [n, c, [n]] as const);
  }, [items, actorsQuery.data]);

  const actorCards = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (actorsQuery.data?.actors?.length) {
      return actorsQuery.data.actors.filter(a =>
        !needle || a.name.toLowerCase().includes(needle) || (a.aliases ?? []).some(al => al.toLowerCase().includes(needle)),
      );
    }
    const followedSet = new Set((followsQuery.data?.follows ?? []).map(f => f.actor));
    const map = new Map<string, { name: string; aliases?: string[]; match_names: string[]; count: number; avatar?: string; fallback_cover?: string; followed: boolean; cup?: string; height?: string }>();
    for (const it of items) {
      const cover = it.cover || it.thumb || "";
      for (const name of it.actors ?? []) {
        const cur = map.get(name);
        if (cur) {
          cur.count += 1;
          if (!cur.fallback_cover && cover) cur.fallback_cover = cover;
        } else {
          map.set(name, { name, match_names: [name], count: 1, fallback_cover: cover, followed: followedSet.has(name) });
        }
      }
    }
    return [...map.values()]
      .filter(a => !needle || a.name.toLowerCase().includes(needle))
      .sort((a, b) => (b.followed ? 1 : 0) - (a.followed ? 1 : 0) || b.count - a.count || a.name.localeCompare(b.name));
  }, [items, followsQuery.data, actorsQuery.data, q]);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const activeMatchSet = actor ? new Set(actorMatchNames.length > 0 ? actorMatchNames : [actor]) : null;
    const list = items.filter(it => {
      if (folder && !it.folders?.includes(folder)) return false;
      if (activeMatchSet && !(it.actors ?? []).some(a => activeMatchSet.has(a))) return false;
      if (filter === "starred" && !it.starred) return false;
      if (filter === "watching" && !isInProgress(it)) return false;
      if (filter === "unwatched" && (isFinished(it) || isInProgress(it))) return false;
      if (filter === "watched" && !(it.watched_at || (it.pos ?? 0) > 0)) return false;
      if (filter === "unscraped" && it.scraped) return false;
      if (filter !== "all" && filter !== "watching" && filter !== "starred" && filter !== "unwatched" && filter !== "watched" && filter !== "unscraped" && !(it.file_tags ?? []).includes(filter)) return false;
      if (tagFilter) {
        if (tagFilter.kind === "studio" && it.studio !== tagFilter.value) return false;
        if (tagFilter.kind === "series" && it.series !== tagFilter.value) return false;
        if (tagFilter.kind === "genre" && !(it.genres ?? []).includes(tagFilter.value)) return false;
      }
      if (needle) {
        const hay = `${it.code} ${it.title ?? ""} ${it.name} ${it.studio ?? ""} ${it.series ?? ""} ${(it.actors ?? []).join(" ")} ${(it.genres ?? []).join(" ")}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
    return [...list].sort((a, b) => {
      if (filter === "watched") return (b.watched_at ?? 0) - (a.watched_at ?? 0) || (b.at ?? 0) - (a.at ?? 0);
      if (sortBy === "date") return (b.date || "").localeCompare(a.date || "");
      if (sortBy === "rating") return (b.rating ?? 0) - (a.rating ?? 0) || (b.at ?? 0) - (a.at ?? 0);
      if (sortBy === "code") return (a.code || a.name).localeCompare(b.code || b.name);
      if (sortBy === "runtime") return (b.runtime ?? 0) - (a.runtime ?? 0);
      return (b.at ?? 0) - (a.at ?? 0);
    });
  }, [items, q, filter, actor, actorMatchNames, tagFilter, sortBy, folder]);

  const hasActiveFilters = !!(folder || q.trim() || filter !== "all" || actor || tagFilter);
  const resetAllFilters = (): void => {
    setFolder("");
    setQ("");
    setFilter("all");
    setActor("");
    setActorMatchNames([]);
    setTagFilter(null);
  };

  const triggerScan = async (): Promise<void> => {
    if (scanning) return;
    setScanning(true);
    try {
      const r = await adult.scan();
      await client.invalidateQueries({ queryKey: ["adult-library"] });
      toast.success(`扫描完成，索引 ${r.scanned} 项`, r.stats.pending > 0 ? `正在后台限速刮削 ${r.stats.pending} 部` : undefined);
    } catch (e) { toast.error("扫描失败", e); } finally { setScanning(false); }
  };

  const quickStar = async (e: React.MouseEvent, item: AdultItem): Promise<void> => {
    e.stopPropagation();
    const next = !item.starred;
    try {
      await adult.star(item.key, next);
      void client.invalidateQueries({ queryKey: ["adult-library"] });
    } catch (err) { toast.error("收藏操作失败", err); }
  };

  const pickRandom = (): void => {
    const chosen = privatePicks(filtered, items, suggested.current)[0];
    if (!chosen) { toast.info("当前筛选下没有影片"); return; }
    if (!privacy.incognito) suggested.current.add(chosen.code?.trim().toUpperCase() || "file:" + chosen.key);
    cancelLaunch();
    setActiveItem(chosen);
  };

  const lockNow = async (): Promise<void> => {
    cancelLaunch();
    if (useUi.getState().viewer) useUi.getState().closeViewer();
    setPanel(null);
    client.removeQueries({ queryKey: ["shorts-list"] });
    client.removeQueries({ queryKey: ["shorts-duplicates"] });
    const pendingLock = adult.lock();
    client.setQueryData(["adult-status"], { ...statusQuery.data, unlocked: false, paths: [] });
    resetAllFilters();
    setMaskOverride(null);
    setActiveItem(null);
    setAdvanced(false);
    setMobileMenu(false);
    client.removeQueries({ queryKey: ["adult-follows"] });
    client.removeQueries({ queryKey: ["adult-offline-undone"] });
    void client.removeQueries({ queryKey: ["adult-library"] });
    void client.removeQueries({ queryKey: ["adult-actors"] });
    void client.removeQueries({ queryKey: ["adult-wishlist"] });
    toast.info("已锁定");
    await pendingLock;
  };

  if (statusQuery.isPending) {
    return <div className="grid min-h-dvh place-items-center"><span className="loader-bars" aria-hidden><i /><i /><i /><i /></span></div>;
  }

  if (statusQuery.isError && !statusQuery.data) {
    return <main className="grid min-h-dvh place-items-center p-5">
      <ErrorState title="无法读取访问状态" error={statusQuery.error} onRetry={() => statusQuery.refetch()} />
    </main>;
  }

  if (!enabled) {
    return (
      <div className="grid min-h-dvh place-items-center px-4">
        <div className="max-w-[380px] text-center">
          <span className="mx-auto grid size-12 place-items-center rounded-[14px] bg-surface text-faint hairline"><LockSimpleIcon size={22} /></span>
          <h1 className="mt-4 text-[18px] font-semibold">扩展空间未启用</h1>
          <p className="mt-1.5 text-[13.5px] leading-relaxed text-muted">请前往「管理 › 设置 › 扩展库」开启并配置目录。</p>
          <div className="mt-5 flex justify-center gap-2">
            <button className="btn btn-line" onClick={() => navigate("/")}>返回文件</button>
            <button className="btn btn-primary" onClick={() => navigate("/@manage/settings")}>前往设置</button>
          </div>
        </div>
      </div>
    );
  }

  if (!unlocked) {
    return <VaultGate onUnlocked={() => void client.invalidateQueries({ queryKey: ["adult-status"] })} />;
  }

  const position = queue.findIndex(it => it.key === currentKey);
  const upcoming = position >= 0 && autoplay && (!phone || mode!=="single") ? queue[position + 1] : undefined;
  const cinema: Cinema = {
    incognito: privacy.incognito, autoplay, setAutoplay, queue, folders,
    phone:phone ? {mode, previous:items.find(it=>it.key===previousKey),select(next){
      setMode(next);setAutoplay(true);
      if(next==="shuffle"){
        const tail=queue.filter(it=>it.key!==currentKey);
        for(let i=tail.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[tail[i],tail[j]]=[tail[j],tail[i]]}
        setOrder([...queue.filter(it=>it.key===currentKey),...tail].map(it=>it.key));
      }
    }}:undefined,
    current: items.find(it => it.key === currentKey),
    busy: !!opening, change: list => setOrder(list.map(it => it.key)),
    play: item => void playItem(item), lock: () => void lockNow(),
    next: upcoming && {
      key: upcoming.key,
      fileName: upcoming.name,
      title: upcoming.title || upcoming.name,
      play: () => { if (!document.hidden && useUi.getState().viewer) void playItem(upcoming); },
      prewarm: (signal?: AbortSignal, qualityPref?: string) => {
        const connection = (navigator as Navigator & {connection?: { saveData?: boolean; effectiveType?: string }}).connection;
        if (document.hidden || (phone && (mobile.value?.session.shield || budget()!=="full")) || privacy.incognito || connection?.saveData || connection?.effectiveType?.includes("2g")) return;
        const session = useUi.getState().viewer;
        const token = getAdultToken();
        return (phone?adult.play(upcoming.key,signal):adult.play(upcoming.key)).then(target => {
          if (!signal?.aborted && !document.hidden && !mobile.value?.session.shield && token === getAdultToken() && session === useUi.getState().viewer) {
            return prewarmNextEpisode({
              path: join(target.dir, target.name),
              password: target.password || passwordFor(target.dir),
              qualityPref,
              cloudCapable: true,
              privateSpace: true,
              sensitive: true,
              signal,
            });
          }
          return false;
        }).catch(() => false);
      },
    },
  };

  return (
    <PrivatePhone.Provider value={mobile.value}>
    {mobile.curtain}
    <PrivateCinema.Provider value={section === "long" ? cinema : null}>
    <div className="min-h-dvh">
      {privacy.curtain}
      <header className="vault-top glass sticky top-0 z-30 flex h-14 items-center gap-1 px-2 sm:gap-2 sm:px-6"
        style={{ borderBottom: "1px solid var(--line)" }}>
        <button className="icon-btn max-sm:size-8" onClick={() => window.dispatchEvent(new Event("private-hide"))} title="返回文件 · Alt+H" aria-label="返回文件">
          <ArrowLeftIcon size={17} />
        </button>
        <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
          <LockSimpleIcon size={16} weight="fill" className="shrink-0 text-accent-text max-sm:hidden" />
          <div className="inline-flex shrink-0 items-center rounded-full bg-surface p-0.5 hairline" role="tablist" aria-label="私密片库分区">
            <button type="button" role="tab" aria-selected={section === "long"} onClick={() => switchSection("long")}
              className={`h-8 rounded-full px-3.5 text-[13.5px] font-medium transition-colors sm:h-9 sm:px-4 ${section === "long" ? "bg-accent text-accent-ink" : "text-muted hover:text-ink"}`}>
              长视频
            </button>
            <button type="button" role="tab" aria-selected={section === "shorts"} onClick={() => switchSection("shorts")}
              className={`h-8 rounded-full px-3.5 text-[13.5px] font-medium transition-colors sm:h-9 sm:px-4 ${section === "shorts" ? "bg-accent text-accent-ink" : "text-muted hover:text-ink"}`}>
              短视频
            </button>
          </div>
          {activeOffline.length > 0 && (
            <span className="hidden items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-text sm:inline-flex tabular">
              <CloudArrowDownIcon size={12} />离线中 {activeOffline.length}
            </span>
          )}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-1.5">
          {section === "long" && (
            <>
              <button className={`icon-btn max-sm:hidden ${showContinue ? "text-accent-text" : ""}`} onClick={toggleShowContinue}
                aria-pressed={showContinue} title={showContinue ? "隐藏继续观看" : "显示继续观看"} aria-label={showContinue ? "隐藏继续观看" : "显示继续观看"}>
                <ClockCounterClockwiseIcon size={16} weight={showContinue ? "fill" : "regular"} />
              </button>
              <button className="icon-btn max-sm:hidden" onClick={pickRandom} title="随便看一部" aria-label="随便看一部">
                <ShuffleIcon size={16} />
              </button>
              <button className="btn btn-primary h-8 shrink-0 px-2.5 text-[12px] sm:h-9 sm:px-3 sm:text-[12.5px]" onClick={() => setFinderQuery("")} aria-label="找资源">
                <MagnetIcon size={14} /><span className="max-[370px]:hidden">找资源</span>
              </button>
              <button className="icon-btn max-sm:hidden" onClick={() => setOrganizeOpen(true)} title="整理（扁平化 / 归档 / 去重 / 命名）" aria-label="整理片库">
                <SparkleIcon size={16} />
              </button>
              <button className="icon-btn relative max-sm:hidden" onClick={() => setFollowsOpen(true)} title={bellBadgeCount > 0 ? `订阅与心愿单（${bellBadgeCount} 条新动态）` : "订阅与心愿单"} aria-label="订阅与心愿单">
                <BellIcon size={16} />
                {bellBadgeCount > 0 && (
                  <span className="absolute -right-0.5 -top-0.5 grid min-w-[16px] h-4 place-items-center rounded-full bg-accent px-1 font-mono text-[10px] font-semibold text-accent-ink tabular">
                    {bellBadgeCount > 9 ? "9+" : bellBadgeCount}
                  </span>
                )}
              </button>
              <button className="icon-btn max-sm:hidden" onClick={() => void triggerScan()} disabled={scanning} title="扫描新片" aria-label="扫描新片">
                <ArrowsClockwiseIcon size={16} className={scanning ? "animate-spin" : ""} />
              </button>
              <button className="icon-btn max-sm:hidden" onClick={() => setAspectOverride(aspect === "landscape" ? "portrait" : "landscape")}
                title={aspect === "landscape" ? "切换竖版海报" : "切换横版封面"} aria-label="切换封面比例">
                {aspect === "landscape" ? <SquareHalfIcon size={16} /> : <RectangleIcon size={16} />}
              </button>
              <button className="icon-btn relative size-8 sm:hidden" onClick={() => setMobileMenu(true)} aria-label="更多操作">
                <DotsThreeIcon size={19} weight="bold" />
                {bellBadgeCount > 0 && <span className="absolute right-1 top-1 size-1.5 rounded-full bg-accent" />}
              </button>
            </>
          )}
          {statusQuery.data?.has_password && (
            <button className="icon-btn max-sm:size-8 text-accent-text" onClick={() => void lockNow()} title="立即上锁" aria-label="立即上锁">
              <LockSimpleIcon size={16} weight="fill" />
            </button>
          )}
          <div className="max-sm:hidden"><ThemeButton /></div>
        </div>
      </header>

      <Menu open={mobileMenu} x={0} y={0} onClose={() => setMobileMenu(false)} entries={[
        { label: "随便看一部", icon: <ShuffleIcon size={15} />, run: pickRandom },
        { label: showContinue ? "隐藏继续观看" : "显示继续观看", icon: <ClockCounterClockwiseIcon size={15} />, run: toggleShowContinue },
        { label: "整理片库（扁平化 / 去重 / 命名）", icon: <SparkleIcon size={15} />, run: () => setOrganizeOpen(true) },
        { label: bellBadgeCount > 0 ? `订阅与心愿单（${bellBadgeCount} 新）` : "订阅与心愿单", icon: <BellIcon size={15} />, run: () => setFollowsOpen(true) },
        { label: scanning ? "正在扫描新片…" : "扫描新片", icon: <ArrowsClockwiseIcon size={15} />, run: () => void triggerScan() },
        { label: viewMode === "actors" ? "返回影片网格" : "演员墙视图", icon: viewMode === "actors" ? <SquaresFourIcon size={15} /> : <UsersIcon size={15} />, run: () => setViewMode(m => m === "actors" ? "grid" : "actors") },
        { label: viewMode === "deck" ? "切换网格模式" : "切换横滑大卡模式", icon: viewMode === "deck" ? <SquaresFourIcon size={15} /> : <CardsIcon size={15} />, run: () => setViewMode(m => m === "deck" ? "grid" : "deck") },
      ]} />

      <main className="vault-main mx-auto max-w-[1400px] px-3 pb-24 pt-5 sm:px-8" data-masked={masked && section === "long" ? "" : undefined}>
        {section === "shorts" ? <ShortsSection onLock={() => void lockNow().catch(() => toast.info("本地已锁定"))} /> : <>
        <div className="vault-heading mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-baseline gap-2">
            <h1 className="text-[24px] font-semibold tracking-tight sm:text-[34px]">私密片库</h1>
            {libQuery.data && <span className="text-sm text-muted tabular" role="status">
              {viewMode === "actors" ? actorCards.length + " 人" : filtered.length + " 部"}
            </span>}
          </div>
          <div className="flex items-center gap-1">
            <button type="button" className="icon-btn" title={masked ? "显示封面" : "隐藏封面"}
              aria-label={masked ? "显示封面" : "隐藏封面"} aria-pressed={masked} onClick={() => setMaskOverride(!masked)}>
              {masked ? <EyeSlashIcon size={19} /> : <EyeIcon size={19} />}
            </button>
            <div className="flex rounded-xl bg-surface p-1 hairline" role="group" aria-label="浏览方式">
              {([["grid", "网格", SquaresFourIcon], ["deck", "横滑", CardsIcon], ["actors", "演员", UsersIcon]] as const).map(([id, label, Icon]) =>
                <button key={id} type="button" aria-label={label} title={label} aria-pressed={viewMode === id}
                  className="relative grid h-9 w-10 place-items-center rounded-lg text-muted aria-pressed:text-ink sm:w-12"
                  onClick={() => setViewMode(id)}>
                  {viewMode === id && <motion.span layoutId="vault-view" transition={spring.snappy} className="absolute inset-0 rounded-lg bg-raised shadow-sm" />}
                  <Icon size={18} className="relative" weight={viewMode === id ? "fill" : "regular"} />
                </button>)}
            </div>
          </div>
        </div>
        <div className="vault-tools mb-4">
          <div className="mb-3 flex items-center gap-1.5 max-[375px]:[&>button]:px-2">
            <button type="button" className="btn btn-primary h-10 shrink-0 px-3" onClick={pickRandom}><ShuffleIcon size={16}/>推荐</button>
            <button type="button" className="btn btn-line h-10 shrink-0 px-2 max-[375px]:[&>svg]:hidden" onClick={() => setPanel("queue")}><ListBulletsIcon size={16}/>队列{queue.length ? " " + queue.length : ""}</button>
            <button type="button" className="btn btn-line h-10 shrink-0 px-2" onClick={() => setPanel("folders")}><FolderIcon size={16}/>收藏夹</button>
            <button type="button" className={`btn h-10 shrink-0 px-2 ${privacy.incognito ? "btn-primary" : "btn-line"}`} aria-label="隐私设置" aria-pressed={privacy.incognito} title="隐私设置" onClick={() => setPanel("privacy")}><ShieldCheckIcon size={18}/><span className="max-[375px]:hidden">{privacy.incognito ? "无痕" : "隐私"}</span></button>
          </div>
          {panel && <Sheet open onClose={() => setPanel(null)} width={520} title={panel === "queue" ? "播放队列" : panel === "folders" ? "收藏夹" : "隐私设置"}>
            {panel === "queue" ? <MovieQueue /> : panel === "folders" ? <>
              {!folders.length && <p className="py-5 text-sm text-muted">打开影片详情，点「收藏夹」创建分组。</p>}
              {folders.map(name => <button key={name} className="btn btn-line mb-2 min-h-11 w-full justify-start" onClick={() => {
                resetAllFilters(); setFolder(name); setViewMode("grid"); setPanel(null);
              }}><FolderIcon/><span className="truncate">{name}</span></button>)}
            </> : <div className="space-y-3">
              <label className="flex min-h-11 items-center justify-between">无痕播放<input type="checkbox" className="size-5" checked={privacy.incognito} onChange={e => { if (e.target.checked) cancelPrivateProgress(); privacy.setIncognito(e.target.checked); }} /></label>
              <p className="text-sm text-muted">保留已有进度，不更新观看记录。主动添加的书签和收藏仍会保存。</p>
              <label className="flex min-h-11 items-center justify-between">切到后台后上锁<select className="field h-11 max-w-32" value={privacy.delay} onChange={e => privacy.changeDelay(Number(e.target.value))}>
                {phone && <option value={-1}>立即上锁</option>}<option value={30}>30 秒</option><option value={60}>1 分钟</option><option value={300}>5 分钟</option><option value={0}>仅遮挡</option>
              </select></label>
              <PhoneOptions/>
            </div>}
          </Sheet>}
          {folder && <button className="btn btn-line mb-2 max-w-full" onClick={() => setFolder("")}><FolderIcon/><span className="truncate">{folder}</span><XIcon/></button>}
          <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <MagnifyingGlassIcon size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-faint" />
            <input ref={searchInputRef} className="field h-11 pl-9 pr-9 text-base" value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === "Escape" && !e.nativeEvent.isComposing) { setQ(""); e.currentTarget.blur(); } }}
              placeholder={viewMode === "actors" ? "搜演员" : "搜片名、番号"} aria-label="筛选私密片库" />
            {q ? (
              <button type="button" onClick={() => setQ("")} aria-label="清除搜索"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 grid size-6 place-items-center rounded-full text-faint hover:bg-[var(--hover)] hover:text-ink">
                <XIcon size={13} />
              </button>
            ) : (
              <kbd className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 rounded-[5px] bg-surface px-1.5 py-0.5 font-mono text-[10.5px] text-faint hairline sm:inline-block">/</kbd>
            )}
          </div>
          {viewMode !== "actors" && <>
            <button className="btn btn-line h-11 shrink-0 px-3" aria-expanded={advanced} aria-label="更多筛选" onClick={() => setAdvanced(!advanced)}>
              <FunnelIcon weight={advanced || tagFilter || actor ? "fill" : "regular"} size={17} /><span className="hidden sm:inline">筛选</span>
            </button>
            {filter !== "watched" && <select aria-label="私密片库排序" value={sortBy} onChange={e => setSortBy(e.target.value as AdultSort)}
              className="h-11 max-w-28 rounded-xl bg-surface px-2 text-sm hairline">
              {SORTS.map(([key,label]) => <option key={key} value={key}>{label}</option>)}
            </select>}
          </>}
          </div>
          {viewMode !== "actors" && <>
            <div className="vault-chips mt-3 flex items-center gap-2 overflow-x-auto py-0.5 [scrollbar-width:none]">
            {filterOptions.filter(([key]) => quickFilters.has(key)).map(([key, label]) => (
              <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}
                className={`h-10 shrink-0 rounded-full px-4 text-sm transition-colors ${filter === key ? "bg-accent text-accent-ink font-medium" : "text-muted hairline hover:text-ink"}`}>
                {label}
              </button>
            ))}
            </div>
            {hasActiveFilters && !advanced && <div className="mt-2 flex items-center gap-3 text-sm">
              {!quickFilters.has(filter) && <span>{filterOptions.find(([key]) => key === filter)?.[1]}</span>}
              {(actor || tagFilter) && <span className="truncate">{[actor,tagFilter?.value].filter(Boolean).join(" · ")}</span>}
              <button className="shrink-0 py-2 text-accent-text" onClick={resetAllFilters}>重置筛选</button>
            </div>}
            {advanced && <motion.div className="vault-filters mt-2 rounded-xl bg-surface px-3 py-2 hairline"
              initial={lite ? false : { opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} transition={spring.snappy}>
              <div className="flex flex-wrap gap-2">
                {filterOptions.filter(([key]) => !quickFilters.has(key)).map(([key, label]) =>
                  <button key={key} type="button" className="rounded-full px-3 text-sm hairline aria-pressed:bg-accent-soft"
                    aria-pressed={filter === key} onClick={() => setFilter(filter === key ? "all" : key)}>{label}</button>)}
              </div>
        {/* Active Filter Indicator + Top Genres Strip */}
        {(hasActiveFilters || topGenres.length > 0) && (
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            {tagFilter && (
              <button type="button" onClick={() => setTagFilter(null)}
                className="inline-flex items-center gap-1 rounded-full bg-accent px-2.5 py-0.5 text-[12px] font-medium text-accent-ink">
                {tagFilter.kind === "studio" ? "片商" : tagFilter.kind === "series" ? "系列" : "题材"}：{tagFilter.value}
                <XIcon size={11} weight="bold" />
              </button>
            )}
            {hasActiveFilters && (
              <button type="button" onClick={resetAllFilters}
                className="rounded-full bg-surface px-2.5 py-0.5 text-[12px] text-muted hairline hover:text-ink">
                重置筛选
              </button>
            )}
            {topGenres.map(([g, cnt]) => {
              const active = tagFilter?.kind === "genre" && tagFilter.value === g;
              return (
                <button key={g} type="button"
                  onClick={() => setTagFilter(active ? null : { kind: "genre", value: g })}
                  className={`rounded-full px-2.5 py-0.5 text-[11.5px] transition-colors tabular ${active ? "bg-accent-soft font-medium text-accent-text" : "text-faint hairline hover:text-ink"}`}>
                  #{g} {cnt}
                </button>
              );
            })}
          </div>
        )}
        {/* Actor quick chips */}
        {topActors.length > 0 && (
          <div className="mt-3 flex items-center gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none]">
            <span className="inline-flex shrink-0 items-center gap-1 text-[12px] text-faint"><UserIcon size={13} /></span>
            {actor && (
              <>
                <button type="button" onClick={() => { setActor(""); setActorMatchNames([]); }} className="shrink-0 rounded-full bg-surface px-2.5 py-0.5 text-[12px] text-muted hairline hover:text-ink">
                  全部
                </button>
                <button type="button" onClick={() => setActorWorksTarget(actor)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-full bg-accent-soft px-2.5 py-0.5 text-[12px] font-medium text-accent-text hover:opacity-90">
                  <MagnifyingGlassIcon size={12} />找「{actor}」的其他作品
                </button>
              </>
            )}
            {topActors.map(([name, cnt, matchNames]) => (
              <button key={name} type="button" onClick={() => {
                if (actor === name) {
                  setActor("");
                  setActorMatchNames([]);
                } else {
                  setActor(name);
                  setActorMatchNames([...matchNames]);
                }
              }}
                className={`shrink-0 rounded-full px-2.5 py-0.5 text-[12px] transition-colors tabular ${actor === name ? "bg-accent text-accent-ink font-medium" : "text-muted hairline hover:text-ink"}`}>
                {name} {cnt}
              </button>
            ))}
          </div>
        )}
            </motion.div>}
          </>}
        </div>
        {/* Continue Watching (Isolated private progress, default OFF, compact strip) */}
        {showContinue && !q && filter === "all" && !actor && (
          <section className="mb-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[12.5px] font-medium text-muted">
                继续观看{continueWatching.length > 0 ? <span className="ml-1.5 font-mono text-[11px] text-faint tabular">{continueWatching.length}</span> : null}
              </h2>
              <div className="flex items-center gap-1">
                {continueWatching.length > 0 && (
                  <button type="button" onClick={() => void clearContinue()}
                    className="rounded-md px-2 py-0.5 text-[11.5px] text-muted transition-colors hover:bg-[var(--hover)] hover:text-ink">
                    清空
                  </button>
                )}
                <button type="button" onClick={toggleShowContinue}
                  className="rounded-md px-2 py-0.5 text-[11.5px] text-faint transition-colors hover:bg-[var(--hover)] hover:text-ink">
                  隐藏
                </button>
              </div>
            </div>
            {continueWatching.length === 0 ? (
              <p className="mt-1.5 text-[12px] text-faint">暂无继续观看记录</p>
            ) : (
              <div className="mt-2 flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none]">
                {continueWatching.map(item => {
                  const img = adultImageSrc(item.cover || item.thumb);
                  const pct = item.dur ? Math.min(100, Math.round(((item.pos ?? 0) / item.dur) * 100)) : 0;
                  return (
                    <div key={item.key}
                      className="group relative flex w-[196px] shrink-0 items-center gap-2 rounded-[10px] bg-surface p-1.5 pr-7 hairline transition-colors hover:border-[var(--line-strong)] sm:w-[218px]">
                      <button type="button" disabled={!!opening} onClick={() => void playItem(item, phone ? undefined : item.pos)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
                        <div className="relative h-[38px] w-[58px] shrink-0 overflow-hidden rounded-[6px] bg-bg">
                          {img && <img src={img} alt="" loading="lazy" className="size-full object-cover" />}
                          <span className="absolute inset-x-0 bottom-0 h-[2.5px] bg-black/50">
                            <span className="block h-full bg-accent" style={{ width: `${pct}%` }} />
                          </span>
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[12px] font-medium leading-tight text-ink">{item.code || item.title || item.name}</p>
                          <p className="mt-0.5 truncate font-mono text-[10.5px] text-muted tabular">{formatClock(item.pos ?? 0)} · {pct}%</p>
                        </div>
                      </button>
                      <button type="button" aria-label="移出继续观看" title="移出"
                        onClick={() => void clearContinue([item.key])}
                        className="absolute right-1.5 top-1/2 grid size-5 -translate-y-1/2 place-items-center rounded-full text-faint opacity-70 transition-colors hover:bg-[var(--hover)] hover:text-ink group-hover:opacity-100">
                        <XIcon size={11} weight="bold" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* Followed Actresses New Releases Strip */}
        {unseenFollowReleases.length > 0 && !q && filter === "all" && !actor && (
          <section className="mb-6">
            <div className="flex items-center justify-between">
              <h2 className="text-[13px] font-medium text-muted">追更上新</h2>
              <button type="button" className="text-[12px] text-faint hover:text-ink" onClick={() => setFollowsOpen(true)}>管理订阅</button>
            </div>
            <div className="mt-2 flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none]">
              {unseenFollowReleases.map(r => (
                <button key={`${r.actor}-${r.code}`} type="button" onClick={() => setFinderQuery(r.code)}
                  className="flex shrink-0 items-center gap-2 rounded-[10px] bg-surface px-3 py-2 text-left hairline hover:border-[var(--accent)]">
                  <div>
                    <p className="font-mono text-[12px] font-semibold text-accent-text">{r.code}</p>
                    <p className="text-[11px] text-muted">{r.actor}{r.date ? ` · ${r.date.slice(5)}` : ""}</p>
                  </div>
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Watch History contextual bar */}
        {filter === "watched" && filtered.length > 0 && (
          <div className="mt-3 flex items-center justify-between rounded-[10px] bg-surface px-3 py-2 hairline">
            <span className="text-[12.5px] text-muted tabular">观看历史 · 共 {filtered.length} 部（按最近观看排序）</span>
            <button type="button" onClick={() => void clearContinue()}
              className="rounded-md px-2.5 py-1 text-[12px] text-muted transition-colors hover:bg-[var(--hover)] hover:text-ink">
              清空观看记录
            </button>
          </div>
        )}

        {/* Loading / Error / Empty */}
        {libQuery.isPending && (
          <div className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {Array.from({ length: 8 }, (_, i) => <div key={i} className={`skeleton rounded-[14px] ${aspect === "landscape" ? "aspect-[16/10]" : "aspect-[2/3]"}`} />)}
          </div>
        )}
        {libQuery.isError && <ErrorState className="mt-6" error={libQuery.error} onRetry={() => libQuery.refetch()} />}
        {!libQuery.isPending && !libQuery.isError && viewMode !== "actors" && filtered.length === 0 && (
          <div className="mt-16 text-center">
            <FilmSlateIcon size={36} className="mx-auto text-faint" />
            <p className="mt-3 text-[14px] text-muted">
              {items.length === 0 ? "私密片库里还没有影片。点右上角「扫描」读取目录，或点「找资源」直接离线添加。" : "没有符合当前筛选条件的影片。"}
            </p>
          </div>
        )}

        {/* Actress Wall Mode */}
        {!libQuery.isPending && !libQuery.isError && viewMode === "actors" && (
          actorCards.length === 0 ? (
            <div className="mt-16 text-center">
              <UsersIcon size={36} className="mx-auto text-faint" />
              <p className="mt-3 text-[14px] text-muted">
                {items.length === 0 ? "片库里还没有演员记录。" : "没有匹配的演员。"}
              </p>
            </div>
          ) : (
            <div className="mt-5 grid grid-cols-2 gap-3.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
              {actorCards.map((a, idx) => {
                const primaryImg = a.avatar ? adultImageSrc(a.avatar) : (a.fallback_cover ? adultImageSrc(a.fallback_cover) : "");
                const fallbackImg = a.fallback_cover ? adultImageSrc(a.fallback_cover) : "";
                const selectActor = () => {
                  setActor(a.name);
                  setActorMatchNames(a.match_names?.length ? a.match_names : [a.name]);
                  setViewMode("grid");
                };
                return (
                  <motion.div key={a.name}
                    className="overflow-hidden rounded-[14px] bg-surface hairline"
                    style={{ boxShadow: "var(--shadow-lift)" }}
                    initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ ...spring.soft, delay: Math.min(idx, 16) * 0.015 }}>
                    <button type="button" onClick={selectActor}
                      className="group relative block aspect-[4/3] w-full overflow-hidden bg-bg text-left">
                      <span className="pointer-events-none absolute inset-0 grid place-items-center text-faint">
                        <UserIcon size={28} />
                      </span>
                      {primaryImg && (
                        <img src={primaryImg} alt="" loading="lazy" decoding="async"
                          onError={e => {
                            if (fallbackImg && e.currentTarget.src !== fallbackImg) {
                              e.currentTarget.src = fallbackImg;
                            } else {
                              e.currentTarget.style.display = "none";
                            }
                          }}
                          className="relative z-[1] size-full object-cover object-top transition-transform duration-300 group-hover:scale-[1.03]" />
                      )}
                      <span className="pointer-events-none absolute inset-x-0 bottom-0 z-[2] h-14 bg-gradient-to-t from-black/75 via-black/30 to-transparent" />
                      {a.followed && (
                        <span className="absolute left-2 top-2 z-[2] rounded-full bg-accent px-2 py-0.5 text-[10.5px] font-semibold text-accent-ink">已订阅</span>
                      )}
                      <span className="absolute bottom-2 right-2 z-[2] rounded-[6px] bg-black/65 px-1.5 py-0.5 font-mono text-[10.5px] text-white backdrop-blur-md tabular">
                        {a.count} 部
                      </span>
                    </button>
                    <div className="p-2.5 sm:p-3">
                      <p className="truncate text-[13.5px] font-semibold text-ink">{a.name}</p>
                      {(a.aliases?.length || a.height || a.cup) ? (
                        <p className="mt-0.5 truncate text-[11.5px] text-faint tabular">
                          {[a.aliases?.length ? `曾用名 ${a.aliases.slice(0, 2).join(" / ")}` : "", a.cup, a.height].filter(Boolean).join(" · ")}
                        </p>
                      ) : null}
                      <div className="mt-2 flex items-center gap-1.5">
                        <button type="button" onClick={selectActor}
                          className="btn btn-line h-8 flex-1 px-2 text-[11.5px]">
                          库内作品
                        </button>
                        <button type="button" onClick={() => setActorWorksTarget(a.name)}
                          className="btn btn-ghost h-8 shrink-0 px-2 text-[11.5px] text-accent-text hover:bg-accent-soft">
                          资料
                        </button>
                      </div>
                    </div>
                  </motion.div>
                );
              })}
            </div>
          )
        )}

        {/* Swipe Deck Mode (horizontal large-card browsing) */}
        {filtered.length > 0 && viewMode === "deck" && (
          <div className="vault-deck mt-5 flex snap-x snap-mandatory gap-4 overflow-x-auto pb-4 [scrollbar-width:none]">
            {filtered.map(item => {
              const img = adultImageSrc(item.cover || item.thumb);
              const pct = item.dur && item.pos ? Math.min(100, Math.round((item.pos / item.dur) * 100)) : 0;
              return (
                <article key={item.key}
                  className="w-[84vw] max-w-[420px] shrink-0 snap-center overflow-hidden rounded-[18px] bg-surface hairline"
                  style={{ boxShadow: "var(--shadow-float)" }}>
                  <div className="relative aspect-[16/10] cursor-pointer overflow-hidden bg-surface" onClick={() => setActiveItem(item)}>
                    {img
                      ? <img src={img} alt="" loading="lazy" className="size-full object-cover" />
                      : <span className="grid size-full place-items-center text-faint"><FilmSlateIcon size={36} /></span>}
                    {item.code && (
                      <span className="absolute left-3 top-3 rounded-[7px] bg-black/70 px-2 py-0.5 font-mono text-[12px] font-semibold text-white backdrop-blur-md">
                        {item.code}
                      </span>
                    )}
                    {pct > 0 && (
                      <span className="absolute inset-x-0 bottom-0 h-1 bg-black/40">
                        <span className="block h-full bg-accent" style={{ width: `${pct}%` }} />
                      </span>
                    )}
                  </div>
                  <div className="p-4">
                    <h3 className="line-clamp-2 text-[15px] font-semibold leading-snug text-ink">{item.title || item.name}</h3>
                    <p className="mt-1 truncate text-[12.5px] text-muted">
                      {[item.actors?.slice(0, 2).join("、"), item.year || "", item.studio, item.size ? formatBytes(item.size) : ""].filter(Boolean).join(" · ")}
                    </p>
                    <div className="mt-4 flex items-center gap-2">
                      <button type="button" className="btn btn-primary h-10 flex-1 text-[13.5px]" disabled={!!opening} onClick={() => void playItem(item)}>
                        <PlayIcon size={15} weight="fill" />{isInProgress(item) ? `继续 ${formatClock(item.pos ?? 0)}` : "播放"}
                      </button>
                      <button type="button" className={`btn btn-line h-10 px-3 ${item.starred ? "text-amber-400" : ""}`}
                        onClick={e => void quickStar(e, item)} aria-label="收藏">
                        <StarIcon size={16} weight={item.starred ? "fill" : "regular"} />
                      </button>
                      <button type="button" className="btn btn-line h-10 px-3 text-[13px]" onClick={() => setActiveItem(item)}>详情</button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {/* Standard Grid Mode */}
        {filtered.length > 0 && viewMode === "grid" && (
          <div className={`mt-5 grid gap-4 ${aspect === "landscape"
            ? "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
            : "grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6"}`}>
            {filtered.map((item, idx) => {
              const pct = item.dur && item.pos ? Math.min(100, Math.round((item.pos / item.dur) * 100)) : 0;
              const img = adultImageSrc(aspect === "portrait" ? (item.thumb || item.cover) : (item.cover || item.thumb));
              return (
                <motion.div key={item.key} role="button" tabIndex={0} onClick={() => { cancelLaunch(); setActiveItem(item); }}
                  onKeyDown={e => { if (e.currentTarget === e.target && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); cancelLaunch(); setActiveItem(item); } }}
                  className="vault-tile tile group/card cursor-pointer text-left"
                  layout={!lite && idx < 36 ? "position" : undefined}
                  initial={lite || idx >= 24 ? false : { opacity: 0, y: 18, scale: .97 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ ...spring.snappy, delay: Math.min(idx, 10) * .022, layout: spring.snappy }}>
                  <div className={`relative overflow-hidden rounded-[12px] bg-surface transition-transform duration-300 group-hover/card:-translate-y-0.5 ${aspect === "landscape" ? "aspect-[16/10]" : "aspect-[2/3]"}`}
                    style={{ boxShadow: "inset 0 0 0 1px var(--line), var(--shadow-lift)" }}>
                    {masked && <span className="absolute inset-0 grid place-items-center text-muted"><EyeSlashIcon size={28} /></span>}
                    {img
                      ? <img src={img} alt="" loading="lazy" decoding="async" className="thumb absolute inset-0 size-full object-cover" />
                      : <span className="absolute inset-0 grid place-items-center text-faint"><FilmSlateIcon size={28} /></span>}
                    {item.code && (
                      <span className="absolute left-2 top-2 rounded-[6px] bg-black/65 px-1.5 py-0.5 font-mono text-[11px] font-medium text-white backdrop-blur-md">
                        {item.code}
                      </span>
                    )}
                    <button type="button" aria-label={(isInProgress(item) ? "继续播放 " : "播放 ") + (item.title || item.name)}
                      disabled={!!opening} onClick={event => { event.stopPropagation(); void playItem(item); }}
                      className="absolute bottom-2 left-2 flex h-10 min-w-10 items-center justify-center gap-1 rounded-full bg-black/65 px-3 text-xs text-white tabular backdrop-blur-md transition-colors hover:bg-black/85">
                      {opening === item.key ? "加载中" : <><PlayIcon size={16} weight="fill" />{isInProgress(item) && aspect === "landscape" && <span className="max-[400px]:hidden">{formatClock(item.pos!)}</span>}</>}
                    </button>
                    <button type="button" onClick={e => void quickStar(e, item)} aria-label={item.starred ? "取消收藏" : "收藏"}
                      className={`absolute bottom-2 right-2 grid size-10 place-items-center rounded-full backdrop-blur-md transition-opacity touch:opacity-100 focus-visible:opacity-100 ${item.starred ? "bg-black/65 text-amber-400 opacity-100" : "bg-black/50 text-white/80 opacity-0 group-hover/card:opacity-100"}`}>
                      <StarIcon size={14} weight={item.starred ? "fill" : "regular"} />
                    </button>
                    {(item.file_tags ?? []).length > 0 && (
                      <span className="absolute right-2 top-2 flex gap-1">
                        {(item.file_tags ?? []).slice(0, 2).map(tag => (
                          <span key={tag} className={`rounded-[6px] px-1.5 py-0.5 text-[10.5px] font-medium backdrop-blur-md ${tag === "中字" ? "bg-accent text-accent-ink" : "bg-black/65 text-white"}`}>
                            {tag}
                          </span>
                        ))}
                      </span>
                    )}
                    {pct > 0 && (
                      <span className="absolute inset-x-0 bottom-0 h-1 bg-black/40">
                        <span className="block h-full bg-accent" style={{ width: `${pct}%` }} />
                      </span>
                    )}
                  </div>
                  <p className="mt-2 line-clamp-2 text-[13.5px] font-medium leading-snug text-ink">{item.title || item.name}</p>
                  <p className="mt-0.5 truncate text-[12px] text-faint tabular">
                    {[item.actors?.slice(0, 2).join("、"), item.year || "", item.rating ? `${item.rating.toFixed(1)} 分` : "", item.studio || ""].filter(Boolean).join(" · ")}
                  </p>
                </motion.div>
              );
            })}
          </div>
        )}
        </>}
      </main>

      {currentActiveItem && (
        <AdultDetailSheet key={currentActiveItem.key} opening={!!opening} item={currentActiveItem} allItems={items} actorGroups={actorsQuery.data?.actors}
          onPlay={(it, at) => void playItem(it, at)}
          onSelectRelated={next => { cancelLaunch(); setActiveItem(next); }}
          onFindActor={a => { cancelLaunch(); setActiveItem(null); setActorWorksTarget(a); }}
          onSearchCode={code => { cancelLaunch(); setActiveItem(null); setPlaylistTarget(""); setFinderQuery(code); }}
          onOpenPlaylist={listId => { cancelLaunch(); setActiveItem(null); setPlaylistTarget(listId); setFinderQuery(""); }}
          onFilterTag={tf => { cancelLaunch(); setActiveItem(null); setTagFilter(tf); if (viewMode === "actors") setViewMode("grid"); }}
          onClose={() => { cancelLaunch(); setActiveItem(null); }}
          onUpdated={() => void client.invalidateQueries({ queryKey: ["adult-library"] })} />
      )}
      {finderQuery !== null && (
        <AdultResourceSheet defaultDir={defaultDir} initialQuery={finderQuery} initialPlaylistId={playlistTarget} ownedItems={items}
          onFindActor={a => { setFinderQuery(null); setPlaylistTarget(""); setActorWorksTarget(a); }}
          onClose={() => { setFinderQuery(null); setPlaylistTarget(""); }} />
      )}
      {actorWorksTarget && (
        <AdultActorWorksSheet actor={actorWorksTarget}
          onSearchCode={code => { setActorWorksTarget(null); setFinderQuery(code); }}
          onClose={() => setActorWorksTarget(null)} />
      )}
      {organizeOpen && (
        <AdultOrganizeSheet onClose={() => setOrganizeOpen(false)}
          onDone={() => void client.invalidateQueries({ queryKey: ["adult-library"] })} />
      )}
      {followsOpen && (
        <AdultFollowsSheet onClose={() => setFollowsOpen(false)}
          onSearchCode={code => setFinderQuery(code)} />
      )}
      {viewerWanted && <Suspense fallback={null}><Viewer /></Suspense>}
    </div>
    </PrivateCinema.Provider></PrivatePhone.Provider>
  );
}
