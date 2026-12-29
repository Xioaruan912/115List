import { get, post } from "../lib/api";
import type { Poster } from "./posters";

/** A resource site: its search page, with {q} where the keywords go. */
/** reader: how the server reads the site itself ("seedhub" | "torznab"); empty: the site only opens in the browser. */
export interface ResourceSite { id: string; name: string; search: string; enabled?: boolean; reader?: "" | "seedhub" | "torznab" }
export interface ResourceTitle { id: string; title: string; year?: number; kind?: string; info?: string; image?: string; rating?: number; url: string }
export interface ResourceSeed { id: string; title: string; size?: string; features?: string[]; date?: string }
export interface ResourceHit {
  id: string;
  kind: "115" | "magnet";
  title: string;
  url: string;
  size?: number;
  size_str?: string;
  seeders?: number;
  source: string;
  date?: string;
  tags?: string[];
  cover?: string;
  owned?: string;
  quality_score?: number;
}
export interface SourceStatus { id: string; name: string; count: number; error?: string }
export interface LibraryMatch { name: string; path: string; title?: string; year?: number; season?: number }
export interface ResourceSearchResult { items: ResourceHit[]; sources: SourceStatus[]; alt_query?: string; in_library?: LibraryMatch[] }
export interface DiscoverShelf { enabled: boolean; movies: Poster[]; tv: Poster[]; variety: Poster[] }

/** folder: where downloads go by default, each title in its own folder inside. */
export interface ResourceConfig {
  enabled: boolean;
  sites: ResourceSite[];
  folder?: string;
  manual_organize?: boolean;
  builtin_pansou?: boolean;
  pansou_channels?: string[];
  pansou_url?: string;
  builtin_bt?: boolean;
}
/** How a site answered the server: ok, a bot check (fine in a browser), or nothing. */
export interface ProbeResult { id: string; state: "ok" | "challenge" | "down"; status?: number; ms: number; message?: string }

export const resources = {
  list: () => get<{
    enabled: boolean;
    sites: ResourceSite[];
    folder?: string;
    auto_organize?: boolean;
    direct_search?: boolean;
    builtin_pansou?: boolean;
    builtin_bt?: boolean;
  }>("/ppeelist/resources"),
  search: (q: string, opts?: { alt?: string; kind?: "movie" | "tv"; tmdb_id?: number; year?: number; raw?: boolean }) =>
    post<ResourceSearchResult>("/ppeelist/resources/search", { q, ...opts }),
  discover: (opts?: { excludeMovies?: number[]; excludeTV?: number[]; refresh?: boolean }) =>
    get<DiscoverShelf>("/ppeelist/resources/discover", {
      exclude_movies: opts?.excludeMovies?.length ? opts.excludeMovies.slice(-180).join(",") : undefined,
      exclude_tv: opts?.excludeTV?.length ? opts.excludeTV.slice(-180).join(",") : undefined,
      refresh: opts?.refresh ? 1 : undefined,
      _t: Date.now(),
    }),
  titles: (site: string, q: string) => post<{ items: ResourceTitle[] }>("/ppeelist/resources/titles", { site, q }),
  seeds: (site: string, id: string) => post<{ items: ResourceSeed[] }>("/ppeelist/resources/seeds", { site, id }),
  magnets: (site: string, seeds: string[]) => post<{ items: { seed: string; url?: string; error?: string }[] }>("/ppeelist/resources/magnets", { site, seeds }),
};

export const resourceAdmin = {
  get: () => get<{ config: ResourceConfig; default: ResourceSite[] }>("/admin/ppeelist/resources"),
  save: (config: ResourceConfig, base: ResourceConfig) => post<{ config: ResourceConfig; default: ResourceSite[] }>("/admin/ppeelist/resources", { ...config, base }),
  probe: () => post<{ results: ProbeResult[] }>("/admin/ppeelist/resources/probe"),
};

export function searchURL(site: ResourceSite, query: string): string {
  return site.search.replaceAll("{q}", encodeURIComponent(query.trim()));
}

/**
 * Whether this browser reaches a site: a no-cors request settles when the site
 * answers at all (even with a check page) and fails when it cannot be reached.
 */
export async function reachable(site: ResourceSite, timeout = 6000): Promise<boolean> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeout);
  try {
    await fetch(new URL(site.search.replaceAll("{q}", "")).origin + "/favicon.ico", { mode: "no-cors", cache: "no-store", signal: controller.signal });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
