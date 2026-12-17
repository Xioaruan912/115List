import { get, post } from "../lib/api";

export type RadarSpec = "any" | "4k" | "4k_cnsub";

export interface WatchlistItem {
  key: string;
  kind: "movie" | "tv";
  id: number;
  title: string;
  original?: string;
  year?: number;
  poster?: string;
  rating?: number;
  cat?: string;
  added_at: number;
  in_library?: boolean;
  library_path?: string;
  auto_grab?: boolean;
  target_spec?: RadarSpec;
  target_dir?: string;
  radar_state?: "" | "watching" | "grabbed" | "error";
  grabbed_title?: string;
  grabbed_kind?: "115" | "magnet";
  grabbed_at?: number;
  last_checked?: number;
  last_error?: string;
}

export const watchlist = {
  list: () => get<{ items: WatchlistItem[] }>("/ppeelist/watchlist"),
  add: (item: Omit<WatchlistItem, "key" | "added_at" | "in_library" | "library_path">) =>
    post<{ items: WatchlistItem[] }>("/ppeelist/watchlist", { action: "add", item }),
  remove: (key: string) => post<{ items: WatchlistItem[] }>("/ppeelist/watchlist", { action: "remove", key }),
  clearOwned: () => post<{ items: WatchlistItem[] }>("/ppeelist/watchlist", { action: "clear_owned" }),
  setRadar: (body: {
    key?: string;
    auto_grab: boolean;
    target_spec?: RadarSpec;
    target_dir?: string;
    item?: Omit<WatchlistItem, "key" | "added_at" | "in_library" | "library_path">;
  }) => post<{ items: WatchlistItem[] }>("/ppeelist/watchlist", { action: "set_radar", ...body }),
  checkNow: (key?: string) => post<{ items: WatchlistItem[]; grabbed?: string[] }>("/ppeelist/watchlist", { action: "check_now", key }),
};

export interface LibraryDupCopy {
  path: string;
  dir: string;
  name: string;
  file?: boolean;
  size?: number;
  tags?: string[];
  at?: number;
}

export interface LibraryDupGroup {
  key: string;
  kind: "movie" | "tv";
  id: number;
  title: string;
  year?: number;
  season?: number;
  poster?: string;
  copies: LibraryDupCopy[];
}

export interface MisplacedItem {
  path: string;
  dir: string;
  name: string;
  file?: boolean;
  title: string;
  year?: number;
  kind: "movie" | "tv";
  parent_path: string;
  parent_title: string;
  parent_year?: number;
}

export interface MissingEpisodeGap {
  id?: number;
  dir: string;
  title: string;
  season: number;
  have: number;
  max_ep: number;
  missing: number[];
  aired?: boolean;
  poster?: string;
}

export const libraryDuplicates = () =>
  get<{ groups: LibraryDupGroup[]; misplaced?: MisplacedItem[]; missing_episodes?: MissingEpisodeGap[]; checked_tv?: number[];coverage?:Record<string,number[]> }>("/ppeelist/library/duplicates");

export const relocateLibraryItem = (body: { path: string; title?: string; year?: number }) =>
  post<{ target: string }>("/ppeelist/library/relocate", body);

export interface ConsolidateItem {
  kind: "organize" | "merge" | "collection";
  path: string;
  name: string;
  target: string;
  done?: boolean;
  error?: string;
}

export const consolidateLibrary = (apply = false) =>
  post<{ apply: boolean; actions: ConsolidateItem[]; incomplete?: boolean }>("/ppeelist/library/consolidate", { apply });
