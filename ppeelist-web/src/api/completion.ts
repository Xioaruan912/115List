import { get, post } from "../lib/api";

export type FillStatus = {
  season: number;
  episode: number;
  state: "waiting" | "searching" | "downloading" | "moving" | "organizing" | "verified" | "review";
  source?: "115" | "magnet";
  next?: number;
  attempts?: number;
  reason?: string;
};
export type FillRule = {
  id: number;
  title: string;
  year: number;
  paused: boolean;
  blocked: boolean;
  jobs: FillStatus[];
};
type Snapshot = {
  enabled: boolean;
  limit: number;
  used: number;
  reason: string;
  shows: FillRule[];
};
export type FillPatch = { enabled: boolean; id?: number } | { limit: number };
const endpoint = "/admin/ppeelist/completion";
export const completion = {
  read: () => get<Snapshot>(endpoint),
  save: (patch: FillPatch) => post<Snapshot>(endpoint, patch),
};
