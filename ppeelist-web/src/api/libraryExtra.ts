import { apiUrl, authHeaders, get, post } from "../lib/api";
import type { LibraryItem } from "./posters";

export interface PersonCredit {
  id: number;
  name: string;
  role?: string;
  job?: string;
  avatar?: string;
}

export interface TrailerVideo {
  key: string;
  site: string;
  name: string;
  type: string;
  official?: boolean;
  lang?: string;
}

export interface StudioCredit {
  kind: "company" | "network";
  id: number;
  name: string;
  original_name?: string;
  logo?: string;
  curated?: boolean;
}

export interface TitleMeta {
  kind: "movie" | "tv";
  id: number;
  runtime?: number;
  region?: string;
  tagline?: string;
  certification?: string;
  release_date?: string;
  imdb_id?: string;
  aliases?: string[];
  series_status?: "ended" | "returning" | "miniseries";
  total_seasons?: number;
  total_episodes?: number;
  directors?: PersonCredit[];
  cast?: PersonCredit[];
  studios?: StudioCredit[];
  trailer?: TrailerVideo;
  recommendations?: number[];
}

export interface PersonWork {
  kind: "movie" | "tv";
  id: number;
  title: string;
  original?: string;
  year?: number;
  poster?: string;
  rating?: number;
  role?: string;
}

export interface PersonProfile {
  id: number;
  name: string;
  avatar?: string;
  known_for?: string;
  bio?: string;
  in_library: LibraryItem[];
  missing: PersonWork[];
}

export interface StudioProfile {
  kind: "company" | "network";
  id: number;
  name: string;
  original_name?: string;
  logo?: string;
  origin_country?: string;
  headquarters?: string;
  in_library: LibraryItem[];
  missing: PersonWork[];
}

export interface LibraryList {
  id: string;
  name: string;
  items: string[];
  share_id?: string;
  created_at: number;
  updated_at: number;
}

export interface LibraryExternalLinks {
  stream_url: string;
  hls_url: string;
  sub_url?: string;
  iina_url: string;
  infuse_url: string;
  vidhub_url: string;
  senplayer_url: string;
  potplayer_url: string;
  vlc_url: string;
  mpv_url: string;
}

export interface LibraryStrmStatus {
  is_admin: boolean;
  default_dir: string;
  last_dir?: string;
  last_exported?: number;
  last_at?: number;
  webdav_url?: string;
  emby_url?: string;
  title_count?: number;
}

export const libraryExtra = {
  meta: (kind: "movie" | "tv", id: number) =>
    get<TitleMeta>("/ppeelist/library/meta", { kind, id }),

  person: (id: number) =>
    get<PersonProfile>("/ppeelist/library/person", { id }),

  studio: (kind: "company" | "network", id: number, name?: string) =>
    get<StudioProfile>("/ppeelist/library/studio", { kind, id, name }),

  lists: () =>
    get<{ lists: LibraryList[] }>("/ppeelist/library/lists"),

  mutateList: (body: { action: "create" | "rename" | "delete" | "toggle_item" | "set_items"; id?: string; name?: string; item?: string; items?: string[] }) =>
    post<{ list?: LibraryList; lists: LibraryList[]; added?: boolean }>("/ppeelist/library/lists", body),

  shareList: (body: { id: string; days: number; pwd: string; max_accessed: number }) =>
    post<{ id: string; pwd: string; files: string[]; expires: string | null; remark: string }>("/ppeelist/library/lists/share", body),

  external: (path: string, password = "") =>
    post<LibraryExternalLinks>("/ppeelist/library/external", { path, password }),

  strmStatus: () =>
    get<LibraryStrmStatus>("/ppeelist/library/strm/status"),

  strmExport: (local_dir: string, with_nfo: boolean) =>
    post<{ titles: number; files: number; target: string; exported: number }>("/ppeelist/library/strm/export", { local_dir, with_nfo }),

  strmZipDownload: async (withNfo = true): Promise<void> => {
    const res = await fetch(apiUrl(`/ppeelist/library/strm/zip?with_nfo=${withNfo ? "1" : "0"}`), {
      headers: authHeaders(),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "115list-strm-library.zip";
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  },

  strmRotate: () =>
    post<{ rotated: boolean }>("/admin/ppeelist/library/strm/rotate"),
};
