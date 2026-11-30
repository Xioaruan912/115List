import { get, getToken, post } from "../lib/api";
import { apiBase } from "../lib/config";
import type { ResourceSearchResult } from "./resources";

const ADULT_TOKEN_KEY = "tgvio_adult_token";
const ADULT_PATHS_KEY = "tgvio_adult_paths";
const SEEK_TARGET_KEY = "tgvio_seek_to";

export function setAdultPaths(paths: string[]): void {
  try { sessionStorage.setItem(ADULT_PATHS_KEY, JSON.stringify(paths)); } catch { /* ignore */ }
}

export function isAdultPath(path: string): boolean {
  try {
    const raw = sessionStorage.getItem(ADULT_PATHS_KEY);
    if (!raw) return false;
    const list = JSON.parse(raw) as string[];
    const clean = path.replace(/\/+$/, "");
    return list.some(root => {
      const r = root.replace(/\/+$/, "");
      return r && (clean === r || clean.startsWith(r + "/"));
    });
  } catch {
    return false;
  }
}

export function setSeekTarget(path: string, at: number): void {
  try { sessionStorage.setItem(SEEK_TARGET_KEY, JSON.stringify({ path, at, ts: Date.now() })); } catch { /* ignore */ }
}

export function consumeSeekTarget(path: string): number | null {
  try {
    const raw = sessionStorage.getItem(SEEK_TARGET_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw) as { path: string; at: number; ts: number };
    if (Date.now() - data.ts > 60_000) {
      sessionStorage.removeItem(SEEK_TARGET_KEY);
      return null;
    }
    const clean = path.replace(/\/+$/, "");
    const target = data.path.replace(/\/+$/, "");
    if (clean === target || clean.startsWith(target + "/")) {
      sessionStorage.removeItem(SEEK_TARGET_KEY);
      return data.at;
    }
    return null;
  } catch {
    return null;
  }
}

let adultTokenMem = "";

export function getAdultToken(): string {
  return adultTokenMem;
}

export function setAdultToken(token: string): void {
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

export interface AdultStatus {
  enabled: boolean;
  hide_nav: boolean;
  has_password: boolean;
  unlocked: boolean;
  blur: boolean;
  aspect: "landscape" | "portrait";
  paths: string[];
}

export interface AdultBookmark {
  at: number;
  label?: string;
}

export interface AdultItem {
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
  studio?: string;
  series?: string;
  actors?: string[];
  genres?: string[];
  file_tags?: string[];
  cover?: string;
  thumb?: string;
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
  studio?: string;
  series?: string;
  actors?: string[];
  genres?: string[];
  cover_url?: string;
  thumb_url?: string;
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
  title: string;
  lang: string;
  url: string;
  downloads?: string;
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
  studio?: string;
  actors?: string[];
  cover_url: string;
  samples?: string[];
  sample_video?: string;
  in_library?: boolean;
}

export const adult = {
  status: () => get<AdultStatus>("/tgvio/adult/status", adultQuery()),
  unlock: async (password: string): Promise<string> => {
    const res = await post<{ token: string }>("/tgvio/adult/unlock", { password });
    setAdultToken(res.token);
    return res.token;
  },
  lock: async (): Promise<void> => {
    await post("/tgvio/adult/lock", {}, adultQuery()).catch(() => undefined);
    setAdultToken("");
  },
  library: () => get<{ items: AdultItem[]; blur: boolean; aspect: "landscape" | "portrait"; paths: string[]; pending_thumbs?: number }>("/tgvio/adult/library", adultQuery()),
  scan: () => post<{ scanned: number; stats: AdultStats }>("/tgvio/adult/scan", {}, adultQuery()),
  searchMeta: (q: string) => post<{ results: AdultMeta[] }>("/tgvio/adult/search", { q }, adultQuery()),
  setMeta: (key: string, meta: AdultMeta) => post<{ item: AdultItem }>("/tgvio/adult/set", { key, meta }, adultQuery()),
  searchResources: (q: string) => post<ResourceSearchResult>("/tgvio/adult/resources/search", { q }, adultQuery()),
  renamePlan: (withActor: boolean) => post<{ steps: AdultRenameStep[] }>("/tgvio/adult/rename/plan", { with_actor: withActor }, adultQuery()),
  renameApply: (steps: AdultRenameStep[]) => post<{ done: number; errors?: string[] }>("/tgvio/adult/rename/apply", { steps }, adultQuery()),
  star: (key: string, starred: boolean) => post<{ item: AdultItem }>("/tgvio/adult/star", { key, starred }, adultQuery()),
  progress: (pathOrKey: { key?: string; path?: string }, pos: number, dur: number) =>
    post<{ ok: boolean; item?: AdultItem }>("/tgvio/adult/progress", { ...pathOrKey, pos, dur }, adultQuery()),
  clearProgress: (keys?: string[]) =>
    post<{ cleared: number }>("/tgvio/adult/progress/clear", { keys: keys ?? [] }, adultQuery()),
  bookmarks: (pathOrKey: { key?: string; path?: string }, bookmarks: AdultBookmark[]) =>
    post<{ item: AdultItem }>("/tgvio/adult/bookmarks", { ...pathOrKey, bookmarks }, adultQuery()),
  duplicates: () => get<{ groups: AdultItem[][] }>("/tgvio/adult/duplicates", adultQuery()),
  remove: (key: string) => post<{ removed: string }>("/tgvio/adult/delete", { key }, adultQuery()),
  organizePlan: (flatten: boolean, by_actor: boolean) =>
    post<{ steps: AdultOrganizeStep[] }>("/tgvio/adult/organize/plan", { flatten, by_actor }, adultQuery()),
  organizeApply: (steps: AdultOrganizeStep[]) =>
    post<{ done: number; errors?: string[] }>("/tgvio/adult/organize/apply", { steps }, adultQuery()),
  storyboard: (key: string) =>
    get<{ ready: boolean; pending: boolean; dur?: number; frames: AdultStoryboardFrame[] }>("/tgvio/adult/storyboard", { ...adultQuery(), key }),
  play: (key: string) =>
    get<{ dir: string; name: string; password?: string }>("/tgvio/adult/play", { ...adultQuery(), key }),
  searchSubtitles: (code: string) =>
    post<{ items: AdultSubtitleHit[] }>("/tgvio/adult/subtitles/search", { code }, adultQuery()),
  saveSubtitle: (key: string, url: string) =>
    post<{ name: string }>("/tgvio/adult/subtitles/save", { key, url }, adultQuery()),
  follows: () => get<{ follows: AdultFollow[] }>("/tgvio/adult/follows", adultQuery()),
  followAction: (actor: string, action: "add" | "remove" | "check") =>
    post<{ follows: AdultFollow[] }>("/tgvio/adult/follows", { actor, action }, adultQuery()),
  discover: (exclude?: string[], category?: "all" | "studio" | "fc2") =>
    get<{ items: AdultDiscoverItem[] }>("/tgvio/adult/discover", {
      ...adultQuery(),
      ...(category && category !== "all" ? { category } : {}),
      ...(exclude && exclude.length > 0 ? { exclude: exclude.join(",") } : {}),
    }),
  actorWorks: (name: string, page = 1) =>
    get<{ actor: string; page: number; items: AdultDiscoverItem[]; has_more: boolean }>("/tgvio/adult/actor", {
      ...adultQuery(),
      name,
      page: String(page),
    }),
};

export const adultAdmin = {
  get: () => get<{ config: AdultAdminConfig; stats: AdultStats }>("/admin/tgvio/adult"),
  save: (patch: Partial<Omit<AdultAdminConfig, "has_password" | "password_set" | "metatube_token">> & { new_password?: string; metatube_token?: string }) =>
    post<{ config: AdultAdminConfig; stats: AdultStats }>("/admin/tgvio/adult", patch),
  scan: () => post<{ scanned: number; stats: AdultStats }>("/admin/tgvio/adult/scan", {}),
  reset: () => post<{ cleared: number }>("/admin/tgvio/adult/reset"),
};
