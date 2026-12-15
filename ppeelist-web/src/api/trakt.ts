import { get, post } from "../lib/api";

/** Trakt: a public (PKCE) application — a Client ID, no secret. */
export interface TraktStatus {
  client_id: string;
  redirect: string;
  connected: boolean;
  expires_at?: number;
  auto_sync?: boolean;
  last_sync_at?: number;
  last_sync_detail?: string;
}

export interface TraktSync {
  movies?: number;
  shows?: number;
  episodes?: number;
  marked?: number;
  in_progress?: number;
}

export const trakt = {
  get: () => get<TraktStatus>("/admin/ppeelist/trakt"),
  setId: (client_id: string) => post<{ client_id: string }>("/admin/ppeelist/trakt", { client_id }),
  setAutoSync: (auto_sync: boolean) => post<{ auto_sync: boolean }>("/admin/ppeelist/trakt", { auto_sync }),
  connect: () => post<{ url: string }>("/admin/ppeelist/trakt/connect"),
  disconnect: () => post<null>("/admin/ppeelist/trakt/disconnect"),
  /** push: what is watched here goes to Trakt; pull: Trakt's watched & in-progress marks the files here. */
  sync: (direction: "push" | "pull") => post<TraktSync>("/admin/ppeelist/trakt/sync", { direction }),
};
