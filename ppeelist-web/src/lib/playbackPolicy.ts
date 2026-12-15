import { pathHash64 } from "../api/adult";
import { getProfileHeaders } from "./api";
import { useSession } from "../stores/session";
import { QUALITY_KEY } from "./playerPrefs";
import { connectionHints, preloadLevel } from "./playbackHealth";

export function qualityKey(scope: string) {
  const hints = connectionHints();
  return QUALITY_KEY + ":" + scope + ":" + (hints?.effectiveType ?? "default") + ":" + preloadLevel(hints);
}
export function preferredQualityFor(scope: string) {
  try {
    return localStorage.getItem(qualityKey(scope)) ?? localStorage.getItem(QUALITY_KEY) ?? "";
  } catch {
    return "";
  }
}
export function skipSuggestion(key: string, kind: "intro" | "outro", episode: string, seconds?: number) {
  // Separate samples per episode. Require agreement across two other episodes.
  try {
    const scope = String(useSession.getState().me?.id ?? "guest") + ":" + getProfileHeaders().id;
    const id = "115:skip:" + kind + ":" + pathHash64(scope + ":" + key);
    episode = pathHash64(episode);
    const last = JSON.parse(localStorage.getItem(id) || "{}") as Record<string, number>;
    if (seconds !== undefined && seconds >= 15 && seconds <= 240) {
      last[episode] = Math.round(seconds);
      localStorage.setItem(id, JSON.stringify(Object.fromEntries(Object.entries(last).slice(-6))));
    }
    const values = Object.entries(last)
      .filter(([ep, v]) => ep !== episode && Number.isFinite(v) && v >= 15 && v <= 240)
      .map(([, v]) => v);
    for (const v of values.reverse()) {
      const similar = values.filter((x) => Math.abs(x - v) <= 6);
      if (similar.length >= 2) return Math.round(similar.reduce((a, b) => a + b, 0) / similar.length);
    }
  } catch {
    /* browser storage unavailable */
  }
  return 0;
}
