import type { CloudQuality } from "../api/fs";
import type { ShortItem } from "../api/shorts";
import { ApiError } from "./api";
import { qualityShortSide } from "./hlsPrewarm";

// This preference is not a record of the user's private library or viewing.
export const SHORTS_SAVER_KEY = "tgvio-web:shorts-data-saver";
export function loadShortsSaver(): boolean {
  try { return localStorage.getItem(SHORTS_SAVER_KEY) === "1"; } catch { return false; }
}
export function saveShortsSaver(enabled: boolean): void {
  try { localStorage.setItem(SHORTS_SAVER_KEY, enabled ? "1" : "0"); } catch { /* leave in memory */ }
}

export function cheapestShortQuality(qualities?: CloudQuality[]): CloudQuality | undefined {
  return qualities?.filter(q => qualityShortSide(q) > 0 && qualityShortSide(q) <= 720)
    .sort((a, b) => qualityShortSide(a) - qualityShortSide(b))[0];
}

export function mayRefreshShortTicket(error: unknown): boolean {
  return error instanceof TypeError || error instanceof ApiError && (error.code === 408 || error.code >= 500);
}

export function shortIdentity(item: ShortItem): string {
  return JSON.stringify([item.key, item.sha256, item.sha1, item.size, item.mod_time]);
}
