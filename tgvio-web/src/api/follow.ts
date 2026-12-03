import { get, post } from "../lib/api";

/** A season followed on the server: new episodes are saved by themselves. */
export interface Follow {
  path: string;
  tmdb: number;
  title: string;
  original?: string;
  season: number;
  site: string;
  seed_title?: string;
  query: string;
  filter?: string;
  at: number;
  last_checked?: number;
  last_added?: string[];
  last_error?: string;
}

export const follow = {
  list: () => get<{ items: Follow[]; enabled: boolean }>("/tgvio/follow"),
  add: (path: string) => post<{ item: Follow }>("/tgvio/follow", { path }),
  update: (path: string, patch: { query?: string; filter?: string }) =>
    post<{ item: Follow }>("/tgvio/follow/update", { path, ...patch }),
  remove: (path: string) => post<null>("/tgvio/follow/remove", { path }),
  /** Look at the sources now; returns the episodes it started saving or downloading. */
  check: () => post<{ parts: string[] }>("/tgvio/follow/check"),
};
