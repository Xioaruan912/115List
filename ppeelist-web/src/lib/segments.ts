import type { ChapterMark, MediaSegments, SegmentRange } from "../api/segments";
import { formatClock } from "./progress";

const SOURCE_PRIORITY: Record<string, number> = {
  manual: 60,
  chapter: 50,
  aniskip: 40,
  introdb: 40,
  ass: 30,
  danmaku: 20,
  learned: 10,
};

const SOURCE_LABELS: Record<string, string> = {
  manual: "已标记",
  chapter: "内封章节",
  aniskip: "AniSkip",
  introdb: "IntroDB",
  ass: "字幕轨",
  danmaku: "弹幕坐标",
  learned: "跨集记忆",
};

const ASS_OP_STYLE_RE = /^(?:op|opening|intro|片头|片头曲|片頭|片頭曲)(?:[-_\s].*|\d*)$/i;
const ASS_ED_STYLE_RE = /^(?:ed|ending|outro|片尾|片尾曲)$/i;

export function segmentSourceLabel(source?: string): string {
  if (!source) return "";
  return SOURCE_LABELS[source.toLowerCase().trim()] ?? source;
}

function sourcePriority(source?: string): number {
  if (!source) return 0;
  return SOURCE_PRIORITY[source.toLowerCase().trim()] ?? 0;
}

function pickRange(a?: SegmentRange | null, b?: SegmentRange | null): SegmentRange | null {
  if (!a) return b ? { ...b } : null;
  if (!b) return { ...a };
  const pa = sourcePriority(a.source);
  const pb = sourcePriority(b.source);
  if (pb > pa || (pb === pa && (b.confidence ?? 0) > (a.confidence ?? 0))) {
    return { ...b };
  }
  return { ...a };
}

export function mergeMediaSegments(a?: MediaSegments | null, b?: MediaSegments | null): MediaSegments | null {
  if (!a && !b) return null;
  if (!a) return { ...b! };
  if (!b) return { ...a };
  const chapters: ChapterMark[] =
    (b.chapters?.length ?? 0) > (a.chapters?.length ?? 0) ? [...(b.chapters ?? [])] : [...(a.chapters ?? [])];
  return {
    intro: pickRange(a.intro, b.intro),
    recap: pickRange(a.recap, b.recap),
    outro: pickRange(a.outro, b.outro),
    preview: pickRange(a.preview, b.preview),
    chapters: chapters.length ? chapters : undefined,
    duration: Math.max(a.duration ?? 0, b.duration ?? 0) || undefined,
    episodic: Boolean(a.episodic || b.episodic),
  };
}

function parseAssClock(raw: string): number {
  const parts = raw.trim().split(":");
  if (parts.length !== 3) return NaN;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  const s = Number(parts[2]);
  if (!Number.isFinite(h) || !Number.isFinite(m) || !Number.isFinite(s)) return NaN;
  if (h < 0 || m < 0 || m >= 60 || s < 0 || s >= 60) return NaN;
  return h * 3600 + m * 60 + s;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function clusterSpans(spans: Array<{ start: number; end: number }>, label: string): SegmentRange | null {
  if (spans.length < 3) return null;
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  const first = sorted[0].start;
  let last = sorted[0].end;
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].end > last) last = sorted[i].end;
  }
  const total = last - first;
  if (total < 25 || total > 185) return null;
  return { start: round2(first), end: round2(last), source: "ass", confidence: 0.86, label };
}

/** Infers OP/ED lyric intervals from loaded ASS/SSA subtitle text on the client. */
export function inferSegmentsFromAssText(content: string, duration = 0): MediaSegments | null {
  if (!content || !content.includes("[Events]")) return null;
  let inEvents = false;
  let styleIdx = 3;
  let actorIdx = 4;
  let startIdx = 1;
  let endIdx = 2;
  const opSpans: Array<{ start: number; end: number }> = [];
  const edSpans: Array<{ start: number; end: number }> = [];
  const maxOpenEnd = duration > 0 ? Math.max(540, duration * 0.45) : 540;

  for (const rawLine of content.replace(/\r\n?/g, "\n").split("\n")) {
    const line = rawLine.trim();
    if (line.startsWith("[") && line.endsWith("]")) {
      inEvents = line.toLowerCase() === "[events]";
      continue;
    }
    if (!inEvents) continue;
    if (line.startsWith("Format:")) {
      const cols = line.slice(7).split(",");
      cols.forEach((c, i) => {
        const key = c.trim().toLowerCase();
        if (key === "start") startIdx = i;
        else if (key === "end") endIdx = i;
        else if (key === "style") styleIdx = i;
        else if (key === "name" || key === "actor") actorIdx = i;
      });
      continue;
    }
    if (!line.startsWith("Dialogue:")) continue;
    const fields = line.slice(9).trim().split(",", 10);
    const need = Math.max(styleIdx, actorIdx, startIdx, endIdx);
    if (fields.length <= need) continue;
    const st = parseAssClock(fields[startIdx]);
    const et = parseAssClock(fields[endIdx]);
    if (!Number.isFinite(st) || !Number.isFinite(et) || et <= st) continue;
    const style = fields[styleIdx].trim();
    const actor = fields[actorIdx].trim();
    if ((ASS_OP_STYLE_RE.test(style) || ASS_OP_STYLE_RE.test(actor)) && st < maxOpenEnd) {
      opSpans.push({ start: st, end: et });
    } else if ((ASS_ED_STYLE_RE.test(style) || ASS_ED_STYLE_RE.test(actor)) && duration > 300 && st >= duration * 0.55) {
      edSpans.push({ start: st, end: et });
    }
  }
  const intro = clusterSpans(opSpans, "OP");
  const outro = clusterSpans(edSpans, "ED");
  if (!intro && !outro) return null;
  return { intro, outro, episodic: true };
}

export interface IntroPillState {
  show: boolean;
  target: number;
  label: string;
  exact: boolean;
  sourceLabel?: string;
}

export interface OutroPillState {
  show: boolean;
  mode: "next" | "post_credits";
  target?: number;
  label: string;
  exact: boolean;
}

export interface IntroOutroResolution {
  introPill: IntroPillState | null;
  outroPill: OutroPillState | null;
  shouldAutoSkipIntro: boolean;
}

export interface ResolveIntroOutroInput {
  canSkipIntro: boolean;
  locked: boolean;
  phaseReady: boolean;
  time: number;
  duration: number;
  introSkipped: boolean;
  userSeekedIntoIntro: boolean;
  autoSkipIntro: boolean;
  introSecs: number;
  outroSecs: number;
  hasNext: boolean;
  suggestion: { intro: number; outro: number } | null;
  segments?: MediaSegments | null;
}

export function resolveIntroOutroAction(input: ResolveIntroOutroInput): IntroOutroResolution {
  const {
    canSkipIntro,
    locked,
    phaseReady,
    time,
    duration,
    introSkipped,
    userSeekedIntoIntro,
    autoSkipIntro,
    introSecs,
    outroSecs,
    hasNext,
    suggestion,
    segments,
  } = input;

  if (!canSkipIntro || locked || duration <= 600) {
    return { introPill: null, outroPill: null, shouldAutoSkipIntro: false };
  }

  let introPill: IntroPillState | null = null;
  const verifiedIntro = segments?.intro && segments.intro.end > segments.intro.start + 8 ? segments.intro : null;

  if (phaseReady && !introSkipped) {
    if (verifiedIntro) {
      const show = time >= Math.max(1.2, verifiedIntro.start - 0.5) && time < verifiedIntro.end - 1.5;
      if (show) {
        introPill = {
          show: true,
          target: Math.min(duration - 5, verifiedIntro.end),
          label: `跳过片头 · ${formatClock(verifiedIntro.end)}`,
          exact: true,
          sourceLabel: segmentSourceLabel(verifiedIntro.source),
        };
      }
    } else if (time >= 2 && time < Math.min(150, introSecs + 45)) {
      const learned = Boolean(suggestion?.intro && time < suggestion.intro);
      const target = Math.min(duration - 5, learned ? suggestion!.intro : time + introSecs);
      introPill = {
        show: true,
        target,
        label: learned ? `跳到 ${formatClock(suggestion!.intro)}` : `跳过片头 +${introSecs}s`,
        exact: learned,
        sourceLabel: learned ? "跨集记忆" : undefined,
      };
    }
  }

  let outroPill: OutroPillState | null = null;
  const verifiedOutro = segments?.outro && segments.outro.start > 60 ? segments.outro : null;
  if (phaseReady) {
    if (verifiedOutro && time >= verifiedOutro.start) {
      const hasPreviewAtEnd = Boolean(segments?.preview && segments.preview.start <= verifiedOutro.end + 5);
      const hasPostCredits =
        verifiedOutro.end > verifiedOutro.start + 15 &&
        duration - verifiedOutro.end >= 35 &&
        !hasPreviewAtEnd &&
        time < verifiedOutro.end - 1.5;
      if (hasPostCredits) {
        outroPill = {
          show: true,
          mode: "post_credits",
          target: Math.min(duration - 5, verifiedOutro.end),
          label: "跳过片尾曲 · 看彩蛋",
          exact: true,
        };
      } else if (hasNext) {
        outroPill = {
          show: true,
          mode: "next",
          label: "跳过片尾 · 下一集",
          exact: true,
        };
      }
    } else if (hasNext && suggestion?.outro && !outroSecs && time > duration - suggestion.outro) {
      outroPill = {
        show: true,
        mode: "next",
        label: "跳过片尾 · 下一集",
        exact: false,
      };
    }
  }

  const shouldAutoSkipIntro = Boolean(autoSkipIntro && introPill?.show && introPill.exact && !introSkipped && !userSeekedIntoIntro);
  return { introPill, outroPill, shouldAutoSkipIntro };
}

export function buildHighlightRanges(
  duration: number,
  segments?: MediaSegments | null,
): Array<{ start: number; end: number; kind: "intro" | "outro" }> {
  if (duration <= 180 || !segments) return [];
  const out: Array<{ start: number; end: number; kind: "intro" | "outro" }> = [];
  if (segments.intro && segments.intro.end > segments.intro.start + 8 && segments.intro.start < duration * 0.5) {
    out.push({ start: segments.intro.start, end: Math.min(duration, segments.intro.end), kind: "intro" });
  }
  if (segments.outro && segments.outro.end > segments.outro.start + 8 && segments.outro.start > 60) {
    out.push({ start: segments.outro.start, end: Math.min(duration, segments.outro.end), kind: "outro" });
  }
  return out;
}
