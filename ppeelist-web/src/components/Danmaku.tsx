import {
  ChatTextIcon,
  CheckIcon,
  FileArrowUpIcon,
  MagnifyingGlassIcon,
  MinusIcon,
  PaperPlaneTiltIcon,
  PlusIcon,
  XIcon,
} from "@phosphor-icons/react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { DanmakuAnime, DanmakuComment, DanmakuMatch } from "../api/danmaku";
import { danmakuScrollPinnedOverlap, prepareDanmaku, type RenderDanmaku } from "../lib/danmaku";
import { spring } from "../lib/motion";
import type { DanmakuArea, DanmakuDensity, DanmakuFontSize, DanmakuPrefs, DanmakuSpeed } from "../lib/playerPrefs";

const FONT_PX: Record<DanmakuFontSize, number> = { sm: 18, md: 22, lg: 26 };
const SCROLL_DURATION_S: Record<DanmakuSpeed, number> = { slow: 11.5, normal: 8.5, fast: 6.0 };
const STATIC_DURATION_S = 3.8;
const MAX_SPRITES = 400;

interface ActiveSprite {
  item: RenderDanmaku;
  bitmap: HTMLCanvasElement;
  w: number;
  h: number;
  track: number;
  startSec: number;
  durationSec: number;
  centered?: boolean;
  y: number;
}

function makeSprite(item: RenderDanmaku, fontPx: number, dpr: number): { canvas: HTMLCanvasElement; w: number; h: number } {
  const label = item.repeatCount > 1 ? `${item.text} ×${item.repeatCount}` : item.text;
  const padX = item.self ? 10 : 4;
  const padY = item.self ? 5 : 3;
  const font = `600 ${fontPx}px "Geist", -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif`;

  const c = document.createElement("canvas");
  const ctx = c.getContext("2d");
  if (!ctx) return { canvas: c, w: 0, h: 0 };
  ctx.font = font;
  const textW = Math.ceil(ctx.measureText(label).width);
  const w = textW + padX * 2;
  const h = Math.ceil(fontPx * 1.32) + padY * 2;

  c.width = Math.max(1, Math.ceil(w * dpr));
  c.height = Math.max(1, Math.ceil(h * dpr));
  ctx.scale(dpr, dpr);
  ctx.font = font;
  ctx.textBaseline = "middle";

  if (item.self) {
    ctx.fillStyle = "rgba(12, 13, 16, 0.56)";
    ctx.strokeStyle = "#c4ec5c";
    ctx.lineWidth = 1.5;
    const r = h / 2;
    ctx.beginPath();
    ctx.roundRect(1, 1, w - 2, h - 2, r);
    ctx.fill();
    ctx.stroke();
  }

  ctx.lineJoin = "round";
  ctx.lineWidth = Math.max(2.4, fontPx * 0.13);
  ctx.strokeStyle = "rgba(0, 0, 0, 0.82)";
  ctx.strokeText(label, padX, h / 2);
  ctx.fillStyle = item.colorHex;
  ctx.fillText(label, padX, h / 2);
  return { canvas: c, w, h };
}

/**
 * 60fps HiDPI Canvas 2D danmaku renderer synchronized with HTMLVideoElement.
 */
export function DanmakuLayer({ video, comments, prefs, delay }: {
  video: HTMLVideoElement | null;
  comments: DanmakuComment[];
  prefs: DanmakuPrefs;
  delay: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const reduced = useReducedMotion();
  const prepared = useMemo(() => prepareDanmaku(comments, prefs), [comments, prefs]);
  const preparedRef = useRef<RenderDanmaku[]>(prepared);
  preparedRef.current = prepared;
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const delayRef = useRef(delay);
  delayRef.current = delay;
  const drawFrameRef = useRef<(() => void) | null>(null);
  const reIndexRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !video || !prefs.enabled) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let cssW = canvas.clientWidth || 640;
    let cssH = canvas.clientHeight || 360;
    let dpr = Math.min(2, window.devicePixelRatio || 1);

    let active: ActiveSprite[] = [];
    let scrollTracks: Array<ActiveSprite | null> = [];
    let topTracks: Array<number> = [];
    let bottomTracks: Array<number> = [];
    let nextIdx = 0;

    const findStartIndex = (targetTime: number) => {
      const list = preparedRef.current;
      let lo = 0;
      let hi = list.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (list[mid].t + delayRef.current < targetTime) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };

    const resetAt = (sec: number) => {
      active = [];
      scrollTracks = [];
      topTracks = [];
      bottomTracks = [];
      nextIdx = findStartIndex(Math.max(0, sec - 0.15));
    };

    const sprites = new Map<string, { canvas: HTMLCanvasElement; w: number; h: number }>();
    const getSprite = (item: RenderDanmaku, fontPx: number) => {
      const key = `${fontPx}|${item.colorHex}|${item.self ? 1 : 0}|${item.repeatCount}|${item.text}`;
      let hit = sprites.get(key);
      if (hit) {
        sprites.delete(key);
        sprites.set(key, hit);
        return hit;
      }
      hit = makeSprite(item, fontPx, dpr);
      if (sprites.size >= MAX_SPRITES) {
        const oldest = sprites.keys().next().value;
        if (oldest !== undefined) sprites.delete(oldest);
      }
      sprites.set(key, hit);
      return hit;
    };

    const computeBounds = (p: DanmakuPrefs) => {
      const miniScreen = Math.min(cssW, cssH) < 260;
      const compactScreen = Math.min(cssW, cssH) < 440;
      const fontPx = miniScreen
        ? Math.max(12, Math.round(FONT_PX[p.fontSize] * 0.64))
        : compactScreen
          ? Math.max(15, Math.round(FONT_PX[p.fontSize] * 0.82))
          : FONT_PX[p.fontSize];
      const lineH = Math.ceil(fontPx * (miniScreen ? 1.38 : 1.48));

      // Keep danmaku aligned to the rendered video frame on letterboxed screens
      // (such as 4:3 iPad web-fullscreen, portrait phone, or 2.39:1 scope films)
      // so comments never float in empty top space or obscure top header controls.
      let topPad = miniScreen ? 8 : 14;
      let frameBottom = cssH;
      const vw = video.videoWidth || 0;
      const vh = video.videoHeight || 0;
      const isCover = video.classList.contains("object-cover");
      if (!isCover && vw > 0 && vh > 0 && cssW > 0 && cssH > 0) {
        const renderedH = cssW * (vh / vw);
        if (renderedH < cssH - 20) {
          const letterboxTop = (cssH - renderedH) / 2;
          frameBottom = Math.min(cssH, Math.ceil(letterboxTop + renderedH));
          if (!miniScreen && letterboxTop > cssH * 0.22) {
            topPad = Math.max(64, Math.floor(letterboxTop - lineH * 1.5));
          } else if (letterboxTop > (miniScreen ? 8 : 14)) {
            topPad = Math.floor(letterboxTop) + (miniScreen ? 6 : 10);
          }
        }
      }

      const activeH = Math.max(lineH * 2, frameBottom - topPad);
      const bottomReserve = p.avoidSubtitles
        ? (miniScreen ? Math.max(22, activeH * 0.22) : Math.max(16, activeH * 0.16))
        : (miniScreen ? 8 : 14);
      const maxBottom = Math.max(topPad + lineH, frameBottom - bottomReserve);
      const minTracksH = compactScreen && cssH > cssW ? lineH * 3 : lineH;
      const areaMaxY = Math.min(maxBottom, Math.max(topPad + minTracksH, topPad + activeH * p.area));
      const trackCount = Math.max(1, Math.floor((areaMaxY - topPad) / lineH));
      return { fontPx, lineH, topPad, maxBottom, trackCount };
    };

    const reanchorActive = () => {
      if (!active.length) return;
      const b = computeBounds(prefsRef.current);
      const nowSec = video.currentTime || 0;
      scrollTracks = [];
      topTracks = [];
      bottomTracks = [];
      const kept: ActiveSprite[] = [];
      for (const sp of active) {
        const slot = sp.track % b.trackCount;
        if (!sp.centered) {
          const prev = scrollTracks[slot];
          if (prev) {
            const ePrev = Math.max(0, nowSec - prev.startSec);
            const eCur = Math.max(0, nowSec - sp.startSec);
            const xPrev = cssW - (cssW + prev.w) * (ePrev / prev.durationSec);
            const xCur = cssW - (cssW + sp.w) * (eCur / sp.durationSec);
            if (xCur < xPrev + prev.w + 18 && xCur + sp.w + 18 > xPrev) continue;
          }
          scrollTracks[slot] = sp;
        }
        sp.track = slot;
        sp.y = sp.item.m === 4
          ? Math.max(b.topPad, b.maxBottom - (slot + 1) * b.lineH)
          : b.topPad + slot * b.lineH;
        if (sp.centered) {
          const endAt = sp.startSec + sp.durationSec;
          if (sp.item.m === 4) {
            bottomTracks[slot] = Math.max(bottomTracks[slot] ?? -1, endAt);
          } else {
            topTracks[slot] = Math.max(topTracks[slot] ?? -1, endAt);
          }
        }
        kept.push(sp);
      }
      active = kept;
    };

    let rafWin: Window = canvas.ownerDocument?.defaultView ?? window;
    let rafId = 0;
    let running = false;

    const cancelRaf = () => {
      if (rafId) {
        rafWin.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const scheduleRaf = () => {
      const nextWin = canvas.ownerDocument?.defaultView ?? window;
      if (rafId && rafWin !== nextWin) {
        rafWin.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      rafWin = nextWin;
      rafId = rafWin.requestAnimationFrame(tick);
    };

    const resize = () => {
      const nextWin = canvas.ownerDocument?.defaultView ?? window;
      const nextDpr = Math.min(2, nextWin.devicePixelRatio || 1);
      if (nextDpr !== dpr) {
        dpr = nextDpr;
        sprites.clear();
      }
      const nextW = canvas.clientWidth || 640;
      const nextH = canvas.clientHeight || 360;
      const sizeChanged = nextW !== cssW || nextH !== cssH;
      cssW = nextW;
      cssH = nextH;
      canvas.width = Math.max(1, Math.floor(cssW * dpr));
      canvas.height = Math.max(1, Math.floor(cssH * dpr));
      if (sizeChanged) reanchorActive();
      if (nextWin !== rafWin && running && !reduced) {
        scheduleRaf();
      }
      // Immediately repaint after canvas buffer reset so paused danmaku never vanish on fullscreen/resize.
      drawFrameRef.current?.();
    };
    const onMetadataLayout = () => {
      reanchorActive();
      drawFrameRef.current?.();
    };
    resize();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    observer?.observe(canvas);
    video.addEventListener("loadedmetadata", onMetadataLayout);

    resetAt(video.currentTime || 0);

    const onSeeked = () => {
      resetAt(video.currentTime || 0);
      drawFrame();
    };
    video.addEventListener("seeked", onSeeked);

    const spawn = (item: RenderDanmaku, nowSec: number, p: DanmakuPrefs) => {
      const { fontPx, lineH, topPad, maxBottom, trackCount } = computeBounds(p);

      const sp = getSprite(item, fontPx);
      if (sp.w <= 0) return;

      const rate = Math.max(0.5, video.playbackRate || 1);
      if (item.m === 5 || item.m === 4) {
        const pool = item.m === 5 ? topTracks : bottomTracks;
        const staticDur = STATIC_DURATION_S * rate;
        let slot = -1;
        let fallbackPinnedFree = -1;
        for (let i = 0; i < trackCount; i++) {
          if ((pool[i] ?? -1) > nowSec) continue;
          if (fallbackPinnedFree < 0) fallbackPinnedFree = i;
          const candY = item.m === 5
            ? topPad + i * lineH
            : Math.max(topPad, maxBottom - (i + 1) * lineH);
          const hitsScroll = active.some(node =>
            !node.centered
            && Math.abs(node.y - candY) < lineH * 0.85
            && danmakuScrollPinnedOverlap({
              stageW: cssW,
              pinnedW: sp.w,
              pinnedStart: nowSec,
              pinnedEnd: nowSec + staticDur,
              scrollW: node.w,
              scrollStart: node.startSec,
              scrollDur: node.durationSec,
              fromSec: nowSec,
            }),
          );
          if (!hitsScroll) {
            slot = i;
            break;
          }
        }
        if (slot < 0) {
          if (fallbackPinnedFree >= 0) {
            slot = fallbackPinnedFree;
          } else if (item.self) {
            slot = 0;
          } else {
            return;
          }
        }
        pool[slot] = nowSec + staticDur;
        const y = item.m === 5
          ? topPad + slot * lineH
          : Math.max(topPad, maxBottom - (slot + 1) * lineH);
        active.push({
          item,
          bitmap: sp.canvas,
          w: sp.w,
          h: sp.h,
          track: slot,
          startSec: nowSec,
          durationSec: staticDur,
          centered: true,
          y,
        });
        return;
      }

      // Because elapsed is measured in video media seconds (which already advance at `rate`),
      // multiplying by `rate` keeps wall-clock crossing speed constant and readable at 1.5x/2x/3x.
      const dur = SCROLL_DURATION_S[p.speed] * rate;
      const speedNew = (cssW + sp.w) / dur;
      let slot = -1;
      let scrollOnlyFallback = -1;
      for (let i = 0; i < trackCount; i++) {
        const occ = scrollTracks[i];
        let scrollFree = false;
        if (!occ) {
          scrollFree = true;
        } else {
          const elapsed = nowSec - occ.startSec;
          if (elapsed >= occ.durationSec) {
            scrollFree = true;
          } else {
            const occSpeed = (cssW + occ.w) / occ.durationSec;
            const occLeft = cssW - occSpeed * elapsed;
            const occRight = occLeft + occ.w;
            // Must have cleared the right edge with margin, and if faster, must not catch up before exit
            if (occRight + 24 <= cssW) {
              const timeToExit = occRight / occSpeed;
              const newAtExit = cssW - speedNew * timeToExit;
              if (newAtExit >= 18) {
                scrollFree = true;
              }
            }
          }
        }
        if (!scrollFree) continue;
        if (scrollOnlyFallback < 0) scrollOnlyFallback = i;
        const candY = topPad + i * lineH;
        const hitsPinned = active.some(node =>
          !!node.centered
          && Math.abs(node.y - candY) < lineH * 0.85
          && danmakuScrollPinnedOverlap({
            stageW: cssW,
            pinnedW: node.w,
            pinnedStart: node.startSec,
            pinnedEnd: node.startSec + node.durationSec,
            scrollW: sp.w,
            scrollStart: nowSec,
            scrollDur: dur,
            fromSec: nowSec,
          }),
        );
        if (!hitsPinned) {
          slot = i;
          break;
        }
      }
      if (slot < 0) {
        if (!item.self) return;
        slot = scrollOnlyFallback >= 0 ? scrollOnlyFallback : Math.floor(Math.random() * trackCount);
      }
      const node: ActiveSprite = {
        item,
        bitmap: sp.canvas,
        w: sp.w,
        h: sp.h,
        track: slot,
        startSec: nowSec,
        durationSec: dur,
        y: topPad + slot * lineH,
      };
      scrollTracks[slot] = node;
      active.push(node);
    };

    const drawFrame = () => {
      const p = prefsRef.current;
      const nowSec = video.currentTime || 0;
      const list = preparedRef.current;
      const d = delayRef.current;

      // If time jumped backward or far forward without seeked event
      if (nextIdx > 0 && list[nextIdx - 1] && list[nextIdx - 1].t + d > nowSec + 1.5) {
        resetAt(nowSec);
      }

      while (nextIdx < list.length) {
        const item = list[nextIdx];
        const fireAt = item.t + d;
        if (fireAt > nowSec) break;
        if (nowSec - fireAt <= 1.2) {
          spawn(item, fireAt, p);
        }
        nextIdx += 1;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);
      ctx.globalAlpha = p.opacity;

      const kept: ActiveSprite[] = [];
      for (const node of active) {
        const elapsed = nowSec - node.startSec;
        if (elapsed < 0 || elapsed >= node.durationSec) continue;
        const x = node.centered
          ? (cssW - node.w) / 2
          : cssW - (cssW + node.w) * (elapsed / node.durationSec);
        if (x + node.w < -10 || x > cssW + 10) continue;
        ctx.drawImage(node.bitmap, x, node.y, node.w, node.h);
        kept.push(node);
      }
      active = kept;
    };

    const tick = () => {
      rafId = 0;
      drawFrame();
      if (!video.paused && !video.ended && !reduced) {
        scheduleRaf();
      } else {
        running = false;
      }
    };

    const startLoop = () => {
      if (running || reduced) return;
      running = true;
      scheduleRaf();
    };

    const onPlay = () => startLoop();
    const onPause = () => {
      cancelRaf();
      running = false;
      drawFrame();
    };
    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onPause);
    video.addEventListener("ended", onPause);

    drawFrameRef.current = drawFrame;
    reIndexRef.current = () => {
      resetAt(video.currentTime || 0);
      drawFrame();
    };

    drawFrame();
    if (!video.paused && !video.ended) startLoop();

    return () => {
      drawFrameRef.current = null;
      reIndexRef.current = null;
      cancelRaf();
      observer?.disconnect();
      video.removeEventListener("loadedmetadata", onMetadataLayout);
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("ended", onPause);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };
  }, [video, prefs.enabled, prefs.fontSize, prefs.speed, prefs.area, prefs.avoidSubtitles, reduced]);

  useEffect(() => {
    preparedRef.current = prepared;
    reIndexRef.current?.();
  }, [prepared]);

  useEffect(() => {
    reIndexRef.current?.();
  }, [delay]);

  useEffect(() => {
    drawFrameRef.current?.();
  }, [prefs.opacity]);

  if (!prefs.enabled) return null;
  return <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 z-[1] size-full" aria-hidden />;
}

const SEND_COLORS = [
  { hex: "#ffffff", int: 0xffffff, label: "白色" },
  { hex: "#c4ec5c", int: 0xc4ec5c, label: "荧光绿" },
  { hex: "#ffd166", int: 0xffd166, label: "琥珀金" },
  { hex: "#7dd3fc", int: 0x7dd3fc, label: "天蓝" },
  { hex: "#ff8a7e", int: 0xff8a7e, label: "珊瑚红" },
  { hex: "#6ee7b7", int: 0x6ee7b7, label: "薄荷绿" },
] as const;

/** Compact inline danmaku composer for the Bilibili bottom bar (and mobile sheet). */
export function DanmakuSendBox({ disabled, onSend, compact = false }: {
  disabled?: boolean;
  onSend: (req: { text: string; m: 1 | 4 | 5; c: number }) => Promise<boolean>;
  compact?: boolean;
}) {
  const [text, setText] = useState("");
  const [mode, setMode] = useState<1 | 4 | 5>(1);
  const [color, setColor] = useState<number>(0xffffff);
  const [styleOpen, setStyleOpen] = useState(false);
  const [sending, setSending] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = text.trim();
    if (!clean || sending || disabled) return;
    setSending(true);
    try {
      const ok = await onSend({ text: clean, m: mode, c: color });
      if (ok) setText("");
    } finally {
      setSending(false);
    }
  };

  return (
    <form
      onSubmit={e => void submit(e)}
      onKeyDown={e => e.stopPropagation()}
      onKeyUp={e => e.stopPropagation()}
      className={`relative flex items-center gap-1 rounded-full bg-white/10 pl-1.5 pr-1 ring-1 ring-inset ring-white/12 ${compact ? "h-10 w-full" : "danmaku-inline-box hidden h-8 w-44 xl:w-52"}`}
    >
      <button
        type="button"
        aria-label="弹幕样式"
        onClick={() => setStyleOpen(v => !v)}
        className="grid size-6 shrink-0 place-items-center rounded-full hover:bg-white/12"
      >
        <span
          className="size-3 rounded-full ring-1 ring-white/40"
          style={{ backgroundColor: "#" + color.toString(16).padStart(6, "0") }}
        />
      </button>
      <input
        type="text"
        value={text}
        maxLength={100}
        disabled={disabled || sending}
        aria-label="发送弹幕"
        placeholder={disabled ? "当前模式不可发弹幕" : "发条弹幕一起看…"}
        onChange={e => setText(e.target.value)}
        className="min-w-0 flex-1 bg-transparent text-[12px] text-white placeholder:text-white/45 outline-none"
      />
      <button
        type="submit"
        disabled={!text.trim() || sending || disabled}
        aria-label="发送"
        className="grid size-6 shrink-0 place-items-center rounded-full bg-accent text-accent-ink transition-opacity disabled:opacity-35"
      >
        <PaperPlaneTiltIcon size={12} weight="fill" />
      </button>

      {styleOpen && (
        <div
          className="absolute bottom-10 left-0 z-10 w-52 rounded-[12px] bg-[#141518]/96 p-2.5 text-white backdrop-blur-2xl"
          style={{ boxShadow: "inset 0 1px 0 rgb(255 255 255 / 0.14), inset 0 0 0 1px rgb(255 255 255 / 0.1), 0 18px 40px -10px rgb(0 0 0 / 0.75)" }}
        >
          <p className="mb-1.5 text-[11px] text-white/50">弹幕位置</p>
          <div className="grid grid-cols-3 gap-1">
            {([[1, "滚动"], [5, "顶部"], [4, "底部"]] as const).map(([mVal, mLabel]) => (
              <button
                key={mVal}
                type="button"
                onClick={() => setMode(mVal)}
                className={`rounded-[7px] py-1 text-[11.5px] transition-colors ${mode === mVal ? "bg-accent font-medium text-accent-ink" : "bg-white/8 text-white/80 hover:bg-white/15"}`}
              >
                {mLabel}
              </button>
            ))}
          </div>
          <p className="mb-1.5 mt-2.5 text-[11px] text-white/50">弹幕颜色</p>
          <div className="flex items-center justify-between gap-1">
            {SEND_COLORS.map(c => (
              <button
                key={c.int}
                type="button"
                aria-label={c.label}
                onClick={() => { setColor(c.int); setStyleOpen(false); }}
                className={`size-5 rounded-full transition-transform ${color === c.int ? "scale-115 ring-2 ring-white ring-offset-1 ring-offset-[#141518]" : "hover:scale-110"}`}
                style={{ backgroundColor: c.hex }}
              />
            ))}
          </div>
        </div>
      )}
    </form>
  );
}

function formatDanmakuSource(src?: string): string {
  if (!src) return "";
  if (src.includes("+")) {
    return src.split("+").map(part => formatDanmakuSource(part.trim())).filter(Boolean).join(" + ");
  }
  switch (src) {
    case "bili": return "B站";
    case "bili_ugc":
    case "bili_bv": return "B站视频";
    case "renren": return "人人美剧";
    case "iqiyi": return "爱奇艺";
    case "tencent": return "腾讯视频";
    case "dandan":
    case "dandan_mirror": return "弹弹play";
    case "custom":
    case "local_api": return "聚合源";
    case "local": return "本地文件";
    case "room": return "家庭弹幕";
    case "shield": return "护体弹幕";
    default: return src;
  }
}

/** Bottom-bar Danmaku toggle + rich settings & source-matching popover / mobile sheet. */
export function DanmakuMenu({
  open,
  onOpen,
  prefs,
  onPrefs,
  delay,
  onDelay,
  count,
  matched,
  privateMode,
  loading,
  mobileSheet,
  horrorMode = false,
  highEnergyCount = 0,
  onSearch,
  onSelectEpisode,
  onImportLocal,
}: {
  open: boolean;
  onOpen: (v: boolean) => void;
  prefs: DanmakuPrefs;
  onPrefs: (next: DanmakuPrefs) => void;
  delay: number;
  onDelay: (next: number) => void;
  count: number;
  matched: DanmakuMatch | null;
  privateMode: boolean;
  loading: boolean;
  mobileSheet: boolean;
  horrorMode?: boolean;
  highEnergyCount?: number;
  onSearch: (q: string) => Promise<DanmakuAnime[]>;
  onSelectEpisode: (key: string | string[]) => Promise<void>;
  onImportLocal: (file: File) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [animes, setAnimes] = useState<DanmakuAnime[]>([]);
  const [pickedKeys, setPickedKeys] = useState<string[]>([]);
  const [searchErr, setSearchErr] = useState("");
  const [wordDraft, setWordDraft] = useState("");

  const togglePickedKey = (key: string) => {
    setPickedKeys(prev => {
      if (prev.includes(key)) return prev.filter(k => k !== key);
      if (prev.length >= 4) return [...prev.slice(1), key];
      return [...prev, key];
    });
  };

  const runSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setSearching(true);
    setSearchErr("");
    try {
      const raw = await onSearch(query.trim());
      const list = Array.isArray(raw) ? raw : [];
      setAnimes(list);
      if (!list.length) setSearchErr("未找到匹配弹幕，可尝试更换片名或粘贴 B站 BV/ep 链接");
    } catch {
      setSearchErr("搜索弹幕失败，请稍后再试");
    } finally {
      setSearching(false);
    }
  };

  const sourceLabel = loading
    ? "正在匹配弹幕…"
    : matched?.anime
      ? `${matched.anime}${matched.episode_title ? " · " + matched.episode_title : ""}`
      : count > 0
        ? "本地 / 家庭弹幕"
        : privateMode
          ? "私密模式已禁用外网弹幕"
          : "暂未匹配到在线弹幕";

  const body = (
    <div
      className="space-y-2.5 text-[12.5px] text-white"
      onKeyDown={e => e.stopPropagation()}
      onKeyUp={e => e.stopPropagation()}
    >
      {/* Source status + quick actions */}
      <div className="rounded-[11px] bg-white/[0.06] p-2.5 ring-1 ring-inset ring-white/8">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate text-[12.5px] font-medium text-white">{sourceLabel}</p>
            <p className="mt-0.5 font-mono text-[11px] text-white/50 tabular">
              {count > 0
                ? `${matched?.source ? `${formatDanmakuSource(matched.source)} · ` : ""}已加载 ${count.toLocaleString()} 条弹幕`
                : "可手动搜剧或导入 XML/JSON"}
            </p>
            {count === 0 && !loading && !privateMode && !searchOpen && (
              <button
                type="button"
                onClick={() => {
                  setSearchOpen(true);
                  if (animes.length === 0) void runSearch();
                }}
                className="mt-1.5 inline-flex items-center gap-1 rounded-[7px] bg-white/10 px-2 py-0.5 text-[11px] text-accent hover:bg-white/16"
              >
                <MagnifyingGlassIcon size={11} />
                搜全网 / B站解说弹幕
              </button>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {!privateMode && (
              <button
                type="button"
                onClick={() => {
                  const next = !searchOpen;
                  setSearchOpen(next);
                  if (next && animes.length === 0) void runSearch();
                }}
                className={`rounded-[8px] px-2 py-1 text-[11.5px] font-medium transition-colors ${searchOpen ? "bg-accent text-accent-ink" : "bg-white/10 text-white/85 hover:bg-white/18"}`}
              >
                换源
              </button>
            )}
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="grid size-7 place-items-center rounded-[8px] bg-white/10 text-white/85 hover:bg-white/18"
              title="导入本地 XML / JSON 弹幕"
              aria-label="导入本地弹幕"
            >
              <FileArrowUpIcon size={14} />
            </button>
          </div>
        </div>

        {searchOpen && !privateMode && (
          <div className="mt-2.5 space-y-2 border-t border-white/10 pt-2.5">
            <form onSubmit={e => void runSearch(e)} className="flex gap-1.5">
              <input
                type="text"
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder="片名或 B站 BV / ep / ss 链接"
                className="min-w-0 flex-1 rounded-[8px] bg-white/10 px-2.5 py-1.5 text-[12px] text-white placeholder:text-white/45 outline-none ring-1 ring-inset ring-white/10 focus:ring-accent"
              />
              <button
                type="submit"
                disabled={searching}
                className="inline-flex items-center gap-1 rounded-[8px] bg-accent px-2.5 py-1.5 text-[11.5px] font-medium text-accent-ink disabled:opacity-50"
              >
                <MagnifyingGlassIcon size={12} />{searching ? "搜…" : "搜索"}
              </button>
            </form>
            {searchErr && <p className="text-[11.5px] text-white/60">{searchErr}</p>}
            {animes.length > 0 && (
              <div className="space-y-2">
                <div className="max-h-48 space-y-2 overflow-y-auto pr-0.5">
                  {animes.slice(0, 12).map((anime, aIdx) => (
                    <div key={`${anime.source}-${aIdx}`} className="space-y-1">
                      <p className="truncate text-[11.5px] font-medium text-white/80">
                        <span className="mr-1.5 rounded bg-white/12 px-1.5 py-0.5 font-mono text-[10px] text-accent">
                          {formatDanmakuSource(anime.source)}
                        </span>
                        {anime.title}
                      </p>
                      <div className="flex flex-wrap gap-1">
                        {anime.episodes.slice(0, 200).map(ep => {
                          const picked = pickedKeys.includes(ep.key);
                          const isCurrent = !!matched?.key && matched.key.split("|")[0] === ep.key.split("|")[0];
                          const extra = ep.danmaku_count && ep.danmaku_count > 0
                            ? ` · ${ep.danmaku_count >= 1000 ? `${(ep.danmaku_count / 1000).toFixed(1)}k` : ep.danmaku_count}`
                            : ep.duration_sec && ep.duration_sec >= 60
                              ? ` · ${Math.round(ep.duration_sec / 60)}m`
                              : "";
                          return (
                            <button
                              key={ep.key}
                              type="button"
                              aria-pressed={picked}
                              onClick={() => togglePickedKey(ep.key)}
                              className={`inline-flex max-w-[168px] items-center gap-1 truncate rounded-[7px] px-2 py-1 text-[11px] transition-colors ${picked ? "bg-accent font-medium text-accent-ink" : isCurrent ? "bg-accent/20 text-accent ring-1 ring-inset ring-accent/45" : "bg-white/8 text-white/80 hover:bg-white/16"}`}
                              title={`${ep.title}${extra}`}
                            >
                              {picked && <CheckIcon size={10} weight="bold" className="shrink-0" />}
                              <span className="truncate">{ep.title}{extra}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="flex items-center justify-between gap-2 border-t border-white/10 pt-2">
                  <span className="text-[11px] text-white/55">
                    {pickedKeys.length > 0 ? `已选 ${pickedKeys.length}/4 个源` : "可多选最多 4 个源合并"}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {pickedKeys.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setPickedKeys([])}
                        className="rounded-[7px] px-2 py-1 text-[11px] text-white/65 hover:bg-white/10 hover:text-white"
                      >
                        清空
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={pickedKeys.length === 0 || loading}
                      onClick={() => {
                        const target = pickedKeys.length > 1 ? pickedKeys : pickedKeys[0];
                        if (!target) return;
                        void onSelectEpisode(target);
                        setPickedKeys([]);
                        setSearchOpen(false);
                      }}
                      className="rounded-[7px] bg-accent px-2.5 py-1 text-[11px] font-medium text-accent-ink disabled:opacity-40"
                    >
                      {pickedKeys.length > 1 ? `合并加载 (${pickedKeys.length})` : "加载所选"}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Timeline calibration */}
      <div className="flex items-center justify-between gap-2 px-1">
        <span className="text-white/75">弹幕时间轴</span>
        <span className="flex items-center gap-0.5">
          <button type="button" className="rounded-full px-1.5 py-0.5 font-mono text-[11px] hover:bg-white/12" aria-label="弹幕提前 5 秒" onClick={() => onDelay(delay - 5)}>-5s</button>
          <button type="button" className="grid size-6 place-items-center rounded-full hover:bg-white/12" aria-label="弹幕提前 0.5 秒" onClick={() => onDelay(delay - 0.5)}><MinusIcon size={12} /></button>
          <button type="button" className="w-11 rounded-full py-0.5 text-center font-mono text-[11.5px] tabular hover:bg-white/12" aria-label="弹幕时间复位" onClick={() => onDelay(0)}>
            {delay > 0 ? "+" : ""}{delay.toFixed(1)}s
          </button>
          <button type="button" className="grid size-6 place-items-center rounded-full hover:bg-white/12" aria-label="弹幕推后 0.5 秒" onClick={() => onDelay(delay + 0.5)}><PlusIcon size={12} /></button>
          <button type="button" className="rounded-full px-1.5 py-0.5 font-mono text-[11px] hover:bg-white/12" aria-label="弹幕推后 5 秒" onClick={() => onDelay(delay + 5)}>+5s</button>
        </span>
      </div>

      {/* Area */}
      <div className="flex items-center justify-between gap-2 px-1">
        <span className="text-white/75">显示区域</span>
        <div className="flex rounded-full bg-white/10 p-0.5 text-[11.5px]">
          {([[0.25, "1/4"], [0.5, "半屏"], [0.75, "3/4"], [1, "满屏"]] as [DanmakuArea, string][]).map(([val, label]) => (
            <button key={val} type="button" onClick={() => onPrefs({ ...prefs, area: val })}
              className={`rounded-full px-2 py-0.5 transition-colors ${prefs.area === val ? "bg-accent font-medium text-accent-ink" : "text-white/75 hover:text-white"}`}>
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Opacity */}
      <div className="flex items-center justify-between gap-3 px-1">
        <span className="text-white/75">不透明度</span>
        <div className="flex items-center gap-2">
          <input
            type="range"
            min={0.2}
            max={1}
            step={0.05}
            value={prefs.opacity}
            aria-label="弹幕不透明度"
            onChange={e => onPrefs({ ...prefs, opacity: Number(e.target.value) })}
            className="h-1.5 w-24 accent-[var(--accent)]"
          />
          <span className="w-8 text-right font-mono text-[11px] text-white/60 tabular">{Math.round(prefs.opacity * 100)}%</span>
        </div>
      </div>

      {/* Font size & speed */}
      <div className="grid grid-cols-2 gap-2 px-1">
        <div className="space-y-1">
          <span className="block text-[11px] text-white/55">字号</span>
          <div className="flex rounded-full bg-white/10 p-0.5 text-[11.5px]">
            {([["sm", "小"], ["md", "中"], ["lg", "大"]] as [DanmakuFontSize, string][]).map(([val, label]) => (
              <button key={val} type="button" onClick={() => onPrefs({ ...prefs, fontSize: val })}
                className={`flex-1 rounded-full py-0.5 transition-colors ${prefs.fontSize === val ? "bg-accent font-medium text-accent-ink" : "text-white/75 hover:text-white"}`}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="space-y-1">
          <span className="block text-[11px] text-white/55">弹幕速度</span>
          <div className="flex rounded-full bg-white/10 p-0.5 text-[11.5px]">
            {([["slow", "慢"], ["normal", "标准"], ["fast", "快"]] as [DanmakuSpeed, string][]).map(([val, label]) => (
              <button key={val} type="button" onClick={() => onPrefs({ ...prefs, speed: val })}
                className={`flex-1 rounded-full py-0.5 transition-colors ${prefs.speed === val ? "bg-accent font-medium text-accent-ink" : "text-white/75 hover:text-white"}`}>
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Density */}
      <div className="flex items-center justify-between gap-2 px-1">
        <span className="text-white/75">同屏密度</span>
        <div className="flex rounded-full bg-white/10 p-0.5 text-[11.5px]">
          {([["low", "精简"], ["medium", "适中"], ["high", "热闹"], ["all", "不限"]] as [DanmakuDensity, string][]).map(([val, label]) => (
            <button key={val} type="button" onClick={() => onPrefs({ ...prefs, density: val })}
              className={`rounded-full px-2 py-0.5 transition-colors ${prefs.density === val ? "bg-accent font-medium text-accent-ink" : "text-white/75 hover:text-white"}`}>
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* High-energy warning & protection */}
      <div className={`space-y-1.5 rounded-[10px] border px-2 py-2 ${horrorMode || highEnergyCount > 0 ? "border-[#ff6b57]/35 bg-[#ff6b57]/[0.06]" : "border-white/10 bg-white/[0.03]"}`}>
        <div className="flex items-center justify-between gap-2 px-0.5">
          <span className="text-[12px] font-medium text-white/90">高能预警与护体</span>
          {highEnergyCount > 0 ? (
            <span className="font-mono text-[11px] text-[#ffb347] tabular">已识别 {highEnergyCount} 处高能点</span>
          ) : horrorMode ? (
            <span className="text-[11px] text-[#ff6b57]">恐怖/惊悚保护</span>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {([
            ["highEnergyWarn", "高能预警", prefs.highEnergyWarn],
            ["danmakuShield", "弹幕护体", prefs.danmakuShield],
            ["audioLimiter", "护耳压限", prefs.audioLimiter],
          ] as const).map(([key, label, active]) => (
            <button
              key={key}
              type="button"
              aria-pressed={active}
              onClick={() => onPrefs({ ...prefs, [key]: !active })}
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px] transition-colors ${active ? "bg-[#ff6b57]/20 text-[#ffb347] ring-1 ring-inset ring-[#ff6b57]/45" : "bg-white/8 text-white/75 hover:bg-white/14"}`}
            >
              {active && <CheckIcon size={11} weight="bold" />}
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Anti-clutter switches */}
      <div className="flex flex-wrap gap-1.5 border-t border-white/10 pt-2">
        {([
          ["avoidSubtitles", "防挡字幕", prefs.avoidSubtitles],
          ["mergeRepeats", "合并刷屏", prefs.mergeRepeats],
          ["blockTop", "屏蔽顶部", prefs.blockTop],
          ["blockBottom", "屏蔽底部", prefs.blockBottom],
          ["blockColor", "屏蔽彩色", prefs.blockColor],
        ] as const).map(([key, label, active]) => (
          <button
            key={key}
            type="button"
            aria-pressed={active}
            onClick={() => onPrefs({ ...prefs, [key]: !active })}
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px] transition-colors ${active ? "bg-[#c4ec5c]/18 text-[#c4ec5c] ring-1 ring-inset ring-[#c4ec5c]/35" : "bg-white/8 text-white/75 hover:bg-white/14"}`}
          >
            {active && <CheckIcon size={11} weight="bold" />}
            {label}
          </button>
        ))}
      </div>

      {/* Keyword blocker */}
      <div className="space-y-1.5 border-t border-white/10 pt-2">
        <form
          onSubmit={e => {
            e.preventDefault();
            const w = wordDraft.trim();
            if (!w || prefs.blockWords.includes(w)) return;
            onPrefs({ ...prefs, blockWords: [...prefs.blockWords, w].slice(0, 30) });
            setWordDraft("");
          }}
          className="flex gap-1.5"
        >
          <input
            type="text"
            value={wordDraft}
            onChange={e => setWordDraft(e.target.value)}
            placeholder="添加屏蔽关键词…"
            className="min-w-0 flex-1 rounded-[8px] bg-white/8 px-2.5 py-1 text-[11.5px] text-white placeholder:text-white/40 outline-none"
          />
          <button type="submit" disabled={!wordDraft.trim()} className="rounded-[8px] bg-white/12 px-2.5 py-1 text-[11.5px] text-white/85 hover:bg-white/18 disabled:opacity-40">
            屏蔽
          </button>
        </form>
        {prefs.blockWords.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {prefs.blockWords.map(w => (
              <span key={w} className="inline-flex items-center gap-1 rounded-full bg-white/10 px-2 py-0.5 text-[11px] text-white/80">
                {w}
                <button type="button" aria-label={`移除屏蔽词 ${w}`} onClick={() => onPrefs({ ...prefs, blockWords: prefs.blockWords.filter(x => x !== w) })}>
                  <XIcon size={10} />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      <input
        ref={fileRef}
        type="file"
        accept=".xml,.json"
        className="hidden"
        onChange={e => {
          const f = e.target.files?.[0];
          if (f) onImportLocal(f);
          e.target.value = "";
        }}
      />
    </div>
  );

  return (
    <div className="relative flex items-center">
      <motion.button
        type="button"
        whileTap={{ scale: 0.9 }}
        aria-label={prefs.enabled ? "关闭弹幕" : "开启弹幕"}
        title={prefs.enabled ? "关闭弹幕 (D)" : "开启弹幕 (D)"}
        onClick={() => onPrefs({ ...prefs, enabled: !prefs.enabled })}
        className={`flex h-9 items-center gap-1 whitespace-nowrap rounded-l-full pl-2.5 pr-1.5 text-[12.5px] font-medium transition-colors sm:touch:h-11 ${prefs.enabled ? "text-accent hover:bg-white/12" : "text-white/60 hover:bg-white/12"}`}
      >
        <ChatTextIcon size={17} weight={prefs.enabled ? "fill" : "regular"} />
        <span className="max-sm:hidden">弹</span>
      </motion.button>
      <motion.button
        type="button"
        whileTap={{ scale: 0.9 }}
        aria-label="弹幕设置"
        aria-expanded={open}
        onClick={() => onOpen(!open)}
        className={`flex h-9 items-center rounded-r-full pr-2 pl-1 text-[11px] font-mono tabular transition-colors sm:touch:h-11 ${open ? "bg-white/16 text-white" : "text-white/60 hover:bg-white/12 hover:text-white"}`}
      >
        {count > 0 ? (count > 999 ? `${(count / 1000).toFixed(1)}k` : count) : "···"}
      </motion.button>

      {mobileSheet ? (
        createPortal(
          <AnimatePresence>
            {open && (
              <motion.div
                className="fixed inset-0 z-[70] flex items-end bg-black/50 backdrop-blur-[2px]"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => onOpen(false)}
              >
                <motion.div
                  role="region"
                  aria-label="弹幕设置"
                  className="max-h-[85dvh] w-full overflow-y-auto rounded-t-[22px] bg-[#141518]/96 p-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-white backdrop-blur-xl"
                  style={{ boxShadow: "inset 0 1px 0 rgb(255 255 255 / 0.12)" }}
                  initial={{ y: "100%" }}
                  animate={{ y: 0 }}
                  exit={{ y: "100%" }}
                  transition={spring.snappy}
                  onClick={e => e.stopPropagation()}
                >
                  <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-white/20" aria-hidden />
                  {body}
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body,
        )
      ) : (
        <AnimatePresence>
          {open && (
            <motion.div
              role="region"
              aria-label="弹幕设置"
              className="transport-danmaku absolute bottom-11 right-0 z-[6] max-h-[min(68dvh,calc(100cqh-76px))] w-80 overflow-y-auto overscroll-contain rounded-[14px] bg-[#141518]/94 p-3 backdrop-blur-2xl"
              style={{ boxShadow: "inset 0 1px 0 rgb(255 255 255 / 0.14), inset 0 0 0 1px rgb(255 255 255 / 0.1), 0 24px 54px -12px rgb(0 0 0 / 0.8)", transformOrigin: "100% 100%" }}
              initial={{ opacity: 0, scale: 0.9, y: 6 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.94 }}
              transition={spring.snappy}
            >
              {body}
            </motion.div>
          )}
        </AnimatePresence>
      )}
    </div>
  );
}
