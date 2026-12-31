import type { DanmakuComment, HighEnergyMarker } from "../api/danmaku";
import type { DanmakuPrefs } from "./playerPrefs";

export interface RenderDanmaku {
  t: number;
  m: 1 | 4 | 5;
  colorHex: string;
  text: string;
  repeatCount: number;
  self: boolean;
}

export interface DanmakuHeatmap {
  values: number[];
  fillPath: string;
  linePath: string;
  peak: number;
}

function intColorToHex(c?: number): string {
  if (!c || c <= 0 || c > 0xffffff) return "#ffffff";
  return "#" + c.toString(16).padStart(6, "0");
}

function parsePString(pStr: string, text: string, src = "local"): DanmakuComment | null {
  const clean = text.trim();
  if (!clean) return null;
  const parts = pStr.split(",");
  if (parts.length < 3) return null;
  const t = Number(parts[0]);
  if (!Number.isFinite(t) || t < 0) return null;
  const rawMode = Number(parts[1]);
  const m = rawMode === 4 || rawMode === 5 ? rawMode : 1;
  let c = 0xffffff;
  if (parts.length >= 4) {
    const parsed = Number(parts[3]);
    if (Number.isFinite(parsed) && parsed > 0 && parsed <= 0xffffff) c = parsed;
  } else {
    const parsed = Number(parts[2]);
    if (Number.isFinite(parsed) && parsed > 100 && parsed <= 0xffffff) c = parsed;
  }
  return { t, m, c, text: clean, src };
}

/** Parses Bilibili-compatible `<d p="...">text</d>` XML content. */
export function parseBilibiliXml(xml: string): DanmakuComment[] {
  const out: DanmakuComment[] = [];
  const re = /<d\b[^>]*\bp=["']([^"']+)["'][^>]*>([\s\S]*?)<\/d>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(xml)) !== null) {
    const decoded = match[2]
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, "\"")
      .replace(/&#39;/g, "'");
    const item = parsePString(match[1], decoded, "local");
    if (item) out.push(item);
  }
  out.sort((a, b) => a.t - b.t);
  return out;
}

/** Parses local `.xml` or `.json` (DanDanPlay / raw array) danmaku files. */
export function parseDanmakuFile(content: string, filename: string): DanmakuComment[] {
  const low = filename.toLowerCase();
  if (low.endsWith(".xml") || content.trimStart().startsWith("<")) {
    return parseBilibiliXml(content);
  }
  try {
    const parsed = JSON.parse(content) as unknown;
    const rawList = Array.isArray(parsed)
      ? parsed
      : (parsed && typeof parsed === "object" && "comments" in parsed && Array.isArray((parsed as { comments: unknown }).comments))
        ? (parsed as { comments: unknown[] }).comments
        : [];
    const out: DanmakuComment[] = [];
    for (const row of rawList) {
      if (!row || typeof row !== "object") continue;
      const r = row as Record<string, unknown>;
      if (typeof r.p === "string" && typeof r.m === "string") {
        const item = parsePString(r.p, r.m, "local");
        if (item) out.push(item);
      } else if (typeof r.t === "number" && typeof r.text === "string") {
        out.push({
          t: Math.max(0, r.t),
          m: r.m === 4 || r.m === 5 ? r.m : 1,
          c: typeof r.c === "number" ? r.c : 0xffffff,
          text: r.text.trim(),
          src: "local",
        });
      }
    }
    out.sort((a, b) => a.t - b.t);
    return out;
  } catch {
    return [];
  }
}

const DENSITY_LIMIT: Record<DanmakuPrefs["density"], number> = {
  low: 4,
  medium: 10,
  high: 22,
  all: Infinity,
};

/** Filters, merges burst repeats (`×N`), and caps per-second danmaku density. */
export function prepareDanmaku(raw: DanmakuComment[], prefs: DanmakuPrefs): RenderDanmaku[] {
  if (!raw.length) return [];
  const words = prefs.blockWords.map(w => w.trim().toLowerCase()).filter(Boolean);
  const sorted = [...raw].sort((a, b) => a.t - b.t);
  const filtered: RenderDanmaku[] = [];
  const recentTextAt = new Map<string, number>();

  for (const item of sorted) {
    const text = item.text.trim();
    if (!text) continue;
    const mode: 1 | 4 | 5 = item.m === 4 ? 4 : item.m === 5 ? 5 : 1;
    const isSelf = !!item.self || item.src === "room";

    if (!isSelf) {
      if (prefs.blockTop && mode === 5) continue;
      if (prefs.blockBottom && mode === 4) continue;
      const color = item.c ?? 0xffffff;
      if (prefs.blockColor && color !== 0xffffff && color !== 0) continue;
      if (words.length) {
        const low = text.toLowerCase();
        if (words.some(w => low.includes(w))) continue;
      }
    }

    const norm = text.toLowerCase().replace(/[\s!！?？~～.。]+/g, "");
    if (prefs.mergeRepeats && !isSelf && norm.length > 0) {
      const prevIdx = recentTextAt.get(norm);
      if (prevIdx !== undefined && item.t - filtered[prevIdx].t <= 6) {
        filtered[prevIdx].repeatCount += 1;
        continue;
      }
    }

    const idx = filtered.length;
    if (norm) recentTextAt.set(norm, idx);
    filtered.push({
      t: item.t,
      m: mode,
      colorHex: intColorToHex(item.c),
      text,
      repeatCount: 1,
      self: isSelf,
    });
  }

  const maxPerSec = DENSITY_LIMIT[prefs.density];
  if (!Number.isFinite(maxPerSec)) return filtered;

  const out: RenderDanmaku[] = [];
  let bucketSec = -1;
  let bucketCount = 0;
  for (const item of filtered) {
    const sec = Math.floor(item.t);
    if (sec !== bucketSec) {
      bucketSec = sec;
      bucketCount = 0;
    }
    if (item.self || item.repeatCount >= 3 || bucketCount < maxPerSec) {
      out.push(item);
      bucketCount += 1;
    }
  }
  return out;
}

/** Builds a smoothed 0..1 high-energy danmaku density curve for the scrubber. */
export function computeDanmakuHeatmap(raw: DanmakuComment[], duration: number, buckets = 72): DanmakuHeatmap | null {
  if (!raw.length || !Number.isFinite(duration) || duration <= 5 || buckets < 8) return null;
  const counts = new Array<number>(buckets).fill(0);
  for (const item of raw) {
    if (item.t < 0 || item.t > duration) continue;
    const idx = Math.min(buckets - 1, Math.max(0, Math.floor((item.t / duration) * buckets)));
    counts[idx] += 1;
  }
  // 3-tap smoothing so isolated single-frame spikes read as smooth energy peaks
  const smooth = counts.map((v, i) => {
    const prev = counts[Math.max(0, i - 1)];
    const next = counts[Math.min(buckets - 1, i + 1)];
    return (prev + v * 2 + next) / 4;
  });
  const peak = Math.max(...smooth);
  if (peak <= 0) return null;
  const values = smooth.map(v => v / peak);

  const w = 100;
  const h = 24;
  const pts = values.map((val, i) => {
    const x = (i / (buckets - 1)) * w;
    const y = h - 2 - val * (h - 5);
    return [Number(x.toFixed(2)), Number(y.toFixed(2))] as const;
  });

  let line = `M ${pts[0][0]} ${pts[0][1]}`;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1];
    const [x1, y1] = pts[i];
    const cx = Number(((x0 + x1) / 2).toFixed(2));
    line += ` Q ${x0} ${y0}, ${cx} ${Number(((y0 + y1) / 2).toFixed(2))}`;
  }
  const last = pts[pts.length - 1];
  line += ` L ${last[0]} ${last[1]}`;
  const fillPath = `${line} L ${w} ${h} L 0 ${h} Z`;
  return { values, fillPath, linePath: line, peak };
}

const SCARE_KEYWORDS = [
  "前方高能", "高能预警", "弹幕护体",
  "吓死", "吓一跳", "吓了我", "吓到", "吓哭", "核能", "突脸", "回头杀",
];

/**
 * Determines whether a centered static danmaku (`[pinnedStart, pinnedEnd]`, width `pinnedW`)
 * and a right-to-left scrolling danmaku (`[scrollStart, scrollStart + scrollDur]`, width `scrollW`)
 * on the same vertical row overlap horizontally at any moment >= `fromSec`.
 */
export function danmakuScrollPinnedOverlap(args: {
  stageW: number;
  pinnedW: number;
  pinnedStart: number;
  pinnedEnd: number;
  scrollW: number;
  scrollStart: number;
  scrollDur: number;
  fromSec: number;
  gap?: number;
}): boolean {
  const { stageW, pinnedW, pinnedStart, pinnedEnd, scrollW, scrollStart, scrollDur, fromSec, gap = 16 } = args;
  if (stageW <= 0 || scrollDur <= 0 || pinnedW <= 0 || scrollW <= 0) return false;
  const t0 = Math.max(fromSec, pinnedStart, scrollStart);
  const t1 = Math.min(pinnedEnd, scrollStart + scrollDur);
  if (t1 <= t0) return false;
  const cLeft = (stageW - pinnedW) / 2;
  const cRight = cLeft + pinnedW;
  const speed = (stageW + scrollW) / scrollDur;
  const xAtStart = stageW - speed * (t0 - scrollStart);
  const xAtEnd = stageW - speed * (t1 - scrollStart);
  return xAtEnd < cRight + gap && xAtStart + scrollW > cLeft - gap;
}

// Gate cached and live responses alike. The marker list alone is not genre
// evidence, and a new title must never inherit the old title's warnings.
export function horrorWarnings(path: string, data?: { horror_mode?: boolean; high_energy?: HighEnergyMarker[] } | null) {
  if (data?.horror_mode !== true) return null;
  return { path, markers: Array.isArray(data.high_energy) ? data.high_energy : [] };
}

/** Lightweight client-side jump-scare peak detector for locally imported danmaku files. */
export function detectClientHighEnergy(comments: DanmakuComment[]): HighEnergyMarker[] {
  if (!comments.length) return [];
  const hits: Array<{ t: number; ahead: boolean }> = [];
  let maxT = 0;
  for (const c of comments) {
    if (c.t > maxT) maxT = c.t;
    if (SCARE_KEYWORDS.some(kw => c.text.includes(kw))) {
      hits.push({ t: c.t, ahead: c.text.includes("前方") || c.text.includes("预警") });
    }
  }
  if (!hits.length || maxT <= 0) return [];
  hits.sort((a, b) => a.t - b.t);
  const minCount = comments.length < 1200 ? 3 : Math.min(10, Math.max(5, Math.floor(comments.length / 900)));
  const peaks: Array<{ at: number; score: number }> = [];
  for (let start = 0; start <= maxT; start += 2) {
    const winHits = hits.filter(h => h.t >= start && h.t < start + 10);
    if (winHits.length < minCount) continue;
    const aheadCount = winHits.filter(h => h.ahead).length;
    const shift = aheadCount * 2 >= winHits.length ? 1.5 : 3.0;
    const mean = winHits.reduce((sum, h) => sum + h.t, 0) / winHits.length;
    const at = Math.max(0, Math.round((mean - shift) * 10) / 10);
    if (at < 35) continue;
    peaks.push({ at, score: winHits.length });
  }
  peaks.sort((a, b) => b.score - a.score);
  const merged: Array<{ at: number; score: number }> = [];
  for (const p of peaks) {
    if (merged.some(m => Math.abs(m.at - p.at) < 20)) continue;
    merged.push(p);
    if (merged.length >= 18) break;
  }
  merged.sort((a, b) => a.at - b.at);
  return merged.map(m => ({
    at: m.at,
    intensity: m.score >= minCount * 2 ? "major" : "minor",
    source: "danmaku",
    label: m.score >= minCount * 2 ? "强高能" : "高能预警",
  }));
}

const SHIELD_PHRASES = [
  "前方高能 弹幕护体",
  "护体屏风已展开",
  "别怕 弹幕陪你看",
  "深呼吸 马上过去",
  "高能预警 注意音量",
  "一起捂眼 弹幕护体",
];

/** Generates virtual client-only protective shield danmaku around high-energy moments. */
export function buildShieldDanmaku(markers: HighEnergyMarker[]): DanmakuComment[] {
  if (!markers.length) return [];
  const out: DanmakuComment[] = [];
  for (const m of markers) {
    const count = m.intensity === "major" ? 10 : 6;
    for (let i = 0; i < count; i++) {
      const offset = -2.8 + (i / Math.max(1, count - 1)) * 6.3;
      const t = Math.max(0, Math.round((m.at + offset) * 10) / 10);
      out.push({
        t,
        m: i % 4 === 0 ? 5 : 1,
        c: i % 2 === 0 ? 0xc4ec5c : 0xffe599,
        text: SHIELD_PHRASES[(i + Math.round(m.at)) % SHIELD_PHRASES.length],
        src: "shield",
      });
    }
  }
  return out;
}
