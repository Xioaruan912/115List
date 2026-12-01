import {
  ArrowsClockwiseIcon, CaretLeftIcon, CaretRightIcon, CornersInIcon, CornersOutIcon, EyeIcon, EyeSlashIcon, FastForwardIcon, HeartIcon, PauseIcon, PlayIcon, PlusIcon, RepeatIcon, SkipForwardIcon, StackIcon, TagIcon, TrashIcon, XIcon,
} from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { adultImageSrc } from "../api/adult";
import type { CloudQuality } from "../api/fs";
import { prettyShortTag, shorts, sortShortTags, type ShortItem, type ShortsPlayResp } from "../api/shorts";
import { apiBase } from "../lib/config";
import { formatBytes } from "../lib/format";
import { spring } from "../lib/motion";
import { formatClock } from "../lib/progress";
import { toast } from "../stores/toast";

function pickQuality(qs?: CloudQuality[]): CloudQuality | null {
  if (!qs || qs.length === 0) return null;
  const sorted = [...qs].sort((a, b) => b.height - a.height);
  return sorted.find(q => q.height > 0 && q.height <= 1080) ?? sorted[sorted.length - 1];
}

const FEED_SPEEDS = [1, 1.25, 1.5, 2];

export function ShortsFeed({ items: initialItems, allItems, allTags, startIndex, onClose, onMutate }: {
  items: ShortItem[];
  allItems: ShortItem[];
  allTags: string[];
  startIndex: number;
  onClose: () => void;
  onMutate: () => void;
}) {
  const [playlistItems, setPlaylistItems] = useState<ShortItem[]>(initialItems);
  const [activeTagFeed, setActiveTagFeed] = useState<string>("");
  const items = playlistItems;
  const [index, setIndex] = useState(() => Math.max(0, Math.min(startIndex, initialItems.length - 1)));
  const current = items[index];
  const [loop, setLoop] = useState(true);
  const [cleanMode, setCleanMode] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [landscape, setLandscape] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(true);
  const [blocked, setBlocked] = useState(false);
  const [failed, setFailed] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [hold2x, setHold2x] = useState(false);
  const [heartPop, setHeartPop] = useState(0);
  const [tagDrawer, setTagDrawer] = useState(false);
  const [batchDrawer, setBatchDrawer] = useState(false);
  const [newTag, setNewTag] = useState("");
  const [confirmDel, setConfirmDel] = useState(false);
  const [localStar, setLocalStar] = useState<Record<string, boolean>>({});
  const [localTags, setLocalTags] = useState<Record<string, string[]>>({});
  const [playInfo, setPlayInfo] = useState<ShortsPlayResp | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [dragOffset, setDragOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });

  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<{ destroy: () => void } | null>(null);
  const preloadCache = useRef<Map<string, Promise<ShortsPlayResp>>>(new Map());
  const watchedSentRef = useRef<Set<string>>(new Set());
  const touchRef = useRef<{ x: number; y: number; at: number } | null>(null);
  const tapRef = useRef<{ at: number; timer: number }>({ at: 0, timer: 0 });
  const holdRef = useRef<{ timer: number; active: boolean }>({ timer: 0, active: false });
  const trackRef = useRef<HTMLDivElement>(null);

  const getPlay = useCallback((key: string): Promise<ShortsPlayResp> => {
    let p = preloadCache.current.get(key);
    if (!p) {
      p = shorts.play(key);
      preloadCache.current.set(key, p);
    }
    return p;
  }, []);

  const go = useCallback((delta: number) => {
    setConfirmDel(false);
    setTagDrawer(false);
    setBatchDrawer(false);
    setIndex(cur => {
      const next = cur + delta;
      if (next < 0) return items.length - 1;
      if (next >= items.length) return 0;
      return next;
    });
  }, [items.length]);

  // Load current item's HLS ticket + prewarm next item's ticket in background.
  useEffect(() => {
    if (!current) return;
    let alive = true;
    setPlayInfo(null);
    setWaiting(true);
    setFailed(false);
    setBlocked(false);
    setTime(0);
    setDuration(current.duration || 0);
    getPlay(current.key)
      .then(info => { if (alive) setPlayInfo(info); })
      .catch(() => { if (alive) { setFailed(true); setWaiting(false); } });
    // Prewarm next clip for snappy switching
    const nextItem = items[(index + 1) % items.length];
    if (nextItem && nextItem.key !== current.key) {
      void getPlay(nextItem.key).catch(() => undefined);
    }
    return () => { alive = false; };
  }, [current?.key, reloadKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Attach HLS stream to <video>
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !playInfo) return;
    hlsRef.current?.destroy();
    hlsRef.current = null;
    const q = pickQuality(playInfo.qualities);
    const start = () => {
      v.play().catch((err: unknown) => {
        if (err instanceof DOMException && err.name === "NotAllowedError") {
          setBlocked(true);
          setWaiting(false);
        }
      });
    };
    if (!playInfo.ticket || !q) {
      if (playInfo.origin_url) {
        v.src = `${apiBase}${playInfo.origin_url}`;
        v.load();
        start();
      } else {
        setFailed(true);
        setWaiting(false);
      }
      return;
    }
    const playlist = `${apiBase}/tgvio/hls/${playInfo.ticket}/${encodeURIComponent(q.id)}/index.m3u8`;
    let cancelled = false;
    const native = v.canPlayType("application/vnd.apple.mpegurl") !== "" && /Apple/.test(navigator.vendor);
    if (native) {
      v.src = playlist;
      v.load();
      start();
    } else {
      void import("hls.js").then(({ default: Hls }) => {
        if (cancelled) return;
        if (!Hls.isSupported()) {
          if (v.canPlayType("application/vnd.apple.mpegurl")) { v.src = playlist; v.load(); start(); }
          else { setFailed(true); setWaiting(false); }
          return;
        }
        const hls = new Hls({ maxBufferLength: 30, backBufferLength: 15, fragLoadingMaxRetry: 3 });
        hlsRef.current = hls;
        hls.on(Hls.Events.ERROR, (_e, data) => {
          if (!data.fatal) return;
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
          else { setFailed(true); setWaiting(false); }
        });
        hls.loadSource(playlist);
        hls.attachMedia(v);
        start();
      }).catch(() => { setFailed(true); setWaiting(false); });
    }
    return () => {
      cancelled = true;
      hlsRef.current?.destroy();
      hlsRef.current = null;
    };
  }, [playInfo]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (tagDrawer && e.target instanceof HTMLInputElement) return;
      if (e.key === "Escape") {
        if (tagDrawer) setTagDrawer(false);
        else if (batchDrawer) setBatchDrawer(false);
        else if (landscape) setLandscape(false);
        else onClose();
      } else if (e.key === "ArrowRight" || e.key === "ArrowDown") { e.preventDefault(); go(1); }
      else if (e.key === "ArrowLeft" || e.key === "ArrowUp") { e.preventDefault(); go(-1); }
      else if (e.key === " ") {
        e.preventDefault();
        const v = videoRef.current;
        if (v) { if (v.paused) void v.play(); else v.pause(); }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, onClose, tagDrawer, batchDrawer, landscape]);

  const batchClips = useMemo(() => {
    if (!current?.batch_id) return [];
    return allItems
      .filter(it => it.batch_id === current.batch_id)
      .sort((a, b) => (a.batch_index ?? 0) - (b.batch_index ?? 0));
  }, [allItems, current?.batch_id]);

  if (!current) return null;

  const starred = localStar[current.key] ?? !!current.starred;
  const tags = localTags[current.key] ?? (current.tags ?? []);

  const toggleStar = async (forceOn?: boolean): Promise<void> => {
    const next = forceOn !== undefined ? forceOn : !starred;
    setLocalStar(s => ({ ...s, [current.key]: next }));
    if (next) setHeartPop(Date.now());
    try {
      await shorts.star(current.key, next);
      onMutate();
    } catch (e) {
      setLocalStar(s => ({ ...s, [current.key]: !next }));
      toast.error("收藏更新失败", e);
    }
  };

  const saveTags = async (next: string[]): Promise<void> => {
    setLocalTags(s => ({ ...s, [current.key]: next }));
    try {
      await shorts.tags(current.key, next);
      onMutate();
    } catch (e) {
      toast.error("保存标签失败", e);
    }
  };

  const deleteCurrent = async (): Promise<void> => {
    if (!confirmDel) { setConfirmDel(true); return; }
    try {
      await shorts.remove(current.key);
      preloadCache.current.delete(current.key);
      toast.success("已删除短视频");
      onMutate();
      if (items.length <= 1) onClose();
      else go(1);
    } catch (e) {
      toast.error("删除失败", e);
    } finally {
      setConfirmDel(false);
    }
  };

  const togglePlay = (): void => {
    const v = videoRef.current;
    if (!v) return;
    if (blocked) { setBlocked(false); setWaiting(true); void v.play().catch(() => setBlocked(true)); return; }
    if (v.paused) void v.play().catch(() => setBlocked(true));
    else v.pause();
  };

  const startHold = (): void => {
    clearTimeout(holdRef.current.timer);
    holdRef.current.timer = window.setTimeout(() => {
      const v = videoRef.current;
      if (!v || v.paused) return;
      holdRef.current.active = true;
      v.playbackRate = 2;
      setHold2x(true);
    }, 350);
  };
  const endHold = (): void => {
    clearTimeout(holdRef.current.timer);
    if (holdRef.current.active) {
      const v = videoRef.current;
      if (v) v.playbackRate = speed;
      setHold2x(false);
      window.setTimeout(() => { holdRef.current.active = false; }, 60);
    }
  };

  const cycleSpeed = (): void => {
    const next = FEED_SPEEDS[(FEED_SPEEDS.indexOf(speed) + 1) % FEED_SPEEDS.length];
    setSpeed(next);
    if (videoRef.current) videoRef.current.playbackRate = next;
  };

  const switchToTagFeed = (t: string): void => {
    const matched = allItems.filter(it => (localTags[it.key] ?? it.tags ?? []).includes(t));
    if (matched.length === 0) return;
    const curIdx = matched.findIndex(it => it.key === current.key);
    setPlaylistItems(matched);
    setIndex(curIdx >= 0 ? curIdx : 0);
    setActiveTagFeed(t);
    toast.info(`已切换至 #${prettyShortTag(t)} 连刷（${matched.length} 条）`);
  };

  const markWatchedOnce = useCallback((key: string) => {
    if (watchedSentRef.current.has(key)) return;
    watchedSentRef.current.add(key);
    void shorts.markWatched(key).then(() => onMutate()).catch(() => undefined);
  }, [onMutate]);

  const onStageClick = (): void => {
    if (holdRef.current.active) return;
    const now = Date.now();
    if (now - tapRef.current.at < 260) {
      clearTimeout(tapRef.current.timer);
      tapRef.current.at = 0;
      void toggleStar(true);
      return;
    }
    tapRef.current.at = now;
    tapRef.current.timer = window.setTimeout(togglePlay, 260);
  };

  const seekAtPointer = (clientX: number, clientY: number): void => {
    const el = trackRef.current;
    const v = videoRef.current;
    if (!el || !v || !duration) return;
    const rect = el.getBoundingClientRect();
    const ratio = landscape
      ? (clientY - rect.top) / rect.height
      : (clientX - rect.left) / rect.width;
    const clamped = Math.min(1, Math.max(0, ratio));
    v.currentTime = clamped * duration;
    setTime(clamped * duration);
  };

  const thumbUrl = current.thumb ? adultImageSrc(current.thumb) : "";
  const pct = duration > 0 ? Math.min(100, (time / duration) * 100) : 0;
  const vw = typeof window !== "undefined" ? window.innerWidth : 390;
  const vh = typeof window !== "undefined" ? window.innerHeight : 844;
  const tagCandidates = sortShortTags(Array.from(new Set([...allTags, ...tags])));

  return createPortal(
    <div className="fixed inset-0 z-[75] select-none overflow-hidden bg-black text-white" role="dialog" aria-modal="true" aria-label="短视频刷片">
      <motion.div
        className="absolute overflow-hidden bg-black"
        animate={landscape
          ? { left: (vw - vh) / 2, top: (vh - vw) / 2, width: vh, height: vw, rotate: 90 }
          : { left: 0, top: 0, width: vw, height: vh, rotate: 0 }}
        initial={false}
        transition={spring.soft}
        onTouchStart={e => {
          if (tagDrawer || batchDrawer) return;
          const t = e.touches[0];
          if (t) touchRef.current = { x: t.clientX, y: t.clientY, at: Date.now() };
          startHold();
        }}
        onTouchMove={e => {
          const st = touchRef.current;
          const t = e.touches[0];
          if (!st || !t || tagDrawer || batchDrawer) return;
          const dx = t.clientX - st.x;
          const dy = t.clientY - st.y;
          if (Math.abs(dx) > 14 || Math.abs(dy) > 14) {
            clearTimeout(holdRef.current.timer);
            const damp = (v: number) => Math.sign(v) * Math.min(Math.abs(v) * 0.55, 140);
            if (Math.abs(dx) >= Math.abs(dy)) setDragOffset({ x: damp(dx), y: 0 });
            else setDragOffset({ x: 0, y: damp(dy) });
          }
        }}
        onTouchEnd={e => {
          endHold();
          setDragOffset({ x: 0, y: 0 });
          const st = touchRef.current;
          touchRef.current = null;
          if (!st || tagDrawer || batchDrawer) return;
          const t = e.changedTouches[0];
          if (!t) return;
          const dx = t.clientX - st.x;
          const dy = t.clientY - st.y;
          const primary = Math.abs(dx) > Math.abs(dy) ? dx : dy;
          if (Math.abs(primary) > 55 && Date.now() - st.at < 700) {
            go(primary < 0 ? 1 : -1);
          }
        }}
      >
        <div className="absolute inset-0 transition-transform duration-150 ease-out"
          style={dragOffset.x !== 0 || dragOffset.y !== 0 ? { transform: `translate3d(${dragOffset.x}px, ${dragOffset.y}px, 0)`, transition: "none" } : undefined}>
        {/* Blurred backdrop thumb while buffering */}
        {thumbUrl && waiting && (
          <img src={thumbUrl} alt="" className="pointer-events-none absolute inset-0 size-full scale-105 object-cover opacity-35 blur-2xl" />
        )}

        <video
          ref={videoRef}
          playsInline
          loop={loop}
          preload="auto"
          className="absolute inset-0 size-full object-contain"
          onLoadedMetadata={e => {
            e.currentTarget.playbackRate = speed;
            setDuration(e.currentTarget.duration || current.duration || 0);
          }}
          onPlay={e => { e.currentTarget.playbackRate = speed; setPlaying(true); setBlocked(false); }}
          onPause={() => setPlaying(false)}
          onPlaying={() => { setWaiting(false); setFailed(false); setBlocked(false); }}
          onWaiting={() => setWaiting(true)}
          onCanPlay={() => setWaiting(false)}
          onTimeUpdate={e => {
            const t = e.currentTarget.currentTime;
            setTime(t);
            if (t >= 5 && current) markWatchedOnce(current.key);
          }}
          onEnded={() => {
            if (current) markWatchedOnce(current.key);
            if (!loop) go(1);
          }}
          onError={() => { if (!hlsRef.current) { setFailed(true); setWaiting(false); } }}
        />

        {/* Tap surface */}
        <div className="absolute inset-0" onClick={onStageClick} onPointerDown={e => { if (e.pointerType === "mouse") startHold(); }} onPointerUp={endHold} onPointerLeave={endHold} />
        </div>

        {/* Top bar */}
        {!cleanMode && (
          <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center justify-between gap-2 bg-gradient-to-b from-black/70 to-transparent px-3 pb-8 pt-[max(0.75rem,env(safe-area-inset-top))] sm:px-5">
            <button type="button" onClick={landscape ? () => setLandscape(false) : onClose} aria-label={landscape ? "退出横屏" : "关闭"}
              className="pointer-events-auto grid size-9 shrink-0 place-items-center rounded-full bg-white/12 text-white backdrop-blur-md hover:bg-white/20">
              {landscape ? <CaretLeftIcon size={18} weight="bold" /> : <XIcon size={18} />}
            </button>
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="rounded-full bg-black/45 px-2.5 py-1 font-mono text-[11.5px] text-white/80 backdrop-blur-md tabular">
                {index + 1} / {items.length}
              </span>
              {activeTagFeed && (
                <button type="button" onClick={() => { setPlaylistItems(initialItems); setActiveTagFeed(""); setIndex(0); }}
                  className="pointer-events-auto truncate rounded-full bg-accent px-2.5 py-1 text-[11.5px] font-medium text-accent-ink">
                  #{prettyShortTag(activeTagFeed)} ×
                </button>
              )}
            </div>
            <div className="pointer-events-auto flex shrink-0 items-center gap-1.5">
              <button type="button" onClick={cycleSpeed} title="切换播放倍速"
                className={`inline-flex h-8 items-center rounded-full px-2.5 font-mono text-[11.5px] backdrop-blur-md transition-colors ${speed !== 1 ? "bg-accent text-accent-ink font-medium" : "bg-white/12 text-white/85"}`}>
                {speed}×
              </button>
              <button type="button" onClick={() => setLoop(l => !l)} title={loop ? "当前：单条循环" : "当前：播完自动下一条"}
                className={`inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-[11.5px] backdrop-blur-md transition-colors ${loop ? "bg-white/12 text-white/85" : "bg-accent text-accent-ink font-medium"}`}>
                {loop ? <><RepeatIcon size={13} />循环</> : <><SkipForwardIcon size={13} weight="fill" />连播</>}
              </button>
              <button type="button" onClick={() => setCleanMode(true)} title="清屏模式" aria-label="清屏模式"
                className="grid size-8 place-items-center rounded-full bg-white/12 text-white/85 backdrop-blur-md hover:bg-white/20">
                <EyeSlashIcon size={15} />
              </button>
            </div>
          </div>
        )}
        {cleanMode && (
          <button type="button" onClick={() => setCleanMode(false)} aria-label="退出清屏"
            className="absolute bottom-[max(1rem,env(safe-area-inset-bottom))] right-4 z-20 inline-flex items-center gap-1 rounded-full bg-black/50 px-3 py-1.5 text-[12px] text-white/80 backdrop-blur-md hover:bg-black/75">
            <EyeIcon size={14} />还原
          </button>
        )}

        {/* 2x Speed Indicator */}
        <AnimatePresence>
          {hold2x && (
            <motion.div className="pointer-events-none absolute left-1/2 top-16 z-20 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-black/75 px-3.5 py-1.5 text-[12.5px] font-medium text-accent backdrop-blur-xl"
              initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }}>
              <FastForwardIcon size={14} weight="fill" />2× 倍速播放中
            </motion.div>
          )}
        </AnimatePresence>

        {/* Double-tap heart pop */}
        <AnimatePresence>
          {heartPop > 0 && (
            <motion.span key={heartPop} className="pointer-events-none absolute left-1/2 top-1/2 z-20 -ml-10 -mt-10 grid size-20 place-items-center text-accent"
              initial={{ scale: 0.4, opacity: 0 }} animate={{ scale: 1.15, opacity: 1 }} exit={{ scale: 1.5, opacity: 0 }}
              transition={{ duration: 0.45 }} onAnimationComplete={() => setHeartPop(0)}>
              <HeartIcon size={58} weight="fill" />
            </motion.span>
          )}
        </AnimatePresence>

        {/* Loading / Blocked / Failed overlays */}
        {waiting && !failed && !blocked && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center">
            <span className="loader-bars" aria-hidden><i /><i /><i /><i /></span>
          </div>
        )}
        {blocked && (
          <button type="button" onClick={togglePlay} aria-label="点击播放"
            className="absolute inset-0 z-10 grid place-items-center">
            <span className="grid size-20 place-items-center rounded-full bg-accent text-accent-ink shadow-xl">
              <PlayIcon size={30} weight="fill" className="translate-x-0.5" />
            </span>
          </button>
        )}
        {!playing && !waiting && !blocked && !failed && (
          <button type="button" onClick={togglePlay} aria-label="继续播放"
            className="pointer-events-auto absolute left-1/2 top-1/2 z-10 -ml-8 -mt-8 grid size-16 place-items-center rounded-full bg-black/50 text-white backdrop-blur-md">
            <PlayIcon size={26} weight="fill" className="translate-x-0.5" />
          </button>
        )}
        {failed && (
          <div className="absolute inset-0 z-20 grid place-items-center p-6">
            <div className="w-full max-w-xs rounded-[16px] bg-black/75 p-5 text-center backdrop-blur-xl" style={{ boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.12)" }}>
              <p className="text-[14px] font-medium">这条短视频暂时无法转码播放</p>
              <div className="mt-4 flex justify-center gap-2">
                <button type="button" className="btn btn-line h-9 px-3.5 text-[13px] text-white" onClick={() => { preloadCache.current.delete(current.key); setReloadKey(k => k + 1); }}>
                  <ArrowsClockwiseIcon size={14} />重试
                </button>
                <button type="button" className="btn btn-primary h-9 px-4 text-[13px]" onClick={() => go(1)}>下一条</button>
              </div>
            </div>
          </div>
        )}

        {/* Desktop Left/Right Arrows */}
        {items.length > 1 && !landscape && (
          <>
            <button type="button" onClick={() => go(-1)} aria-label="上一条"
              className="absolute left-4 top-1/2 z-10 hidden size-11 -translate-y-1/2 place-items-center rounded-full bg-white/10 text-white backdrop-blur-md hover:bg-white/20 sm:grid">
              <CaretLeftIcon size={20} />
            </button>
            <button type="button" onClick={() => go(1)} aria-label="下一条"
              className="absolute right-18 top-1/2 z-10 hidden size-11 -translate-y-1/2 place-items-center rounded-full bg-white/10 text-white backdrop-blur-md hover:bg-white/20 sm:grid">
              <CaretRightIcon size={20} />
            </button>
          </>
        )}

        {/* Right-side Action Rail */}
        {!cleanMode && (
        <div className="absolute bottom-24 right-3 z-20 flex flex-col items-center gap-3.5 sm:right-5">
          <button type="button" onClick={() => void toggleStar()} className="flex flex-col items-center gap-0.5" aria-label={starred ? "取消收藏" : "收藏"}>
            <span className={`grid size-11 place-items-center rounded-full backdrop-blur-md transition-transform active:scale-90 ${starred ? "bg-accent text-accent-ink" : "bg-black/45 text-white hover:bg-white/15"}`}>
              <HeartIcon size={20} weight={starred ? "fill" : "regular"} />
            </span>
            <span className="text-[10.5px] text-white/80">{starred ? "已藏" : "收藏"}</span>
          </button>

          <button type="button" onClick={() => { setTagDrawer(o => !o); setBatchDrawer(false); }} className="flex flex-col items-center gap-0.5" aria-label="打标签">
            <span className={`grid size-11 place-items-center rounded-full backdrop-blur-md transition-transform active:scale-90 ${tags.length > 0 ? "bg-accent-soft text-accent" : "bg-black/45 text-white hover:bg-white/15"}`}>
              <TagIcon size={20} weight={tags.length > 0 ? "fill" : "regular"} />
            </span>
            <span className="text-[10.5px] text-white/80">{tags.length > 0 ? `${tags.length} 标签` : "标签"}</span>
          </button>

          {batchClips.length > 1 && (
            <button type="button" onClick={() => { setBatchDrawer(o => !o); setTagDrawer(false); }} className="flex flex-col items-center gap-0.5" aria-label="本合集">
              <span className="grid size-11 place-items-center rounded-full bg-black/45 text-white backdrop-blur-md transition-transform hover:bg-white/15 active:scale-90">
                <StackIcon size={20} />
              </span>
              <span className="text-[10.5px] text-white/80 tabular">{current.batch_index}/{batchClips.length}</span>
            </button>
          )}

          <button type="button" onClick={() => setLandscape(l => !l)} className="flex flex-col items-center gap-0.5 sm:hidden" aria-label={landscape ? "退出横屏" : "横屏播放"}>
            <span className="grid size-11 place-items-center rounded-full bg-black/45 text-white backdrop-blur-md transition-transform active:scale-90">
              {landscape ? <CornersInIcon size={19} /> : <CornersOutIcon size={19} />}
            </span>
            <span className="text-[10.5px] text-white/80">{landscape ? "竖屏" : "横屏"}</span>
          </button>

          <button type="button" onClick={() => void deleteCurrent()} className="flex flex-col items-center gap-0.5" aria-label="删除此视频">
            <span className={`grid size-11 place-items-center rounded-full backdrop-blur-md transition-transform active:scale-90 ${confirmDel ? "bg-danger text-white" : "bg-black/45 text-white/75 hover:bg-danger/80 hover:text-white"}`}>
              <TrashIcon size={19} />
            </span>
            <span className="text-[10.5px] text-white/80">{confirmDel ? "确认删" : "删除"}</span>
          </button>
        </div>
        )}

        {/* Bottom Info + Scrubber */}
        {!cleanMode && (
        <div className="absolute inset-x-0 bottom-0 z-10 bg-gradient-to-t from-black/85 via-black/40 to-transparent px-4 pb-[max(0.9rem,env(safe-area-inset-bottom))] pt-14 pr-18 sm:px-6 sm:pr-24">
          <p className="line-clamp-2 text-[14.5px] font-medium leading-snug text-white">{current.title || current.name}</p>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11.5px] text-white/65 tabular">
            {current.date && <span>{current.date}</span>}
            {current.size ? <span>· {formatBytes(current.size)}</span> : null}
            {tags.map(t => (
              <button key={t} type="button" onClick={() => switchToTagFeed(t)}
                className="rounded-full bg-white/15 px-2 py-px text-[11px] text-white transition-colors hover:bg-accent hover:text-accent-ink">
                #{prettyShortTag(t)}
              </button>
            ))}
          </div>

          <div className="mt-3 flex items-center gap-2.5">
            <button type="button" onClick={togglePlay} aria-label={playing ? "暂停" : "播放"} className="shrink-0 text-white">
              {playing ? <PauseIcon size={17} weight="fill" /> : <PlayIcon size={17} weight="fill" />}
            </button>
            <div ref={trackRef} className="relative flex h-5 flex-1 cursor-pointer touch-none items-center"
              onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); seekAtPointer(e.clientX, e.clientY); }}
              onPointerMove={e => { if (e.buttons > 0 || e.pressure > 0) seekAtPointer(e.clientX, e.clientY); }}>
              <div className="relative h-[3px] w-full overflow-hidden rounded-full bg-white/25">
                <span className="absolute inset-y-0 left-0 bg-accent" style={{ width: `${pct}%` }} />
              </div>
            </div>
            <span className="shrink-0 whitespace-nowrap font-mono text-[11px] text-white/75 tabular">
              {formatClock(time)} / {duration ? formatClock(duration) : "--:--"}
            </span>
          </div>
        </div>
        )}

        {/* Quick Tag Drawer */}
        <AnimatePresence>
          {tagDrawer && (
            <motion.div className="absolute inset-x-0 bottom-0 z-30 rounded-t-[20px] bg-[#141416]/95 p-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] backdrop-blur-xl"
              style={{ boxShadow: "inset 0 1px 0 rgb(255 255 255 / 0.1)" }}
              initial={{ y: "100%" }} animate={{ y: 0 }} exit={{ y: "100%" }} transition={spring.snappy}
              onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between">
                <p className="text-[14px] font-semibold">给这条短视频打标签</p>
                <button type="button" onClick={() => setTagDrawer(false)} className="grid size-8 place-items-center rounded-full bg-white/10 text-white"><XIcon size={16} /></button>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                {tagCandidates.map(t => {
                  const active = tags.includes(t);
                  return (
                    <button key={t} type="button" onClick={() => void saveTags(active ? tags.filter(x => x !== t) : [...tags, t])}
                      className={`rounded-full px-3 py-1 text-[12.5px] transition-colors ${active ? "bg-accent text-accent-ink font-medium" : "bg-white/10 text-white/80 hover:bg-white/20"}`}>
                      #{prettyShortTag(t)}
                    </button>
                  );
                })}
              </div>
              <form className="mt-3 flex gap-2" onSubmit={e => {
                e.preventDefault();
                const clean = newTag.trim().replace(/^#/, "");
                if (!clean) return;
                setNewTag("");
                if (!tags.includes(clean)) void saveTags([...tags, clean]);
              }}>
                <input className="h-9 flex-1 rounded-[10px] bg-white/10 px-3 text-[13px] text-white placeholder:text-white/40 focus:outline-none"
                  value={newTag} onChange={e => setNewTag(e.target.value)} placeholder="输入新标签名…" />
                <button type="submit" className="btn btn-primary h-9 shrink-0 px-3.5 text-[12.5px]">
                  <PlusIcon size={14} />添加
                </button>
              </form>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Batch Collection Drawer */}
        <AnimatePresence>
          {batchDrawer && batchClips.length > 1 && (
            <motion.div className="absolute inset-x-0 bottom-0 z-30 max-h-[55dvh] overflow-y-auto rounded-t-[20px] bg-[#141416]/95 p-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] backdrop-blur-xl"
              style={{ boxShadow: "inset 0 1px 0 rgb(255 255 255 / 0.1)" }}
              initial={{ y: "100%" }} animate={{ y: 0 }} exit={{ y: "100%" }} transition={spring.snappy}
              onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between">
                <p className="text-[14px] font-semibold">同批次合集（共 {batchClips.length} 段）</p>
                <button type="button" onClick={() => setBatchDrawer(false)} className="grid size-8 place-items-center rounded-full bg-white/10 text-white"><XIcon size={16} /></button>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
                {batchClips.map(clip => {
                  const targetIdx = items.findIndex(x => x.key === clip.key);
                  const active = clip.key === current.key;
                  const cThumb = clip.thumb ? adultImageSrc(clip.thumb) : "";
                  return (
                    <button key={clip.key} type="button"
                      onClick={() => { if (targetIdx >= 0) { setIndex(targetIdx); setBatchDrawer(false); } }}
                      className={`flex items-center gap-2 rounded-[10px] p-1.5 text-left transition-colors ${active ? "bg-accent/20 ring-1 ring-accent" : "bg-white/8 hover:bg-white/14"}`}>
                      <div className="h-11 w-16 shrink-0 overflow-hidden rounded-[6px] bg-black/50">
                        {cThumb && <img src={cThumb} alt="" className="size-full object-cover" />}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[12px] font-medium">第 {clip.batch_index} 段</p>
                        <p className="text-[11px] text-white/55 tabular">{clip.size ? formatBytes(clip.size) : ""}</p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
    </div>,
    document.body,
  );
}
