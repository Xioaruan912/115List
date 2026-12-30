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

/**
 * Learns the duration (span) of a show's opening sequence across distinct episodes,
 * so shows with variable cold-open lengths still converge on the same OP length (e.g. 90s).
 */
export function skipSpanSuggestion(key: string, episode: string, spanSecs?: number) {
  try {
    const scope = String(useSession.getState().me?.id ?? "guest") + ":" + getProfileHeaders().id;
    const id = "115:skip:span:" + pathHash64(scope + ":" + key);
    const epKey = pathHash64(episode);
    const last = JSON.parse(localStorage.getItem(id) || "{}") as Record<string, number>;
    if (spanSecs !== undefined && spanSecs >= 55 && spanSecs <= 135) {
      last[epKey] = Math.round(spanSecs);
      localStorage.setItem(id, JSON.stringify(Object.fromEntries(Object.entries(last).slice(-6))));
    }
    const values = Object.entries(last)
      .filter(([ep, v]) => ep !== epKey && Number.isFinite(v) && v >= 55 && v <= 135)
      .map(([, v]) => v);
    for (const v of values.reverse()) {
      const similar = values.filter((x) => Math.abs(x - v) <= 8);
      if (similar.length >= 2) return Math.round(similar.reduce((a, b) => a + b, 0) / similar.length);
    }
  } catch {
    /* browser storage unavailable */
  }
  return 0;
}

const SEQUENTIAL_DISC_RE = /(?:^|[\s._\-\[(])(?:cd|disc|disk|part|pt)[ ._-]*([1-9])(?:$|[\s._\-\])])/i;
const SEQUENTIAL_HALF_RE = /(?:[(（]([上下])[)）]|\s([上下]))(?=\.[a-z0-9]{2,4}$|$)/;
const SEQUENTIAL_EXTRA_RE = /(?:^|[\s._\-\[(])(samples?|trailers?|teasers?|featurettes?|behind[ ._-]*the[ ._-]*scenes|deleted[ ._-]*scenes?|making[ ._-]*of|interviews?|promos?|ncop|nced|pv\d*|menus?)(?:$|[\s._\-\]])|预告片?|花絮|幕后|特典|样片/i;
const EPISODE_OR_DATE_RE = /(?:s\d{1,2}[ ._-]?e\d{1,4}|\bep?\d{1,4}\b|第\s*\d{1,4}\s*[集话話期]|\b(?:19|20)\d{2}[-.]?(?:0[1-9]|1[0-2])[-.]?(?:0[1-9]|[12]\d|3[01])\b|^\s*\d{1,3}(?:\s|$|\.)|[\[【]\s*(?!(?:19|20)\d{2}\s*[\]】]|(?:1080|2160)\s*[\]】])\d{1,4}(?:v\d)?\s*[\]】]|[(（]\s*\d{1,3}(?:v\d)?\s*[)）])/i;

export function parseDiscPartNumber(name: string): number {
  const stem = name.replace(/\.[^.]+$/, "");
  const m = stem.match(SEQUENTIAL_DISC_RE);
  if (m) return Number(m[1]);
  const half = stem.match(SEQUENTIAL_HALF_RE);
  if (half) return (half[1] ?? half[2]) === "上" ? 1 : 2;
  return 0;
}

export function isExtraMediaName(name: string): boolean {
  const stem = name.replace(/\.[^.]+$/, "");
  return SEQUENTIAL_EXTRA_RE.test(stem);
}

/**
 * Selects the next video for auto-advance:
 * - Never auto-plays extras/samples/trailers.
 * - Chains split-disc parts (CD1 -> CD2).
 * - Chains episodic / dated series files.
 * - Refuses to chain distinct editions of one standalone movie (e.g. 4K -> 1080P).
 */
export function pickNextSequentialVideo(files: readonly { name: string }[], currentName: string): string | undefined {
  const idx = files.findIndex(f => f.name === currentName);
  if (idx < 0) return undefined;
  const nonExtras = files.filter(f => !isExtraMediaName(f.name));
  const disc = parseDiscPartNumber(currentName);
  if (disc > 0) {
    const base = (n: string) => n.replace(/\.[^.]+$/, "").replace(SEQUENTIAL_DISC_RE, " ").replace(SEQUENTIAL_HALF_RE, " ").replace(/\s+/g, " ").trim().toLowerCase();
    const curBase = base(currentName);
    const sameBaseNext = nonExtras.find(f => parseDiscPartNumber(f.name) === disc + 1 && base(f.name) === curBase);
    if (sameBaseNext) return sameBaseNext.name;
    return nonExtras.find(f => parseDiscPartNumber(f.name) === disc + 1)?.name;
  }
  const stem = currentName.replace(/\.[^.]+$/, "");
  if (EPISODE_OR_DATE_RE.test(stem)) {
    for (let i = idx + 1; i < files.length; i++) {
      if (!isExtraMediaName(files[i].name)) return files[i].name;
    }
  }
  return undefined;
}

const SEASON_EN_FOLDER_RE = /(?:^|[\s._\-\[(])(?:season|s)[ ._-]*(\d{1,2})(?:$|[\s._\-\])])/i;
const SEASON_CN_FOLDER_RE = /第\s*([0-9一二三四五六七八九十百]{1,3})\s*[季部]/;

function parseChineseSeasonNum(raw: string): number {
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0) return n;
  const digits: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  let total = 0;
  let unit = 0;
  for (const ch of raw) {
    if (ch === "十") {
      total += (unit || 1) * 10;
      unit = 0;
    } else if (digits[ch]) {
      unit = digits[ch];
    }
  }
  return total + unit;
}

/** Extracts regular season number (> 0) from a season folder name, or 0 otherwise. */
export function parseSeasonFolderNumber(folderName: string): number {
  const trimmed = folderName.trim();
  if (!trimmed || /^(?:season\s*0+|s0+|specials?|第\s*[0零]\s*季)$/i.test(trimmed)) return 0;
  const cn = SEASON_CN_FOLDER_RE.exec(trimmed);
  if (cn) return parseChineseSeasonNum(cn[1]);
  const en = SEASON_EN_FOLDER_RE.exec(trimmed);
  if (en) {
    const n = Number(en[1]);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }
  return 0;
}

/**
 * Determines whether a video path represents an episodic work (TV series, anime,
 * variety issue, or season folder entry) rather than a standalone or split-disc movie.
 */
export function isEpisodicPlayback(videoPath: string, hasNextSequential = false): boolean {
  const clean = videoPath.replace(/\/+$/, "");
  const slash = clean.lastIndexOf("/");
  const fileName = slash >= 0 ? clean.slice(slash + 1) : clean;
  const parentPath = slash > 0 ? clean.slice(0, slash) : "";
  const parentSlash = parentPath.lastIndexOf("/");
  const folderName = parentSlash >= 0 ? parentPath.slice(parentSlash + 1) : parentPath;
  const stem = fileName.replace(/\.[^.]+$/, "");
  if (EPISODE_OR_DATE_RE.test(stem)) return true;
  if (folderName && parseSeasonFolderNumber(folderName) > 0) return true;
  if (parseDiscPartNumber(fileName) > 0) return false;
  return hasNextSequential;
}
