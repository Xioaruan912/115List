import { beginListWrite, useProfileListKey } from "../media/services/profileLists";
import { syncLibrary } from "../lib/librarySync";
import {
  ArrowSquareOutIcon, ArrowsClockwiseIcon, BookmarkSimpleIcon, BroadcastIcon, CaretDownIcon, CaretLeftIcon, CaretRightIcon, CheckCircleIcon, CheckIcon, ClipboardTextIcon, CloudArrowDownIcon, DownloadSimpleIcon, FileIcon, FolderOpenIcon, FolderSimpleIcon, LightningIcon, MagnetIcon, MagnifyingGlassIcon,
} from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState, type ClipboardEvent } from "react";
import * as fs from "../api/fs";
import { organize } from "../api/organize";
import { CATEGORY_LABEL, categoryOf, posters, type Poster } from "../api/posters";
import { resources, searchURL, type ResourceHit, type ResourceSite } from "../api/resources";
import { share115, type ShareItem } from "../api/share115";
import { watchlist } from "../api/watchlist";
import { useLibraryScope } from "../hooks/useLibraryScope";
import { ApiError } from "../lib/api";
import { rawMessage } from "../lib/errors";
import { formatBytes } from "../lib/format";
import { bookmarklet, describe, folderName, fromHTML, fromText, parseSize, rank, seasonNumeral, seasonOfTitle, type Magnet, type Tag } from "../lib/magnets";
import { spring } from "../lib/motion";
import { join, parent } from "../lib/path";
import { toast } from "../stores/toast";
import { FolderPicker } from "./Dialogs";
import { ErrorState } from "./ErrorState";
import { Select } from "./Select";
import { Sheet } from "./Sheet";

/**
 * 找资源: type a title (or pick from the TMDB trending discovery shelf) →
 * direct in-page search across built-in minimal PanSou (verified 115 shares +
 * magnets), Cloudflare-free BT indexers (Mikan, DMHY, Nyaa, BitSearch, Knaben,
 * ApiBay), and optional Torznab sites → one-click 秒存 / 离线 or drill into a
 * 115 multi-season share to pick only the seasons/files you want.
 */

const PASTED = "粘贴的磁力";

function stripSeasonSuffix(text: string): string {
  return text
    .replace(/\s*[（(](?:19|20)\d{2}[)）]\s*$/g, "")
    .replace(/\s*(?:第\s*[0-9一二三四五六七八九十]+\s*[季部]|season\s*\d+|s\d{1,2}(?:e\d{1,3})?)\s*$/i, "")
    .replace(/\s*[（(](?:19|20)\d{2}[)）]\s*$/g, "")
    .trim();
}

function normTitleText(text = ""): string {
  return text.toLowerCase().replace(/[\s:：·.,!?'"-]+/g, "");
}

function titlePlausiblyMatchesSubject(titleHint: string, subject: Poster): boolean {
  const hint = normTitleText(titleHint);
  if (!hint) return false;
  const candidates = [subject.title, subject.original, ...(subject.aliases ?? [])]
    .map(normTitleText)
    .filter(s => s.length >= 2);
  return candidates.some(c => hint.includes(c));
}

function scoreCandidate(r: Poster, lookup: string, year?: number, tv?: boolean, other = ""): number {
  if (tv !== undefined && (r.kind === "tv") !== tv) return 0;
  if (year && r.year && Math.abs(r.year - year) > 1) return 0;
  const nl = normTitleText(lookup);
  let score = 1;
  if (nl && (normTitleText(r.title) === nl || normTitleText(r.original) === nl)) score += 2;
  if (other && r.original && normTitleText(r.original) === normTitleText(other)) score += 4;
  if (year && r.year === year) score += 3;
  return score;
}

function pickBestCandidate(results: Poster[], lookup: string, year?: number, tv?: boolean, other = ""): Poster | null {
  let best: Poster | null = null;
  let top = 0;
  for (const r of results) {
    const score = scoreCandidate(r, lookup, year, tv, other);
    if (score > top) {
      top = score;
      best = r;
    }
  }
  return best;
}

async function matchTMDB(title: string, year?: number, tv?: boolean, other = ""): Promise<Poster | null> {
  const lookup = stripSeasonSuffix(title) || title.trim();
  if (!lookup) return null;
  try {
    const { results } = await posters.search(lookup);
    return pickBestCandidate(results, lookup, year, tv, other);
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

type Filter = "all" | "115" | "magnet";
type SortMode = "best" | "4k" | "pack" | "small";
type DiscoverTab = "movies" | "tv" | "variety";

const DISCOVER_SEEN_KEY = "ppeelist:discover-seen-v1";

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
    <p className="mt-2 flex flex-wrap items-center gap-3 text-sm text-muted">

      <a ref={ref} className="inline-flex items-center gap-1 rounded-[8px] bg-accent-soft px-2 py-0.5 font-medium text-accent-text" onClick={event => event.preventDefault()} draggable>
        <BookmarkSimpleIcon size={13} />送回影视库书签
      </a>

      <button className="underline hover:text-ink" onClick={() => void navigator.clipboard.writeText(decodeURIComponent(code)).then(() => toast.success("书签代码已复制"), () => toast.error("没能复制"))}>
        复制书签代码
      </button>
    </p>
  );
}

function HitRow({ item, checked, saving, done, multi, locked, onToggle, onQuickSave, onPeek }: {
  item: RankedHit; checked: boolean; saving: boolean; done: boolean; multi: boolean; locked: boolean;
  onToggle: () => void; onQuickSave: () => void; onPeek?: () => void;
}) {
  const is115 = item.kind === "115";
  const sizeLabel = item.bytes ? formatBytes(item.bytes) : (item.size_str ?? "");
  const meta = [is115 ? "115" : "磁力", sizeLabel, ...item.computedTags.filter(tag =>
    tag === "中字" || (["4K", "1080P", "720P", "合集"].includes(tag) && !item.title.toUpperCase().includes(tag))), item.source,
    !is115 && item.seeders ? `${item.seeders} 做种` : ""].filter(Boolean);
  const info = (
    <span className="block min-w-0 flex-1 text-left [overflow-wrap:anywhere]">
      <span className="line-clamp-2 text-[14px] font-medium leading-snug text-ink" title={item.title}>{item.title}</span>
      <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted tabular">
        {meta.map((label, index) => <span key={index} className={label === "中字" ? "font-medium text-accent-text" : ""}>{label}</span>)}
      </span>
    </span>
  );
  return (
    <li className={`flex items-center gap-2 py-3 sm:gap-4 ${checked ? "bg-accent-soft" : ""}`}>
      {multi ? (
        <button type="button" className="flex min-h-11 w-full items-center gap-3 px-1 disabled:opacity-60" onClick={onToggle}
          disabled={locked || done} aria-pressed={checked} aria-label={`勾选 ${item.title}`}>
          <span className={`grid size-5 shrink-0 place-items-center rounded-[6px] ${checked ? "bg-accent text-accent-ink" : "border border-current"}`}>
            {(checked || done) && <CheckIcon size={14} weight="bold" />}
          </span>
          {info}
          {done && <span className="shrink-0 text-sm text-muted">已提交</span>}
        </button>
      ) : <>
        {info}
        <div className="flex shrink-0 flex-row items-center gap-1.5 sm:gap-2">
          {onPeek && <button type="button" disabled={locked} data-peek={item.id} onClick={onPeek} aria-label={`选文件 ${item.title}`}
            className="btn btn-line h-10 px-2.5 text-[13px]">
            <FolderOpenIcon size={16} />选文件
          </button>}
          <button type="button" disabled={locked || done} onClick={onQuickSave}
            aria-label={`${done ? "已提交" : saving ? "提交中" : is115 ? "秒存" : "离线"} ${item.title}`}
            className={`btn h-10 px-3 text-[13px] ${done ? "btn-line text-accent-text" : is115 ? "btn-primary" : "btn-line"}`}>
            {done ? <><CheckIcon size={14} weight="bold" />已提交</>
              : saving ? "提交中…"
              : is115 ? <><LightningIcon size={15} weight="fill" />秒存</>
              : <><CloudArrowDownIcon size={16} />离线</>}
          </button>
        </div>
      </>}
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
  const scopedKey = useProfileListKey("watchlist");
  const library = useLibraryScope();
  const sites = useQuery({ queryKey: ["resources"], queryFn: resources.list, staleTime: 5 * 60_000 });
  const watchlistQuery = useQuery({ queryKey: scopedKey, queryFn: watchlist.list, staleTime: 60_000, retry: false });
  const savedKeys = useMemo(() => new Set((watchlistQuery.data?.items ?? []).map(i => i.key)), [watchlistQuery.data]);
  const radarKeys = useMemo(() => new Set((watchlistQuery.data?.items ?? []).filter(i => i.auto_grab).map(i => i.key)), [watchlistQuery.data]);
  const toggleWatchlist = async (item: Poster, autoGrab = false): Promise<void> => {
    const key = `${item.kind}:${item.id}`;
    const has = savedKeys.has(key);
    try {
      const applyResult = beginListWrite(client, scopedKey);
      const res = autoGrab
        ? await watchlist.setRadar({
            key,
            auto_grab: !radarKeys.has(key),
            target_spec: "any",
            item: {
              kind: item.kind,
              id: item.id,
              title: item.title,
              original: item.original,
              year: item.year,
              poster: item.poster,
              rating: item.rating,
              cat: item.cat,
            },
          })
        : has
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
      if (!applyResult(res)) return;
      if (autoGrab) toast.success(!radarKeys.has(key) ? "已加入想看并开启自动蹲守" : "已关闭自动蹲守", item.title);
      else toast.success(has ? "已移出想看" : "已加入想看清单", item.title);
    } catch (e) {
      toast.error("操作失败", e);
    }
  };
  const [query, setQuery] = useState(initialQuery);
  const [searched, setSearched] = useState(initialQuery.trim());
  const [selectedSubjectKey, setSelectedSubjectKey] = useState<"auto" | "raw" | string>("auto");
  useEffect(() => { if (!query.trim()) setSearched(""); }, [query]);
  useEffect(() => { setSelectedSubjectKey("auto"); }, [searched]);

  // Resolve TMDB work candidates first so users can distinguish homonyms with poster thumbnails
  // and search queries can lock to the exact work (using its English title and CJK aliases).
  const candidateLookup = useMemo(() => stripSeasonSuffix(searched) || searched.trim(), [searched]);
  const tmdbCandidatesQuery = useQuery({
    queryKey: ["resource-tmdb-candidates", candidateLookup],
    queryFn: async () => {
      try {
        const { results } = await posters.search(candidateLookup);
        return results;
      } catch {
        return [] as Poster[];
      }
    },
    enabled: !!candidateLookup,
    staleTime: 10 * 60_000,
    retry: false,
  });

  const tmdbCandidates = useMemo(
    () => (tmdbCandidatesQuery.data ?? []).filter(item => !!item.poster).slice(0, 8),
    [tmdbCandidatesQuery.data],
  );
  const bestCandidate = useMemo(() => {
    const list = tmdbCandidatesQuery.data ?? [];
    if (!list.length || !candidateLookup) return null;
    const best = pickBestCandidate(list, candidateLookup);
    if (!best) return null;
    const nl = normTitleText(candidateLookup);
    const exact = !!nl && (normTitleText(best.title) === nl || normTitleText(best.original) === nl);
    return exact || list.length === 1 ? best : null;
  }, [tmdbCandidatesQuery.data, candidateLookup]);

  const activeSubject = useMemo<Poster | null>(() => {
    if (selectedSubjectKey === "raw") return null;
    if (selectedSubjectKey !== "auto") {
      const picked = (tmdbCandidatesQuery.data ?? []).find(item => `${item.kind}:${item.id}` === selectedSubjectKey);
      if (picked) return picked;
    }
    return bestCandidate;
  }, [selectedSubjectKey, tmdbCandidatesQuery.data, bestCandidate]);

  const searchScopeKey = activeSubject
    ? `${activeSubject.kind}:${activeSubject.id}`
    : selectedSubjectKey === "raw"
      ? "raw"
      : "open";
  const searchRaw = selectedSubjectKey === "raw" || (!activeSubject && tmdbCandidates.length > 0);
  const searchOpts = useMemo(
    () => activeSubject
      ? { kind: activeSubject.kind, tmdb_id: activeSubject.id, year: activeSubject.year }
      : searchRaw
        ? { raw: true }
        : undefined,
    [activeSubject, searchRaw],
  );

  // Direct in-page unified search (triggered explicitly on submit or initialQuery, never mid-IME typing).
  const directEnabled = !!sites.data && sites.data.direct_search !== false;
  const searchReady = !!searched && directEnabled && (selectedSubjectKey === "raw" || tmdbCandidatesQuery.isFetched);
  const searchQuery = useQuery({
    queryKey: ["resource-direct-search", searched, searchScopeKey],
    queryFn: () => resources.search(searched, searchOpts),
    enabled: searchReady,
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
    if (!next || locked) return;
    if (directEnabled) setMoreOpen(false);
    if (override !== undefined) setQuery(next);
    if (!directEnabled) { setMoreOpen(true); return; }
    if (next === searched) {
      void searchQuery.refetch();
    } else {
      setCustomName(null);
      setSearched(next);
    }
  };

  const [filter, setFilter] = useState<Filter>("all");
  const [multi, setMulti] = useState(false);
  const [subsOnly, setSubsOnly] = useState(false);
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
  useEffect(() => {
    if (sites.data?.direct_search === false) setMoreOpen(true);
  }, [sites.data?.direct_search]);
  const [draft, setDraft] = useState("");

  // Save destination.
  const [base, setBase] = useState(fixedBase ?? "");
  const defaultBase = sites.data?.folder || library.paths[0] || "";
  useEffect(() => { if (!base && defaultBase) setBase(defaultBase); }, [base, defaultBase]);
  const [where, setWhere] = useState(false);
  const [ownFolder, setOwnFolder] = useState<boolean | null>(null);
  const [customName, setCustomName] = useState<string | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);

  const locked = batchBusy || peekSaving || savingIds.size > 0;
  const listRef = useRef<HTMLDivElement>(null);
  const locationButton = useRef<HTMLButtonElement>(null);
  const panelButton = useRef<HTMLButtonElement>(null);
  const previousHit = useRef("");
  const clearSelection = () => { setCheckedIds(new Set()); setShowAll(false); };
  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [searched, filter, subsOnly, sortMode]);

  // Reset per-query selection when query changes, and submitted markers when query or target folder changes.
  useEffect(() => { setFilter("all"); setSortMode("best"); setSubsOnly(false); setMulti(false); clearSelection(); setPeekHit(null); }, [searched]);
  useEffect(() => { setDoneIds(new Set()); }, [searched, base]);

  // Reset selection when drilling into another folder of a 115 share.
  useEffect(() => { setPeekSelected(new Set()); }, [peekHit?.id, peekDir]);

  const peekQuery = useQuery({
    queryKey: ["resource-share-peek", peekHit?.url, base, peekDir],
    queryFn: () => share115.peek(peekHit!.url, base, peekDir),
    enabled: !!peekHit && !!base,
    staleTime: 5 * 60_000,
    retry: false,
  });

  const enrichedHits = useMemo(() => {
    const raw = searchQuery.data?.items ?? [];
    return raw.map(enrichHit);
  }, [searchQuery.data]);

  const counts = useMemo(() => ({
    all: enrichedHits.length,
    s115: enrichedHits.filter(h => h.kind === "115").length,
    magnet: enrichedHits.filter(h => h.kind === "magnet").length,
  }), [enrichedHits]);

  const filteredHits = useMemo(() => {
    const baseList = (() => {
      switch (filter) {
        case "115": return enrichedHits.filter(h => h.kind === "115");
        case "magnet": return enrichedHits.filter(h => h.kind === "magnet");
        default: return enrichedHits;
      }
    })();
    return baseList.filter(h => !subsOnly || h.computedTags.includes("中字")).sort((a, b) => {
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
  }, [enrichedHits, filter, sortMode, subsOnly]);

  const wantsFolder = ownFolder ?? true;
  const inSeries = !!fixedBase && !!fixedFolder;
  const resolvedFolderName = (titleHint: string): string => {
    if (customName !== null) return customName.trim();
    const hintSeason = seasonOfTitle(titleHint);
    if (inSeries && fixedFolder) {
      const fixedSeason = seasonOfTitle(fixedFolder);
      if (hintSeason > 0 && fixedSeason > 0 && hintSeason !== fixedSeason) {
        const seriesBase = stripSeasonSuffix(fixedFolder);
        if (seriesBase) return folderName(`${seriesBase} 第${seasonNumeral(hintSeason)}季`);
      }
      return fixedFolder;
    }
    const subject = activeSubject;
    if (subject) {
      if (hintSeason > 0 && !seasonOfTitle(subject.title)) {
        return folderName(`${subject.title} 第${seasonNumeral(hintSeason)}季`, hintSeason === 1 ? subject.year : undefined);
      }
      return folderName(subject.title, subject.year);
    }
    return folderName(selectedSubjectKey === "raw" ? plainTitle(titleHint) : (searched || plainTitle(titleHint)));
  };

  const selectedHits = filteredHits.filter(hit => checkedIds.has(hit.id) && !doneIds.has(hit.id));
  const selectedFiles = (peekQuery.data?.items ?? []).filter(item => peekSelected.has(item.id));
  const previewHint = peekHit ? (selectedFiles.length === 1 ? selectedFiles[0].name : peekHit.title)
    : pastedGroup ? pastedGroup.items.find(item => pastedTicked.has(item.hash))?.title
    : selectedHits[0]?.title;
  const previewFolder = resolvedFolderName(previewHint || searched);
  const previewDest = base && wantsFolder && previewFolder ? join(base, previewFolder) : base;

  const prepareTarget = async (titleHint: string): Promise<string> => {
    const folder = resolvedFolderName(titleHint);
    const target = wantsFolder && folder ? join(base, folder) : base;
    if (target !== base) {
      // mkdir may succeed for a pre-existing folder. Even a new one can
      // receive files before the request times out. Never remove it on error.
      try { await fs.mkdir(target); }
      catch (error) { if (!/exist/i.test(rawMessage(error))) throw error; }
    }
    return target;
  };

  const afterSubmission = async (target: string, titleHint: string, accepted: boolean) => {
    if (accepted && target !== base) {
      let subject: Poster | null = null;
      if (activeSubject) {
        const explicitLock = selectedSubjectKey !== "auto";
        if (explicitLock || titlePlausiblyMatchesSubject(titleHint, activeSubject)) {
          subject = activeSubject;
        }
      } else {
        const cand = await matchTMDB(plainTitle(titleHint));
        if (cand && titlePlausiblyMatchesSubject(titleHint, cand)) {
          subject = cand;
        }
      }
      const own = target.slice(target.lastIndexOf("/") + 1);
      if (subject && own) await posters.set(own, { kind: subject.kind, id: subject.id }, parent(target)).catch(() => undefined);
      await organize.mark([target], true).catch(() => undefined);
    }
    void client.invalidateQueries({ queryKey: ["list", target] });
    if (target !== base) void client.invalidateQueries({ queryKey: ["list", parent(target)] });
    void syncLibrary(client);
  };

  const unconfirmed = (target: string) => {
    toast.error("没有确认提交结果", `请先核对「${target}」和传输任务，避免重复提交`);
  };

  const saveUrls = async (urls: string[], titleHint: string): Promise<fs.OfflineBatchReceipt | null> => {
    if (!urls.length || !base) {
      setWhere(true);
      return null;
    }
    const target = await prepareTarget(titleHint);
    const tools = await fs.offlineTools(target);
    const tool = tools.find(item => fs.nativeOfflineTools.includes(item)) ?? tools[0];
    if (!tool) throw new Error("这个文件夹所在的网盘不支持离线下载");
    let r: fs.OfflineBatchReceipt | undefined;
    try {
      r = (await fs.offlineDownload(target, urls, tool, "delete_on_upload_succeed", true))?.receipt;
    } catch (error) {
      if (error instanceof ApiError && [400, 401, 403, 423].includes(error.code)) throw error;
    }
    // submitOfflineBatch processes links in request order and stops at
    // the first uncertain result. Only the accepted prefix may be marked.
    if (!r || r.requested !== urls.length || ![r.accepted, r.unconfirmed, r.not_attempted].every(n => Number.isInteger(n) && n >= 0)
      || r.accepted + r.unconfirmed + r.not_attempted !== urls.length || r.unconfirmed > 1) {
      await afterSubmission(target, titleHint, false);
      unconfirmed(target);
      return null;
    }
    await afterSubmission(target, titleHint, r.accepted > 0);
    if (r.accepted === urls.length) toast.success(`已提交 ${r.accepted} 条资源`, `目标目录「${target}」`);
    else toast.error(`已受理 ${r.accepted} 条，未确认 ${r.unconfirmed} 条，未尝试 ${r.not_attempted} 条`,
      `请先核对「${target}」和传输任务，避免重复提交`);
    return r;
  };

  const savePeekedItems = async (): Promise<void> => {
    if (!peekHit || !selectedFiles.length || locked) return;
    if (!base) {
      setWhere(true);
      return;
    }
    setPeekSaving(true);
    try {
      const chosenItems = selectedFiles;
      const hint = chosenItems.length === 1 ? chosenItems[0].name : peekHit.title;
      const target = await prepareTarget(hint);
      let count: number | undefined;
      try {
        count = (await share115.save(peekHit.url, target, chosenItems.map(item => item.id), peekDir))?.saved;
      } catch (error) {
        if (error instanceof ApiError && [400, 401, 403, 423].includes(error.code)) throw error;
      }
      await afterSubmission(target, hint, count === chosenItems.length);
      if (count !== chosenItems.length) {
        setPeekSelected(new Set());
        unconfirmed(target);
        return;
      }
      toast.success(`已提交所选 ${count} 项`, `目标目录「${target}」`);
      setPeekHit(null);
      setPeekTrail([]);
    } catch (error) {
      toast.error("115 秒存没有成功", error);
    } finally {
      setPeekSaving(false);
    }
  };

  const quickSaveHit = async (hit: RankedHit): Promise<void> => {
    if (locked || doneIds.has(hit.id)) return;
    setSavingIds(s => new Set(s).add(hit.id));
    try {
      const receipt = await saveUrls([hit.url], hit.title);
      if (receipt?.accepted) setDoneIds(s => new Set(s).add(hit.id));
    } catch (error) {
      toast.error(hit.kind === "115" ? "115 秒存没有成功" : "离线下载没有添加成功", error);
    } finally {
      setSavingIds(s => { const n = new Set(s); n.delete(hit.id); return n; });
    }
  };

  const batchSaveChecked = async (): Promise<void> => {
    if (locked) return;
    const picked = selectedHits;
    if (!picked.length) return;
    setBatchBusy(true);
    try {
      // Group checked hits by resolved target folder so multi-season selections never land in one season dir.
      const groups = new Map<string, RankedHit[]>();
      for (const hit of picked) {
        const key = wantsFolder ? resolvedFolderName(hit.title) : "";
        const list = groups.get(key) ?? [];
        list.push(hit);
        groups.set(key, list);
      }
      const submittedIds = new Set<string>();
      const remainingIds = new Set<string>();
      let allComplete = true;
      for (const groupHits of groups.values()) {
        const receipt = await saveUrls(groupHits.map(h => h.url), groupHits[0].title);
        const accepted = receipt?.accepted ?? 0;
        if (accepted) {
          for (const h of groupHits.slice(0, accepted)) submittedIds.add(h.id);
        }
        const notAttempted = receipt?.not_attempted ?? 0;
        if (notAttempted > 0) {
          for (const h of groupHits.slice(groupHits.length - notAttempted)) remainingIds.add(h.id);
        }
        if (accepted !== groupHits.length) allComplete = false;
      }
      if (submittedIds.size) setDoneIds(s => new Set([...s, ...submittedIds]));
      setCheckedIds(remainingIds);
      if (allComplete) setMulti(false);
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
    setPastedTicked(current => pastedGroup && current.size ? current : new Set([merged[0].hash]));

    return true;
  };

  const onPaste = (event: ClipboardEvent<HTMLDivElement>): void => {
    if (locked || where || peekHit) return;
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
      const receipt = await saveUrls(chosen.map(c => c.url), chosen[0].title);
      if (receipt?.accepted === chosen.length) onClose();
      else setPastedTicked(new Set(chosen.slice(chosen.length - (receipt?.not_attempted ?? 0)).map(c => c.hash)));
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
  const unavailable = sources.length > 0 && sources.every(src => src.error);
  const canSearch = directEnabled && !!searched;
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

  const previousView = useRef(subView);
  useEffect(() => {
    if (where || subView !== "direct") panelButton.current?.focus({ preventScroll: true });
    else if (previousView.current === "peek") Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>("[data-peek]") ?? [])
      .find(button => button.dataset.peek === previousHit.current)?.focus();
    else if (previousView.current === "pasted") document.getElementById("resource-q")?.focus();
    previousView.current = subView;
  }, [subView, where]);

  return (
    <Sheet open onClose={onClose} width={720}
      title={where ? "保存位置" : subView === "peek" && peekHit
        ? <button ref={panelButton} disabled={locked} className="-ml-1.5 inline-flex items-center gap-1 rounded-[8px] py-0.5 pl-1 pr-2 hover:bg-[var(--hover)]" onClick={() => { setPeekHit(null); setPeekTrail([]); }} aria-label="返回搜索">
            <CaretLeftIcon size={16} className="shrink-0" /><span className="max-w-[56vw] truncate sm:max-w-[460px]">选文件 · {peekHit.title}</span>
          </button>
        : subView === "pasted" && pastedGroup
        ? <button ref={panelButton} disabled={locked} className="-ml-1.5 inline-flex items-center gap-1 rounded-[8px] py-0.5 pl-1 pr-2 hover:bg-[var(--hover)]" onClick={() => setPastedGroup(null)} aria-label="返回搜索">
            <CaretLeftIcon size={16} className="shrink-0" /><span className="max-w-[50vw] truncate sm:max-w-[420px]">{pastedGroup.title}</span>
          </button>
        : "找资源"}
      footer={where ? (
        <button ref={panelButton} className="btn btn-primary h-11" onClick={() => {
          setWhere(false);
          requestAnimationFrame(() => locationButton.current?.focus());
        }}>完成</button>
      ) : (
        <>
          <button aria-label={`保存到 ${previewDest || "选择文件夹"}`} ref={locationButton} disabled={locked} className="mr-auto min-h-11 flex min-w-0 items-center gap-2 rounded-[10px] px-2 py-1.5 text-left text-[13px] hover:bg-[var(--hover)]" onClick={() => setWhere(open => !open)} title={previewDest}>
            <FolderSimpleIcon size={17} weight="duotone" className="shrink-0 text-accent-text" />
            <span className="min-w-0 truncate"><span className="text-faint">保存到 </span>{previewDest ? shortPath(previewDest) : "（选个文件夹）"}</span>
            <CaretDownIcon size={12} className="shrink-0 text-muted" />
          </button>
          {subView === "peek" ? (
            <button className="btn btn-primary" disabled={!selectedFiles.length || selectedFiles.length > 500 || !base || peekSaving} onClick={() => void savePeekedItems()}>
              <LightningIcon size={15} weight="fill" />{peekSaving ? "转存中…" : selectedFiles.length > 500 ? "最多 500 项" : `秒存 ${selectedFiles.length} 项`}
            </button>
          ) : subView === "pasted" ? (
            <button className="btn btn-primary" disabled={!pastedTicked.size || !base || batchBusy} onClick={() => void submitPasted()}>
              <DownloadSimpleIcon size={16} />{batchBusy ? "添加中…" : pastedTicked.size > 1 ? `下载 ${pastedTicked.size} 个` : "下载"}
            </button>
          ) : multi ? (
            <button className="btn btn-primary" disabled={!base || locked || !selectedHits.length} onClick={() => void batchSaveChecked()}>
              <DownloadSimpleIcon size={16} />{batchBusy ? "提交中…" : `保存 ${selectedHits.length} 项`}
            </button>
          ) : null}
        </>
      )}>
      <div onPaste={onPaste} hidden={where} className="relative">
        <AnimatePresence mode="popLayout" initial={false}>
          {subView === "direct" ? (
            <motion.div key="direct" initial={{ opacity: 0, x: -16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -16 }} transition={spring.snappy}>
              {/* Search bar */}
              <form className="relative flex items-center gap-2" onSubmit={event => { event.preventDefault(); submitSearch(); }}>
                <div className="relative min-w-0 flex-1">
                  <MagnifyingGlassIcon size={17} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-faint" />
                  <input id="resource-q" type="text" inputMode="search" enterKeyHint="search" className="field h-12 pl-10 pr-4 text-[16px]" value={query}
                    disabled={locked} onChange={event => setQuery(event.target.value)}
                    placeholder="搜索电影、剧集或综艺" autoFocus={!initialQuery} aria-label="片名" />
                </div>
                <button type="submit" className="btn btn-primary h-12 shrink-0 px-4 text-[14px]" disabled={!query.trim() || sites.isPending || locked || (searchQuery.isFetching && query.trim() === searched)}>
                  {!directEnabled && !sites.isPending ? "外站" : searchQuery.isFetching && query.trim() === searched ? "搜索中" : "搜索"}
                </button>
              </form>
              <div className="mt-2 flex min-h-9 flex-wrap items-center gap-x-2 gap-y-1">
                {activeSubject && !inLibrary.length && searched && (() => {
                  const subject = activeSubject;
                  const active = savedKeys.has(`${subject.kind}:${subject.id}`);
                  const radarOn = radarKeys.has(`${subject.kind}:${subject.id}`);
                  return (
                    <>
                      <button type="button" className="inline-flex min-h-9 items-center gap-1 rounded-[8px] px-1.5 text-[13px] font-medium text-muted hover:bg-[var(--hover)] hover:text-ink"
                        title={`${subject.title}${subject.year ? ` (${subject.year})` : ""}`} aria-pressed={active} onClick={() => void toggleWatchlist(subject)}>
                        <BookmarkSimpleIcon size={15} weight={active ? "fill" : "regular"} />{active ? "已想看" : "加入想看"}
                      </button>
                      <button type="button" className={`inline-flex min-h-9 items-center gap-1 rounded-[8px] px-1.5 text-[13px] font-medium hover:bg-[var(--hover)] ${radarOn ? "text-accent-text" : "text-muted hover:text-ink"}`}
                        title="有高清或 4K 资源后自动转存入库" aria-pressed={radarOn} onClick={() => void toggleWatchlist(subject, true)}>
                        <BroadcastIcon size={15} />{radarOn ? "蹲守中" : "想看并自动蹲守"}
                      </button>
                    </>
                  );
                })()}
                <div className="ml-auto flex items-center gap-1.5">
                  {searched && directEnabled && tmdbCandidates.length > 0 && (
                    <button
                      type="button"
                      disabled={locked}
                      aria-pressed={selectedSubjectKey === "raw"}
                      onClick={() => setSelectedSubjectKey(selectedSubjectKey === "raw" ? "auto" : "raw")}
                      className={`inline-flex min-h-9 items-center rounded-[9px] px-2.5 text-[12.5px] font-medium transition-colors ${selectedSubjectKey === "raw" ? "bg-accent text-accent-ink" : "text-muted hover:bg-[var(--hover)] hover:text-ink"}`}
                    >
                      仅搜原词
                    </button>
                  )}
                  <button type="button" disabled={locked} className="inline-flex min-h-9 items-center gap-1 rounded-[8px] px-1.5 text-[13px] font-medium text-muted hover:bg-[var(--hover)] hover:text-ink"
                    onClick={() => setMoreOpen(open => !open)} aria-expanded={moreOpen}>
                    <MagnetIcon size={15} />磁力与外站
                  </button>
                </div>
              </div>
              {searched && directEnabled && tmdbCandidates.length > 0 && (
                <div className="mt-2 flex items-stretch gap-2 overflow-x-auto p-0.5 pb-1.5" role="group" aria-label="作品候选">
                  {tmdbCandidates.map(item => {
                    const key = `${item.kind}:${item.id}`;
                    const selected = activeSubject ? `${activeSubject.kind}:${activeSubject.id}` === key : false;
                    const typeLabel = CATEGORY_LABEL[categoryOf(item) ?? "movie"];
                    const metaText = [typeLabel, item.year ? String(item.year) : "", item.region ?? ""].filter(Boolean).join(" ");
                    return (
                      <button
                        key={key}
                        type="button"
                        disabled={locked}
                        aria-pressed={selected}
                        aria-label={`锁定作品 ${item.title}${item.year ? ` ${item.year}` : ""}`}
                        onClick={() => setSelectedSubjectKey(selected ? "raw" : key)}
                        className={`flex min-h-11 w-[200px] shrink-0 items-center gap-2.5 rounded-[12px] p-1.5 pr-3 text-left transition-colors sm:w-[216px] ${selected ? "bg-accent-soft text-ink shadow-[inset_0_0_0_1.5px_var(--accent)]" : "bg-surface text-ink hairline hover:bg-[var(--hover)]"}`}
                      >
                        <div className="h-[54px] w-9 shrink-0 overflow-hidden rounded-[7px] bg-raised hairline">
                          {item.poster && (
                            <img src={item.poster} alt={item.title} loading="lazy" className="size-full object-cover" />
                          )}
                        </div>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13px] font-medium leading-tight text-ink">{item.title}</span>
                          <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted tabular">
                            <span className="truncate">{metaText}</span>
                            {item.rating ? <span className="shrink-0 font-medium text-accent-text">{item.rating.toFixed(1)}</span> : null}
                          </span>
                          {item.original && item.original !== item.title && (
                            <span className="mt-0.5 block truncate text-[11px] text-faint">{item.original}</span>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

                {moreOpen && (
                  <div className="my-3 space-y-3">
                    {browserSites.length > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {browserSites.map(site => (
                          <a key={site.id} className={`btn btn-line h-9 px-3.5 text-[13px] ${query.trim() ? "" : "pointer-events-none opacity-45"}`}
                            href={query.trim() ? searchURL(site, query) : undefined} target="_blank" rel="noreferrer noopener">
                            {site.name}<ArrowSquareOutIcon size={14} />
                          </a>
                        ))}
                      </div>
                    )}
                    <div>
                      <textarea className="field text-base sm:text-sm" disabled={locked} rows={3} value={draft} aria-label="粘贴磁力"
                        onChange={event => { if (takePaste(fromText(event.target.value))) setDraft(""); else setDraft(event.target.value); }}
                        placeholder="粘贴磁力链接，支持多条" />
                      <div className="mt-1.5 flex justify-end">
                        <button type="button" className="btn btn-line h-10 text-sm" disabled={locked} onClick={() => void readClipboard()}><ClipboardTextIcon size={14} />读取剪贴板</button>
                      </div>
                      <Bookmarklet folder={defaultBase} />
                    </div>
                  </div>
                )}
              {sites.isError && <ErrorState compact error={sites.error} onRetry={() => sites.refetch()} />}
              {canSearch && searchQuery.isSuccess && enrichedHits.length > 0 && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-1 rounded-[14px] bg-surface p-1 hairline" role="group" aria-label="资源类型">
                    {([["all", "全部", counts.all], ["115", "115", counts.s115], ["magnet", "磁力", counts.magnet]] as const)
                      .filter(([key, , n]) => n > 0 || filter === key).map(([key, label, n]) => (
                      <button key={key} type="button" aria-pressed={filter === key} disabled={locked}
                        onClick={() => { if (filter !== key) { setFilter(key); clearSelection(); } }}
                        className={`relative min-h-9 rounded-[10px] px-3 text-[13px] tabular transition-colors ${filter === key ? "text-accent-text font-medium" : "text-muted hover:text-ink"}`}>
                        {filter === key && (
                          <motion.span layoutId="resource-kind-pill" className="absolute inset-0 rounded-[10px] bg-raised hairline" transition={spring.snappy} />
                        )}
                        <span className="relative z-10">{label} {n}</span>
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center justify-between gap-3 max-sm:w-full">
                    <button type="button" aria-pressed={subsOnly} disabled={locked}
                      className={`inline-flex min-h-10 items-center gap-1 text-sm ${subsOnly ? "font-medium text-accent-text" : "text-muted hover:text-ink"}`}
                      onClick={() => { setSubsOnly(!subsOnly); clearSelection(); }}>
                      <span className={`grid size-4 place-items-center rounded-[5px] ${subsOnly ? "bg-accent text-accent-ink" : "border border-current"}`}>
                        {subsOnly && <CheckIcon size={12} weight="bold" />}
                      </span>只看中字
                    </button>
                    <Select variant="pill" className="h-10 rounded-[10px] bg-raised px-2.5 text-sm hairline" label="排序方式"
                      value={sortMode} onChange={v => setSortMode(v as SortMode)}
                      options={[["best", "综合排序"], ["4k", "高清优先"], ["pack", "合集优先"], ["small", "小体积优先"]] as const} />
                    <button type="button" className="min-h-10 px-1 text-sm font-medium text-accent-text" aria-pressed={multi} disabled={locked}
                      onClick={() => { setMulti(!multi); setCheckedIds(new Set()); }}>
                      {multi ? "取消多选" : "多选"}
                    </button>
                  </div>
                </div>
              )}
              {canSearch && inLibrary.length > 0 && (
                <div className="mt-2 flex items-center gap-2 rounded-[10px] bg-accent-soft px-3 py-2 text-sm">
                  <CheckCircleIcon size={16} weight="fill" className="shrink-0 text-accent-text" />
                  <span className="truncate" title={inLibrary.map(item => item.path).join("、")}>片库已有《{inLibrary[0].name}》{inLibrary.length > 1 ? `等 ${inLibrary.length} 项` : ""}</span>
                </div>
              )}

              {/* Results list */}
              {searched && (sites.isPending || (directEnabled && (!searchReady || searchQuery.isPending))) && (
                <ul className="mt-3 space-y-2" aria-label="正在搜索" aria-busy="true">
                  {Array.from({ length: 4 }, (_, i) => <li key={i} className="skeleton h-[68px] rounded-[12px]" style={{ opacity: 1 - i * 0.18 }} />)}
                </ul>
              )}

              {canSearch && searchQuery.isError && (
                <ErrorState compact className="mt-3" error={searchQuery.error} onRetry={() => searchQuery.refetch()} />
              )}

              {canSearch && searchQuery.isSuccess && !filteredHits.length && (
                <div className="py-8 text-center text-sm text-muted" role="status">
                  {enrichedHits.length > 0 ? (
                    <button type="button" className="btn btn-line" onClick={() => { setSubsOnly(false); setFilter("all"); clearSelection(); }}>没有符合条件的资源，清除筛选</button>
                  ) : unavailable ? (
                    <button type="button" className="btn btn-line" onClick={() => void searchQuery.refetch()}>资源站暂不可用，重试</button>
                  ) : "未找到资源，换个片名试试"}
                </div>
              )}

              {canSearch && searchQuery.isSuccess && visibleHits.length > 0 && (
                <div ref={listRef} className="mt-1 max-h-[48dvh] overflow-y-auto pr-1">
                  <ul className="divide-y divide-line">
                    {visibleHits.map(item => (
                      <HitRow
                        key={item.id}
                        item={item}
                        multi={multi}
                        locked={locked}
                        checked={multi && !doneIds.has(item.id) && checkedIds.has(item.id)}
                        saving={savingIds.has(item.id)}
                        done={doneIds.has(item.id)}
                        onToggle={() => setCheckedIds(prev => {
                          const next = new Set(prev);
                          if (next.has(item.id)) next.delete(item.id); else next.add(item.id);
                          return next;
                        })}
                        onQuickSave={() => void quickSaveHit(item)}
                        onPeek={item.kind === "115" ? () => { if (!base) { setWhere(true); return; } previousHit.current = item.id; setPeekHit(item); setPeekTrail([]); } : undefined}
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

              {!searched && hasDiscover && (
                  <div className="mt-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <button type="button" onClick={() => setDiscoverBatch(b => b + 1)} disabled={discoverQuery.isFetching}
                          className="inline-flex items-center gap-1 min-h-10 rounded-[10px] px-1 text-[13px] text-muted transition-colors hover:text-ink disabled:opacity-50"
                          title="换一批推荐">
                          <ArrowsClockwiseIcon size={12} className={discoverQuery.isFetching ? "animate-spin" : ""} />换一批
                        </button>
                      </div>
                      <div className="flex gap-1 rounded-[12px] bg-surface p-1 hairline">
                        {([
                          ["movies", "高分电影"],
                          ["tv", "高分剧集"],
                          ["variety", "热门综艺"],
                        ] as const).map(([key, label]) => (
                          <button key={key} type="button" aria-pressed={discoverTab === key} onClick={() => setDiscoverTab(key)}
                            className={`relative min-h-9 rounded-[9px] px-2.5 text-[13px] transition-colors ${discoverTab === key ? "text-accent-ink font-medium" : "text-muted hover:text-ink"}`}>
                            {discoverTab === key && (
                              <motion.span layoutId="resource-discover-pill" className="absolute inset-0 rounded-[9px] bg-accent" transition={spring.snappy} />
                            )}
                            <span className="relative z-10">{label}</span>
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
              )}

            </motion.div>
          ) : subView === "peek" ? (
            <motion.div key="peek" inert={peekSaving || undefined} initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 16 }} transition={spring.snappy}>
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
                  <button type="button" className="min-h-10 text-sm text-accent-text hover:underline"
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
                          <button type="button" className="grid size-10 shrink-0 place-items-center" aria-pressed={on} aria-label={`勾选 ${item.name}`}
                            onClick={() => setPeekSelected(cur => { const n = new Set(cur); if (n.has(item.id)) n.delete(item.id); else n.add(item.id); return n; })}>
                            <span className={`grid size-5 place-items-center rounded-[6px] ${on ? "bg-accent text-accent-ink" : ""}`} style={on ? undefined : { boxShadow: "inset 0 0 0 1.5px var(--line-strong)" }}>
                              {on && <CheckIcon size={13} weight="bold" />}
                            </span>
                          </button>
                          {item.is_dir ? (
                            <button type="button" className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left"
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
            <motion.div key="pasted" inert={batchBusy || undefined} initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 16 }} transition={spring.snappy}>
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

      </div>
      <AnimatePresence initial={false}>
          {where && (
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={spring.soft}>
              <div className="mt-3">
                <FolderPicker start={base || library.paths[0] || "/"} value={base || "/"} onChange={setBase} />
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
    </Sheet>
  );
}
