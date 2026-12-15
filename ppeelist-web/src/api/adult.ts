import { authHeaders, get, getToken, post } from "../lib/api";
import { apiBase } from "../lib/config";
import type { ResourceSearchResult } from "./resources";

const ADULT_TOKEN_KEY = "tgvio_adult_token";
const ADULT_PATHS_KEY = "tgvio_adult_paths";
const ADULT_HASHES_KEY = "tgvio_adult_path_hashes";
const SEEK_TARGET_KEY = "tgvio_seek_to";

let adultHashesMem: Set<string> = (() => {
  try {
    const raw = sessionStorage.getItem(ADULT_HASHES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return new Set(parsed.filter((x): x is string => typeof x === "string"));
    }
  } catch { /* ignore */ }
  return new Set<string>();
})();

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const FNV_MASK = 0xffffffffffffffffn;
const utf8Encoder = new TextEncoder();

function normalizeCleanPath(rawPath: string): string {
  const collapsed = ("/" + rawPath.trim()).replace(/\/+/g, "/");
  return collapsed.length > 1 ? collapsed.replace(/\/+$/, "") : collapsed;
}

/** Deterministic UTF-8 FNV-1a 64-bit hex hash matching server `pathHash64`. */
export function pathHash64(rawPath: string): string {
  const clean = normalizeCleanPath(rawPath);
  const bytes = utf8Encoder.encode(clean);
  let h = FNV_OFFSET;
  for (let i = 0; i < bytes.length; i++) {
    h ^= BigInt(bytes[i]);
    h = (h * FNV_PRIME) & FNV_MASK;
  }
  return h.toString(16).padStart(16, "0");
}

export function setAdultPaths(paths: string[]): void {
  try { sessionStorage.setItem(ADULT_PATHS_KEY, JSON.stringify(paths)); } catch { /* ignore */ }
}

export function clearAdultSession(): void {
  setAdultToken("");
  try {
    sessionStorage.removeItem(ADULT_TOKEN_KEY);
    sessionStorage.removeItem(ADULT_PATHS_KEY);
    sessionStorage.removeItem(SEEK_TARGET_KEY);
    localStorage.removeItem(ADULT_TOKEN_KEY);
  } catch { /* ignore */ }
}

export function setAdultPathHashes(hashes: string[]): void {
  const clean = hashes.filter(h => typeof h === "string" && h.length > 0);
  adultHashesMem = new Set(clean);
  try { sessionStorage.setItem(ADULT_HASHES_KEY, JSON.stringify(clean)); } catch { /* ignore */ }
}

export function isAdultPath(path: string): boolean {
  const clean = normalizeCleanPath(path);
  if (clean === "/") return false;
  let hashes = adultHashesMem;
  if (hashes.size === 0) {
    try {
      const rawHashes = sessionStorage.getItem(ADULT_HASHES_KEY);
      if (rawHashes) {
        const parsed = JSON.parse(rawHashes);
        if (Array.isArray(parsed)) {
          hashes = new Set(parsed.filter((x): x is string => typeof x === "string"));
          adultHashesMem = hashes;
        }
      }
    } catch { /* ignore */ }
  }
  if (hashes.size > 0) {
    const parts = clean.slice(1).split("/").filter(Boolean);
    let prefix = "";
    for (const seg of parts) {
      prefix += "/" + seg;
      if (hashes.has(pathHash64(prefix))) return true;
    }
  }
  try {
    const raw = sessionStorage.getItem(ADULT_PATHS_KEY);
    if (!raw) return false;
    const list = JSON.parse(raw) as string[];
    return list.some(root => {
      const r = normalizeCleanPath(root);
      return r !== "/" && (clean === r || clean.startsWith(r + "/"));
    });
  } catch {
    return false;
  }
}

// Viewer opens in the same page. Never persist a private file path for a pending seek.
let seekTarget: { path: string; at: number; ts: number } | null = null;
try { sessionStorage.removeItem(SEEK_TARGET_KEY); } catch { /* legacy storage unavailable */ }

export function setSeekTarget(path: string, at: number): void {
  seekTarget = { path, at, ts: Date.now() };
}

export function consumeSeekTarget(path: string): number | null {
  const pending = seekTarget;
  seekTarget = null;
  if (!pending || Date.now() - pending.ts > 60_000) return null;
  return normalizeCleanPath(path) === normalizeCleanPath(pending.path) ? pending.at : null;
}

let adultTokenMem = "";
let progressController = new AbortController();

export function privateProgressSignal(): AbortSignal {
  return progressController.signal;
}

// Lock, profile changes and incognito must also revoke delayed progress writes.
export function cancelPrivateProgress(): void {
  progressController.abort();
  progressController = new AbortController();
}

export function getAdultToken(): string {
  return adultTokenMem;
}

export function setAdultToken(token: string): void {
  if (!token || token !== adultTokenMem) {
    seekTarget = null;
    cancelPrivateProgress();
  }
  adultTokenMem = token;
  try { sessionStorage.removeItem(ADULT_TOKEN_KEY); } catch { /* ignore */ }
}

function adultQuery(): Record<string, string> | undefined {
  const tok = getAdultToken();
  return tok ? { at: tok } : undefined;
}

export function adultImageSrc(path?: string): string {
  if (!path) return "";
  if (path.startsWith("data:") || path.startsWith("http://") || path.startsWith("https://")) return path;
  const base = path.startsWith("/api/") ? `${apiBase}${path}` : path;
  const params = new URLSearchParams();
  const sessionTok = getToken();
  if (sessionTok) params.set("tk", sessionTok);
  const adultTok = getAdultToken();
  if (adultTok) params.set("at", adultTok);
  const qs = params.toString();
  if (!qs) return base;
  return `${base}${base.includes("?") ? "&" : "?"}${qs}`;
}

export function adultProxyImageSrc(url?: string): string {
  if (!url) return "";
  if (url.startsWith("data:") || url.startsWith("/api/")) return adultImageSrc(url);
  return adultImageSrc(`/api/ppeelist/adult/proxy-image?u=${encodeURIComponent(url)}`);
}

export function adultActorAvatarSrc(name?: string): string {
  if (!name) return "";
  return adultImageSrc(`/api/ppeelist/adult/actor-avatar?name=${encodeURIComponent(name)}`);
}

export interface AdultStatus {
  enabled: boolean;
  hide_nav: boolean;
  has_password: boolean;
  unlocked: boolean;
  blur: boolean;
  aspect: "landscape" | "portrait";
  has_javdb_auth?: boolean;
  paths: string[];
  path_hashes?: string[];
}

export interface AdultBookmark {
  at: number;
  label?: string;
}

export interface AdultItem {
  folders?: string[];
  key: string;
  code: string;
  name: string;
  path: string;
  dir: string;
  is_dir?: boolean;
  size?: number;
  title?: string;
  date?: string;
  year?: number;
  runtime?: number;
  rating?: number;
  studio?: string;
  series?: string;
  actors?: string[];
  genres?: string[];
  file_tags?: string[];
  plot?: string;
  samples?: string[];
  trailer_url?: string;
  cover?: string;
  thumb?: string;
  javdb_id?: string;
  source?: string;
  scraped?: boolean;
  starred?: boolean;
  pos?: number;
  dur?: number;
  watched_at?: number;
  bookmarks?: AdultBookmark[];
  at: number;
}

export interface AdultMeta {
  code: string;
  title: string;
  date?: string;
  year?: number;
  runtime?: number;
  rating?: number;
  studio?: string;
  series?: string;
  actors?: string[];
  genres?: string[];
  plot?: string;
  cover_url?: string;
  thumb_url?: string;
  samples?: string[];
  trailer_url?: string;
  source: string;
}

export interface AdultStats {
  total: number;
  scraped: number;
  actors: number;
  pending: number;
}

export interface AdultRenameStep {
  dir: string;
  old_name: string;
  new_name: string;
  code: string;
}

export interface AdultAdminConfig {
  enabled: boolean;
  paths: string[];
  has_password: boolean;
  password_enabled: boolean;
  password_set: boolean;
  hide_nav: boolean;
  blur: boolean;
  aspect: "landscape" | "portrait";
  auto_scrape: boolean;
  auto_rename: boolean;
  scrape_proxy: string;
  metatube_url: string;
  metatube_token: boolean;
  javdb_host?: string;
  javdb_accounts?: JavDBAccountView[];
}

export interface JavDBAccountView {
  user_id?: number;
  username: string;
  has_token: boolean;
  auto_relogin: boolean;
  updated?: number;
}

export interface AdultReverseFrame {
  image_name: string;
  similarity: number;
  timestamp?: string;
  thumbnail_url?: string;
}

export interface AdultReverseCandidate {
  video_code: string;
  similarity: number;
  in_library: boolean;
  frames?: AdultReverseFrame[];
}

export interface AdultMovieReview {
  id: number;
  username: string;
  score: number;
  content: string;
  likes: number;
  watched_count?: number;
  created_at?: string;
}

export interface AdultPlaylistMeta {
  id: string;
  name: string;
  description?: string;
  movies_count: number;
  collections_count?: number;
}

export interface AdultPlaylistDetail {
  list: AdultPlaylistMeta;
  items: AdultDiscoverItem[];
  page: number;
  has_more: boolean;
}

export interface AdultOrganizeStep {
  kind: "flatten" | "actor_archive";
  key: string;
  code?: string;
  from_dir: string;
  from_name: string;
  to_dir: string;
  to_name: string;
  actor?: string;
  inner_video?: string;
}

export interface AdultStoryboardFrame {
  idx: number;
  at: number;
  url: string;
}

export interface AdultSubtitleHit {
  id: string;
  title: string;
  provider?: string;
  format?: string;
  lang: string;
  url: string;
  downloads?: string;
  score?: number;
}

export interface AdultSubtitleCue {
  start: number;
  text: string;
}

export interface AdultSubtitlePreview {
  language?: string;
  format: string;
  cues: number;
  end: number;
  runtime?: number;
  mismatch_warn?: string;
  lines: AdultSubtitleCue[];
}

export interface AdultActorCard {
  name: string;
  aliases?: string[];
  match_names: string[];
  count: number;
  avatar?: string;
  fallback_cover?: string;
  followed?: boolean;
  cup?: string;
  height?: string;
}

export interface AdultActorProfile {
  name: string;
  aliases?: string[];
  avatar?: string;
  birthday?: string;
  height?: string;
  cup?: string;
  measurements?: string;
  debut?: string;
}

export type AdultWishRule = "cnsub" | "uncensored" | "hd";

export interface AdultWishItem {
  code: string;
  title?: string;
  cover_url?: string;
  actors?: string[];
  rule: AdultWishRule;
  auto_offline: boolean;
  status: "waiting" | "queued" | "completed";
  matched_title?: string;
  matched_url?: string;
  checked_at?: number;
  completed_at?: number;
  last_error?: string;
  created_at: number;
}

export interface AdultMPVLinks {
  stream_url: string;
  sub_url?: string;
  iina_url: string;
  potplayer_url: string;
  vlc_url: string;
  mpv_url: string;
  mpv_cmd: string;
}

export interface AdultFollowRelease {
  code: string;
  title: string;
  date?: string;
  cover_url?: string;
  in_library?: boolean;
}

export interface AdultFollow {
  actor: string;
  checked_at?: number;
  releases?: AdultFollowRelease[];
}

export interface AdultDiscoverItem {
  code: string;
  title: string;
  date?: string;
  runtime?: number;
  rating?: number;
  studio?: string;
  actors?: string[];
  cover_url: string;
  samples?: string[];
  sample_video?: string;
  javdb_id?: string;
  in_library?: boolean;
}

export const adult = {
  status: async () => {
    const res = await get<AdultStatus>("/ppeelist/adult/status", adultQuery());
    if (Array.isArray(res.path_hashes)) setAdultPathHashes(res.path_hashes);
    if (Array.isArray(res.paths) && res.paths.length > 0) setAdultPaths(res.paths);
    return res;
  },
  unlock: async (password: string): Promise<string> => {
    const res = await post<{ token: string }>("/ppeelist/adult/unlock", { password });
    setAdultToken(res.token);
    return res.token;
  },
  lock: async (): Promise<void> => {
    const query = adultQuery();
    setAdultToken("");
    await post("/ppeelist/adult/lock", {}, query).catch(() => undefined);
  },
  library: () => get<{ items: AdultItem[]; blur: boolean; aspect: "landscape" | "portrait"; paths: string[]; pending_thumbs?: number }>("/ppeelist/adult/library", adultQuery()),
  enrichItem: (key: string) => post<{ item: AdultItem }>("/ppeelist/adult/item/enrich", { key }, adultQuery()),
  scan: () => post<{ scanned: number; stats: AdultStats }>("/ppeelist/adult/scan", {}, adultQuery()),
  searchMeta: (q: string) => post<{ results: AdultMeta[] }>("/ppeelist/adult/search", { q }, adultQuery()),
  setMeta: (key: string, meta: AdultMeta) => post<{ item: AdultItem }>("/ppeelist/adult/set", { key, meta }, adultQuery()),
  searchResources: (q: string) => post<ResourceSearchResult>("/ppeelist/adult/resources/search", { q }, adultQuery()),
  renamePlan: (withActor: boolean) => post<{ steps: AdultRenameStep[] }>("/ppeelist/adult/rename/plan", { with_actor: withActor }, adultQuery()),
  renameApply: (steps: AdultRenameStep[]) => post<{ done: number; errors?: string[] }>("/ppeelist/adult/rename/apply", { steps }, adultQuery()),
  folder: (key: string, folder: string, add: boolean) =>
    post<{ ok: boolean }>("/ppeelist/adult/folder", { key, folder, add }, adultQuery()),
  star: (key: string, starred: boolean) => post<{ item: AdultItem }>("/ppeelist/adult/star", { key, starred }, adultQuery()),
  progress: (pathOrKey: { key?: string; path?: string }, pos: number, dur: number) =>
    post<{ ok: boolean; item?: AdultItem }>("/ppeelist/adult/progress", { ...pathOrKey, pos, dur }, adultQuery(), privateProgressSignal()),
  clearProgress: (keys?: string[]) =>
    post<{ cleared: number }>("/ppeelist/adult/progress/clear", { keys: keys ?? [] }, adultQuery()),
  bookmarks: (pathOrKey: { key?: string; path?: string }, bookmarks: AdultBookmark[]) =>
    post<{ item: AdultItem }>("/ppeelist/adult/bookmarks", { ...pathOrKey, bookmarks }, adultQuery()),
  duplicates: () => get<{ groups: AdultItem[][] }>("/ppeelist/adult/duplicates", adultQuery()),
  remove: (key: string) => post<{ removed: string }>("/ppeelist/adult/delete", { key }, adultQuery()),
  organizePlan: (flatten: boolean, by_actor: boolean) =>
    post<{ steps: AdultOrganizeStep[] }>("/ppeelist/adult/organize/plan", { flatten, by_actor }, adultQuery()),
  organizeApply: (steps: AdultOrganizeStep[]) =>
    post<{ done: number; errors?: string[] }>("/ppeelist/adult/organize/apply", { steps }, adultQuery()),
  storyboard: (key: string,signal?:AbortSignal) =>
    get<{ ready: boolean; pending: boolean; dur?: number; frames: AdultStoryboardFrame[] }>("/ppeelist/adult/storyboard", { ...adultQuery(), key },signal),
  play: (key: string,signal?:AbortSignal) =>
    get<{ dir: string; name: string; password?: string }>("/ppeelist/adult/play", { ...adultQuery(), key },signal),
  mpvLinks: (key: string) =>
    get<AdultMPVLinks>("/ppeelist/adult/mpv", { ...adultQuery(), key }),
  strmExport: (mode: "cloud" | "local", local_dir?: string, with_nfo = true) =>
    post<{ exported: number; target: string; errors?: string[] }>("/ppeelist/adult/strm/export", { mode, local_dir, with_nfo }, adultQuery()),
  strmRotate: () =>
    post<{ rotated: boolean }>("/ppeelist/adult/strm/rotate", {}, adultQuery()),
  searchSubtitles: (code: string) =>
    post<{ items: AdultSubtitleHit[] }>("/ppeelist/adult/subtitles/search", { code }, adultQuery()),
  previewSubtitle: (url: string, runtime?: number) =>
    post<AdultSubtitlePreview>("/ppeelist/adult/subtitles/preview", { url, runtime: runtime ?? 0 }, adultQuery()),
  saveSubtitle: (key: string, url: string) =>
    post<{ name: string }>("/ppeelist/adult/subtitles/save", { key, url }, adultQuery()),
  follows: () => get<{ follows: AdultFollow[] }>("/ppeelist/adult/follows", adultQuery()),
  followAction: (actor: string, action: "add" | "remove" | "check") =>
    post<{ follows: AdultFollow[] }>("/ppeelist/adult/follows", { actor, action }, adultQuery()),
  wishlist: () => get<{ items: AdultWishItem[] }>("/ppeelist/adult/wishlist", adultQuery()),
  wishlistAction: (payload: { action: "add" | "remove" | "check"; code?: string; rule?: AdultWishRule; auto_offline?: boolean; title?: string; cover_url?: string; actors?: string[] }) =>
    post<{ items: AdultWishItem[] }>("/ppeelist/adult/wishlist", payload, adultQuery()),
  discover: (exclude?: string[], category?: "hot" | "cnsub" | "top" | "new" | "weekly" | "top250" | "fc2" | "all" | "studio") =>
    get<{ items: AdultDiscoverItem[] }>("/ppeelist/adult/discover", {
      ...adultQuery(),
      ...(category && category !== "all" ? { category } : {}),
      ...(exclude && exclude.length > 0 ? { exclude: exclude.join(",") } : {}),
    }),
  reverseSearch: async (file: Blob, filename = "capture.jpg"): Promise<{ candidates: AdultReverseCandidate[] }> => {
    const fd = new FormData();
    fd.append("file", file, filename);
    const at = getAdultToken();
    const qs = at ? `?at=${encodeURIComponent(at)}` : "";
    const resp = await fetch(`${apiBase}/api/ppeelist/adult/reverse-search${qs}`, {
      method: "POST",
      headers: authHeaders(),
      body: fd,
    });
    const body = await resp.json() as { code: number; message: string; data: { candidates: AdultReverseCandidate[] } };
    if (body.code !== 200) throw new Error(body.message || "以图搜番失败");
    return body.data;
  },
  reviews: (params: { key?: string; code?: string; javdb_id?: string }) =>
    get<{ reviews: AdultMovieReview[]; related_lists: AdultPlaylistMeta[] }>("/ppeelist/adult/reviews", {
      ...adultQuery(),
      ...(params.key ? { key: params.key } : {}),
      ...(params.code ? { code: params.code } : {}),
      ...(params.javdb_id ? { javdb_id: params.javdb_id } : {}),
    }),
  playlist: (id: string, page = 1) =>
    get<AdultPlaylistDetail>("/ppeelist/adult/playlist", { ...adultQuery(), id, page: String(page) }),
  actors: () =>
    get<{ actors: AdultActorCard[] }>("/ppeelist/adult/actors", adultQuery()),
  actorProfile: (name: string) =>
    get<{ profile: AdultActorProfile }>("/ppeelist/adult/actor/profile", { ...adultQuery(), name }),
  actorWorks: (name: string, page = 1) =>
    get<{ actor: string; page: number; items: AdultDiscoverItem[]; has_more: boolean }>("/ppeelist/adult/actor", {
      ...adultQuery(),
      name,
      page: String(page),
    }),
};

export const adultAdmin = {
  get: () => get<{ config: AdultAdminConfig; stats: AdultStats }>("/admin/ppeelist/adult"),
  save: (patch: Partial<Omit<AdultAdminConfig, "has_password" | "password_set" | "metatube_token">> & { new_password?: string; metatube_token?: string }) =>
    post<{ config: AdultAdminConfig; stats: AdultStats }>("/admin/ppeelist/adult", patch),
  scan: () => post<{ scanned: number; stats: AdultStats }>("/admin/ppeelist/adult/scan", {}),
  reset: () => post<{ cleared: number }>("/admin/ppeelist/adult/reset"),
  javdbLogin: (username: string, password: string, remember_password = true) =>
    post<{ account: JavDBAccountView; accounts: JavDBAccountView[] }>("/admin/ppeelist/adult/javdb/login", { username, password, remember_password }),
  javdbRemove: (username: string) =>
    post<{ accounts: JavDBAccountView[] }>("/admin/ppeelist/adult/javdb/remove", { username }),
  javdbProbeHost: () =>
    post<{ host: string; latency_ms: number }>("/admin/ppeelist/adult/javdb/probe-host", {}),
};
