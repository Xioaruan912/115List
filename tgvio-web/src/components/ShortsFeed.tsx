import {
  ArrowsClockwiseIcon, CaretLeftIcon, CaretRightIcon, CheckIcon, CornersInIcon, CornersOutIcon, EyeIcon, EyeSlashIcon, FastForwardIcon, FrameCornersIcon, HeartIcon, PauseIcon, PlayIcon, PlusIcon, RepeatIcon, SkipForwardIcon, SpeakerHighIcon, SpeakerSlashIcon, StackIcon, TagIcon, TrashIcon, XIcon,
} from "@phosphor-icons/react";
import { animate, AnimatePresence, motion, useMotionValue } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { adultImageSrc } from "../api/adult";
import type { CloudQuality } from "../api/fs";
import { prettyShortTag, shorts, sortShortTags, type ShortItem, type ShortsPlayResp } from "../api/shorts";
import { useWakeLock } from "../hooks/useWakeLock";
import { apiBase } from "../lib/config";
import { formatBytes } from "../lib/format";
import { spring } from "../lib/motion";
import {
  QUALITY_KEY, SHORT_SPEEDS, loadFit, loadSound, loadSpeed, mapRotatedDelta, saveFit, saveSound, saveSpeed, type VideoFit,
} from "../lib/playerPrefs";
import { formatClock } from "../lib/progress";
import { toast } from "../stores/toast";

function pickQuality(qs?: CloudQuality[], preferred = ""): CloudQuality | null {
  if (!qs || qs.length === 0) return null;
  if (preferred && preferred !== "origin") {
    const exact = qs.find(q => q.name === preferred);
    if (exact) return exact;
  }
  const sorted = [...qs].sort((a, b) => b.height - a.height);
  return sorted.find(q => q.height > 0 && q.height <= 1080) ?? sorted[sorted.length - 1];
}

function preferredQuality(): string {
  try { return localStorage.getItem(QUALITY_KEY) ?? ""; } catch { return ""; }
}

function useWindowSize() {
  const [size, setSize] = useState(() => ({
    w: typeof window !== "undefined" ? window.innerWidth : 390,
    h: typeof window !== "undefined" ? window.innerHeight : 844,
  }));
  useEffect(() => {
    const onResize = () => setSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return size;
}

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
  const [speed, setSpeed] = useState(() => loadSpeed(SHORT_SPEEDS, 1));
  const [fitMode, setFitMode] = useState<VideoFit>(() => loadFit("short"));
  const [{ volume, muted }, setSound] = useState(loadSound);
  const [qualityPref, setQualityPref] = useState(preferredQuality);
  const [qualityMenu, setQualityMenu] = useState(false);
  const [landscape, setLandscape] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(true);
  const [blocked, setBlocked] = useState(false);
  const [failed, setFailed] = useState(false);
  const [usingOrigin, setUsingOrigin] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [scrubTime, setScrubTime] = useState<number | null>(null);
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
  const [notice, setNotice] = useState("");
  useWakeLock(playing);

  const { w: vw, h: vh } = useWindowSize();
  const dragX = useMotionValue(0);
  const dragY = useMotionValue(0);

  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<{ destroy: () => void } | null>(null);
  const preloadCache = useRef<Map<string, Promise<ShortsPlayResp>>>(new Map());
  const watchedSentRef = useRef<Set<string>>(new Set());
  const touchRef = useRef<{ x: number; y: number; at: number } | null>(null);
  const tapRef = useRef<{ at: number; timer: number }>({ at: 0, timer: 0 });
  const holdRef = useRef<{ timer: number; active: boolean }>({ timer: 0, active: false });
  const trackRef = useRef<HTMLDivElement>(null);
  const wheelRef = useRef({ sum: 0, last: 0, lockUntil: 0 });
  const pendingSeekRef = useRef<number | null>(null);

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(""), 2400);
    return () => clearTimeout(t);
  }, [notice]);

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
    setQualityMenu(false);
    setIndex(cur => {
      if (items.length <= 1) return 0;
      const next = cur + delta;
      if (next < 0) return items.length - 1;
      if (next >= items.length) return 0;
      return next;
    });
  }, [items.length]);

  const toggleMute = useCallback(() => {
    setSound(state => {
      const next = { ...state, muted: !state.muted };
      const v = videoRef.current;
      if (v) { v.muted = next.muted; v.volume = next.volume; }
      saveSound(next);
      setNotice(next.muted ? "已静音" : "已开启声音");
      return next;
    });
  }, []);

  const toggleFit = useCallback(() => {
    setFitMode(cur => {
      const next: VideoFit = cur === "contain" ? "cover" : "contain";
      saveFit("short", next);
      setNotice(next === "cover" ? "画面：铺满全屏" : "画面：完整适应");
      return next;
    });
  }, []);

  const cycleSpeed = useCallback(() => {
    setSpeed(cur => {
      const idx = SHORT_SPEEDS.indexOf(cur as (typeof SHORT_SPEEDS)[number]);
      const next = SHORT_SPEEDS[((idx >= 0 ? idx : 1) + 1) % SHORT_SPEEDS.length];
      saveSpeed(next);
      if (videoRef.current) videoRef.current.playbackRate = next;
      setNotice(`播放速度 ${next}×`);
      return next;
    });
  }, []);

  const chooseQuality = (pref: string): void => {
    const v = videoRef.current;
    if (v && v.currentTime > 0.5) pendingSeekRef.current = v.currentTime;
    setQualityPref(pref);
    setQualityMenu(false);
    try { localStorage.setItem(QUALITY_KEY, pref); } catch { /* ignore */ }
    setNotice(pref === "origin" ? "已切换：原画直连" : `已切换：${pref}`);
  };

  // Load current item's HLS ticket + bi-directionally prewarm neighbor tickets & thumbnails.
  useEffect(() => {
    if (!current) return;
    let alive = true;
    const v = videoRef.current;
    if (v) {
      v.pause();
      v.removeAttribute("src");
      v.load();
    }
    setPlayInfo(null);
    setWaiting(true);
    setFailed(false);
    setBlocked(false);
    setUsingOrigin(false);
    setTime(0);
    setBufferedEnd(0);
    setScrubTime(null);
    setDuration(current.duration || 0);
    getPlay(current.key)
      .then(info => { if (alive) setPlayInfo(info); })
      .catch(() => { if (alive) { setFailed(true); setWaiting(false); } });

    // Prewarm next 2 and previous 1 clips + cover thumbs for zero-lag swiping.
    for (const offset of [1, 2, -1]) {
      const near = items[(index + offset + items.length) % items.length];
      if (near && near.key !== current.key) {
        void getPlay(near.key).catch(() => undefined);
        if (near.thumb) { const img = new Image(); img.src = adultImageSrc(near.thumb); }
      }
    }
    return () => { alive = false; };
  }, [current?.key, reloadKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Attach HLS stream (with automatic network recovery & origin_url direct fallback).
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !playInfo) return;
    hlsRef.current?.destroy();
    hlsRef.current = null;
    let cancelled = false;
    let retryTimer = 0;

    const start = () => {
      v.volume = volume;
      v.muted = muted;
      v.playbackRate = speed;
      v.play().catch((err: unknown) => {
        if (err instanceof DOMException && err.name === "NotAllowedError") {
          setBlocked(true);
          setWaiting(false);
        }
      });
    };

    const startOrigin = (fallbackNotice?: string): boolean => {
      if (!playInfo.origin_url) return false;
      hlsRef.current?.destroy();
      hlsRef.current = null;
      setUsingOrigin(true);
      if (fallbackNotice) setNotice(fallbackNotice);
      v.src = `${apiBase}${playInfo.origin_url}`;
      v.load();
      start();
      return true;
    };

    const q = qualityPref === "origin" ? null : pickQuality(playInfo.qualities, qualityPref);
    if (!playInfo.ticket || !q) {
      if (!startOrigin()) {
        setFailed(true);
        setWaiting(false);
      }
      return;
    }

    setUsingOrigin(false);
    const playlist = `${apiBase}/tgvio/hls/${playInfo.ticket}/${encodeURIComponent(q.id)}/index.m3u8`;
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
          else if (!startOrigin("已切至原画直连")) { setFailed(true); setWaiting(false); }
          return;
        }
        const hls = new Hls({ maxBufferLength: 30, backBufferLength: 15, fragLoadingMaxRetry: 3, manifestLoadingMaxRetry: 2 });
        hlsRef.current = hls;
        let netRetries = 0;
        let mediaRetries = 0;
        hls.on(Hls.Events.ERROR, (_e, data) => {
          if (!data.fatal) return;
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetries < 2) {
            mediaRetries++;
            hls.recoverMediaError();
          } else if (data.type === Hls.ErrorTypes.NETWORK_ERROR && netRetries < 2) {
            netRetries++;
            clearTimeout(retryTimer);
            retryTimer = window.setTimeout(() => { if (!cancelled) hls.startLoad(); }, 700 * netRetries);
          } else if (!startOrigin("转码波动，已切原画直连")) {
            setFailed(true);
            setWaiting(false);
          }
        });
        hls.loadSource(playlist);
        hls.attachMedia(v);
        start();
      }).catch(() => {
        if (!startOrigin()) { setFailed(true); setWaiting(false); }
      });
    }
    return () => {
      cancelled = true;
      clearTimeout(retryTimer);
      hlsRef.current?.destroy();
      hlsRef.current = null;
    };
  }, [playInfo, qualityPref]); // eslint-disable-line react-hooks/exhaustive-deps

  const batchClips = useMemo(() => {
    if (!current?.batch_id) return [];
    return allItems
      .filter(it => it.batch_id === current.batch_id)
      .sort((a, b) => (a.batch_index ?? 0) - (b.batch_index ?? 0));
  }, [allItems, current?.batch_id]);

  const starred = current ? (localStar[current.key] ?? !!current.starred) : false;
  const tags = current ? (localTags[current.key] ?? (current.tags ?? [])) : [];

  const toggleStar = useCallback(async (forceOn?: boolean): Promise<void> => {
    if (!current) return;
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
  }, [current, starred, onMutate]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (tagDrawer && e.target instanceof HTMLInputElement) return;
      const k = e.key.toLowerCase();
      if (e.key === "Escape") {
        if (qualityMenu) setQualityMenu(false);
        else if (tagDrawer) setTagDrawer(false);
        else if (batchDrawer) setBatchDrawer(false);
        else if (cleanMode) setCleanMode(false);
        else if (landscape) setLandscape(false);
        else onClose();
      } else if (e.key === "ArrowRight" || e.key === "ArrowDown") { e.preventDefault(); go(1); }
      else if (e.key === "ArrowLeft" || e.key === "ArrowUp") { e.preventDefault(); go(-1); }
      else if (e.key === " ") {
        e.preventDefault();
        const v = videoRef.current;
        if (v) { if (v.paused) void v.play(); else v.pause(); }
      } else if (k === "m") { e.preventDefault(); toggleMute(); }
      else if (k === "l") { e.preventDefault(); void toggleStar(); }
      else if (k === "c") { e.preventDefault(); setCleanMode(v => !v); }
      else if (k === "r") { e.preventDefault(); setLoop(v => { setNotice(!v ? "单条循环" : "播完自动连播"); return !v; }); }
      else if (k === "s") { e.preventDefault(); cycleSpeed(); }
      else if (k === "f") { e.preventDefault(); toggleFit(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, onClose, tagDrawer, batchDrawer, qualityMenu, cleanMode, landscape, toggleMute, toggleStar, cycleSpeed, toggleFit]);

  if (!current) return null;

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
    const removedKey = current.key;
    try {
      await shorts.remove(removedKey);
      preloadCache.current.delete(removedKey);
      toast.success("已删除短视频");
      onMutate();
      setPlaylistItems(prev => {
        const nextList = prev.filter(it => it.key !== removedKey);
        if (nextList.length === 0) {
          onClose();
        } else {
          setIndex(cur => Math.min(cur, nextList.length - 1));
        }
        return nextList;
      });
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
    if (qualityMenu) { setQualityMenu(false); return; }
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

  const onFeedWheel = (e: React.WheelEvent): void => {
    if (tagDrawer || batchDrawer || items.length <= 1) return;
    const now = performance.now();
    const st = wheelRef.current;
    const idle = now - st.last;
    st.last = now;
    if (now < st.lockUntil) { st.lockUntil = Math.max(st.lockUntil, now + 260); return; }
    if (idle > 280) st.sum = 0;
    const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    st.sum += e.deltaMode === 1 ? delta * 40 : delta;
    if (Math.abs(st.sum) < 55) return;
    go(st.sum > 0 ? 1 : -1);
    st.sum = 0;
    st.lockUntil = now + 480;
  };

  const ratioAtPointer = (clientX: number, clientY: number): number | null => {
    const el = trackRef.current;
    if (!el || !duration) return null;
    const rect = el.getBoundingClientRect();
    const ratio = landscape
      ? (clientY - rect.top) / rect.height
      : (clientX - rect.left) / rect.width;
    return Math.min(1, Math.max(0, ratio));
  };

  const activeQuality = usingOrigin ? null : pickQuality(playInfo?.qualities, qualityPref);
  const qualityLabel = usingOrigin ? "原画" : (activeQuality?.name ?? "");
  const canSwitchQuality = !!playInfo && ((playInfo.qualities?.length ?? 0) > 1 || ((playInfo.qualities?.length ?? 0) >= 1 && !!playInfo.origin_url));
  const thumbUrl = current.thumb ? adultImageSrc(current.thumb) : "";
  const shownTime = scrubTime ?? time;
  const pct = duration > 0 ? Math.min(1, Math.max(0, shownTime / duration)) : 0;
  const bufPct = duration > 0 ? Math.min(1, Math.max(0, bufferedEnd / duration)) : 0;
  const tagCandidates = sortShortTags(Array.from(new Set([...allTags, ...tags])));

  return createPortal(
    <div className="fixed inset-0 z-[75] select-none overflow-hidden bg-black text-white" role="dialog" aria-modal="true" aria-label="短视频刷片" onWheel={onFeedWheel}>
      <motion.div
        className="absolute overflow-hidden bg-black"
        animate={landscape
          ? { left: (vw - vh) / 2, top: (vh - vw) / 2, width: vh, height: vw, rotate: 90 }
          : { left: 0, top: 0, width: vw, height: vh, rotate: 0 }}
        initial={false}
        transition={spring.soft}
        onTouchStart={e => {
          if (tagDrawer || batchDrawer || scrubTime !== null) return;
          const t = e.touches[0];
          if (t) touchRef.current = { x: t.clientX, y: t.clientY, at: Date.now() };
          startHold();
        }}
        onTouchMove={e => {
          const st = touchRef.current;
          const t = e.touches[0];
          if (!st || !t || tagDrawer || batchDrawer || scrubTime !== null) return;
          const local = mapRotatedDelta(t.clientX - st.x, t.clientY - st.y, landscape);
          if (Math.abs(local.x) > 14 || Math.abs(local.y) > 14) {
            clearTimeout(holdRef.current.timer);
            const damp = (v: number) => Math.sign(v) * Math.min(Math.abs(v) * 0.52, 130);
            if (Math.abs(local.x) >= Math.abs(local.y)) {
              dragX.set(damp(local.x));
              dragY.set(0);
            } else {
              dragX.set(0);
              dragY.set(damp(local.y));
            }
          }
        }}
        onTouchEnd={e => {
          endHold();
          animate(dragX, 0, spring.snappy);
          animate(dragY, 0, spring.snappy);
          const st = touchRef.current;
          touchRef.current = null;
          if (!st || tagDrawer || batchDrawer) return;
          const t = e.changedTouches[0];
          if (!t) return;
          const local = mapRotatedDelta(t.clientX - st.x, t.clientY - st.y, landscape);
          const primary = Math.abs(local.x) > Math.abs(local.y) ? local.x : local.y;
          if (Math.abs(primary) > 52 && Date.now() - st.at < 700) {
            go(primary < 0 ? 1 : -1);
          }
        }}
        onTouchCancel={() => {
          endHold();
          touchRef.current = null;
          animate(dragX, 0, spring.snappy);
          animate(dragY, 0, spring.snappy);
        }}
      >
        <motion.div className="absolute inset-0" style={{ x: dragX, y: dragY }}>
          {/* Blurred backdrop thumb while buffering */}
          {thumbUrl && waiting && (
            <img src={thumbUrl} alt="" className="pointer-events-none absolute inset-0 size-full scale-105 object-cover opacity-35 blur-2xl" />
          )}

          <video
            ref={videoRef}
            playsInline
            loop={loop}
            preload="auto"
            className={`absolute inset-0 size-full ${fitMode === "cover" ? "object-cover" : "object-contain"}`}
            onLoadedMetadata={e => {
              const v = e.currentTarget;
              v.volume = volume;
              v.muted = muted;
              v.playbackRate = speed;
              setDuration(v.duration || current.duration || 0);
              if (pendingSeekRef.current !== null && v.duration > 0) {
                v.currentTime = Math.min(v.duration - 0.5, pendingSeekRef.current);
                pendingSeekRef.current = null;
              }
            }}
            onPlay={e => { e.currentTarget.playbackRate = holdRef.current.active ? 2 : speed; setPlaying(true); setBlocked(false); }}
            onPause={() => setPlaying(false)}
            onPlaying={() => { setWaiting(false); setFailed(false); setBlocked(false); }}
            onWaiting={() => setWaiting(true)}
            onCanPlay={() => setWaiting(false)}
            onProgress={e => {
              const b = e.currentTarget.buffered;
              if (b.length > 0) setBufferedEnd(b.end(b.length - 1));
            }}
            onTimeUpdate={e => {
              const t = e.currentTarget.currentTime;
              setTime(t);
              if (t >= 5 && current) markWatchedOnce(current.key);
            }}
            onEnded={() => {
              if (current) markWatchedOnce(current.key);
              if (!loop) go(1);
            }}
            onError={() => {
              if (hlsRef.current) return;
              if (!usingOrigin && playInfo?.origin_url) {
                setUsingOrigin(true);
                const v = videoRef.current;
                if (v) { v.src = `${apiBase}${playInfo.origin_url}`; v.load(); void v.play().catch(() => setBlocked(true)); }
                return;
              }
              setFailed(true);
              setWaiting(false);
            }}
          />

          {/* Tap surface */}
          <div className="absolute inset-0" onClick={onStageClick} onPointerDown={e => { if (e.pointerType === "mouse") startHold(); }} onPointerUp={endHold} onPointerLeave={endHold} />
        </motion.div>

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
              {canSwitchQuality && qualityLabel && (
                <div className="relative">
                  <button type="button" onClick={() => setQualityMenu(o => !o)} title="切换清晰度"
                    className="inline-flex h-8 items-center gap-1 rounded-full bg-white/12 px-2.5 text-[11.5px] text-white/90 backdrop-blur-md hover:bg-white/20">
                    {!usingOrigin && <span className="size-1.5 rounded-full bg-accent" aria-hidden />}
                    {qualityLabel}
                  </button>
                  <AnimatePresence>
                    {qualityMenu && playInfo && (
                      <motion.div
                        initial={{ opacity: 0, scale: 0.9, y: -4 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.92 }}
                        transition={spring.snappy}
                        className="absolute right-0 top-10 z-30 w-36 overflow-hidden rounded-[12px] bg-black/88 p-1 backdrop-blur-xl"
                        style={{ boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.12)" }}
                      >
                        {[...(playInfo.qualities ?? [])].sort((a, b) => b.height - a.height).map(q => {
                          const act = !usingOrigin && activeQuality?.id === q.id;
                          return (
                            <button key={q.id} type="button" onClick={() => chooseQuality(q.name)}
                              className={`flex w-full items-center justify-between rounded-[8px] px-2.5 py-1.5 text-[12px] hover:bg-white/12 ${act ? "text-accent font-medium" : "text-white"}`}>
                              <span>{q.name}</span>
                              {act && <CheckIcon size={12} weight="bold" />}
                            </button>
                          );
                        })}
                        {playInfo.origin_url && (
                          <>
                            <div className="mx-1.5 my-1 h-px bg-white/10" />
                            <button type="button" onClick={() => chooseQuality("origin")}
                              className={`flex w-full items-center justify-between rounded-[8px] px-2.5 py-1.5 text-[12px] hover:bg-white/12 ${usingOrigin ? "text-accent font-medium" : "text-white"}`}>
                              <span>原画</span>
                              {usingOrigin && <CheckIcon size={12} weight="bold" />}
                            </button>
                          </>
                        )}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              )}
              <button type="button" onClick={toggleMute} title={muted ? "取消静音 (M)" : "静音 (M)"} aria-label={muted ? "取消静音" : "静音"}
                className={`grid size-8 place-items-center rounded-full backdrop-blur-md transition-colors ${muted ? "bg-accent text-accent-ink" : "bg-white/12 text-white/85 hover:bg-white/20"}`}>
                {muted ? <SpeakerSlashIcon size={15} weight="fill" /> : <SpeakerHighIcon size={15} />}
              </button>
              <button type="button" onClick={cycleSpeed} title="切换倍速 (S)"
                className={`inline-flex h-8 items-center rounded-full px-2.5 font-mono text-[11.5px] backdrop-blur-md transition-colors ${speed !== 1 ? "bg-accent text-accent-ink font-medium" : "bg-white/12 text-white/85"}`}>
                {speed}×
              </button>
              <button type="button" onClick={() => setLoop(l => !l)} title={loop ? "当前：单条循环 (R)" : "当前：播完自动连播 (R)"}
                className={`inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-[11.5px] backdrop-blur-md transition-colors ${loop ? "bg-white/12 text-white/85" : "bg-accent text-accent-ink font-medium"}`}>
                {loop ? <><RepeatIcon size={13} />循环</> : <><SkipForwardIcon size={13} weight="fill" />连播</>}
              </button>
              <button type="button" onClick={() => setCleanMode(true)} title="清屏模式 (C)" aria-label="清屏模式"
                className="grid size-8 place-items-center rounded-full bg-white/12 text-white/85 backdrop-blur-md hover:bg-white/20">
                <EyeSlashIcon size={15} />
              </button>
            </div>
          </div>
        )}
        {cleanMode && (
          <>
            <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 h-[2px] bg-white/15">
              <div className="h-full origin-left bg-accent" style={{ transform: `scaleX(${pct})` }} />
            </div>
            <button type="button" onClick={() => setCleanMode(false)} aria-label="退出清屏"
              className="absolute bottom-[max(1rem,env(safe-area-inset-bottom))] right-4 z-20 inline-flex items-center gap-1 rounded-full bg-black/50 px-3 py-1.5 text-[12px] text-white/80 backdrop-blur-md hover:bg-black/75">
              <EyeIcon size={14} />还原
            </button>
          </>
        )}

        {/* Toast / Status Pill */}
        <AnimatePresence>
          {notice && !hold2x && !qualityMenu && (
            <motion.div className="pointer-events-none absolute left-1/2 top-16 z-20 -translate-x-1/2 whitespace-nowrap rounded-full bg-black/75 px-3.5 py-1.5 text-[12.5px] text-white backdrop-blur-xl"
              initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }}>
              {notice}
            </motion.div>
          )}
        </AnimatePresence>

        {/* 2x Speed Indicator */}
        <AnimatePresence>
          {hold2x && (
            <motion.div className="pointer-events-none absolute left-1/2 top-16 z-20 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-black/75 px-3.5 py-1.5 text-[12.5px] font-medium text-accent backdrop-blur-xl"
              initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }}>
              <FastForwardIcon size={14} weight="fill" />2× 倍速播放中
            </motion.div>
          )}
        </AnimatePresence>

        {/* Live Scrubber Preview Time Pill */}
        <AnimatePresence>
          {scrubTime !== null && duration > 0 && (
            <motion.div className="pointer-events-none absolute bottom-28 left-1/2 z-20 -translate-x-1/2 rounded-full bg-black/80 px-4 py-1.5 font-mono text-[15px] font-semibold text-white backdrop-blur-xl tabular"
              style={{ boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.14)" }}
              initial={{ opacity: 0, scale: 0.9, y: 6 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0 }}>
              <span className="text-accent">{formatClock(scrubTime)}</span>
              <span className="text-white/45"> / {formatClock(duration)}</span>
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
              <p className="text-[14px] font-medium">这条短视频暂时无法播放</p>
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
        {items.length > 1 && !landscape && !cleanMode && (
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
          <div className="absolute bottom-24 right-3 z-20 flex flex-col items-center gap-3 sm:right-5">
            <button type="button" onClick={() => void toggleStar()} className="flex flex-col items-center gap-0.5" aria-label={starred ? "取消收藏" : "收藏"}>
              <span className={`grid size-11 place-items-center rounded-full backdrop-blur-md transition-transform active:scale-90 ${starred ? "bg-accent text-accent-ink" : "bg-black/55 text-white hover:bg-black/75"}`}>
                <HeartIcon size={20} weight={starred ? "fill" : "regular"} />
              </span>
              <span className="text-[10.5px] font-medium text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">{starred ? "已藏" : "收藏"}</span>
            </button>

            <button type="button" onClick={() => { setTagDrawer(o => !o); setBatchDrawer(false); }} className="flex flex-col items-center gap-0.5" aria-label="打标签">
              <span className={`grid size-11 place-items-center rounded-full backdrop-blur-md transition-transform active:scale-90 ${tags.length > 0 ? "bg-black/65 text-accent ring-1 ring-accent/55" : "bg-black/55 text-white hover:bg-black/75"}`}>
                <TagIcon size={20} weight={tags.length > 0 ? "fill" : "regular"} />
              </span>
              <span className="text-[10.5px] font-medium text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">{tags.length > 0 ? `${tags.length} 标签` : "标签"}</span>
            </button>

            {batchClips.length > 1 && (
              <button type="button" onClick={() => { setBatchDrawer(o => !o); setTagDrawer(false); }} className="flex flex-col items-center gap-0.5" aria-label="本合集">
                <span className="grid size-11 place-items-center rounded-full bg-black/55 text-white backdrop-blur-md transition-transform hover:bg-black/75 active:scale-90">
                  <StackIcon size={20} />
                </span>
                <span className="text-[10.5px] font-medium text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)] tabular">{current.batch_index}/{batchClips.length}</span>
              </button>
            )}

            <button type="button" onClick={toggleFit} className="flex flex-col items-center gap-0.5" aria-label={fitMode === "cover" ? "完整适应" : "铺满全屏"}>
              <span className={`grid size-11 place-items-center rounded-full backdrop-blur-md transition-transform active:scale-90 ${fitMode === "cover" ? "bg-black/65 text-accent ring-1 ring-accent/55" : "bg-black/55 text-white hover:bg-black/75"}`}>
                <FrameCornersIcon size={19} />
              </span>
              <span className="text-[10.5px] font-medium text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">{fitMode === "cover" ? "铺满" : "适应"}</span>
            </button>

            <button type="button" onClick={() => setLandscape(l => !l)} className="flex flex-col items-center gap-0.5 sm:hidden" aria-label={landscape ? "退出横屏" : "横屏播放"}>
              <span className="grid size-11 place-items-center rounded-full bg-black/55 text-white backdrop-blur-md transition-transform active:scale-90">
                {landscape ? <CornersInIcon size={19} /> : <CornersOutIcon size={19} />}
              </span>
              <span className="text-[10.5px] font-medium text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">{landscape ? "竖屏" : "横屏"}</span>
            </button>

            <button type="button" onClick={() => void deleteCurrent()} className="flex flex-col items-center gap-0.5" aria-label="删除此视频">
              <span className={`grid size-11 place-items-center rounded-full backdrop-blur-md transition-transform active:scale-90 ${confirmDel ? "bg-danger text-white" : "bg-black/55 text-white/85 hover:bg-danger/85 hover:text-white"}`}>
                <TrashIcon size={19} />
              </span>
              <span className="text-[10.5px] font-medium text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">{confirmDel ? "确认删" : "删除"}</span>
            </button>
          </div>
        )}

        {/* Bottom Info + Upgraded Scrubber */}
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
              <div ref={trackRef} className="group/sbar relative flex h-6 flex-1 cursor-pointer touch-none items-center"
                onPointerDown={e => {
                  e.stopPropagation();
                  const r = ratioAtPointer(e.clientX, e.clientY);
                  if (r === null) return;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setScrubTime(r * duration);
                }}
                onPointerMove={e => {
                  if (scrubTime === null) return;
                  e.stopPropagation();
                  const r = ratioAtPointer(e.clientX, e.clientY);
                  if (r !== null) setScrubTime(r * duration);
                }}
                onPointerUp={e => {
                  if (scrubTime === null) return;
                  e.stopPropagation();
                  const r = ratioAtPointer(e.clientX, e.clientY);
                  const target = r !== null ? r * duration : scrubTime;
                  if (videoRef.current) videoRef.current.currentTime = target;
                  setTime(target);
                  setScrubTime(null);
                }}
                onPointerCancel={() => setScrubTime(null)}>
                <div className={`relative w-full overflow-hidden rounded-full bg-white/22 transition-[height] duration-150 ${scrubTime !== null ? "h-[6px]" : "h-[3px] group-hover/sbar:h-[5px]"}`}>
                  <span className="absolute inset-y-0 left-0 origin-left bg-white/30" style={{ width: "100%", transform: `scaleX(${bufPct})` }} />
                  <span className="absolute inset-y-0 left-0 origin-left bg-accent" style={{ width: "100%", transform: `scaleX(${pct})` }} />
                </div>
                {duration > 0 && (
                  <span className={`pointer-events-none absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent shadow-[0_0_0_4px_rgb(196_236_92/0.25)] transition-transform ${scrubTime !== null ? "scale-115" : "scale-0 group-hover/sbar:scale-100"}`}
                    style={{ left: `${pct * 100}%` }} />
                )}
              </div>
              <span className="shrink-0 whitespace-nowrap font-mono text-[11px] text-white/75 tabular">
                {formatClock(shownTime)} / {duration ? formatClock(duration) : "--:--"}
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
