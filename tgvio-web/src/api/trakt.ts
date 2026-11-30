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
  get: () => get<TraktStatus>("/admin/tgvio/trakt"),
  setId: (client_id: string) => post<{ client_id: string }>("/admin/tgvio/trakt", { client_id }),
  setAutoSync: (auto_sync: boolean) => post<{ auto_sync: boolean }>("/admin/tgvio/trakt", { auto_sync }),
  connect: () => post<{ url: string }>("/admin/tgvio/trakt/connect"),
  disconnect: () => post<null>("/admin/tgvio/trakt/disconnect"),
  /** push: what is watched here goes to Trakt; pull: Trakt's watched & in-progress marks the files here. */
  sync: (direction: "push" | "pull") => post<TraktSync>("/admin/tgvio/trakt/sync", { direction }),
};
