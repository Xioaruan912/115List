import {
  ArrowSquareOutIcon, ArrowsClockwiseIcon, BookmarkSimpleIcon, CaretDownIcon, CaretLeftIcon, CaretRightIcon, CheckCircleIcon, CheckIcon, ClipboardTextIcon, CloudArrowDownIcon, DownloadSimpleIcon, FileIcon, FolderOpenIcon, FolderSimpleIcon, LightningIcon, MagnetIcon, MagnifyingGlassIcon,
} from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState, type ClipboardEvent } from "react";
import * as fs from "../api/fs";
import { organize } from "../api/organize";
import { posters, type Poster } from "../api/posters";
import { resources, searchURL, type ResourceHit, type ResourceSite } from "../api/resources";
import { share115, type ShareItem } from "../api/share115";
import { watchlist } from "../api/watchlist";
import { useLibraryScope } from "../hooks/useLibraryScope";
import { rawMessage } from "../lib/errors";
import { formatBytes } from "../lib/format";
import { bookmarklet, describe, folderName, fromHTML, fromText, parseSize, rank, seasonNumeral, seasonOfTitle, seriesName, type Magnet, type Tag } from "../lib/magnets";
import { spring } from "../lib/motion";
import { join, parent } from "../lib/path";
import { toast } from "../stores/toast";
import { FolderPicker } from "./Dialogs";
import { ErrorState } from "./ErrorState";
import { Sheet } from "./Sheet";

/**
 * 找资源: type a title (or pick from the TMDB trending discovery shelf) →
 * direct in-page search across built-in minimal PanSou (verified 115 shares +
 * magnets), Cloudflare-free BT indexers (Mikan, DMHY, Nyaa, BitSearch, Knaben,
 * ApiBay), and optional Torznab sites → one-click 秒存 / 离线 or drill into a
 * 115 multi-season share to pick only the seasons/files you want.
 */

const PASTED = "粘贴的磁力";

async function matchTMDB(title: string, year?: number, tv?: boolean, other = ""): Promise<Poster | null> {
  if (!title) return null;
  const norm = (text = "") => text.toLowerCase().replace(/[\s:：·.,!?'"-]+/g, "");
  try {
    const { results } = await posters.search(title);
    let best: Poster | null = null;
    let top = 0;
    for (const r of results) {
      if (tv !== undefined && (r.kind === "tv") !== tv) continue;
      if (year && r.year && Math.abs(r.year - year) > 1) continue;
      let score = 1;
      if (norm(r.title) === norm(title) || norm(r.original) === norm(title)) score += 2;
      if (other && r.original && norm(r.original) === norm(other)) score += 4;
      if (year && r.year === year) score += 3;
      if (score > top) { top = score; best = r; }
    }
    return best;
  } catch { return null; }
}

function plainTitle(release: string): string {
  const cut = release.replace(/^\s*(\[[^\]]*\]\s*)+/, "").split(/[.\[(【_]|\s-\s|\s(?=S\d|\d{4}\b)/)[0].trim();
  return (cut || release).slice(0, 60);
}

type RankedHit = ResourceHit & {
  bytes?: number;
  computedTags: Tag[];
  height?: number;
  collection: boolean;
  score: number;
};

function enrichHit(hit: ResourceHit): RankedHit {
  const desc = describe(hit.title, hit.size_str ?? "");
  const bytes = hit.size && hit.size > 0 ? hit.size : (hit.size_str ? parseSize(hit.size_str) : undefined);
  // 115 instant transfers rank above magnets; within each kind, Chinese subs + quality + seeders lead.
  const bonus = hit.kind === "115" ? 200 : Math.min(hit.seeders ?? 0, 50) * 0.2;
  return { ...hit, bytes, computedTags: desc.tags, height: desc.height, collection: desc.collection, score: desc.score + bonus };
}

type Filter = "all" | "115" | "subs" | "magnet";
type SortMode = "best" | "4k" | "pack" | "small";
type DiscoverTab = "movies" | "tv" | "variety";

const DISCOVER_SEEN_KEY = "tgvio-web:discover-seen-v1";

function loadDiscoverSeen(): { movies: number[]; tv: number[] } {
  try {
    const raw = JSON.parse(localStorage.getItem(DISCOVER_SEEN_KEY) ?? "{}") as { movies?: unknown; tv?: unknown };
    const clean = (arr: unknown): number[] =>
      Array.isArray(arr) ? arr.filter((v): v is number => typeof v === "number" && v > 0).slice(-160) : [];
    return { movies: clean(raw.movies), tv: clean(raw.tv) };
  } catch {
    return { movies: [], tv: [] };
  }
}

function recordDiscoverSeen(movies: Poster[], tv: Poster[]): void {
  try {
    const prev = loadDiscoverSeen();
    const merge = (oldIds: number[], nextItems: Poster[], cap = 160): number[] => {
      const seen = new Set(oldIds);
      const out = [...oldIds];
      for (const item of nextItems) {
        if (item.id > 0 && !seen.has(item.id)) {
          seen.add(item.id);
          out.push(item.id);
        }
      }
      // If user has browsed through a huge number of titles, keep the newest tail
      // so older items can eventually rotate back in instead of starving.
      return out.length > cap ? out.slice(-Math.floor(cap * 0.75)) : out;
    };
    const next = {
      movies: merge(prev.movies, movies),
      tv: merge(prev.tv, tv),
    };
    localStorage.setItem(DISCOVER_SEEN_KEY, JSON.stringify(next));
  } catch { /* ignore */ }
}

function Bookmarklet({ folder }: { folder: string }) {
  const ref = useRef<HTMLAnchorElement>(null);
  const code = useMemo(() => bookmarklet(location.origin, folder || "/"), [folder]);
  useEffect(() => { ref.current?.setAttribute("href", code); }, [code]);
  return (
    <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[12px] leading-relaxed text-faint">
      <span>不想一条条复制：把</span>
      <a ref={ref} className="inline-flex items-center gap-1 rounded-[8px] bg-accent-soft px-2 py-0.5 font-medium text-accent-text" onClick={event => event.preventDefault()} draggable>
        <BookmarkSimpleIcon size={13} />送回影视库
      </a>
      <span>拖到书签栏，在资源站页面点它，整页磁力直接送回来。</span>
      <button className="underline hover:text-ink" onClick={() => void navigator.clipboard.writeText(decodeURIComponent(code)).then(() => toast.success("书签代码已复制", "手机上：收藏任意网页，把书签网址换成这段代码"), () => toast.error("没能复制"))}>
        手机用：复制书签代码
      </button>
    </p>
  );
}

function HitRow({ item, checked, saving, done, onToggle, onQuickSave, onPeek }: {
  item: RankedHit; checked: boolean; saving: boolean; done: boolean;
  onToggle: () => void; onQuickSave: () => void; onPeek?: () => void;
}) {
  const is115 = item.kind === "115";
  const sizeLabel = item.bytes ? formatBytes(item.bytes) : (item.size_str ?? "");
  return (
    <li className={`flex items-center gap-2 rounded-[12px] px-2 py-2 transition-colors ${checked ? "bg-accent-soft" : "hover:bg-[var(--hover)]"}`}>
      <button type="button" className="grid size-10 shrink-0 place-items-center" onClick={onToggle} aria-pressed={checked} aria-label={`勾选 ${item.title}`}>
        <span className={`grid size-5 place-items-center rounded-[6px] ${checked ? "bg-accent text-accent-ink" : ""}`} style={checked ? undefined : { boxShadow: "inset 0 0 0 1.5px var(--line-strong)" }}>
          {checked && <CheckIcon size={13} weight="bold" />}
        </span>
      </button>
      <div className="min-w-0 flex-1 py-0.5">
        <p className="line-clamp-2 break-words [overflow-wrap:anywhere] text-[13.5px] font-medium leading-snug text-ink" title={item.title}>{item.title}</p>
        <div className="mt-1.5 flex flex-wrap items-center gap-1">
          <span className={`rounded-[6px] px-1.5 py-px text-[11px] font-medium ${is115 ? "bg-accent text-accent-ink" : "text-muted hairline"}`}>
            {is115 ? "115 秒存" : "磁力"}
          </span>
          {item.computedTags.slice(0, 5).map(tag => (
            <span key={tag} className={`rounded-[6px] px-1.5 py-px text-[11px] ${tag === "中字" ? "bg-accent-soft text-accent-text" : "text-muted hairline"}`}>{tag}</span>
          ))}
          <span className="ml-0.5 inline-flex flex-wrap items-center gap-x-1.5 text-[11.5px] text-faint tabular">
            <span>{item.source}</span>
            {sizeLabel && <span>{sizeLabel}</span>}
            {!is115 && item.seeders ? <span>{item.seeders} 做种</span> : null}
          </span>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {is115 && onPeek && (
          <button
            type="button"
            disabled={saving}
            onClick={onPeek}
            title="展开挑文件 / 选季"
            aria-label={`挑文件 ${item.title}`}
            className="btn btn-line size-9 px-0 text-muted hover:border-[var(--accent)] hover:text-accent-text"
          >
            <FolderOpenIcon size={15} />
          </button>
        )}
        <button
          type="button"
          disabled={saving || done}
          onClick={onQuickSave}
          className={`btn shrink-0 h-9 px-3 text-[12.5px] ${done ? "btn-line text-accent-text" : is115 ? "btn-primary" : "btn-line hover:border-[var(--accent)] hover:text-accent-text"}`}
        >
          {done ? <><CheckIcon size={14} weight="bold" />{is115 ? "已转存" : "已添加"}</>
            : saving ? "处理中…"
            : is115 ? <><LightningIcon size={14} weight="fill" />秒存</>
            : <><CloudArrowDownIcon size={14} />离线</>}
        </button>
      </div>
    </li>
  );
}

type Group = { key: string; title: string; items: Magnet[]; subject?: Poster | null };

function groupOf(items: Magnet[], fallback = PASTED): Group {
  return { key: PASTED, title: fallback, items: rank(items) };
}

export function ResourceFinder({ initialQuery = "", initialItems, base: fixedBase, folder: fixedFolder, onClose }: {
  initialQuery?: string; initialItems?: Magnet[]; base?: string; folder?: string; onClose: () => void;
}) {
  const client = useQueryClient();
  const library = useLibraryScope();
  const sites = useQuery({ queryKey: ["resources"], queryFn: resources.list, staleTime: 5 * 60_000 });
  const watchlistQuery = useQuery({ queryKey: ["watchlist"], queryFn: watchlist.list, staleTime: 60_000, retry: false });
  const savedKeys = useMemo(() => new Set((watchlistQuery.data?.items ?? []).map(i => i.key)), [watchlistQuery.data]);
  const toggleWatchlist = async (item: Poster): Promise<void> => {
    const key = `${item.kind}:${item.id}`;
    const has = savedKeys.has(key);
    try {
      const res = has
        ? await watchlist.remove(key)
        : await watchlist.add({
            kind: item.kind,
            id: item.id,
            title: item.title,
            original: item.original,
            year: item.year,
            poster: item.poster,
            rating: item.rating,
            cat: item.cat,
          });
      client.setQueryData(["watchlist"], res);
      toast.success(has ? "已移出想看" : "已加入想看清单", item.title);
    } catch (e) {
      toast.error("操作失败", e);
    }
  };
  const [query, setQuery] = useState(initialQuery);
  const [searched, setSearched] = useState(initialQuery.trim());
  useEffect(() => { if (!query.trim()) setSearched(""); }, [query]);

  // Direct in-page unified search (triggered explicitly on submit or initialQuery, never mid-IME typing).
  const directEnabled = sites.data?.direct_search !== false;
  const searchQuery = useQuery({
    queryKey: ["resource-direct-search", searched],
    queryFn: () => resources.search(searched),
    enabled: !!searched && directEnabled,
    staleTime: 5 * 60_000,
    retry: false,
  });

  // Empty-state discovery shelf: fresh multi-genre sample on every open and "换一批",
  // persisting shown TMDB IDs in localStorage so consecutive batches never repeat.
  const [discoverBatch, setDiscoverBatch] = useState(0);
  const discoverQuery = useQuery({
    queryKey: ["resource-discover", discoverBatch],
    queryFn: async () => {
      const seen = loadDiscoverSeen();
      const res = await resources.discover({
        excludeMovies: seen.movies,
        excludeTV: seen.tv,
        refresh: discoverBatch > 0,
      });
      if (res.enabled) {
        recordDiscoverSeen(res.movies ?? [], [...(res.tv ?? []), ...(res.variety ?? [])]);
      }
      return res;
    },
    enabled: !searched && directEnabled,
    staleTime: Infinity,
    gcTime: 0,
    placeholderData: prev => prev,
    retry: false,
  });
  const [discoverTab, setDiscoverTab] = useState<DiscoverTab>("movies");

  const submitSearch = (override?: string): void => {
    const next = (override ?? query).trim();
    if (!next) return;
    if (override !== undefined) setQuery(next);
    if (next === searched) {
      void searchQuery.refetch();
    } else {
      setSearched(next);
    }
  };

  const [filter, setFilter] = useState<Filter>("all");
  const [sortMode, setSortMode] = useState<SortMode>("best");
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [savingIds, setSavingIds] = useState<Set<string>>(new Set());
  const [doneIds, setDoneIds] = useState<Set<string>>(new Set());
  const [showAll, setShowAll] = useState(false);

  // Selective 115 share file/season picker sub-view.
  const [peekHit, setPeekHit] = useState<RankedHit | null>(null);
  const [peekTrail, setPeekTrail] = useState<{ id: string; name: string }[]>([]);
  const [peekSelected, setPeekSelected] = useState<Set<string>>(new Set());
  const [peekSaving, setPeekSaving] = useState(false);
  const peekDir = peekTrail.length ? peekTrail[peekTrail.length - 1].id : "";

  // Fallback pasted magnets (e.g. from bookmarklet or Ctrl+V).
  const [pastedGroup, setPastedGroup] = useState<Group | null>(() => initialItems?.length ? groupOf(initialItems) : null);
  const [pastedTicked, setPastedTicked] = useState<Set<string>>(() => new Set(initialItems?.length ? [rank(initialItems)[0].hash] : []));
  const [moreOpen, setMoreOpen] = useState(false);
  const [draft, setDraft] = useState("");

  // Save destination.
  const [base, setBase] = useState(fixedBase ?? "");
  const defaultBase = sites.data?.folder || library.paths[0] || "";
  useEffect(() => { if (!base && defaultBase) setBase(defaultBase); }, [base, defaultBase]);
  const [where, setWhere] = useState(false);
  const [ownFolder, setOwnFolder] = useState<boolean | null>(null);
  const [customName, setCustomName] = useState<string | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);

  // Reset per-query selection when query changes.
  useEffect(() => { setFilter("all"); setSortMode("best"); setCheckedIds(new Set()); setShowAll(false); setPeekHit(null); }, [searched]);

  // Reset selection when drilling into another folder of a 115 share.
  useEffect(() => { setPeekSelected(new Set()); }, [peekHit?.id, peekDir]);

  const peekQuery = useQuery({
    queryKey: ["resource-share-peek", peekHit?.url, base, peekDir],
    queryFn: () => share115.peek(peekHit!.url, base, peekDir),
    enabled: !!peekHit && !!base,
    staleTime: 5 * 60_000,
    retry: false,
  });

  // Pre-match TMDB once for the searched title so 1-click saves get instant folder name + poster.
  const tmdbQuery = useQuery({
    queryKey: ["resource-tmdb", searched],
    queryFn: () => matchTMDB(searched),
    enabled: !!searched,
    staleTime: 10 * 60_000,
    retry: false,
  });

  const enrichedHits = useMemo(() => {
    const raw = searchQuery.data?.items ?? [];
    return raw.map(enrichHit);
  }, [searchQuery.data]);

  const counts = useMemo(() => ({
    all: enrichedHits.length,
    s115: enrichedHits.filter(h => h.kind === "115").length,
    subs: enrichedHits.filter(h => h.computedTags.includes("中字")).length,
    magnet: enrichedHits.filter(h => h.kind === "magnet").length,
  }), [enrichedHits]);

  const filteredHits = useMemo(() => {
    const baseList = (() => {
      switch (filter) {
        case "115": return enrichedHits.filter(h => h.kind === "115");
        case "subs": return enrichedHits.filter(h => h.computedTags.includes("中字"));
        case "magnet": return enrichedHits.filter(h => h.kind === "magnet");
        default: return enrichedHits;
      }
    })();
    return [...baseList].sort((a, b) => {
      switch (sortMode) {
        case "4k": {
          const ah = a.height ?? 0;
          const bh = b.height ?? 0;
          if (ah !== bh) return bh - ah;
          return b.score - a.score;
        }
        case "pack":
          if (a.collection !== b.collection) return a.collection ? -1 : 1;
          return b.score - a.score;
        case "small":
          return (a.bytes ?? Infinity) - (b.bytes ?? Infinity) || b.score - a.score;
        default:
          return b.score - a.score || (a.bytes ?? Infinity) - (b.bytes ?? Infinity);
      }
    });
  }, [enrichedHits, filter, sortMode]);

  const wantsFolder = ownFolder ?? true;
  const inSeries = !!fixedBase && !!fixedFolder;
  const resolvedFolderName = (titleHint: string): string => {
    if (customName !== null) return customName.trim();
    if (inSeries && fixedFolder) return fixedFolder;
    const subject = tmdbQuery.data;
    if (subject) {
      const season = seasonOfTitle(titleHint);
      if (season > 0 && !seasonOfTitle(subject.title)) {
        return folderName(`${subject.title} 第${seasonNumeral(season)}季`, subject.year);
      }
      return folderName(subject.title, subject.year);
    }
    return folderName(searched || plainTitle(titleHint));
  };

  const previewFolder = resolvedFolderName(searched);
  const previewDest = wantsFolder && previewFolder ? join(base, previewFolder) : base;

  const prepareTarget = async (titleHint: string): Promise<{ target: string; folder: string; own: string | null; createdFolder: boolean }> => {
    const folder = resolvedFolderName(titleHint);
    const target = wantsFolder && folder ? join(base, folder) : base;
    let createdFolder = false;
    if (target !== base) {
      try {
        await fs.mkdir(target);
        createdFolder = true;
      } catch (error: unknown) {
        if (!/exist/i.test(rawMessage(error))) throw error;
      }
    }
    const own = target === base ? null : target.slice(target.lastIndexOf("/") + 1);
    const subject = tmdbQuery.data ?? await matchTMDB(searched || plainTitle(titleHint));
    if (own && subject) {
      await posters.set(own, { kind: subject.kind, id: subject.id }, parent(target)).catch(() => undefined);
    }
    return { target, folder, own, createdFolder };
  };

  const saveUrls = async (urls: string[], titleHint: string, label: string): Promise<boolean> => {
    if (!urls.length || !base) {
      toast.error("还没有设置保存位置", "点击下方「保存到」选一个 115 文件夹");
      return false;
    }
    const { target, folder, own, createdFolder } = await prepareTarget(titleHint);
    try {
      const tools = await fs.offlineTools(target);
      const tool = tools.find(item => fs.nativeOfflineTools.includes(item)) ?? tools[0];
      if (!tool) throw new Error("这个文件夹所在的网盘不支持离线下载");
      await fs.offlineDownload(target, urls, tool, "delete_on_upload_succeed");
    } catch (error) {
      if (createdFolder && own) {
        await fs.remove(parent(target), [own]).catch(() => undefined);
      }
      throw error;
    }
    if (own) await organize.mark([target], true).catch(() => undefined);
    toast.success(label, wantsFolder && folder
      ? (sites.data?.auto_organize ? `已放进「${folder}」，完成后会自动整理命名` : `已放进「${folder}」`)
      : `已保存到 ${base}`);
    return true;
  };

  const savePeekedItems = async (): Promise<void> => {
    if (!peekHit || !peekSelected.size) return;
    if (!base) {
      toast.error("还没有设置保存位置", "点击下方「保存到」选一个 115 文件夹");
      return;
    }
    setPeekSaving(true);
    try {
      const chosenItems = (peekQuery.data?.items ?? []).filter(i => peekSelected.has(i.id));
      const hint = chosenItems.length === 1 ? chosenItems[0].name : peekHit.title;
      const { target, folder, own, createdFolder } = await prepareTarget(hint);
      try {
        await share115.save(peekHit.url, target, [...peekSelected]);
      } catch (error) {
        if (createdFolder && own) {
          await fs.remove(parent(target), [own]).catch(() => undefined);
        }
        throw error;
      }
      if (own) await organize.mark([target], true).catch(() => undefined);
      setDoneIds(s => new Set(s).add(peekHit.id));
      toast.success(`已秒存所选 ${peekSelected.size} 项`, wantsFolder && folder ? `已放进「${folder}」` : `已保存到 ${base}`);
      setPeekHit(null);
      setPeekTrail([]);
    } catch (error) {
      toast.error("115 秒存没有成功", error);
    } finally {
      setPeekSaving(false);
    }
  };

  const quickSaveHit = async (hit: RankedHit): Promise<void> => {
    setSavingIds(s => new Set(s).add(hit.id));
    try {
      const ok = await saveUrls([hit.url], hit.title, hit.kind === "115" ? "已提交 115 秒存" : "已开始离线下载");
      if (ok) setDoneIds(s => new Set(s).add(hit.id));
    } catch (error) {
      toast.error(hit.kind === "115" ? "115 秒存没有成功" : "离线下载没有添加成功", error);
    } finally {
      setSavingIds(s => { const n = new Set(s); n.delete(hit.id); return n; });
    }
  };

  const batchSaveChecked = async (): Promise<void> => {
    const picked = enrichedHits.filter(h => checkedIds.has(h.id));
    if (!picked.length) return;
    setBatchBusy(true);
    try {
      const ok = await saveUrls(picked.map(h => h.url), picked[0].title, `已提交 ${picked.length} 条资源`);
      if (ok) {
        setDoneIds(s => { const n = new Set(s); for (const h of picked) n.add(h.id); return n; });
        setCheckedIds(new Set());
      }
    } catch (error) {
      toast.error("批量添加没有成功", error);
    } finally {
      setBatchBusy(false);
    }
  };

  const takePaste = (found: Magnet[]): boolean => {
    if (!found.length) return false;
    const merged = rank([...(pastedGroup?.items ?? []), ...found]);
    setPastedGroup(groupOf(merged, query.trim() || PASTED));
    setPastedTicked(current => current.size ? current : new Set([merged[0].hash]));
    toast.success(`收到 ${found.length} 个磁力`, found.some(item => item.tags.includes("中字")) ? "带中文字幕的排在前面" : undefined);
    return true;
  };

  const onPaste = (event: ClipboardEvent<HTMLDivElement>): void => {
    const html = event.clipboardData.getData("text/html");
    const found = html ? fromHTML(html) : [];
    if (takePaste(found.length ? found : fromText(event.clipboardData.getData("text/plain")))) event.preventDefault();
  };

  const readClipboard = async (): Promise<void> => {
    try { if (!takePaste(fromText(await navigator.clipboard.readText()))) toast.error("剪贴板里没有磁力链接"); }
    catch { toast.error("读不到剪贴板", "在下面的框里粘贴也可以"); }
  };

  const submitPasted = async (): Promise<void> => {
    if (!pastedGroup) return;
    const chosen = pastedGroup.items.filter(item => pastedTicked.has(item.hash));
    if (!chosen.length) return;
    setBatchBusy(true);
    try {
      const ok = await saveUrls(chosen.map(c => c.url), chosen[0].title, `已开始下载 ${chosen.length} 个`);
      if (ok) onClose();
    } catch (error) {
      toast.error("没有添加成功", error);
    } finally {
      setBatchBusy(false);
    }
  };

  const browserSites: ResourceSite[] = (sites.data?.sites ?? []).filter(s => !s.reader || s.reader === "seedhub");
  const shortPath = (p: string) => p.split("/").filter(Boolean).slice(-2).join(" / ") || "/";
  const visibleHits = showAll ? filteredHits : filteredHits.slice(0, 20);
  const sources = searchQuery.data?.sources ?? [];
  const inLibrary = searchQuery.data?.in_library ?? [];
  const discoverItems = discoverQuery.data?.[discoverTab] ?? [];
  const hasDiscover = !!discoverQuery.data?.enabled && (
    (discoverQuery.data.movies?.length ?? 0) > 0 ||
    (discoverQuery.data.tv?.length ?? 0) > 0 ||
    (discoverQuery.data.variety?.length ?? 0) > 0
  );
  const peekItems: ShareItem[] = peekQuery.data?.items ?? [];
  const allPeekSelected = peekItems.length > 0 && peekItems.every(i => peekSelected.has(i.id));

  const subView = peekHit ? "peek" : pastedGroup ? "pasted" : "direct";

  return (
    <Sheet open onClose={onClose} width={720}
      title={subView === "peek" && peekHit
        ? <button className="-ml-1.5 inline-flex items-center gap-1 rounded-[8px] py-0.5 pl-1 pr-2 hover:bg-[var(--hover)]" onClick={() => { setPeekHit(null); setPeekTrail([]); }} aria-label="返回搜索">
            <CaretLeftIcon size={16} className="shrink-0" /><span className="max-w-[56vw] truncate sm:max-w-[460px]">挑文件 · {peekHit.title}</span>
          </button>
        : subView === "pasted" && pastedGroup
        ? <button className="-ml-1.5 inline-flex items-center gap-1 rounded-[8px] py-0.5 pl-1 pr-2 hover:bg-[var(--hover)]" onClick={() => setPastedGroup(null)} aria-label="返回搜索">
            <CaretLeftIcon size={16} className="shrink-0" /><span className="max-w-[50vw] truncate sm:max-w-[420px]">{pastedGroup.title}</span>
          </button>
        : "找资源"}
      footer={
        <>
          <button className="mr-auto flex min-w-0 items-center gap-2 rounded-[10px] px-2 py-1.5 text-left text-[13px] hover:bg-[var(--hover)]" onClick={() => setWhere(open => !open)} aria-expanded={where} title={previewDest}>
            <FolderSimpleIcon size={17} weight="duotone" className="shrink-0 text-accent-text" />
            <span className="min-w-0 truncate"><span className="text-faint">保存到 </span>{previewDest ? shortPath(previewDest) : "（选个文件夹）"}</span>
            <CaretDownIcon size={12} className={`shrink-0 text-faint transition-transform ${where ? "rotate-180" : ""}`} />
          </button>
          {subView === "peek" ? (
            <button className="btn btn-primary" disabled={!peekSelected.size || !base || peekSaving} onClick={() => void savePeekedItems()}>
              <LightningIcon size={15} weight="fill" />{peekSaving ? "转存中…" : `秒存所选 ${peekSelected.size} 项`}
            </button>
          ) : subView === "pasted" ? (
            <button className="btn btn-primary" disabled={!pastedTicked.size || !base || batchBusy} onClick={() => void submitPasted()}>
              <DownloadSimpleIcon size={16} />{batchBusy ? "添加中…" : pastedTicked.size > 1 ? `下载 ${pastedTicked.size} 个` : "下载"}
            </button>
          ) : checkedIds.size > 0 ? (
            <button className="btn btn-primary" disabled={!base || batchBusy} onClick={() => void batchSaveChecked()}>
              <DownloadSimpleIcon size={16} />{batchBusy ? "提交中…" : `一键存下 ${checkedIds.size} 个`}
            </button>
          ) : null}
        </>
      }>
      <div onPaste={onPaste}>
        <AnimatePresence mode="popLayout" initial={false}>
          {subView === "direct" ? (
            <motion.div key="direct" initial={{ opacity: 0, x: -16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -16 }} transition={spring.snappy}>
              {/* Search bar */}
              <form className="relative flex items-center gap-2" onSubmit={event => { event.preventDefault(); submitSearch(); }}>
                <div className="relative flex-1">
                  <MagnifyingGlassIcon size={17} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-faint" />
                  <input id="resource-q" type="text" inputMode="search" enterKeyHint="search" className="field h-12 pl-10 pr-4 text-[16px]" value={query}
                    onChange={event => setQuery(event.target.value)}
                    placeholder="输入片名，按回车或点搜索直出资源…" autoFocus aria-label="片名" />
                </div>
                <button type="submit" className="btn btn-primary h-12 shrink-0 px-4 text-[14px]" disabled={!query.trim() || searchQuery.isFetching}>
                  {searchQuery.isFetching ? "搜索中…" : "搜索"}
                </button>
              </form>

              {/* Filter & sort bar */}
              {searched && !searchQuery.isPending && !searchQuery.isError && enrichedHits.length > 0 && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-1.5">
                    {([
                      ["all", "全部", counts.all],
                      ["115", "115 秒存", counts.s115],
                      ["subs", "中字", counts.subs],
                      ["magnet", "磁力", counts.magnet],
                    ] as const).filter(([, , n]) => n > 0).map(([key, label, n]) => (
                      <button key={key} type="button" onClick={() => setFilter(key)}
                        className={`rounded-full px-3 py-1 text-[12.5px] transition-colors tabular ${filter === key ? "bg-accent text-accent-ink font-medium" : "text-muted hairline hover:text-ink"}`}>
                        {label} {n}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-1 text-[12px]" role="group" aria-label="排序方式">
                    {([
                      ["best", "综合"],
                      ["4k", "4K"],
                      ["pack", "合集"],
                      ["small", "小体积"],
                    ] as const).map(([key, label]) => (
                      <button key={key} type="button" onClick={() => setSortMode(key)}
                        className={`rounded-[8px] px-2 py-0.5 transition-colors ${sortMode === key ? "bg-accent-soft font-medium text-accent-text" : "text-faint hover:text-ink"}`}>
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* TMDB match + In-library duplicate notice */}
              {searched && !searchQuery.isPending && !searchQuery.isError && (tmdbQuery.data || searchQuery.data?.alt_query || inLibrary.length > 0) && (
                <div className="mt-2 space-y-1.5">
                  {(tmdbQuery.data || searchQuery.data?.alt_query) && (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-faint">
                      <p>
                        {tmdbQuery.data ? `已匹配 TMDB「${tmdbQuery.data.title}」` : ""}
                        {searchQuery.data?.alt_query && searchQuery.data.alt_query.toLowerCase() !== searched.toLowerCase()
                          ? `${tmdbQuery.data ? " · " : ""}已联动「${searchQuery.data.alt_query}」`
                          : ""}
                      </p>
                      {tmdbQuery.data && inLibrary.length === 0 && (() => {
                        const t = tmdbQuery.data;
                        const active = savedKeys.has(`${t.kind}:${t.id}`);
                        return (
                          <button type="button" onClick={() => void toggleWatchlist(t)}
                            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11.5px] transition-colors ${active ? "bg-accent-soft font-medium text-accent-text" : "text-muted hairline hover:text-ink"}`}>
                            <BookmarkSimpleIcon size={12} weight={active ? "fill" : "regular"} />
                            {active ? "已在想看" : "加入想看"}
                          </button>
                        );
                      })()}
                    </div>
                  )}
                  {inLibrary.length > 0 && (
                    <div className="flex items-start gap-2 rounded-[10px] bg-accent-soft px-3 py-2 text-[12.5px] text-ink">
                      <CheckCircleIcon size={16} weight="fill" className="mt-0.5 shrink-0 text-accent-text" />
                      <p className="min-w-0 leading-snug">
                        <span className="font-medium text-accent-text">片库已有：</span>
                        {inLibrary.slice(0, 2).map(m => `${m.name}${m.path ? `（${shortPath(m.path)}）` : ""}`).join("、")}
                        {inLibrary.length > 2 ? ` 等 ${inLibrary.length} 项` : ""}
                      </p>
                    </div>
                  )}
                </div>
              )}

              {/* Results list */}
              {searched && searchQuery.isPending && (
                <ul className="mt-3 space-y-2">
                  {Array.from({ length: 4 }, (_, i) => <li key={i} className="skeleton h-[68px] rounded-[12px]" style={{ opacity: 1 - i * 0.18 }} />)}
                </ul>
              )}

              {searched && searchQuery.isError && (
                <ErrorState compact className="mt-3" error={searchQuery.error} onRetry={() => searchQuery.refetch()} />
              )}

              {searched && !searchQuery.isPending && !searchQuery.isError && filteredHits.length === 0 && (
                <p className="mt-8 text-center text-[13.5px] text-muted">
                  没有找到「{searched}」的相关资源，试试换个简短片名，或展开下方用外部网站搜。
                </p>
              )}

              {visibleHits.length > 0 && (
                <div className="mt-2 max-h-[48dvh] overflow-y-auto pr-0.5">
                  <ul className="space-y-1">
                    {visibleHits.map(item => (
                      <HitRow
                        key={item.id}
                        item={item}
                        checked={checkedIds.has(item.id)}
                        saving={savingIds.has(item.id)}
                        done={doneIds.has(item.id)}
                        onToggle={() => setCheckedIds(prev => {
                          const next = new Set(prev);
                          if (next.has(item.id)) next.delete(item.id); else next.add(item.id);
                          return next;
                        })}
                        onQuickSave={() => void quickSaveHit(item)}
                        onPeek={item.kind === "115" ? () => { setPeekHit(item); setPeekTrail([]); } : undefined}
                      />
                    ))}
                  </ul>
                  {!showAll && filteredHits.length > 20 && (
                    <button type="button" className="mt-2 w-full rounded-[10px] py-2 text-center text-[12.5px] text-accent-text hover:bg-[var(--hover)]" onClick={() => setShowAll(true)}>
                      展开全部 {filteredHits.length} 条结果
                    </button>
                  )}
                </div>
              )}

              {/* Quiet source summary */}
              {searched && sources.length > 0 && !searchQuery.isPending && (
                <p className="mt-2.5 flex flex-wrap gap-x-2.5 gap-y-1 text-[11.5px] text-faint tabular">
                  {sources.map(src => (
                    <span key={src.id} title={src.error || undefined}>
                      {src.name} {src.error ? "不可用" : src.count}
                    </span>
                  ))}
                </p>
              )}

              {/* Empty initial state: TMDB discovery shelf or concise hint */}
              {!searched && (
                hasDiscover ? (
                  <div className="mt-4">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-[12.5px] font-medium text-muted">片荒发现</span>
                        <button type="button" onClick={() => setDiscoverBatch(b => b + 1)} disabled={discoverQuery.isFetching}
                          className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] text-faint transition-colors hover:text-ink disabled:opacity-50"
                          title="换一批推荐">
                          <ArrowsClockwiseIcon size={12} className={discoverQuery.isFetching ? "animate-spin" : ""} />换一批
                        </button>
                      </div>
                      <div className="flex gap-1">
                        {([
                          ["movies", "高分电影"],
                          ["tv", "高分剧集"],
                          ["variety", "热门综艺"],
                        ] as const).map(([key, label]) => (
                          <button key={key} type="button" onClick={() => setDiscoverTab(key)}
                            className={`rounded-full px-2.5 py-0.5 text-[12px] transition-colors ${discoverTab === key ? "bg-accent text-accent-ink font-medium" : "text-muted hairline hover:text-ink"}`}>
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="mt-2.5 flex gap-2.5 overflow-x-auto pb-1.5">
                      {discoverItems.map(item => {
                        const saved = savedKeys.has(`${item.kind}:${item.id}`);
                        return (
                          <div key={`${item.kind}-${item.id}`} className="group relative w-[92px] shrink-0 text-left sm:w-[104px]">
                            <button type="button" onClick={() => submitSearch(item.title)} className="block w-full text-left">
                              <div className="relative aspect-[2/3] overflow-hidden rounded-[10px] bg-surface hairline">
                                {item.poster && (
                                  <img src={item.poster} alt={item.title} loading="lazy"
                                    className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.04]" />
                                )}
                                {item.rating ? (
                                  <span className="absolute right-1.5 top-1.5 rounded-[6px] bg-black/70 px-1.5 py-px text-[10.5px] font-medium text-white tabular">
                                    {item.rating.toFixed(1)}
                                  </span>
                                ) : null}
                              </div>
                              <p className="mt-1.5 line-clamp-1 text-[12px] font-medium text-ink group-hover:text-accent-text">{item.title}</p>
                              {item.year ? <p className="text-[11px] text-faint tabular">{item.year}</p> : null}
                            </button>
                            <button type="button" onClick={e => { e.stopPropagation(); void toggleWatchlist(item); }}
                              aria-label={saved ? `移出想看 ${item.title}` : `加入想看 ${item.title}`}
                              title={saved ? "已在想看清单（点击移出）" : "加入想看清单"}
                              className={`absolute left-1.5 top-1.5 grid size-6 place-items-center rounded-full backdrop-blur-md transition-all ${saved ? "bg-accent text-accent-ink opacity-100" : "bg-black/60 text-white opacity-0 hover:bg-black/80 group-hover:opacity-100 [@media(hover:none)]:opacity-100"}`}>
                              <BookmarkSimpleIcon size={12} weight={saved ? "fill" : "regular"} />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <p className="mt-6 text-center text-[13px] leading-relaxed text-muted">
                    输入电影、剧集、动漫或综艺名，内置盘搜与磁力源会直接列出结果，点右侧「秒存」或「离线」即可一键保存到 115。
                  </p>
                )
              )}

              {/* Folded fallback: external browser sites + manual magnet paste */}
              <div className="mt-4 border-t border-line pt-3">
                <button type="button" className="inline-flex items-center gap-1.5 text-[12.5px] text-muted hover:text-ink" onClick={() => setMoreOpen(open => !open)} aria-expanded={moreOpen}>
                  <MagnetIcon size={14} />外部网站 / 手动粘贴磁力<CaretDownIcon size={11} className={`transition-transform ${moreOpen ? "rotate-180" : ""}`} />
                </button>
                {moreOpen && (
                  <div className="mt-2.5 space-y-3">
                    {browserSites.length > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {browserSites.map(site => (
                          <a key={site.id} className={`btn btn-line h-9 px-3.5 text-[13px] ${query.trim() ? "" : "pointer-events-none opacity-45"}`}
                            href={searchURL(site, query)} target="_blank" rel="noreferrer noopener">
                            在 {site.name} 搜「{query.trim() || "…"}」<ArrowSquareOutIcon size={14} />
                          </a>
                        ))}
                      </div>
                    )}
                    <div>
                      <textarea className="field font-mono text-[12.5px]" rows={3} value={draft} aria-label="粘贴磁力"
                        onChange={event => { if (takePaste(fromText(event.target.value))) setDraft(""); else setDraft(event.target.value); }}
                        placeholder="magnet:?xt=…（一次可以粘贴很多条，也可以框选网页上的整个列表复制过来）" />
                      <div className="mt-1.5 flex justify-end">
                        <button type="button" className="inline-flex items-center gap-1 text-[12.5px] text-muted hover:text-ink" onClick={() => void readClipboard()}><ClipboardTextIcon size={14} />读取剪贴板</button>
                      </div>
                      <Bookmarklet folder={defaultBase} />
                    </div>
                  </div>
                )}
              </div>
            </motion.div>
          ) : subView === "peek" ? (
            <motion.div key="peek" initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 16 }} transition={spring.snappy}>
              {/* Breadcrumb + select all */}
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
                <div className="flex flex-wrap items-center gap-1 text-[12.5px] text-muted">
                  <button type="button" className="rounded-[6px] px-1.5 py-0.5 hover:bg-[var(--hover)] hover:text-ink" onClick={() => setPeekTrail([])}>
                    分享根目录
                  </button>
                  {peekTrail.map((crumb, idx) => (
                    <span key={crumb.id} className="inline-flex items-center gap-1">
                      <CaretRightIcon size={11} className="text-faint" />
                      <button type="button" className="max-w-[140px] truncate rounded-[6px] px-1.5 py-0.5 hover:bg-[var(--hover)] hover:text-ink"
                        onClick={() => setPeekTrail(t => t.slice(0, idx + 1))}>
                        {crumb.name}
                      </button>
                    </span>
                  ))}
                </div>
                {peekItems.length > 0 && (
                  <button type="button" className="text-[12px] text-accent-text hover:underline"
                    onClick={() => setPeekSelected(allPeekSelected ? new Set() : new Set(peekItems.map(i => i.id)))}>
                    {allPeekSelected ? "取消全选" : `全选 ${peekItems.length} 项`}
                  </button>
                )}
              </div>

              {peekQuery.isPending && (
                <ul className="space-y-2">
                  {Array.from({ length: 4 }, (_, i) => <li key={i} className="skeleton h-12 rounded-[10px]" style={{ opacity: 1 - i * 0.18 }} />)}
                </ul>
              )}
              {peekQuery.isError && (
                <ErrorState compact error={peekQuery.error} onRetry={() => peekQuery.refetch()} />
              )}
              {!peekQuery.isPending && !peekQuery.isError && peekItems.length === 0 && (
                <p className="py-8 text-center text-[13px] text-muted">这个文件夹里没有内容。</p>
              )}
              {peekItems.length > 0 && (
                <div className="max-h-[50dvh] overflow-y-auto pr-0.5">
                  <ul className="space-y-1">
                    {peekItems.map(item => {
                      const on = peekSelected.has(item.id);
                      return (
                        <li key={item.id} className={`flex items-center gap-2 rounded-[10px] px-2 py-2 transition-colors ${on ? "bg-accent-soft" : "hover:bg-[var(--hover)]"}`}>
                          <button type="button" className="grid size-8 shrink-0 place-items-center" aria-pressed={on} aria-label={`勾选 ${item.name}`}
                            onClick={() => setPeekSelected(cur => { const n = new Set(cur); if (n.has(item.id)) n.delete(item.id); else n.add(item.id); return n; })}>
                            <span className={`grid size-5 place-items-center rounded-[6px] ${on ? "bg-accent text-accent-ink" : ""}`} style={on ? undefined : { boxShadow: "inset 0 0 0 1.5px var(--line-strong)" }}>
                              {on && <CheckIcon size={13} weight="bold" />}
                            </span>
                          </button>
                          {item.is_dir ? (
                            <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left"
                              onClick={() => setPeekTrail(t => [...t, { id: item.id, name: item.name }])}>
                              <FolderSimpleIcon size={18} weight="duotone" className="shrink-0 text-accent-text" />
                              <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium text-ink">{item.name}</span>
                              <CaretRightIcon size={14} className="shrink-0 text-faint" />
                            </button>
                          ) : (
                            <div className="flex min-w-0 flex-1 items-center gap-2">
                              <FileIcon size={17} className="shrink-0 text-faint" />
                              <span className="min-w-0 flex-1 truncate text-[13.5px] text-ink" title={item.name}>{item.name}</span>
                              {item.size > 0 && <span className="shrink-0 text-[12px] text-faint tabular">{formatBytes(item.size)}</span>}
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </motion.div>
          ) : (
            <motion.div key="pasted" initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 16 }} transition={spring.snappy}>
              <div className="max-h-[52dvh] overflow-y-auto">
                <ul className="space-y-1">
                  {pastedGroup!.items.map(item => {
                    const on = pastedTicked.has(item.hash);
                    return (
                      <li key={item.hash}>
                        <button type="button" className={`flex w-full items-start gap-3 rounded-[12px] px-3 py-2.5 text-left transition-colors hover:bg-[var(--hover)] ${on ? "bg-accent-soft" : ""}`}
                          onClick={() => setPastedTicked(cur => { const n = new Set(cur); if (n.has(item.hash)) n.delete(item.hash); else n.add(item.hash); return n; })} aria-pressed={on}>
                          <span className={`mt-0.5 grid size-5 shrink-0 place-items-center rounded-[6px] ${on ? "bg-accent text-accent-ink" : ""}`} style={on ? undefined : { boxShadow: "inset 0 0 0 1.5px var(--line-strong)" }}>
                            {on && <CheckIcon size={13} weight="bold" />}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block break-words [overflow-wrap:anywhere] text-[13.5px] leading-snug">{item.title}</span>
                            <span className="mt-1 flex flex-wrap gap-1">
                              {item.tags.map(tag => (
                                <span key={tag} className={`rounded-[6px] px-1.5 py-px text-[11px] ${tag === "中字" ? "bg-accent text-accent-ink" : "text-muted hairline"}`}>{tag}</span>
                              ))}
                            </span>
                          </span>
                          <span className="shrink-0 pt-0.5 text-[12.5px] text-muted tabular">{item.size ? formatBytes(item.size) : ""}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Expandable save location picker */}
        <AnimatePresence initial={false}>
          {where && (
            <motion.div className="overflow-hidden" initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={spring.soft}>
              <div className="mt-3 rounded-[14px] p-3 hairline">
                <FolderPicker start={base || library.paths[0] || "/"} value={base || "/"} onChange={setBase} />
                {!library.has(base) && base && <p className="mt-2 text-[12px] text-faint">这个文件夹不在影视库的生效目录里，下载后不会配海报。</p>}
                <label className="mt-3 flex cursor-pointer items-center gap-2.5 text-[13.5px]">
                  <button type="button" role="switch" aria-checked={wantsFolder} className="switch" onClick={() => setOwnFolder(!wantsFolder)} aria-label="放进单独的文件夹" />
                  放进单独的文件夹
                </label>
                {wantsFolder && (
                  <input className="field mt-2" value={customName ?? previewFolder} onChange={event => setCustomName(event.target.value)} aria-label="文件夹名" placeholder="比如：流浪地球2 (2023)" />
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </Sheet>
  );
}

// Keep unused imports tree-shaken cleanly; seriesName used by callers if needed.
void seriesName;
