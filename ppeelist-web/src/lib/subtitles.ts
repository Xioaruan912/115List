import { extname } from "./path";
import type { Obj } from "./types";

/**
 * Subtitles beside a video: files named after it ("片名.chs.ass", "S01E02.srt"),
 * read through the same-origin proxy, decoded whatever their encoding (fansub
 * files are often GBK or UTF-16) and, for SRT and WebVTT, parsed into cues the
 * player draws itself. ASS keeps its styling and goes to ASS.js.
 */

export type SubtitleFormat = "ass" | "srt" | "vtt";

export interface SubtitleTrack {
  /** File name in the folder. */
  name: string;
  format: SubtitleFormat;
  /** What the menu shows: "简体中文", "English", or the file's own tag. */
  label: string;
  /** Higher is picked first when nothing was chosen. */
  rank: number;
}

export interface Cue { start: number; end: number; text: string }

const FORMAT: Record<string, SubtitleFormat> = { ass: "ass", ssa: "ass", srt: "srt", vtt: "vtt" };

const LANGUAGES: [RegExp, string, number][] = [
  [/(双语|中英|简英|chs[&_.+-]?eng|sc[&_.+-]?en|zh[&_.+-]?en|bilingual)/i, "中英双语", 5],
  [/(简|chs|sc|gb|zh[-_]?(cn|hans|sg)|^zh$|chi|zho)/i, "简体中文", 4],
  [/(繁|cht|tc|big5|zh[-_]?(tw|hk|hant))/i, "繁体中文", 3],
  [/^(en|eng|english)$/i, "English", 2],
  [/^(ja|jp|jpn)$/i, "日本語", 1],
];

function stem(name: string): string {
  const ext = extname(name);
  return ext ? name.slice(0, -(ext.length + 1)) : name;
}

function describe(tag: string): { label: string; rank: number } {
  for (const [pattern, label, rank] of LANGUAGES) if (pattern.test(tag)) return { label, rank };
  return { label: tag || "字幕", rank: 0 };
}

// Versioned files are created by the explicit replacement action. The size
// check prevents a partial upload from being selected as the new default.
const revision = /\.assrt-r(\d{19})-(\d+)$/i;
export function completeSubtitleRevision(name: string, size: number): boolean {
  const version = revision.exec(stem(name));
  return !!version && size === Number(version[2]);
}

/**
 * The subtitles of one video among a folder's files: those whose name starts
 * with the video's own name. A folder with a single video takes every subtitle
 * in it (a "Movie.mkv" beside "简体.srt").
 */
export function subtitlesFor(video: string, files: (Pick<Obj, "name" | "is_dir" | "modified"> & Partial<Pick<Obj, "size">>)[]): SubtitleTrack[] {
  const base = stem(video);
  const subtitles = files.filter(file => {
    if (file.is_dir || !FORMAT[extname(file.name).toLowerCase()]) return false;
    return file.size === undefined || !revision.test(stem(file.name)) || completeSubtitleRevision(file.name, file.size);
  });
  const videos = files.filter(file => !file.is_dir && /\.(mp4|mkv|avi|mov|webm|m4v|ts|flv|wmv|rmvb)$/i.test(file.name));
  let mine = subtitles.filter(file => file.name === `${base}.${extname(file.name)}` || file.name.startsWith(`${base}.`));
  if (!mine.length && videos.length === 1) mine = subtitles;
  const ranked = mine.map(file => {
    const own = stem(file.name);
    const tag = own.startsWith(base) ? own.slice(base.length).replace(/^[.\s_-]+/, "") : own;
    // Nanoseconds exceed JS numeric precision. Compare fixed-width strings.
    const version = revision.exec(tag)?.[1] ?? "";
    const { label, rank } = describe(tag.replace(revision, ""));
    const format = FORMAT[extname(file.name).toLowerCase()];
    const modifiedMs = file.modified ? (Date.parse(file.modified) || 0) : 0;
    const isAssrt = !version && /(?:^|[._-])assrt(?:-\d+)?(?:$|[._-])/i.test(tag) ? 1 : 0;
    // ASS carries its look; at equal language prefer newest / newly downloaded sidecar.
    return { name: file.name, format, label, version, rank: rank * 2 + (format === "ass" ? 1 : 0), modifiedMs, isAssrt };
  }).sort((a, b) =>
    b.version.localeCompare(a.version)
    || b.rank - a.rank
    || b.modifiedMs - a.modifiedMs
    || b.isAssrt - a.isAssrt
    || a.name.localeCompare(b.name),
  );

  const labelCounts = new Map<string, number>();
  for (const t of ranked) {
    const key = `${t.label}\u0000${t.format}`;
    labelCounts.set(key, (labelCounts.get(key) ?? 0) + 1);
  }
  const seenLabels = new Map<string, number>();
  return ranked.map(t => {
    const key = `${t.label}\u0000${t.format}`;
    let label = t.label;
    if ((labelCounts.get(key) ?? 0) > 1) {
      const n = (seenLabels.get(key) ?? 0) + 1;
      seenLabels.set(key, n);
      label = t.version && n === 1 ? `${t.label} · 新版` : t.isAssrt ? `${t.label} · 新下载` : `${t.label} #${n}`;
    }
    return { name: t.name, format: t.format, label, rank: t.rank };
  });
}

/** Text from bytes in UTF-8 / UTF-16 (by BOM), else GB18030, the usual non-Unicode fansub encoding. */
export function decodeSubtitle(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes);
  if (view[0] === 0xff && view[1] === 0xfe) return new TextDecoder("utf-16le").decode(view);
  if (view[0] === 0xfe && view[1] === 0xff) return new TextDecoder("utf-16be").decode(view);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(view).replace(/^﻿/, "");
  } catch {
    try { return new TextDecoder("gb18030").decode(view); } catch { return new TextDecoder("utf-8").decode(view); }
  }
}

function clock(value: string): number {
  const parts = value.trim().replace(",", ".").split(":");
  let seconds = 0;
  for (const part of parts) seconds = seconds * 60 + Number(part);
  return Number.isFinite(seconds) ? seconds : NaN;
}

/** SRT and WebVTT cues, sorted by start; markup reduced to plain lines. */
export function parseCues(text: string): Cue[] {
  const cues: Cue[] = [];
  const blocks = text.replace(/\r\n?/g, "\n").split(/\n[ \t]*\n+/);
  for (const block of blocks) {
    const lines = block.split("\n");
    const at = lines.findIndex(line => line.includes("-->"));
    if (at < 0) continue;
    const [from, rest] = lines[at].split("-->");
    const start = clock(from);
    const end = clock(rest.trim().split(/\s+/)[0]);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const body = lines.slice(at + 1).join("\n")
      .replace(/\{\\[^}]*\}/g, "") // ASS overrides some SRT files carry ({\an8})
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
      .trim();
    if (body) cues.push({ start, end, text: body });
  }
  return cues.sort((a, b) => a.start - b.start);
}

/** The cues showing at a moment (overlapping cues stack). */
export function cuesAt(cues: Cue[], time: number): Cue[] {
  const out: Cue[] = [];
  for (const cue of cues) {
    if (cue.start > time) break;
    if (cue.end > time) out.push(cue);
  }
  return out;
}

function assClock(value: string): number {
  const parts = value.trim().split(":");
  if (parts.length !== 3) return NaN;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  const s = Number(parts[2]);
  return Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s) ? h * 3600 + m * 60 + s : NaN;
}

function formatSrtClock(sec: number): string {
  const totalMs = Math.max(0, Math.round(sec * 1000));
  const ms = totalMs % 1000;
  const totalSec = (totalMs - ms) / 1000;
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60) % 60;
  const h = Math.floor(totalSec / 3600);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

function formatVttClock(sec: number): string {
  const totalMs = Math.max(0, Math.round(sec * 1000));
  const ms = totalMs % 1000;
  const totalSec = (totalMs - ms) / 1000;
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60) % 60;
  const h = Math.floor(totalSec / 3600);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(ms).padStart(3, "0")}`;
}

function formatAssClock(sec: number): string {
  const totalCs = Math.max(0, Math.round(sec * 100));
  const cs = totalCs % 100;
  const totalSec = (totalCs - cs) / 100;
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60) % 60;
  const h = Math.floor(totalSec / 3600);
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

/** Lightweight plain-text dialogue cues from ASS [Events] for scrubbing/timeline preview. */
export function parseAssPreviewCues(text: string): Cue[] {
  const cues: Cue[] = [];
  for (const rawLine of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (!/^dialogue:/i.test(rawLine.trimStart())) continue;
    const fields = rawLine.trimStart().slice("Dialogue:".length).split(",");
    if (fields.length < 10) continue;
    const start = assClock(fields[1]);
    const end = assClock(fields[2]);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const body = fields.slice(9).join(",")
      .replace(/\{[^}]*\}/g, "")
      .replace(/\\N|\\n/g, "\n")
      .replace(/\\h/g, " ")
      .trim();
    if (body) cues.push({ start, end, text: body });
  }
  return cues.sort((a, b) => a.start - b.start);
}

/**
 * Normalizes ASS/SSA [Script Info] defaults before handing off to ASS.js:
 * - Missing or <= 0 PlayResX / PlayResY normalize to a 16:9 640x360 script canvas
 *   (matching ppeelist's 34px desktop subtitle scale, or 4:3 / 1280x1024 when one
 *   positive axis is authored) instead of ASS.js's raw videoWidth x videoHeight
 *   fallback (which shrinks \fs18 6x-7.5x on 4K streams).
 * - Omitted WrapStyle defaults to 0 (libass smart wrap) instead of ASS.js's 2 (no wrap).
 */
export function normalizeAssScript(text: string): string {
  const hasCrLf = text.includes("\r\n");
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let infoStart = -1;
  let infoEnd = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].replace(/^\uFEFF/, "").trim();
    if (/^\[script info\]$/i.test(trimmed)) {
      infoStart = i;
      continue;
    }
    if (infoStart >= 0 && /^\[[^\]]+\]$/.test(trimmed)) {
      infoEnd = i;
      break;
    }
  }
  if (infoStart < 0) {
    const header = ["[Script Info]", "PlayResX: 640", "PlayResY: 360", "WrapStyle: 0", ""];
    return [...header, ...lines].join(hasCrLf ? "\r\n" : "\n");
  }

  let resXLine = -1;
  let resYLine = -1;
  let wrapLine = -1;
  let rawX = NaN;
  let rawY = NaN;
  let validWrap = false;

  for (let i = infoStart + 1; i < infoEnd; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith(";")) continue;
    const m = /^([a-z0-9_]+)\s*:\s*(.*)$/i.exec(trimmed);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim();
    if (key === "playresx") {
      resXLine = i;
      rawX = Number(val);
    } else if (key === "playresy") {
      resYLine = i;
      rawY = Number(val);
    } else if (key === "wrapstyle") {
      wrapLine = i;
      validWrap = /^[0-3]$/.test(val);
    }
  }

  const hasValidX = Number.isFinite(rawX) && rawX > 0;
  const hasValidY = Number.isFinite(rawY) && rawY > 0;
  if (hasValidX && hasValidY && validWrap) {
    return text;
  }

  let nextX = hasValidX ? Math.round(rawX) : 0;
  let nextY = hasValidY ? Math.round(rawY) : 0;
  if (nextX <= 0 && nextY <= 0) {
    nextX = 640;
    nextY = 360;
  } else if (nextX > 0 && nextY <= 0) {
    nextY = nextX === 1280 ? 1024 : Math.max(1, Math.round((nextX * 3) / 4));
  } else if (nextY > 0 && nextX <= 0) {
    nextX = nextY === 1024 ? 1280 : Math.max(1, Math.round((nextY * 4) / 3));
  }

  const inserts: string[] = [];
  if (!hasValidX) {
    if (resXLine >= 0) lines[resXLine] = `PlayResX: ${nextX}`;
    else inserts.push(`PlayResX: ${nextX}`);
  }
  if (!hasValidY) {
    if (resYLine >= 0) lines[resYLine] = `PlayResY: ${nextY}`;
    else inserts.push(`PlayResY: ${nextY}`);
  }
  if (!validWrap) {
    if (wrapLine >= 0) lines[wrapLine] = "WrapStyle: 0";
    else inserts.push("WrapStyle: 0");
  }
  if (inserts.length > 0) {
    lines.splice(infoStart + 1, 0, ...inserts);
  }
  return lines.join(hasCrLf ? "\r\n" : "\n");
}

/** Parse cues for any supported subtitle format (ASS, SRT, WebVTT). */
export function parseTranscriptCues(text: string, format: SubtitleFormat): Cue[] {
  return format === "ass" ? parseAssPreviewCues(text) : parseCues(text);
}

/**
 * Permanently shifts every cue timestamp by `deltaSeconds` (positive = later, negative = earlier)
 * so the exported file plays aligned at delay = 0 in external players as well as on web.
 */
export function shiftSubtitleContent(text: string, format: SubtitleFormat, deltaSeconds: number): string {
  if (!Number.isFinite(deltaSeconds) || Math.abs(deltaSeconds) < 0.01) return text;
  const normalized = text.replace(/\r\n?/g, "\n");
  if (format === "ass") {
    const out: string[] = [];
    for (const line of normalized.split("\n")) {
      const trimmed = line.trimStart();
      if (!/^dialogue:/i.test(trimmed)) {
        out.push(line);
        continue;
      }
      const prefixLen = line.length - trimmed.length;
      const head = line.slice(0, prefixLen) + trimmed.slice(0, "Dialogue:".length);
      const rest = trimmed.slice("Dialogue:".length);
      const fields = rest.split(",");
      if (fields.length < 10) {
        out.push(line);
        continue;
      }
      const start = assClock(fields[1]);
      const end = assClock(fields[2]);
      if (!Number.isFinite(start) || !Number.isFinite(end)) {
        out.push(line);
        continue;
      }
      const nextEnd = end + deltaSeconds;
      if (nextEnd <= 0.05) continue;
      const nextStart = Math.max(0, start + deltaSeconds);
      fields[1] = formatAssClock(nextStart);
      fields[2] = formatAssClock(nextEnd);
      out.push(head + fields.join(","));
    }
    return out.join("\n");
  }

  const blocks = normalized.split(/\n[ \t]*\n+/);
  const keptBlocks: string[] = [];
  let seq = 1;
  for (const block of blocks) {
    const lines = block.split("\n");
    const at = lines.findIndex(l => l.includes("-->"));
    if (at < 0) {
      if (format === "vtt" && block.trim() !== "") keptBlocks.push(block);
      continue;
    }
    const arrowAt = lines[at].indexOf("-->");
    const fromRaw = lines[at].slice(0, arrowAt).trim();
    const afterArrow = lines[at].slice(arrowAt + 3).trim();
    const parts = afterArrow.split(/\s+/);
    const toRaw = parts[0] ?? "";
    const settings = parts.slice(1).join(" ");
    const start = clock(fromRaw);
    const end = clock(toRaw);
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      keptBlocks.push(block);
      continue;
    }
    const nextEnd = end + deltaSeconds;
    if (nextEnd <= 0.05) continue;
    const nextStart = Math.max(0, start + deltaSeconds);
    const fmt = format === "vtt" ? formatVttClock : formatSrtClock;
    const timingLine = `${fmt(nextStart)} --> ${fmt(nextEnd)}${settings ? ` ${settings}` : ""}`;
    if (format === "srt") {
      const bodyLines = lines.slice(at + 1);
      keptBlocks.push([String(seq++), timingLine, ...bodyLines].join("\n"));
    } else {
      const nextLines = [...lines];
      nextLines[at] = timingLine;
      keptBlocks.push(nextLines.join("\n"));
    }
  }
  return keptBlocks.join("\n\n") + (keptBlocks.length ? "\n" : "");
}

let preferred = "";

/** A subtitle just saved: the player picks it as soon as the folder lists it. */
export function preferSubtitle(name: string): void { preferred = name; setSubtitlesOff(false); }

/** Takes the preferred subtitle when it is among `names`. */
export function takePreferred(names: string[]): string | null {
  if (!preferred || !names.includes(preferred)) return null;
  const name = preferred;
  preferred = "";
  return name;
}

const OFF_KEY = "ppeelist:subtitles-off";
const TRACK_KEY = "ppeelist:video-sub-track";

/** Whether the person turned subtitles off (remembered across videos). */
export function subtitlesOff(): boolean {
  try { return localStorage.getItem(OFF_KEY) === "1"; } catch { return false; }
}

export function setSubtitlesOff(off: boolean): void {
  try { if (off) localStorage.setItem(OFF_KEY, "1"); else localStorage.removeItem(OFF_KEY); } catch { /* ignore */ }
}

/** Remember the user's chosen subtitle track per video path (capped to 120 entries). */
export function rememberSubtitleTrack(videoPath: string, trackName: string | null): void {
  if (!videoPath) return;
  try {
    const raw = localStorage.getItem(TRACK_KEY);
    const map: Record<string, string> = raw ? JSON.parse(raw) : {};
    delete map[videoPath];
    if (trackName) map[videoPath] = trackName;
    const keys = Object.keys(map);
    if (keys.length > 120) {
      for (const k of keys.slice(0, keys.length - 120)) delete map[k];
    }
    localStorage.setItem(TRACK_KEY, JSON.stringify(map));
  } catch { /* ignore */ }
}

export function rememberedSubtitleTrack(videoPath: string): string | null {
  if (!videoPath) return null;
  try {
    const raw = localStorage.getItem(TRACK_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, unknown>;
    return typeof map[videoPath] === "string" ? map[videoPath] : null;
  } catch {
    return null;
  }
}
