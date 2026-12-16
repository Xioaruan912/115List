import { get, post } from "../lib/api";
import { apiBase } from "../lib/config";

/** A film or series from TMDB, matched to a folder or video name on the server. */
export interface Poster {
  kind: "movie" | "tv";
  id: number;
  title: string;
  original?: string;
  year?: number;
  poster?: string;
  backdrop?: string;
  overview?: string;
  rating?: number;
  manual?: boolean;
  season?: number;
  /** What it is for browsing, from TMDB's genres; missing while the server is still asking. */
  cat?: Category;
  /** Thematic TMDB genres in curated Chinese labels (e.g. 科幻, 恐怖, 惊悚). */
  genres?: string[];
  /** Cultural/language region ("华语", "欧美", "日韩", "其他"). */
  region?: string;
  /** Canonical production studios, distributors, or streaming networks. */
  studios?: string[];
  /** TMDB collection id & name for multi-part movie series. */
  collection?: number;
  collection_name?: string;
  /** Enriched metadata for movie runtime filtering and local search. */
  runtime?: number;
  certification?: string;
  people?: string[];
  aliases?: string[];
  /** TV series airing status & totals from TMDB details. */
  series_status?: "ended" | "returning" | "miniseries";
  total_seasons?: number;
  total_episodes?: number;
}

export type Category = "movie" | "tv" | "anime" | "variety" | "documentary";

export const CATEGORY_LABEL: Record<Category, string> = { movie: "电影", tv: "电视剧", anime: "动漫", variety: "综艺", documentary: "纪录片" };
const CATEGORY_ORDER: Category[] = ["movie", "tv", "anime", "variety", "documentary"];

/** A poster's category; one from before categories counts by its kind until the server fills it in. */
export function categoryOf(poster: Poster | undefined): Category | undefined {
  if (!poster) return undefined;
  return poster.cat ?? (poster.kind === "tv" ? "tv" : "movie");
}

/** How many of a listing fall in each category, in display order. */
export function categoryCounts(names: string[], items: Record<string, Poster>): [Category, number][] {
  const counts = new Map<Category, number>();
  for (const name of names) {
    const cat = categoryOf(items[name]);
    if (cat) counts.set(cat, (counts.get(cat) ?? 0) + 1);
  }
  return CATEGORY_ORDER.filter(cat => counts.has(cat)).map(cat => [cat, counts.get(cat)!]);
}

export const GENRE_ORDER = ["科幻", "恐怖", "惊悚", "悬疑", "动作", "犯罪", "奇幻", "冒险", "喜剧", "爱情", "剧情", "战争", "历史", "家庭", "音乐", "西部"] as const;

export const STUDIO_ORDER = [
  "A24", "漫威影业", "DC 影业", "吉卜力", "皮克斯", "迪士尼",
  "华纳兄弟", "环球影业", "派拉蒙", "索尼影业", "二十世纪影业",
  "传奇影业", "梦工厂", "照明娱乐", "布伦屋", "探照灯影业", "NEON",
  "狮门影业", "卢卡斯影业", "HBO", "Netflix", "Apple TV+",
  "Disney+", "Prime Video", "MAPPA", "飞碟社", "京都动画", "Madhouse",
  "骨头社", "WIT Studio", "CloverWorks", "A-1 Pictures", "Production I.G",
  "CoMix Wave", "东映动画", "东宝", "Bilibili", "腾讯视频", "爱奇艺",
  "优酷", "正午阳光", "追光动画", "银河映像", "邵氏兄弟", "tvN",
] as const;

/** Top canonical studios/networks in a listing, prioritizing curated brands by count. */
export function studioCounts(items: Poster[], limit = 18): [string, number][] {
  const counts = new Map<string, number>();
  for (const item of items) {
    if (!item.studios?.length) continue;
    for (const s of item.studios) {
      counts.set(s, (counts.get(s) ?? 0) + 1);
    }
  }
  const rank = new Map<string, number>(STUDIO_ORDER.map((s, i) => [s, i]));
  return [...counts.entries()]
    .sort((a, b) => {
      const ka = rank.has(a[0]);
      const kb = rank.has(b[0]);
      if (ka !== kb) return ka ? -1 : 1;
      if (b[1] !== a[1]) return b[1] - a[1];
      return (rank.get(a[0]) ?? 9999) - (rank.get(b[0]) ?? 9999);
    })
    .slice(0, limit);
}

/** How many titles in a listing carry each thematic genre, in display order. */
export function genreCounts(items: Poster[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const item of items) {
    if (!item.genres?.length) continue;
    for (const g of item.genres) {
      counts.set(g, (counts.get(g) ?? 0) + 1);
    }
  }
  const ordered: [string, number][] = [];
  const seen = new Set<string>();
  for (const g of GENRE_ORDER) {
    const n = counts.get(g);
    if (n) {
      ordered.push([g, n]);
      seen.add(g);
    }
  }
  for (const [g, n] of counts) {
    if (!seen.has(g)) ordered.push([g, n]);
  }
  return ordered;
}

/** One film or series of the library page: where it lives, as the user sees it. */
export interface LibraryItem extends Poster {
  path: string;
  /** A video file rather than a folder. */
  file?: boolean;
  /** Disc image (.iso) that requires an external player or MKV wash-up. */
  iso?: boolean;
  /** 4K / 2160p release detected from cached file or folder names. */
  uhd?: boolean;
  /** Dolby Vision or HDR release detected from cached file or folder names. */
  dv_hdr?: boolean;
  /** REMUX release detected from cached file or folder names. */
  remux?: boolean;
  /** Season folders found for a series. */
  seasons?: number;
  /** Cached TMDB episode counts, starting at season 1. */
  episode_counts?: number[];
  /** When it was first matched (Unix seconds). */
  at: number;
  /** Every folder or file it was found as. */
  places?: string[];
}

export interface LibrarySnapshot {
  items: LibraryItem[];
  blur: boolean;
  revision?: string;
  maybeTruncated?: boolean;
}

interface LibraryPage extends LibrarySnapshot {
  next_cursor?: string;
  base?: string;
  removed?: string[];
  total?: number;
}

const itemKey = (item: LibraryItem) => item.kind + "/" + item.id;

// Match libraryOrder on the server, including ties during bulk imports.
function before(a: LibraryItem, b: LibraryItem) {
  if (a.at !== b.at) return a.at > b.at;
  return a.kind === b.kind ? a.id < b.id : a.kind < b.kind;
}

function mergeLibrary(previous: LibrarySnapshot | undefined, page: LibraryPage): LibrarySnapshot | undefined {
  if (!previous?.revision || previous.revision !== page.base || !page.revision || page.next_cursor) return;
  if (!page.items.length && !page.removed?.length && page.total === previous.items.length) {
    if (page.revision === previous.revision && page.blur === previous.blur) return previous;
    return { ...previous, blur: page.blur, revision: page.revision };
  }
  // Both lists are sorted. Only changed titles need new objects.
  const replaced = new Set(page.removed);
  for (const item of page.items) replaced.add(itemKey(item));
  const items: LibraryItem[] = [];
  let next = 0;
  for (const old of previous.items) {
    if (replaced.has(itemKey(old))) continue;
    while (next < page.items.length && before(page.items[next], old)) items.push(page.items[next++]);
    items.push(old);
  }
  while (next < page.items.length) items.push(page.items[next++]);
  if (items.length !== page.total) return;
  return { items, blur: page.blur, revision: page.revision, maybeTruncated: false };
}

// Publish only a complete snapshot. If the server changes between cursor
// requests, discard the mixed response and restart once from the first page.
export async function library(signal?: AbortSignal, previous?: LibrarySnapshot): Promise<LibrarySnapshot> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const since = attempt === 0 ? previous?.revision : undefined;
    let page = await get<LibraryPage>("/ppeelist/library", { sync: 1, since }, signal);
    if (page.base) {
      const merged = mergeLibrary(previous, page);
      if (merged) return merged;
      continue;
    }
    const { revision, total } = page;
    const items = [...page.items];
    const cursors = new Set<string>();
    while (page.next_cursor) {
      const cursor = page.next_cursor;
      if (cursors.has(cursor)) throw new Error("片库分页未前进，请刷新重试");
      cursors.add(cursor);
      page = await get<LibraryPage>("/ppeelist/library", revision ? { cursor, sync: 1 } : { cursor }, signal);
      if (page.revision !== revision || page.base) break;
      for (const item of page.items) items.push(item);
    }
    if (page.revision !== revision || page.base || (revision && total !== items.length)) continue;
    return { items, blur: page.blur, revision, maybeTruncated: page.next_cursor === undefined && items.length >= 5000 };
  }
  throw new Error("片库正在更新，请稍后重试");
}

/**
 * The same library, of what a share holds: paths relative to the share, no
 * account needed (the share route works even where guest access is off).
 */
export const shareLibrary = (sid: string, pwd: string) =>
  get<{ items: LibraryItem[]; blur: boolean }>("/ppeelist/share/library", { share: sid, share_pwd: pwd || undefined });

/** Where the library features apply inside a share: "/" when it holds films. */
export const shareLibraryScope = (sid: string, pwd: string) =>
  get<{ enabled: boolean; paths: string[] }>("/ppeelist/share/scope", { share: sid, share_pwd: pwd || undefined });

/**
 * 追剧与新片. season: a season aired after the last one here; episode: the next
 * episode of a season being followed; upcoming: a season or a film of a series
 * here comes soon; missing: films of a series here are out but not here.
 */
export interface NewsItem {
  kind: "season" | "episode" | "upcoming" | "missing" | "gap";
  id: number;
  title: string;
  poster?: string;
  /** Its folder here (shown path). */
  dir?: string;
  date?: string;
  season?: number;
  episode?: number;
  name?: string;
  missing?: string[];
  /** gap: older seasons not here. */
  seasons?: number[];
  query?: string;
  /** An episode: its season's folder here (shown path), where the download goes. */
  into?: string;
}

export const libraryNews = () => get<{ items: NewsItem[]; computing: boolean; at: string }>("/ppeelist/library/news");

export interface SeasonInfo { season: number; name: string; poster?: string; year?: number; episodes: number; /** First air date. */ air?: string }

export interface PosterLookupEntry {
  name: string;
  is_dir?: boolean;
  size?: number;
}

export interface PosterLookup { items: Record<string, Poster>; pending: number; enabled: boolean; blur: boolean }

export const posters = {
  lookup: (dir: string, items: (string | PosterLookupEntry)[], opts?: { fullListing?: boolean }) => {
    const entries = items.map(item => (typeof item === "string" ? { name: item } : item));
    const names = entries.map(entry => entry.name);
    return post<PosterLookup>("/ppeelist/posters", { dir, names, entries, full_listing: !!opts?.fullListing });
  },
  seasons: (id: number) => get<SeasonInfo[]>("/ppeelist/posters/seasons", { id }),
  search: (query: string) => post<{ query: string; results: Poster[] }>("/ppeelist/posters/search", { query }),
  /** `dir`: the folder it is in, recorded with the choice (片库 lists titles by their folder). */
  set: (name: string, choice: { kind: string; id: number; season?: number } | null, dir?: string) =>
    post<{ item: Poster | null }>("/ppeelist/posters/set", choice ? { name, dir, ...choice } : { name, dir, none: true }),
};

/** Image URLs come back as server paths; the poster size can be swapped for sharper art. */
export function posterSrc(path: string | undefined, size?: "w185" | "w342" | "w500" | "w780"): string {
  if (!path) return "";
  return `${apiBase}${size ? path.replace(/\/(?:ppeelist|tgvio)\/poster\/w\d+\//, `/ppeelist/poster/${size}/`) : path}`;
}

export type PosterLanguage = "zh-CN" | "zh-TW" | "zh-HK" | "en-US" | "ja-JP" | "ko-KR";

export type ReviewCategory =
  | "unmatched_work"
  | "suspect_match"
  | "season_conflict"
  | "unrecognized_episode"
  | "collection_group"
  | "ignored";

export interface ReviewTarget {
  dir: string;
  name: string;
}

export interface ReviewItem extends ReviewTarget {
  kind?: "movie" | "tv";
  id?: number;
  season?: number;
  reason?: string;
}

export interface ReviewGroup {
  id: string;
  category: ReviewCategory;
  title: string;
  subtitle: string;
  dir: string;
  name: string;
  count: number;
  items: ReviewItem[];
}

export interface ReviewSummary {
  counts: {
    unmatched_work: number;
    suspect_match: number;
    season_conflict: number;
    unrecognized_episode: number;
    collection_group: number;
    ignored: number;
    actionable: number;
  };
  groups: ReviewGroup[];
}

export interface ReconcileReport {
  at: number;
  dry_run: boolean;
  total: number;
  touched: number;
  purged_aux: number;
  repaired_dir: number;
  cleared_inheritance: number;
  reclassified_collection: number;
  untouched_manual: number;
}

export interface PosterSettings {
  config: { enabled: boolean; language: PosterLanguage; blur: boolean; paths: string[] };
  token_set: boolean;
  /** The last characters of the token; the token itself never comes back. */
  token_hint: string;
  stats: {
    matched: number;
    none: number;
    manual: number;
    pending: number;
    images: number;
    image_bytes: number;
    unmatched: string[] | null;
    review?: ReviewSummary;
  };
}

export const posterAdmin = {
  get: () => get<PosterSettings>("/admin/ppeelist/posters"),
  save: (change: { config?: PosterSettings["config"]; token?: string }) => post<PosterSettings>("/admin/ppeelist/posters", change),
  test: () => post<{ ok: boolean }>("/admin/ppeelist/posters/test"),
  reset: (scope: "none" | "auto" | "images") => post<{ cleared: number; settings: PosterSettings }>("/admin/ppeelist/posters/reset", { scope }),
  resolve: (req: {
    targets: ReviewTarget[];
    action: "assign" | "set_role" | "ignore" | "unignore" | "retry";
    kind?: string;
    id?: number;
    season?: number;
    role?: "collection_dir" | "category_dir" | "aux_dir";
  }) => post<{ updated: number; settings: PosterSettings }>("/admin/ppeelist/posters/resolve", req),
  reconcile: (dry_run = false) => post<{ report: ReconcileReport; settings: PosterSettings }>("/admin/ppeelist/posters/reconcile", { dry_run }),
};
