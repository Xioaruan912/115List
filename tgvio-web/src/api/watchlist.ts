import { get, post } from "../lib/api";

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
}

export const watchlist = {
  list: () => get<{ items: WatchlistItem[] }>("/tgvio/watchlist"),
  add: (item: Omit<WatchlistItem, "key" | "added_at" | "in_library" | "library_path">) =>
    post<{ items: WatchlistItem[] }>("/tgvio/watchlist", { action: "add", item }),
  remove: (key: string) => post<{ items: WatchlistItem[] }>("/tgvio/watchlist", { action: "remove", key }),
  clearOwned: () => post<{ items: WatchlistItem[] }>("/tgvio/watchlist", { action: "clear_owned" }),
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
  title: string;
  year?: number;
  kind: "movie" | "tv";
  parent_path: string;
  parent_title: string;
  parent_year?: number;
}

export const libraryDuplicates = () =>
  get<{ groups: LibraryDupGroup[]; misplaced?: MisplacedItem[] }>("/tgvio/library/duplicates");
