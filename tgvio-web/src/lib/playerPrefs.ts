/**
 * Shared playback preferences across long-video (VideoPlayer) and short-video (ShortsFeed)
 * players: volume/mute, playback speed, video fill mode, and per-folder skip-intro duration.
 */

export const VOLUME_KEY = "tgvio-web:volume";
export const QUALITY_KEY = "tgvio-web:quality";
export const SPEED_KEY = "tgvio-web:speed";
export const FIT_KEY = "tgvio-web:fit";
export const SKIP_INTRO_KEY = "tgvio-web:skip-intro";

export type VideoFit = "contain" | "cover";

export const LONG_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3] as const;
export const SHORT_SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const;

export function loadSound(): { volume: number; muted: boolean } {
  try {
    const raw = JSON.parse(localStorage.getItem(VOLUME_KEY) ?? "{}") as { volume?: unknown; muted?: unknown };
    const vol = typeof raw.volume === "number" && Number.isFinite(raw.volume) ? Math.min(1, Math.max(0, raw.volume)) : 1;
    return { volume: vol, muted: !!raw.muted };
  } catch {
    return { volume: 1, muted: false };
  }
}

export function saveSound(next: { volume: number; muted: boolean }): void {
  try {
    localStorage.setItem(VOLUME_KEY, JSON.stringify({
      volume: Math.min(1, Math.max(0, next.volume)),
      muted: !!next.muted,
    }));
  } catch { /* ignore */ }
}

export function loadSpeed(allowed: readonly number[], fallback = 1): number {
  try {
    const v = Number(localStorage.getItem(SPEED_KEY));
    return allowed.includes(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

export function saveSpeed(speed: number): void {
  try { localStorage.setItem(SPEED_KEY, String(speed)); } catch { /* ignore */ }
}

export function loadFit(scope: "long" | "short"): VideoFit {
  try {
    const v = localStorage.getItem(`${FIT_KEY}:${scope}`);
    return v === "cover" ? "cover" : "contain";
  } catch {
    return "contain";
  }
}

export function saveFit(scope: "long" | "short", fit: VideoFit): void {
  try { localStorage.setItem(`${FIT_KEY}:${scope}`, fit); } catch { /* ignore */ }
}

export function loadSkipIntro(folderKey: string, fallback = 90): number {
  try {
    const map = JSON.parse(localStorage.getItem(SKIP_INTRO_KEY) ?? "{}") as Record<string, number>;
    const v = map[folderKey];
    return typeof v === "number" && v >= 15 && v <= 600 ? Math.round(v) : fallback;
  } catch {
    return fallback;
  }
}

export function saveSkipIntro(folderKey: string, secs: number): number {
  const clamped = Math.min(600, Math.max(15, Math.round(secs)));
  try {
    const map = JSON.parse(localStorage.getItem(SKIP_INTRO_KEY) ?? "{}") as Record<string, number>;
    map[folderKey] = clamped;
    const entries = Object.entries(map).slice(-120);
    localStorage.setItem(SKIP_INTRO_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch { /* ignore */ }
  return clamped;
}

/**
 * Computes horizontal scrub delta in seconds from pointer movement,
 * automatically adjusting sensitivity for video length and 90-degree CSS rotation.
 */
export function swipeSeekSeconds(dx: number, dy: number, rotated: boolean, duration: number): number {
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  // When rotated 90deg clockwise, the viewer's horizontal axis maps to screen +Y.
  const axis = rotated ? dy : dx;
  // ~180px drag covers 90s on a movie, scaled gently for shorter clips.
  const span = Math.min(120, Math.max(20, duration * 0.22));
  return Math.round((axis / 220) * span);
}

/**
 * Maps screen touch deltas (dx, dy) into the rotated 90deg clockwise container's
 * local axes so drag translation and swipe thresholds feel physically glued to the finger.
 */
export function mapRotatedDelta(dx: number, dy: number, rotated: boolean): { x: number; y: number } {
  if (!rotated) return { x: dx, y: dy };
  // Screen +X -> local -Y, screen +Y -> local +X
  return { x: dy, y: -dx };
}
