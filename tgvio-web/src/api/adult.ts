import { get, getToken, post } from "../lib/api";
import { apiBase } from "../lib/config";
import type { ResourceSearchResult } from "./resources";

const ADULT_TOKEN_KEY = "tgvio_adult_token";

export function getAdultToken(): string {
  try { return sessionStorage.getItem(ADULT_TOKEN_KEY) ?? ""; } catch { return ""; }
}

export function setAdultToken(token: string): void {
  try {
    if (token) sessionStorage.setItem(ADULT_TOKEN_KEY, token);
    else sessionStorage.removeItem(ADULT_TOKEN_KEY);
  } catch { /* ignore */ }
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
  hide_nav: boolean;
  blur: boolean;
  aspect: "landscape" | "portrait";
  auto_scrape: boolean;
  auto_rename: boolean;
  metatube_url: string;
  metatube_token: boolean;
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
};

export const adultAdmin = {
  get: () => get<{ config: AdultAdminConfig; stats: AdultStats }>("/admin/tgvio/adult"),
  save: (patch: Partial<Omit<AdultAdminConfig, "has_password" | "metatube_token">> & { new_password?: string; metatube_token?: string }) =>
    post<{ config: AdultAdminConfig; stats: AdultStats }>("/admin/tgvio/adult", patch),
  scan: () => post<{ scanned: number; stats: AdultStats }>("/admin/tgvio/adult/scan", {}),
  reset: () => post<{ cleared: number }>("/admin/tgvio/adult/reset"),
};
