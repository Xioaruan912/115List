/**
 * Shared playback preferences across long-video (VideoPlayer) and short-video (ShortsFeed)
 * players: volume/mute, playback speed, video fill mode, per-folder skip-intro duration,
 * subtitle styling, preferred external player, and preview-frame selection.
 */

import { migrateLegacyWebStorage } from "./storageCompat";

migrateLegacyWebStorage();

export const VOLUME_KEY = "ppeelist:volume";
export const QUALITY_KEY = "ppeelist:quality";
export const SPEED_KEY = "ppeelist:speed";
export const FIT_KEY = "ppeelist:fit";
export const SKIP_INTRO_KEY = "ppeelist:skip-intro";
export const SKIP_OUTRO_KEY = "ppeelist:skip-outro";
export const AUTO_SKIP_INTRO_KEY = "ppeelist:auto-skip-intro";
export const PREWARM_NEXT_KEY = "ppeelist:prewarm-next";
export const SUB_DELAY_KEY = "ppeelist:sub-delay";
export const SUB_STYLE_KEY = "ppeelist:sub-style";
export const EXT_PLAYER_KEY = "ppeelist:ext-player";
export const SHORTS_LOOP_KEY = "ppeelist:shorts-loop";
export const SHORTS_CARD_ASPECT_KEY = "ppeelist:shorts-card-aspect";
export const SIDE_GESTURES_KEY = "ppeelist:side-gestures";
export const BRIGHTNESS_SESSION_KEY = "ppeelist:brightness";

export type VideoFit = "contain" | "cover";
export type ShortsCardAspect = "portrait" | "landscape";
export type SubtitleSize = "sm" | "md" | "lg";
export type SubtitleBottom = "low" | "mid" | "high";

export interface SubtitleStyle {
  size: SubtitleSize;
  bottom: SubtitleBottom;
  bg: boolean;
}

export const DEFAULT_SUB_STYLE: SubtitleStyle = { size: "md", bottom: "mid", bg: false };

export const LONG_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3] as const;
export const SHORT_SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const;

export function loadSound(scope=""): { volume: number; muted: boolean } {
  try {
    const raw = JSON.parse(localStorage.getItem(VOLUME_KEY+scope) ?? "{}") as { volume?: unknown; muted?: unknown };
    const vol = typeof raw.volume === "number" && Number.isFinite(raw.volume) ? Math.min(1, Math.max(0, raw.volume)) : 1;
    return { volume: vol, muted: !!raw.muted };
  } catch {
    return { volume: 1, muted: false };
  }
}

export function saveSound(next: { volume: number; muted: boolean },scope=""): void {
  try {
    localStorage.setItem(VOLUME_KEY+scope, JSON.stringify({
      volume: Math.min(1, Math.max(0, next.volume)),
      muted: !!next.muted,
    }));
  } catch { /* ignore */ }
}

export function loadSpeed(allowed: readonly number[], fallback = 1, scope=""): number {
  try {
    const v = Number(localStorage.getItem(SPEED_KEY+scope));
    return allowed.includes(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

export function saveSpeed(speed: number,scope=""): void {
  try { localStorage.setItem(SPEED_KEY+scope, String(speed)); } catch { /* ignore */ }
}

export function loadFit(scope: "long" | "short" | "private"): VideoFit {
  try {
    const v = localStorage.getItem(`${FIT_KEY}:${scope}`);
    return v === "cover" ? "cover" : "contain";
  } catch {
    return "contain";
  }
}

export function saveFit(scope: "long" | "short" | "private", fit: VideoFit): void {
  try { localStorage.setItem(`${FIT_KEY}:${scope}`, fit); } catch { /* ignore */ }
}

export function loadShortsLoop(): boolean {
  try {
    return localStorage.getItem(SHORTS_LOOP_KEY) !== "0";
  } catch {
    return true;
  }
}

export function saveShortsLoop(loop: boolean): void {
  try { localStorage.setItem(SHORTS_LOOP_KEY, loop ? "1" : "0"); } catch { /* ignore */ }
}

export function loadShortsCardAspect(): ShortsCardAspect {
  try {
    return localStorage.getItem(SHORTS_CARD_ASPECT_KEY) === "landscape" ? "landscape" : "portrait";
  } catch {
    return "portrait";
  }
}

export function saveShortsCardAspect(aspect: ShortsCardAspect): void {
  try { localStorage.setItem(SHORTS_CARD_ASPECT_KEY, aspect); } catch { /* ignore */ }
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

export function loadSkipOutro(folderKey: string, fallback = 0): number {
  try {
    const map = JSON.parse(localStorage.getItem(SKIP_OUTRO_KEY) ?? "{}") as Record<string, number>;
    const v = Number(map?.[folderKey]);
    if (Number.isFinite(v) && v >= 0 && v <= 300) return Math.round(v);
  } catch { /* ignore */ }
  return fallback;
}

export function loadAutoSkipIntro(): boolean {
  try {
    return localStorage.getItem(AUTO_SKIP_INTRO_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveAutoSkipIntro(enabled: boolean): boolean {
  try {
    localStorage.setItem(AUTO_SKIP_INTRO_KEY, enabled ? "1" : "0");
  } catch { /* ignore */ }
  return enabled;
}

export function saveSkipOutro(folderKey: string, secs: number): number {
  const clamped = Math.min(300, Math.max(0, Math.round(secs)));
  try {
    const map = JSON.parse(localStorage.getItem(SKIP_OUTRO_KEY) ?? "{}") as Record<string, number>;
    if (clamped === 0) delete map[folderKey];
    else map[folderKey] = clamped;
    const entries = Object.entries(map).slice(-120);
    localStorage.setItem(SKIP_OUTRO_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch { /* ignore */ }
  return clamped;
}

export function loadSubDelay(folderKey: string): number {
  try {
    const map = JSON.parse(localStorage.getItem(SUB_DELAY_KEY) ?? "{}") as Record<string, number>;
    const v = Number(map?.[folderKey]);
    if (Number.isFinite(v) && v >= -600 && v <= 600) return Math.round(v * 10) / 10;
  } catch { /* ignore */ }
  return 0;
}

export function saveSubDelay(folderKey: string, delay: number): number {
  const clamped = Math.round(Math.min(600, Math.max(-600, delay)) * 10) / 10;
  try {
    const map = JSON.parse(localStorage.getItem(SUB_DELAY_KEY) ?? "{}") as Record<string, number>;
    if (clamped === 0) delete map[folderKey];
    else map[folderKey] = clamped;
    const entries = Object.entries(map).slice(-120);
    localStorage.setItem(SUB_DELAY_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch { /* ignore */ }
  return clamped;
}

/** Loads per-video subtitle delay override first, falling back to folder-level delay. */
export function loadVideoSubDelay(videoPath: string, folderKey: string): number {
  try {
    const map = JSON.parse(localStorage.getItem(SUB_DELAY_KEY) ?? "{}") as Record<string, number>;
    if (videoPath && Object.prototype.hasOwnProperty.call(map, videoPath)) {
      const v = Number(map[videoPath]);
      if (Number.isFinite(v) && v >= -600 && v <= 600) return Math.round(v * 10) / 10;
    }
    const f = Number(map?.[folderKey]);
    if (Number.isFinite(f) && f >= -600 && f <= 600) return Math.round(f * 10) / 10;
  } catch { /* ignore */ }
  return 0;
}

export function clearVideoSubDelay(videoPath: string, folderKey?: string): number {
  try {
    const map = JSON.parse(localStorage.getItem(SUB_DELAY_KEY) ?? "{}") as Record<string, number>;
    if (videoPath) delete map[videoPath];
    if (folderKey) delete map[folderKey];
    localStorage.setItem(SUB_DELAY_KEY, JSON.stringify(map));
  } catch { /* ignore */ }
  return 0;
}

export function loadSubStyle(): SubtitleStyle {
  try {
    const raw = JSON.parse(localStorage.getItem(SUB_STYLE_KEY) ?? "{}") as Partial<SubtitleStyle>;
    const size: SubtitleSize = raw.size === "sm" || raw.size === "lg" ? raw.size : "md";
    const bottom: SubtitleBottom = raw.bottom === "low" || raw.bottom === "high" ? raw.bottom : "mid";
    return { size, bottom, bg: !!raw.bg };
  } catch {
    return { ...DEFAULT_SUB_STYLE };
  }
}

export function saveSubStyle(style: SubtitleStyle): void {
  try { localStorage.setItem(SUB_STYLE_KEY, JSON.stringify(style)); } catch { /* ignore */ }
}

export function loadPreferredExternal(): string {
  try { return localStorage.getItem(EXT_PLAYER_KEY) ?? ""; } catch { return ""; }
}

export function savePreferredExternal(label: string): void {
  try { localStorage.setItem(EXT_PLAYER_KEY, label); } catch { /* ignore */ }
}

export function loadSideGestures(): boolean {
  try { return localStorage.getItem(SIDE_GESTURES_KEY) !== "0"; } catch { return true; }
}

export function saveSideGestures(enabled: boolean): void {
  try { localStorage.setItem(SIDE_GESTURES_KEY, enabled ? "1" : "0"); } catch { /* ignore */ }
}

export function loadSessionBrightness(): number {
  try {
    const raw = sessionStorage.getItem(BRIGHTNESS_SESSION_KEY);
    if (raw === null || raw.trim() === "") return 1;
    const v = Number(raw);
    return Number.isFinite(v) && v > 0 ? Math.min(1, Math.max(0.2, v)) : 1;
  } catch {
    return 1;
  }
}

export function saveSessionBrightness(level: number): number {
  const clamped = Math.min(1, Math.max(0.2, Math.round(level * 100) / 100));
  try { sessionStorage.setItem(BRIGHTNESS_SESSION_KEY, String(clamped)); } catch { /* ignore */ }
  return clamped;
}

export function sortExternalPlayers<T extends { label: string }>(list: T[], preferred: string): T[] {
  if (!preferred) return list;
  const idx = list.findIndex(p => p.label === preferred);
  if (idx <= 0) return list;
  return [list[idx], ...list.slice(0, idx), ...list.slice(idx + 1)];
}

export interface PreviewSpriteSlice {
  cols: number;
  rows: number;
  col: number;
  row: number;
  tileW: number;
  tileH: number;
}

export interface PreviewFrame {
  at: number;
  url: string;
  sprite?: PreviewSpriteSlice;
}

/** Returns the cached preview frame whose timestamp is closest to targetSec. */
export function nearestPreviewFrame(frames: PreviewFrame[], targetSec: number): PreviewFrame | null {
  if (!frames.length || !Number.isFinite(targetSec)) return null;
  let best = frames[0];
  let bestDiff = Math.abs(best.at - targetSec);
  for (let i = 1; i < frames.length; i++) {
    const diff = Math.abs(frames[i].at - targetSec);
    if (diff < bestDiff) {
      best = frames[i];
      bestDiff = diff;
    }
  }
  // A single live snapshot captured on load must not masquerade as a thumbnail
  // for unrelated timestamps across the rest of the timeline.
  if (frames.length === 1 && bestDiff > 8) return null;
  return best;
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


export const DANMAKU_PREFS_KEY = "ppeelist:danmaku-prefs";
export const DANMAKU_DELAY_KEY = "ppeelist:danmaku-delay";

export type DanmakuArea = 0.25 | 0.5 | 0.75 | 1;
export type DanmakuFontSize = "sm" | "md" | "lg";
export type DanmakuSpeed = "slow" | "normal" | "fast";
export type DanmakuDensity = "low" | "medium" | "high" | "all";

export interface DanmakuPrefs {
  enabled: boolean;
  opacity: number;
  area: DanmakuArea;
  fontSize: DanmakuFontSize;
  speed: DanmakuSpeed;
  density: DanmakuDensity;
  avoidSubtitles: boolean;
  mergeRepeats: boolean;
  blockTop: boolean;
  blockBottom: boolean;
  blockColor: boolean;
  blockWords: string[];
  highEnergyWarn: boolean;
  danmakuShield: boolean;
  audioLimiter: boolean;
}

export const DEFAULT_DANMAKU_PREFS: DanmakuPrefs = {
  enabled: true,
  opacity: 0.85,
  area: 0.5,
  fontSize: "md",
  speed: "normal",
  density: "medium",
  avoidSubtitles: true,
  mergeRepeats: true,
  blockTop: false,
  blockBottom: false,
  blockColor: false,
  blockWords: [],
  highEnergyWarn: true,
  danmakuShield: false,
  audioLimiter: false,
};

export function loadDanmakuPrefs(): DanmakuPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(DANMAKU_PREFS_KEY) ?? "{}") as Partial<DanmakuPrefs>;
    const area: DanmakuArea = raw.area === 0.25 || raw.area === 0.5 || raw.area === 0.75 || raw.area === 1 ? raw.area : 0.5;
    const fontSize: DanmakuFontSize = raw.fontSize === "sm" || raw.fontSize === "lg" ? raw.fontSize : "md";
    const speed: DanmakuSpeed = raw.speed === "slow" || raw.speed === "fast" ? raw.speed : "normal";
    const density: DanmakuDensity = raw.density === "low" || raw.density === "high" || raw.density === "all" ? raw.density : "medium";
    const opacity = typeof raw.opacity === "number" && Number.isFinite(raw.opacity) ? Math.min(1, Math.max(0.2, raw.opacity)) : 0.85;
    return {
      enabled: raw.enabled !== false,
      opacity,
      area,
      fontSize,
      speed,
      density,
      avoidSubtitles: raw.avoidSubtitles !== false,
      mergeRepeats: raw.mergeRepeats !== false,
      blockTop: !!raw.blockTop,
      blockBottom: !!raw.blockBottom,
      blockColor: !!raw.blockColor,
      blockWords: Array.isArray(raw.blockWords) ? raw.blockWords.filter((w): w is string => typeof w === "string" && !!w.trim()).slice(0, 30) : [],
      highEnergyWarn: raw.highEnergyWarn !== false,
      danmakuShield: !!raw.danmakuShield,
      audioLimiter: !!raw.audioLimiter,
    };
  } catch {
    return { ...DEFAULT_DANMAKU_PREFS, blockWords: [] };
  }
}

export function saveDanmakuPrefs(next: DanmakuPrefs): void {
  try { localStorage.setItem(DANMAKU_PREFS_KEY, JSON.stringify(next)); } catch { /* ignore */ }
}

export function loadDanmakuDelay(path: string): number {
  try {
    const map = JSON.parse(localStorage.getItem(DANMAKU_DELAY_KEY) ?? "{}") as Record<string, number>;
    const v = map[path];
    return typeof v === "number" && Number.isFinite(v) ? Math.max(-600, Math.min(600, v)) : 0;
  } catch {
    return 0;
  }
}

export function saveDanmakuDelay(path: string, seconds: number): number {
  const clamped = Math.round(Math.max(-600, Math.min(600, seconds)) * 10) / 10;
  try {
    const map = JSON.parse(localStorage.getItem(DANMAKU_DELAY_KEY) ?? "{}") as Record<string, number>;
    if (Math.abs(clamped) < 0.05) delete map[path];
    else map[path] = clamped;
    const keys = Object.keys(map);
    if (keys.length > 200) {
      for (const k of keys.slice(0, keys.length - 200)) delete map[k];
    }
    localStorage.setItem(DANMAKU_DELAY_KEY, JSON.stringify(map));
  } catch { /* ignore */ }
  return clamped;
}

export function loadPrewarmNext(): boolean {
  try {
    return localStorage.getItem(PREWARM_NEXT_KEY) !== "0";
  } catch {
    return true;
  }
}

export function savePrewarmNext(on: boolean): boolean {
  try {
    localStorage.setItem(PREWARM_NEXT_KEY, on ? "1" : "0");
  } catch { /* ignore */ }
  return on;
}
