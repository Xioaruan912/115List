import { preferredQualityFor,qualityKey } from "../../../lib/playbackPolicy";
import { PlaybackDiagnostics, usePlaybackClock } from "../../../components/PlaybackDiagnostics";
import { bufferAhead, connectionHints, preloadLevel } from "../../../lib/playbackHealth";
import { ShortStandby } from "../../../lib/shortStandby";
import { shortSwipeRelease } from "../../../lib/shortSwipe";
import { ShortPreview } from "../../../components/ShortPreview";
import { ShortQueue } from "../../../components/ShortQueue";
import {
  ListBulletsIcon, LockOpenIcon, LockSimpleIcon, ArrowClockwiseIcon, ArrowCounterClockwiseIcon, ArrowsClockwiseIcon, CaretDownIcon, CaretLeftIcon, CaretUpIcon, CheckIcon, CornersInIcon, CornersOutIcon,
  EyeIcon, EyeSlashIcon, FastForwardIcon, FrameCornersIcon, HeartIcon, PauseIcon, PlayIcon, PlusIcon,
  RepeatIcon, SkipForwardIcon, SlidersHorizontalIcon, SpeakerHighIcon, SpeakerSlashIcon, StackIcon, TagIcon,
  TrashIcon, XIcon,
} from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { PrivatePhone,budget,hidePrivate } from "../../devices/phone/private/Session";
import {fineSeek} from "../../devices/phone/private/policy";
import {useShortZoom} from "../../devices/phone/private/useShortZoom";
import { useContext,useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { adultImageSrc } from "../../../api/adult";
import type { CloudQuality } from "../../../api/fs";
import {
  formatShortTitle, prettyShortTag, ShortPlayCache, shorts, sortShortTags, type ShortItem, type ShortsListResp, type ShortsPlayResp,
} from "../../../api/shorts";
import { useWakeLock } from "../../../hooks/useWakeLock";
import { apiBase } from "../../../lib/config";
import { formatBytes } from "../../../lib/format";
import {
  createOptimizedHls, getCachedHls, prefetchHlsSegments, preloadHlsModule, qualityShortSide, resolveCloudStream,
} from "../../../lib/hlsPrewarm";
import { rubberband, spring } from "../../../lib/motion";
import {
  SHORT_SPEEDS, loadFit, loadShortsLoop, loadSound, loadSpeed, mapRotatedDelta,
  saveFit, saveShortsLoop, saveSound, saveSpeed, swipeSeekSeconds, type VideoFit,
} from "../../../lib/playerPrefs";
import { formatClock } from "../../../lib/progress";
import { cheapestShortQuality, loadShortsSaver, mayRefreshShortTicket, saveShortsSaver, shortIdentity, warmPlan } from "../../../lib/shortsPlayback";
import { toast } from "../../../stores/toast";
import { usePlayerDevice } from "../../shared/device";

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
  return preferredQualityFor("short");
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

function NeighborSlide({ item, fitMode }: { item: ShortItem | null; fitMode: VideoFit }) {
  if (!item) return null;
  const thumb = item.thumb ? adultImageSrc(item.thumb) : "";
  return (
    <div className="relative size-full overflow-hidden bg-black">
      {thumb && (
        <>
          <img src={thumb} alt="" aria-hidden className="pointer-events-none absolute inset-0 size-full scale-110 object-cover opacity-30 blur-lg" />
          <img src={thumb} alt="" className={`relative size-full ${fitMode === "cover" ? "object-cover" : "object-contain"}`} />
        </>
      )}
    </div>
  );
}

export function PrivateShortsPlayer({
  items: initialItems,
  allItems,
  allTags,
  startIndex,
  onClose,
  onMutate,
  onActiveKeyChange,
  dataSaver: configuredSaver,
  onDataSaverChange,
  initialTime = 0,
  onResumePoint, incognito = false, onLock, onSignal,
}: {
  items: ShortItem[];
  allItems: ShortItem[];
  allTags: string[];
  startIndex: number;
  onClose: (queue: ShortItem[]) => void;
  onMutate: () => void;
  onActiveKeyChange?: (key: string) => void;
  dataSaver?: boolean;
  onDataSaverChange?: (enabled: boolean) => void;
  initialTime?: number;
  incognito?: boolean;
  onLock?: () => void;
  onSignal?: (key: string, ratio: number) => void;
  onResumePoint?: (item: ShortItem, time: number) => void;
}) {
  const client = useQueryClient();
  const reducedMotion = useReducedMotion();
  const { device } = usePlayerDevice();
  const mobile=useContext(PrivatePhone);
  const phone=device==="phone"?mobile?.session:undefined;
  const options=phone?.get();
  const covered=!!phone && !!mobile?.covered;
  const left=options?.hand==="left";
  const allowTouchBrightness = device !== "pc";
  const [playlistItems, setPlaylistItems] = useState<ShortItem[]>(initialItems);
  const [activeTagFeed, setActiveTagFeed] = useState<string>("");
  const savedPlaylistRef = useRef<{ items: ShortItem[]; index: number } | null>(null);
  const items = playlistItems;
  const [index, setIndex] = useState(() => Math.max(0, Math.min(startIndex, initialItems.length - 1)));
  const current = items[index];
  const prevItem = items.length > 1 ? items[(index - 1 + items.length) % items.length] : null;
  const nextItem = items.length > 1 ? items[(index + 1) % items.length] : null;

  const [loop, setLoop] = useState(()=>options?.loop??loadShortsLoop());
  const [queueOpen, setQueueOpen] = useState(false);
  const [locked, setLocked] = useState(false);
  const [brightness, setBrightness] = useState(phone?.level??1);
  const [sideGestures, setSideGestures] = useState(options?.light??true);
  const resumeQueue = useRef(false);
  const direction = useRef(1);
  const lastSwipe = useRef(0);
  const settleDelay = useRef(360);
  const viewing = useRef({ seconds: 0, last: 0, duration: 0 });
  useEffect(() => {
    const sample = { seconds: 0, last: 0, duration: 0 };
    viewing.current = sample;
    return () => {
      if (current && sample.seconds > 0 && sample.duration > 0 && !incognito) {
        onSignal?.(current.key, sample.seconds / sample.duration);
      }
    };
  }, [current?.key, incognito, onSignal]);
  const [cleanMode, updateClean] = useState(options?.clean??false);
  const setCleanMode=(clean:boolean)=>{updateClean(clean);phone?.set({clean})};
  const [speed, setSpeed] = useState(() => options?.shortSpeed??loadSpeed(SHORT_SPEEDS, 1,":short"));
  const [fitMode, setFitMode] = useState<VideoFit>(() => options?.tall??loadFit("short"));
  const [{ volume, muted }, setSound] = useState(()=>phone?.sound()??loadSound(":short"));
  const [qualityPref, setQualityPref] = useState(()=>phone?preferredQualityFor("phone-short"):preferredQuality());
  const [localSaver, setLocalSaver] = useState(loadShortsSaver);
  const dataSaver = configuredSaver ?? localSaver;
  const originOnly = !dataSaver && qualityPref === "origin";
  const identity = current ? shortIdentity(current) : "";
  const attempt = useMemo(() => ({ usedFresh: false, pendingFresh: false }), [identity, dataSaver, originOnly]);
  const [abrHeight, setAbrHeight] = useState(0);
  const [landscape, setLandscape] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(true);
  const [showSpinner, setShowSpinner] = useState(false);
  const [hasFrame, setHasFrame] = useState(false);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [blocked, setBlocked] = useState(false);
  const [failed, setFailed] = useState(false);
  const [usingOrigin, setUsingOrigin] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [scrubTime, setScrubTime] = useState<number | null>(null);
  const [scrubBaseTime, setScrubBaseTime] = useState<number | null>(null);
  const [hold2x, setHold2x] = useState(false);
  const [heartPop, setHeartPop] = useState<{ id: number; x: number; y: number } | null>(null);
  const [tagDrawer, setTagDrawer] = useState(false);
  const [batchDrawer, setBatchDrawer] = useState(false);
  const [settingsDrawer, setSettingsDrawer] = useState(false);
  const [newTag, setNewTag] = useState("");
  const [confirmDel, setConfirmDel] = useState(false);
  const [localStar, setLocalStar] = useState<Record<string, boolean>>({});
  const [localTags, setLocalTags] = useState<Record<string, string[]>>({});
  const [playState, setPlayState] = useState<{ attempt: typeof attempt; info: ShortsPlayResp } | null>(null);
  const playInfo = playState?.attempt === attempt ? playState.info : null;
  const [reload, setReload] = useState<{ attempt: typeof attempt; token: number } | null>(null);
  const fresh = reload?.attempt === attempt;
  const [failureHint, setFailureHint] = useState("");
  const [offerAutoRecovery, setOfferAutoRecovery] = useState(false);
  const lowQuality = dataSaver ? cheapestShortQuality(playInfo?.qualities) : undefined;
  const sourcePref = dataSaver ? lowQuality?.name || "" : qualityPref;
  const [notice, setNotice] = useState("");
  useWakeLock(playing);

  const { w: vw, h: vh } = useWindowSize();
  const track = useRef<HTMLDivElement>(null);
  const offset = useRef(0);
  const settling = useRef<{ animation: Animation; delta: number; finish: () => void } | null>(null);
  const moveTrack = (y: number) => {
    offset.current = y;
    if (track.current) track.current.style.transform = y ? `translate3d(0,${y}px,0)` : "";
  };
  const resetTrack = useCallback(() => {
    settling.current?.animation.cancel();
    settling.current = null;
    moveTrack(0);
  }, []);

  const feedRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  // Source changes pause/load the element as teardown, not as a user decision.
  const wantsPlayback = useRef(!document.hidden);
  const readyIdentity = useRef("");
  const failedOrigin = useRef("");
  const hlsRef = useRef<{ destroy: () => void } | null>(null);
  const [slot, setSlot] = useState(0);
  const [prepared, setPrepared] = useState(false);
  const spare = useRef<HTMLVideoElement>(null);
  const standby = useRef<ShortStandby | null>(null);
  const promotion = useRef<ShortStandby | null>(null);
  const clock = usePlaybackClock(videoRef, identity);
  useEffect(() => () => { promotion.current?.release(); }, []);
  const preloadCache = useRef(new ShortPlayCache());
  const watchedSentRef = useRef<Set<string>>(new Set());
  const gestureRef = useRef<{
    x: number;
    y: number;
    at: number;
    axis: "v" | "h" | "light" | null;
    light: number;
    baseTime: number;
    edge: boolean;
    fine?:{x:number;at:number};
    samples: Array<{ pos: number; t: number }>;
  } | null>(null);
  const tapRef = useRef<{ at: number; timer: number }>({ at: 0, timer: 0 });
  const holdRef = useRef<{ timer: number; active: boolean }>({ timer: 0, active: false });
  const trackRef = useRef<HTMLDivElement>(null);
  const precision=useRef<{x:number;y:number;fine?:{x:number;at:number}}>({x:0,y:0});
  const progressInput = useRef<HTMLInputElement>(null);
  const wheelRef = useRef({ sum: 0, last: 0, lockUntil: 0 });
  const pendingSeekRef = useRef<{ identity: string; seconds: number } | null>(
    current && initialTime > 0 ? { identity, seconds: initialTime } : null);
  const lastPosition = useRef(pendingSeekRef.current);
  const explicitSeek = useRef<{ identity: string; seconds: number } | null>(null);
  const nativeErrorRef = useRef<(() => void) | null>(null);
  const recordPosition = useCallback((seconds: number) => {
    if (!current || !Number.isFinite(seconds) || seconds < 0) return;
    lastPosition.current = { identity, seconds };
    onResumePoint?.(current, seconds);
  }, [current, identity, onResumePoint]);
  const commitSeek = useCallback((seconds: number) => {
    const v = videoRef.current;
    if (!current || !v || !Number.isFinite(seconds) || duration <= 0 || readyIdentity.current !== identity) return;
    const maxPos = duration > 0.2 ? duration - 0.1 : duration;
    const target = Math.min(maxPos, Math.max(0, seconds));
    explicitSeek.current = { identity, seconds: target };
    v.currentTime = target;
    setTime(target);
    recordPosition(target);
  }, [current, duration, identity, recordPosition]);
  const closeFeed = useCallback(() => {
    const v = videoRef.current;
    if (explicitSeek.current?.identity === identity) recordPosition(explicitSeek.current.seconds);
    else if (v && !v.ended && !v.seeking && readyIdentity.current === identity) recordPosition(v.currentTime);
    onClose(items);
  }, [identity, items, onClose, recordPosition]);
  const readTime = (v: HTMLVideoElement | null): void => {
    const explicit = explicitSeek.current;
    const last = lastPosition.current;
    const pending = pendingSeekRef.current;
    const seconds = explicit?.identity === identity ? explicit.seconds
      : v && readyIdentity.current === identity && !v.ended && !v.seeking ? v.currentTime
      : pending?.identity === identity ? pending.seconds
      : last?.identity === identity ? last.seconds : undefined;
    if (seconds !== undefined && Number.isFinite(seconds) && seconds >= 0) pendingSeekRef.current = { identity, seconds };
  };
  const scrubValRef = useRef<number | null>(null);
  scrubValRef.current = scrubTime;

  useEffect(() => {
    if (!originOnly) void preloadHlsModule().catch(() => undefined);
  }, [originOnly]);

  useEffect(() => {
    if (current?.key) onActiveKeyChange?.(current.key);
  }, [current?.key, onActiveKeyChange]);

  useEffect(() => {
    if (!waiting || failed || blocked) {
      setShowSpinner(false);
      return;
    }
    const t = window.setTimeout(() => setShowSpinner(true), 420);
    return () => clearTimeout(t);
  }, [waiting, failed, blocked]);

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(""), 2200);
    return () => clearTimeout(t);
  }, [notice]);

  useEffect(() => {
    const previous = document.activeElement;
    feedRef.current?.focus({ preventScroll: true });
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);

  const fitKey=(naturalSize.w && naturalSize.h?naturalSize.w>naturalSize.h:(current?.width??0)>(current?.height??0))?"wide":"tall";
  const fitOrientation=useRef(fitKey);
  fitOrientation.current=fitKey;
  useEffect(()=>{
    if(!phone || !("mediaSession" in navigator) || typeof MediaMetadata==="undefined")return;
    const neutral=new MediaMetadata({title:"视频播放"});
    if(!covered)navigator.mediaSession.metadata=neutral;
    return ()=>{if(navigator.mediaSession.metadata===neutral)navigator.mediaSession.metadata=null};
  },[phone,covered]);
  const zoom=useShortZoom(!!phone,videoRef,identity,landscape,!!options?.smartCrop && !incognito && !dataSaver && fitMode==="contain",hasFrame && !covered && playing && !waiting);
  useEffect(()=>{if(phone)setFitMode(phone.get()[fitKey])},[phone,identity,fitKey]);
  useEffect(()=>{if(covered){setSound(s=>({...s,muted:true}));resumeQueue.current=false;wantsPlayback.current=false}},[covered]);
  // A delayed single tap or hold must never act on a different clip.
  useEffect(() => {
    const cancelGestures = () => {
      clearTimeout(tapRef.current.timer);
      tapRef.current.at = 0;
      clearTimeout(holdRef.current.timer);
      holdRef.current.active = false;
      gestureRef.current = null;
    };
    const pauseHidden = () => {
      if (!document.hidden) return;
      cancelGestures();
      wantsPlayback.current = false;
      resumeQueue.current = false;
      videoRef.current?.pause();
      setHold2x(false);
      setWaiting(false);
      setScrubTime(null);
      setScrubBaseTime(null);
      resetTrack();
    };
    setHold2x(false);
    setNotice("");
    document.addEventListener("visibilitychange", pauseHidden);
    return () => {
      cancelGestures();
      resetTrack();
      document.removeEventListener("visibilitychange", pauseHidden);
    };
  }, [identity, resetTrack]);

  const getPlay = useCallback((item: ShortItem, signal?: AbortSignal) =>
    preloadCache.current.get(item, () => signal ? shorts.play(item.key, qualityPref, { signal }) : shorts.play(item.key, qualityPref), originOnly, signal), [qualityPref, originOnly]);

  const requestFresh = (manual = false): boolean => {
    if (!current || attempt.pendingFresh || (!manual && (attempt.usedFresh || originOnly))) return false;
    attempt.usedFresh = true;
    attempt.pendingFresh = true;
    if (playInfo) readTime(videoRef.current);
    preloadCache.current.delete(current.key);
    setPlayState(null);
    setWaiting(true);
    setFailed(false);
    setReload(prev => ({ attempt, token: (prev?.token ?? 0) + 1 }));
    return true;
  };
  const terminal = (hint = "", offerAuto = false): void => {
    nativeErrorRef.current = null;
    const v = videoRef.current;
    readTime(v);
    readyIdentity.current = "";
    hlsRef.current?.destroy();
    hlsRef.current = null;
    if (v?.getAttribute("src")) { v.pause(); v.removeAttribute("src"); v.load(); }
    setFailureHint(hint);
    setOfferAutoRecovery(offerAuto);
    clock.failures++;
    setFailed(true);
    setWaiting(false);
    setBlocked(false);
  };

  const toggleDataSaver = (): void => {
    readTime(videoRef.current);
    const next = !dataSaver;
    if(!phone)saveShortsSaver(next);
    setLocalSaver(next);
    onDataSaverChange?.(next);
    setNotice(next ? "已开启省流模式" : "已关闭省流模式");
  };

  const go = useCallback((delta: number) => {
    const now=performance.now();
    const dir=delta<0?-1:1;
    settleDelay.current=lastSwipe.current && now-lastSwipe.current<450?650:direction.current===dir?300:420;
    lastSwipe.current=now;
    direction.current=dir;
    if (items.length > 1) {
      wantsPlayback.current = true;
      const target = items[(index + delta + items.length) % items.length];
      const ready = !incognito && !dataSaver && standby.current?.take(target, qualityPref);
      if (ready) {
        if (promotion.current && promotion.current !== ready) promotion.current.release();
        promotion.current = ready;
        setSlot(previous => 1 - previous);
      }
    }
    setConfirmDel(false);
    setTagDrawer(false);
    setBatchDrawer(false);
    setSettingsDrawer(false);
    setIndex(cur => {
      if (items.length <= 1) return 0;
      const next = cur + delta;
      if (next < 0) return items.length - 1;
      if (next >= items.length) return 0;
      return next;
    });
  }, [items, index, incognito, dataSaver, qualityPref]);

  // Keep the release transform on the compositor. A second swipe accepts the
  // previous destination immediately, even if its last frame hasn't run yet.
  const settleTrack = (delta = 0, duration = 155) => {
    const node = track.current;
    const target = -delta * (landscape ? vw : vh);
    if(phone && delta && videoRef.current){videoRef.current.muted=true;videoRef.current.pause()}
    const commit = () => {
      resetTrack();
      if (delta && !document.hidden && !phone?.shield) flushSync(() => {
        setHasFrame(false);
        go(delta);
      });
    };
    if (!node || reducedMotion || !node.animate || Math.abs(target - offset.current) < 1) {
      commit();
      return;
    }
    const animation = node.animate([
      { transform: `translate3d(0,${offset.current}px,0)` },
      { transform: `translate3d(0,${target}px,0)` },
    ], { duration, easing: "cubic-bezier(.2,.65,.28,1)", fill: "forwards" });
    const finish = () => {
      if (settling.current?.animation === animation) commit();
    };
    settling.current = { animation, delta, finish };
    animation.onfinish = finish;
  };

  const toggleMute = useCallback(() => {
    setSound(state => {
      const next = { ...state, muted: !state.muted };
      const v = videoRef.current;
      if (v) { v.muted = next.muted; v.volume = next.volume; }
      if(phone)phone.hear(next.muted);else if(!incognito)saveSound(next,":short");
      setNotice(next.muted ? "已静音" : "已开启声音");
      return next;
    });
  }, [phone, incognito]);

  const updateVolume = useCallback((val: number) => {
    const vol = Math.min(1, Math.max(0, val));
    const next = { volume: vol, muted: vol === 0 };
    setSound(next);
    const v = videoRef.current;
    if (v) { v.volume = next.volume; v.muted = next.muted; }
    if(phone)phone.hear(next.muted);else if(!incognito)saveSound(next,":short");
  }, [phone, incognito]);

  const applyFit = useCallback((next: VideoFit) => {
    setFitMode(next);
    if(phone)phone.set({[fitOrientation.current]:next});else if(!incognito)saveFit("short", next);
    setNotice(next === "cover" ? "画面：铺满全屏" : "画面：完整适应");
  }, [phone, incognito]);

  const toggleFit = useCallback(() => {
    setFitMode(cur => {
      const next: VideoFit = cur === "contain" ? "cover" : "contain";
      if(phone)phone.set({[fitOrientation.current]:next});else if(!incognito)saveFit("short", next);
      setNotice(next === "cover" ? "画面：铺满全屏" : "画面：完整适应");
      return next;
    });
  }, [phone, incognito]);

  const applySpeed = useCallback((nextSpeed: number) => {
    setSpeed(nextSpeed);
    if(phone)phone.set({shortSpeed:nextSpeed});else if(!incognito)saveSpeed(nextSpeed,":short");
    if (videoRef.current) videoRef.current.playbackRate = nextSpeed;
    setNotice(`播放速度 ${nextSpeed}×`);
  }, [phone, incognito]);

  const cycleSpeed = useCallback(() => {
    setSpeed(cur => {
      const idx = SHORT_SPEEDS.indexOf(cur as (typeof SHORT_SPEEDS)[number]);
      const next = SHORT_SPEEDS[((idx >= 0 ? idx : 1) + 1) % SHORT_SPEEDS.length];
      if(phone)phone.set({shortSpeed:next});else if(!incognito)saveSpeed(next,":short");
      if (videoRef.current) videoRef.current.playbackRate = next;
      setNotice(`播放速度 ${next}×`);
      return next;
    });
  }, [phone, incognito]);

  const toggleLoop = useCallback(() => {
    setLoop(prev => {
      const next = !prev;
      if(phone)phone.set({loop:next});else saveShortsLoop(next);
      setNotice(next ? "单条循环" : "播完自动连播");
      return next;
    });
  }, [phone]);

  const chooseQuality = (pref: string, recovery = false): void => {
    readTime(videoRef.current);
    if (recovery) failedOrigin.current = identity;
    else if (pref === "origin") failedOrigin.current = "";
    setAbrHeight(0);
    if ((pref === "origin") !== originOnly) setPlayState(null);
    setQualityPref(pref);
    setSettingsDrawer(false);
    if (!recovery) {
      try { if(!incognito)localStorage.setItem(qualityKey(phone?"phone-short":"short"), pref); } catch { /* ignore */ }
    }
    setNotice(pref === "origin" ? "已切换：原画直连" : !pref || pref === "auto" ? "已开启智能自适应清晰度" : `已切换：${pref}`);
  };

  // Load current item's HLS ticket first so active clip never contends with neighbors.
  useEffect(() => {
    if (!current) return;
    let alive = true;
    const ctrl = new AbortController();
    const v = videoRef.current;
    readyIdentity.current = "";
    const rawWarm = promotion.current;
    const warm = rawWarm && !fresh && !dataSaver && rawWarm.video === v && rawWarm.matches(current, sourcePref) && !v.error && v.readyState >= 2 ? rawWarm : null;
    if (rawWarm && !warm) {
      rawWarm.release();
      promotion.current = null;
    }
    setPrepared(!!warm);
    if (v && !warm) {
      v.pause();
      v.removeAttribute("src");
      v.load();
    }
    setPlayState(null);
    setFailureHint("");
    setOfferAutoRecovery(false);
    setWaiting(true);
    setShowSpinner(false);
    setHasFrame(false);
    setAbrHeight(0);
    setNaturalSize({ w: 0, h: 0 });
    setFailed(false);
    setBlocked(false);
    setUsingOrigin(false);
    setTime(0);
    setBufferedEnd(0);
    setScrubTime(null);
    setScrubBaseTime(null);
    setDuration(current.duration || 0);
    if (warm) {
      setPlayState({ attempt, info: warm.info });
      return;
    }
    const opening = fresh || dataSaver
      ? shorts.play(current.key, dataSaver ? undefined : qualityPref, {
        signal: ctrl.signal, saver: dataSaver || undefined, fresh: fresh || undefined,
      })
      : getPlay(current, ctrl.signal);
    opening
      .then(info => {
        if (!alive) return;
        attempt.pendingFresh = false;
        setPlayState({ attempt, info });
      })
      .catch(error => {
        if (!alive) return;
        attempt.pendingFresh = false;
        if (!(mayRefreshShortTicket(error) && requestFresh())) terminal();
      });

    return () => { alive = false; ctrl.abort(); };
  }, [attempt, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  // Protect the active buffer first. Rapid swipes never start a speculative
  // decoder, and changing direction drops the old neighbour immediately.
  const streamHealthy = (!phone || (!covered && scrubTime===null)) && playing && hasFrame && !waiting && !failed && !blocked && !queueOpen
    && (bufferedEnd - time >= 3 || (duration > 0 && bufferedEnd >= duration - .2));
  useEffect(() => {
    if (dataSaver || incognito || !current || !streamHealthy || items.length <= 1 || document.hidden) return;
    const connection = connectionHints();
    const ctrl = new AbortController();
    let candidate: ShortStandby | undefined;
    const stop = () => {
      ctrl.abort();
      candidate?.discard();
      if (standby.current === candidate) standby.current = null;
    };
    const run = async () => {
      const v = videoRef.current;
      const level = phone?budget():preloadLevel();
      if (!v || v.paused || v.seeking || document.hidden || level === "off" || ctrl.signal.aborted) return;
      if (bufferAhead(v) < Math.min(3, v.duration - v.currentTime - .2)) return;
      const [target] = warmPlan(items.length, index, direction.current);
      const near = items[target];
      if (!near || near.key === current.key) return;
      try {
        const info = await getPlay(near, ctrl.signal);
        if (ctrl.signal.aborted || document.hidden) return;
        if (level === "full" && spare.current) {
          candidate = new ShortStandby(spare.current, near, info, qualityPref);
          standby.current = candidate;
          await candidate.prepare(near.size);
          if(phone && !ctrl.signal.aborted && !document.hidden && !phone.shield && items.length>2 && budget()==="full"){
            const farther=items[(index+direction.current*2+items.length)%items.length];
            if(farther && farther.key!==current.key && bufferAhead(v)>4)await getPlay(farther,ctrl.signal).catch(()=>undefined);
          }
        } else if (!originOnly) {
          await prefetchHlsSegments(info.ticket, info.qualities, qualityPref, 1, ctrl.signal);
        }
      } catch { stop(); }
    };
    const timer = window.setTimeout(() => void run(), settleDelay.current);
    document.addEventListener("visibilitychange", stop);
    connection?.addEventListener?.("change", stop);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", stop);
      connection?.removeEventListener?.("change", stop);
      stop();
    };
  }, [phone,incognito, dataSaver, streamHealthy, identity, index, items, qualityPref, getPlay, originOnly]);

  // Mid-clip stall rescue: downgrade fixed high bitrate to ABR auto if buffering stalls.
  useEffect(() => {
    if (dataSaver || !playing || !hasFrame || !waiting || failed || blocked || usingOrigin) return;
    if (!qualityPref || qualityPref === "auto" || qualityPref === "origin" || (playInfo?.qualities?.length ?? 0) <= 1) return;
    const timer = window.setTimeout(() => {
      const v = videoRef.current;
      if (!v || v.seeking || v.paused || document.hidden || !navigator.onLine || bufferAhead(v) > 1) return;
      readTime(v);
      setAbrHeight(0);
      setQualityPref("");
      setNotice("缓存跟不上，已切至智能流畅模式");
    }, 3800);
    return () => clearTimeout(timer);
  }, [dataSaver, hasFrame, waiting, failed, blocked, qualityPref, playInfo, playing, usingOrigin]); // eslint-disable-line react-hooks/exhaustive-deps

  const applyMetadata = (v: HTMLVideoElement) => {
    readyIdentity.current = identity;
    v.volume = volume;
    v.muted = !!phone?.shield || muted;
    v.playbackRate = speed;
    const dur = v.duration || current.duration || 0;
    setDuration(dur);
    if (v.videoWidth > 0 && v.videoHeight > 0) {
      setNaturalSize({ w: v.videoWidth, h: v.videoHeight });
      if (!incognito && (!current.width || !current.height || !current.duration)) {
        client.setQueryData<ShortsListResp>(["shorts-list"], old => {
          if (!old) return old;
          return {
            ...old,
            items: old.items.map(x => (x.key === current.key
              ? { ...x, width: v.videoWidth, height: v.videoHeight, duration: x.duration || dur }
              : x)),
          };
        });
        void shorts.markWatched(current.key, {
          meta_only: true,
          width: v.videoWidth,
          height: v.videoHeight,
          duration: dur || undefined,
        }).catch(() => undefined);
      }
    }
    const seek = pendingSeekRef.current;
    if (seek?.identity === identity && Number.isFinite(v.duration) && v.duration > 0) {
      v.currentTime = Math.min(v.duration, seek.seconds);
      setTime(v.currentTime);
      pendingSeekRef.current = null;
    }
  };

  // Attach HLS stream (with synchronous module attach, ABR master playlist, and origin fallback).
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !playInfo || !current) return;
    hlsRef.current?.destroy();
    hlsRef.current = null;
    let cancelled = false;
    const warm = promotion.current;
    promotion.current = null;
    const adopted = warm && warm.video === v && warm.info === playInfo && !v.error && v.readyState >= 2 ? warm : null;
    if (warm && !adopted) { warm.release(); setPrepared(false); }
    if (adopted) {
      applyMetadata(v);
      setHasFrame(true);
      setWaiting(false);
      if (v.buffered.length) setBufferedEnd(v.buffered.end(v.buffered.length - 1));
    }

    const start = () => {
      v.volume = volume;
      v.muted = !!phone?.shield || muted;
      v.playbackRate = speed;
      if (!wantsPlayback.current || document.hidden || phone?.shield) { setWaiting(false); return; }
      v.play().catch((err: unknown) => {
        if (!cancelled && err instanceof DOMException && err.name === "NotAllowedError") {
          setBlocked(true);
          setWaiting(false);
        }
      });
    };

    const startOrigin = (fallbackNotice?: string): boolean => {
      if (dataSaver || failedOrigin.current === identity || !playInfo.origin_url || cancelled) return false;
      readTime(v);
      readyIdentity.current = "";
      hlsRef.current?.destroy();
      hlsRef.current = null;
      setUsingOrigin(true);
      nativeErrorRef.current = () => terminal(
        originOnly ? "原画中断，可以改用自动画质。" : "当前播放源不可用。",
        originOnly
      );
      if (fallbackNotice) setNotice(fallbackNotice);
      v.src = `${apiBase}${playInfo.origin_url}`;
      v.load();
      start();
      return true;
    };

    const finish = (mayUseOrigin = true): void => {
      if (!mayUseOrigin || !startOrigin("转码不可用，已切至原画直连")) {
        terminal(dataSaver ? "省流模式不会回退原画，可重试或跳到下一条。" : "");
      }
    };
    const recover = (status?: number): void => {
      if (cancelled || attempt.pendingFresh) return;
      // Do not automatically retry access denial or throttling. A missing,
      // expired, or interrupted stream gets one new authorised ticket.
      if (status === 401 || status === 403 || status === 423 || status === 429) { finish(false); return; }
      if (!requestFresh()) finish();
    };
    const stream = resolveCloudStream(playInfo.ticket, dataSaver ? (lowQuality ? [lowQuality] : []) : playInfo.qualities, sourcePref);
    const cleanup = () => {
      cancelled = true;
      readyIdentity.current = "";
      nativeErrorRef.current = null;
      hlsRef.current?.destroy();
      hlsRef.current = null;
      v.pause();
      v.removeAttribute("src");
      v.load();
    };
    if (stream.mode === "none") {
      if (adopted) {
        setUsingOrigin(true);
        nativeErrorRef.current = () => terminal("原画中断，可以改用自动画质。", originOnly);
        start();
      } else if (!startOrigin()) terminal(dataSaver ? "没有可用的 720p 或更低转码，省流模式不会播放原画。"
        : failedOrigin.current === identity ? "没有可用的云端转码，暂未重新尝试原画。" : "");
      return cleanup;
    }

    setUsingOrigin(false);
    nativeErrorRef.current = () => recover();
    const playlist = stream.playlistUrl;
    const native = v.canPlayType("application/vnd.apple.mpegurl") !== "" && /Apple/.test(navigator.vendor);
    if (native) {
      if (!adopted) { v.src = playlist; v.load(); }
      start();
    } else {
      const attachHls = (Hls: typeof import("hls.js").default) => {
        if (cancelled) return;
        if (!Hls.isSupported()) {
          if (v.canPlayType("application/vnd.apple.mpegurl")) { v.src = playlist; v.load(); start(); }
          else finish();
          return;
        }
        const hls = adopted?.hls ?? (dataSaver
          ? new Hls({ startFragPrefetch: false, maxBufferLength: 12, maxMaxBufferLength: 20, backBufferLength: 4 })
          : createOptimizedHls(Hls, "short"));
        hlsRef.current = hls;
        let mediaRetries = 0;
        hls.on(Hls.Events.LEVEL_SWITCHED, (_e, data) => {
          const lv = hls.levels?.[data.level];
          const ss = lv ? (lv.width > 0 && lv.height > 0 ? Math.min(lv.width, lv.height) : lv.height) : 0;
          if (ss > 0) setAbrHeight(ss);
        });
        hls.on(Hls.Events.ERROR, (_e, data) => {
          if (cancelled || !data.fatal) return;
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetries < 1) {
            mediaRetries++;
            hls.recoverMediaError();
          } else if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            recover(data.response?.code);
          } else finish();
        });
        if (!adopted?.hls) {
          hls.loadSource(playlist);
          hls.attachMedia(v);
        }
        start();
      };

      const syncHls = getCachedHls();
      if (syncHls) {
        attachHls(syncHls);
      } else {
        void preloadHlsModule()
          .then(attachHls)
          .catch(() => {
            if (cancelled) return;
            finish();
          });
      }
    }
    return cleanup;
  }, [playInfo, sourcePref, dataSaver]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!waiting || blocked || failed || !playInfo || usingOrigin) return;
    let timer = 0;
    const schedule = () => {
      window.clearTimeout(timer);
      if (document.visibilityState === "hidden") return;
      timer = window.setTimeout(() => {
        if (hasFrame && videoRef.current?.paused) return;
        if (!requestFresh()) terminal(dataSaver ? "加载时间过长，省流模式不会回退原画。" : "加载时间过长，请重试。");
      }, 16_000);
    };
    schedule();
    document.addEventListener("visibilitychange", schedule);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [waiting, blocked, failed, playInfo, usingOrigin, attempt, hasFrame]); // eslint-disable-line react-hooks/exhaustive-deps

  const batchClips = useMemo(() => {
    if (!current?.batch_id) return [];
    return allItems
      .filter(it => it.batch_id === current.batch_id)
      .sort((a, b) => (a.batch_index ?? 0) - (b.batch_index ?? 0));
  }, [allItems, current?.batch_id]);

  const starred = current ? (localStar[current.key] ?? !!current.starred) : false;
  const tags = current ? (localTags[current.key] ?? (current.tags ?? [])) : [];

  const pendingStars = useRef(new Set<string>());
  const toggleStar = useCallback(async (forceOn?: boolean): Promise<void> => {
    if (!current) return;
    const next = forceOn !== undefined ? forceOn : !starred;
    if (pendingStars.current.has(current.key) || starred === next) return;
    pendingStars.current.add(current.key);
    setLocalStar(s => ({ ...s, [current.key]: next }));
    client.setQueryData<ShortsListResp>(["shorts-list"], old => {
      if (!old) return old;
      return { ...old, items: old.items.map(x => (x.key === current.key ? { ...x, starred: next } : x)) };
    });
    if (next) setHeartPop({ id: Date.now(), x: vw / 2, y: vh / 2 });
    try {
      await shorts.star(current.key, next);
    } catch (e) {
      setLocalStar(s => ({ ...s, [current.key]: starred }));
      client.setQueryData<ShortsListResp>(["shorts-list"], old => old && ({
        ...old, items: old.items.map(x => x.key === current.key ? { ...x, starred } : x),
      }));
      toast.error("收藏更新失败", e);
    } finally {
      pendingStars.current.delete(current.key);
    }
  }, [current, starred, client, vw, vh]);

  const seekBy = useCallback((deltaSec: number) => {
    const v = videoRef.current;
    if (!v || !duration) return;
    const from = explicitSeek.current?.identity === identity ? explicitSeek.current.seconds : v.currentTime;
    commitSeek(from + deltaSec);
    setNotice(`${deltaSec > 0 ? "+" : ""}${deltaSec}s`);
  }, [commitSeek, duration, identity]);

  const togglePlay = useCallback((): void => {
    const v = videoRef.current;
    if (!v || failed || document.hidden || !playInfo) return;
    if (v.paused || blocked) {
      wantsPlayback.current = true;
      if (blocked) { setBlocked(false); setWaiting(true); }
      void v.play().catch(() => { setBlocked(true); setWaiting(false); });
    } else {
      wantsPlayback.current = false;
      v.pause();
    }
  }, [blocked, failed, playInfo]);

  const openQueue = () => {
    resumeQueue.current = wantsPlayback.current && !failed && !blocked;
    wantsPlayback.current = false;
    clearTimeout(tapRef.current.timer);
    videoRef.current?.pause();
    setQueueOpen(true);
  };
  const closeQueue = useCallback(() => {
    setQueueOpen(false);
    feedRef.current?.focus({ preventScroll: true });
    if (resumeQueue.current && !document.hidden) {
      wantsPlayback.current = true;
      if (playInfo && !failed) void videoRef.current?.play().catch(() => setBlocked(true));
    }
    resumeQueue.current = false;
  }, [failed, playInfo]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (locked || queueOpen) {
        if (e.key === "Escape") {
          e.preventDefault();
          if (locked) setLocked(false); else closeQueue();
        }
        return;
      }
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
      if (e.key !== "Escape" && (
        tagDrawer || batchDrawer || settingsDrawer
        || e.target instanceof HTMLInputElement
        || e.target instanceof HTMLTextAreaElement
        || e.target instanceof HTMLSelectElement
        || (e.target instanceof HTMLElement && e.target.isContentEditable)
      )) return;
      const k = e.key.toLowerCase();
      if (e.key === "Escape") {
        if (settingsDrawer) setSettingsDrawer(false);
        else if (tagDrawer) setTagDrawer(false);
        else if (batchDrawer) setBatchDrawer(false);
        else if (cleanMode) setCleanMode(false);
        else if (landscape) setLandscape(false);
        else closeFeed();
      } else if (e.key === "ArrowDown" || e.key === "PageDown" || k === "j") { e.preventDefault(); go(1); }
      else if (e.key === "ArrowUp" || e.key === "PageUp" || k === "k") { e.preventDefault(); go(-1); }
      else if (e.key === "ArrowRight") {
        e.preventDefault();
        if (duration >= 8) seekBy(5);
        else go(1);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (duration >= 8) seekBy(-5);
        else go(-1);
      } else if (e.key === " ") {
        if (e.target instanceof Element && e.target.closest("button, input, [role=slider]")) return;
        e.preventDefault();
        togglePlay();
      } else if (k === "m") { e.preventDefault(); toggleMute(); }
      else if (k === "l") { e.preventDefault(); void toggleStar(); }
      else if (k === "c") { e.preventDefault(); setCleanMode(!cleanMode); }
      else if (k === "r") { e.preventDefault(); toggleLoop(); }
      else if (k === "s") { e.preventDefault(); cycleSpeed(); }
      else if (k === "f") { e.preventDefault(); toggleFit(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [locked, queueOpen, closeQueue, go, seekBy, duration, closeFeed, tagDrawer, batchDrawer, settingsDrawer, cleanMode, landscape, toggleMute, toggleStar, toggleLoop, togglePlay, cycleSpeed, toggleFit]);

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
      await shorts.remove(removedKey, true);
      preloadCache.current.delete(removedKey);
      toast.success("已删除短视频");
      setSettingsDrawer(false);
      onMutate();
      setPlaylistItems(prev => {
        const nextList = prev.filter(it => it.key !== removedKey);
        if (nextList.length === 0) {
          onClose([]);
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

  const startHold = (): void => {
    clearTimeout(holdRef.current.timer);
    holdRef.current.timer = window.setTimeout(() => {
      const v = videoRef.current;
      if (!v || v.paused) return;
      holdRef.current.active = true;
      v.playbackRate = options?.hold??2;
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
    if (!activeTagFeed) {
      savedPlaylistRef.current = { items: playlistItems, index };
    }
    const curIdx = matched.findIndex(it => it.key === current.key);
    setPlaylistItems(matched);
    setIndex(curIdx >= 0 ? curIdx : 0);
    setActiveTagFeed(t);
    toast.info(`已切换至 #${prettyShortTag(t)} 连刷（${matched.length} 条）`);
  };

  const restoreSavedPlaylist = (): void => {
    const saved = savedPlaylistRef.current;
    savedPlaylistRef.current = null;
    setActiveTagFeed("");
    if (saved) {
      setPlaylistItems(saved.items);
      setIndex(Math.max(0, Math.min(saved.index, saved.items.length - 1)));
    } else {
      setPlaylistItems(initialItems);
      setIndex(0);
    }
  };

  const markWatchedOnce = useCallback((key: string) => {
    if (incognito || watchedSentRef.current.has(key)) return;
    watchedSentRef.current.add(key);
    const nowMs = Date.now();
    client.setQueryData<ShortsListResp>(["shorts-list"], old => {
      if (!old) return old;
      return { ...old, items: old.items.map(x => (x.key === key ? { ...x, watched_at: nowMs } : x)) };
    });
    void shorts.markWatched(key).catch(() => undefined);
  }, [client, incognito]);

  const onStageClick = (e: React.MouseEvent): void => {
    if (phone?.shield || holdRef.current.active) return;
    if (settingsDrawer || tagDrawer || batchDrawer) {
      setSettingsDrawer(false);
      setTagDrawer(false);
      setBatchDrawer(false);
      return;
    }
    const now = Date.now();
    if (now - tapRef.current.at < 260) {
      clearTimeout(tapRef.current.timer);
      tapRef.current.at = 0;
      const x = e.clientX || vw / 2;
      const y = e.clientY || vh / 2;
      if(phone){
        if(zoom.zoomed()){zoom.reset();return}
        if(options?.action==="pause"){togglePlay();return}
        if(options?.action==="seek"){seekBy((landscape?y/vh:x/vw)<.5?-5:5);return}
        if(options?.action==="off")return;
      }
      void toggleStar(true);
      setHeartPop({ id: now, x, y });
      return;
    }
    if(phone && options?.action==="off" && !zoom.zoomed()){togglePlay();return}
    tapRef.current.at = now;
    if (!phone && !playing && !waiting) {
      togglePlay();
      return;
    }
    tapRef.current.timer = window.setTimeout(togglePlay, 260);
  };

  const onFeedWheel = (e: React.WheelEvent): void => {
    if (queueOpen || locked || tagDrawer || batchDrawer || settingsDrawer || items.length <= 1) return;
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
    st.lockUntil = now + 460;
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

  const activeQuality = usingOrigin ? null : dataSaver ? lowQuality ?? null : pickQuality(playInfo?.qualities, qualityPref);
  const isAutoQuality = !dataSaver && !usingOrigin && (!qualityPref || qualityPref === "auto") && ((playInfo?.qualities?.filter(q => qualityShortSide(q) <= 1080).length ?? 0) > 1);
  const qualityLabel = usingOrigin
    ? "原画"
    : isAutoQuality
      ? `自动${abrHeight ? ` · ${abrHeight}P` : ""}`
      : (activeQuality?.name ?? "");
  const canSwitchQuality = !dataSaver && !!playInfo && (originOnly || (playInfo.qualities?.length ?? 0) > 1 || ((playInfo.qualities?.length ?? 0) >= 1 && !!playInfo.origin_url));
  const thumbUrl = current.thumb ? adultImageSrc(current.thumb) : "";
  const showNeighbor=!dataSaver && (!phone || (!incognito && !covered && budget()!=="off"));
  const placeholder=phone && !covered?<div aria-hidden className="grid size-full place-items-center bg-[#101012] text-white/50"><PlayIcon size={32} weight="fill"/></div>:null;
  const shownTime = scrubTime ?? time;
  const pct = duration > 0 ? Math.min(1, Math.max(0, shownTime / duration)) : 0;
  const bufPct = duration > 0 ? Math.min(1, Math.max(0, bufferedEnd / duration)) : 0;
  const tagCandidates = sortShortTags(Array.from(new Set([...allTags, ...tags])));
  const isHorizontalClip = (naturalSize.w > naturalSize.h && naturalSize.h > 0)
    || ((current.width ?? 0) > (current.height ?? 0) && (current.height ?? 0) > 0);
  const scrubDelta = scrubTime !== null && scrubBaseTime !== null ? Math.round(scrubTime - scrubBaseTime) : null;
  const isDesktop = !phone && vw >= 640;
  // Use the letterbox below widescreen footage when the phone has enough room.
  const belowFrame = !isDesktop && !landscape && !cleanMode && fitMode === "contain"
    && isHorizontalClip && vh / 2 - vw * 0.32 >= 270;

  return createPortal(
    <div ref={feedRef} tabIndex={-1} className="fixed inset-0 z-[75] select-none overflow-clip bg-black text-white outline-none" role="dialog" aria-modal="true" aria-label="短视频刷片" onWheel={onFeedWheel}>
      <motion.div
        className="absolute overflow-clip bg-black"
        animate={landscape
          ? { left: (vw - vh) / 2, top: (vh - vw) / 2, width: vh, height: vw, rotate: 90 }
          : { left: 0, top: 0, width: vw, height: vh, rotate: 0 }}
        initial={false}
        transition={phone && reducedMotion?{duration:0}:spring.soft}
        onTouchStart={e => {
          if (locked || queueOpen || tagDrawer || batchDrawer || settingsDrawer || scrubTime !== null) return;
          if (e.target instanceof Element && e.target.closest("button, input, [role=slider]")) return;
          const t = e.touches[0];
          if (!t) return;
          settling.current?.finish();
          if(zoom.start(e.touches)){
            endHold();gestureRef.current=null;resetTrack();
            if(e.touches.length>1)clearTimeout(tapRef.current.timer);
            return;
          }
          if(phone && (t.clientX<20 || t.clientX>vw-20 || t.clientY<18 || t.clientY>vh-20))return;
          gestureRef.current = {
            x: t.clientX,
            y: t.clientY,
            at: Date.now(),
            axis: null, light: brightness,
            baseTime: videoRef.current?.currentTime ?? 0,
            edge: t.clientX < 24 || t.clientX > vw - 24,
            samples: [{ pos: 0, t: performance.now() }],
          };
          startHold();
        }}
        onTouchMove={e => {
          if(zoom.move(e.touches))return;
          if(phone && holdRef.current.active)return;
          const st = gestureRef.current;
          const t = e.touches[0];
          if (!st || !t || tagDrawer || batchDrawer || settingsDrawer) return;
          const local = mapRotatedDelta(t.clientX - st.x, t.clientY - st.y, landscape);
          if (!st.axis && (Math.abs(local.x) > 12 || Math.abs(local.y) > 12)) {
            clearTimeout(holdRef.current.timer);
            if(phone && Math.abs(Math.abs(local.y)-Math.abs(local.x))<5 && Math.max(Math.abs(local.y),Math.abs(local.x))<30)return;
            st.axis = Math.abs(local.y) >= Math.abs(local.x) ? "v" : "h";
            if (allowTouchBrightness && st.axis === "v" && sideGestures && !landscape && !cleanMode && !st.edge) {
              if (phone ? st.x<vw*.135 && Math.abs(local.y)>Math.abs(local.x)*1.8 : st.x < vw * .2) st.axis = "light";
            }
            if (st.axis === "h" && !st.edge && duration >= 8) {
              setScrubBaseTime(st.baseTime);
            }
          }
          if (allowTouchBrightness && st.axis === "light") {
            const level = Math.max(.2, Math.min(1, st.light - local.y / (vh * .5)));
            if(phone)phone.level=level;
            setBrightness(level);
            setNotice(`画面亮度 ${Math.round(level*100)}%`);
          } else if (st.axis === "v") {
            st.samples.push({ pos: local.y, t: performance.now() });
            if (st.samples.length > 6) st.samples.shift();
            const stageH = landscape ? vw : vh;
            moveTrack(items.length > 1 ? Math.max(-stageH, Math.min(stageH, local.y)) : rubberband(local.y, stageH));
          } else if (st.axis === "h" && !st.edge && duration >= 8) {
            const deltaSec = swipeSeekSeconds(local.x, 0, false, duration);
            const target = Math.min(duration, Math.max(0, phone?fineSeek(st,local.x,local.y,st.baseTime+deltaSec,st.baseTime):st.baseTime + deltaSec));
            scrubValRef.current = target;
            setScrubTime(target);
          }
        }}
        onTouchEnd={e => {
          zoom.end();
          endHold();
          const st = gestureRef.current;
          gestureRef.current = null;
          if (!st) return;
          if (tagDrawer || batchDrawer || settingsDrawer) {
            settleTrack();
            return;
          }
          const t = e.changedTouches[0];
          if (!t) {
            settleTrack();
            return;
          }
          if (st.axis === "h") {
            const target = scrubValRef.current;
            if (target !== null && (!phone || target!==st.baseTime)) commitSeek(target);
            scrubValRef.current=null;
            setScrubTime(null);
            setScrubBaseTime(null);
            return;
          }
          if (st.axis === "v" && items.length > 1) {
            const stageH = landscape ? vw : vh;
            const { delta, duration } = shortSwipeRelease(offset.current, stageH, st.samples, performance.now());
            settleTrack(delta, duration);
            return;
          }
          settleTrack();
        }}
        onTouchCancel={() => {
          zoom.end();
          if (!gestureRef.current) return;
          endHold();
          gestureRef.current = null;
          setScrubTime(null);
          setScrubBaseTime(null);
          settleTrack();
        }}
      >
        <div className="absolute inset-0" inert={locked || queueOpen}>
        <div ref={track} className="absolute inset-0 touch-none" style={{ filter: !allowTouchBrightness || brightness === 1 ? undefined : `brightness(${brightness})` }}>
          {items.length > 1 && (
            <div className="pointer-events-none absolute inset-x-0 -top-full h-full">
              {showNeighbor && (!phone || prevItem?.thumb)?<NeighborSlide item={prevItem} fitMode={fitMode} />:placeholder}
            </div>
          )}

          {/* Current Clip Stage */}
          <div className="relative size-full overflow-hidden bg-black">
            {thumbUrl && (!phone || !hasFrame) && (
              <img src={thumbUrl} alt="" aria-hidden className="pointer-events-none absolute inset-0 size-full scale-110 object-cover opacity-28 blur-lg" />
            )}

            {[0, 1].map(i => (i === slot ? (
              <video
                key={i}
                ref={videoRef}
                playsInline
                muted={muted}
                loop={loop}
                preload={dataSaver ? "metadata" : "auto"}
                className={`relative size-full ${fitMode === "cover" ? "object-cover" : "object-contain"}`}
                onLoadedMetadata={e => { if (playInfo) applyMetadata(e.currentTarget); }}
                onLoadedData={() => setHasFrame(true)}
                onPlay={e => {
                  if (document.hidden || phone?.shield || (phone && (!!settling.current?.delta || !wantsPlayback.current))) { e.currentTarget.pause(); return; }
                  e.currentTarget.playbackRate = holdRef.current.active ? (options?.hold??2) : speed;
                  setPlaying(true);
                  setBlocked(false);
                }}
                onPause={() => setPlaying(false)}
                onPlaying={() => { setHasFrame(true); setWaiting(false); setFailed(false); setBlocked(false); }}
                onWaiting={() => setWaiting(true)}
                onCanPlay={() => setWaiting(false)}
                onProgress={e => {
                  const v = e.currentTarget;
                  setBufferedEnd(v.currentTime + bufferAhead(v));
                }}
                onTimeUpdate={e => {
                  const v = e.currentTarget;
                  if (readyIdentity.current !== identity || v.seeking || !playInfo) return;
                  const t = v.currentTime;
                  // A locally cached original may not emit a progress event after metadata.
                  setBufferedEnd(t + bufferAhead(v));
                  const sample = viewing.current;
                  const delta = t - sample.last;
                  const maxStep = Math.max(1.5, (v.playbackRate || 1) * 1.2);
                  if (!v.paused && delta > 0.05 && delta < maxStep) {
                    setHasFrame(true);
                    setWaiting(false);
                  }
                  if (!incognito && !v.paused && delta > 0 && delta < 1.5) sample.seconds += delta;
                  sample.last = t;
                  sample.duration = v.duration;
                  if (explicitSeek.current?.identity === identity) {
                    if (Math.abs(t - explicitSeek.current.seconds) > 1) return;
                    explicitSeek.current = null;
                  }
                  setTime(t);
                  recordPosition(t);
                  if (t >= 5) markWatchedOnce(current.key);
                }}
                onSeeked={e => {
                  if (readyIdentity.current === identity && explicitSeek.current?.identity === identity
                    && Math.abs(e.currentTarget.currentTime - explicitSeek.current.seconds) <= 1) explicitSeek.current = null;
                }}
                onEnded={() => {
                  if (playInfo) { explicitSeek.current = null; markWatchedOnce(current.key); recordPosition(0); }
                  if (!loop && !document.hidden && !phone?.shield && !queueOpen && !settling.current?.delta) go(1);
                }}
                onError={() => {
                  if (playInfo && !hlsRef.current && videoRef.current?.getAttribute("src")) nativeErrorRef.current?.();
                }}
              />
            ) : (
              <video key={i} ref={spare} playsInline muted preload="none" aria-hidden="true" className="pointer-events-none absolute size-px opacity-0" />
            )))}
            {!thumbUrl && !hasFrame && !failed && phone && <div className="pointer-events-none absolute inset-0">{placeholder}</div>}
            {/* Cover-to-Frame Crossfade Overlay */}
            {thumbUrl && !failed && (
              <img
                key={identity}
                src={thumbUrl}
                alt=""
                aria-hidden
                style={phone && reducedMotion?{transition:"none"}:undefined}
                className={`pointer-events-none absolute inset-0 size-full transition-opacity duration-200 ${fitMode === "cover" ? "object-cover" : "object-contain"} ${hasFrame ? "opacity-0" : "opacity-100"}`}
              />
            )}

            {/* Tap & Hold-2x Surface */}
            <div
              className="absolute inset-0"
              onClick={onStageClick}
              onPointerDown={e => { if (e.pointerType === "mouse") startHold(); }}
              onPointerUp={e=>{if(!phone || e.pointerType==="mouse")endHold()}}
              onPointerLeave={e=>{if(!phone || e.pointerType==="mouse")endHold()}}
            />
          </div>

          {items.length > 1 && (
            <div className="pointer-events-none absolute inset-x-0 top-full h-full">
              {showNeighbor && (!phone || nextItem?.thumb)?<NeighborSlide item={nextItem} fitMode={fitMode} />:placeholder}
            </div>
          )}
        </div>

        {/* Mobile Inline Fullscreen Pill for Horizontal Clips */}
        {vw < 640 && scrubTime === null && !landscape && !cleanMode && isHorizontalClip && !tagDrawer && !batchDrawer && !settingsDrawer && (
          <button
            type="button"
            onClick={() => setLandscape(true)}
            className="absolute left-1/2 top-[calc(50%+32vw)] z-20 inline-flex h-9 -translate-x-1/2 items-center gap-1.5 rounded-full bg-black/70 px-4 text-[13px] font-medium text-white backdrop-blur-md hairline hover:bg-black/85"
          >
            <CornersOutIcon size={15} />全屏观看
          </button>
        )}

        {/* Top Bar */}
        {!cleanMode && (
          <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-2 bg-gradient-to-b from-black/75 to-transparent px-3 pb-10 pt-[max(0.75rem,env(safe-area-inset-top))] sm:px-5">
            <div className="pointer-events-auto flex min-w-0 items-center gap-2">
              <button
                type="button"
                onClick={landscape ? () => setLandscape(false) : closeFeed}
                aria-label={landscape ? "退出横屏" : "关闭"}
                className="grid size-10 shrink-0 place-items-center rounded-full bg-black/50 text-white backdrop-blur-md hover:bg-white/20"
              >
                {landscape ? <CaretLeftIcon size={19} weight="bold" /> : <XIcon size={19} />}
              </button>
              {onLock && <button type="button" style={phone && (locked || settingsDrawer || tagDrawer || batchDrawer || queueOpen)?{visibility:"hidden"}:undefined} className="h-11 shrink-0 rounded-full bg-black/55 px-3 text-sm" onClick={()=>window.dispatchEvent(new Event("private-hide"))}>隐藏</button>}
              <button type="button" aria-label="播放队列" title="播放队列与收藏夹" onClick={openQueue}
                className="flex h-10 shrink-0 items-center gap-1 rounded-full bg-black/55 px-2 text-xs text-white tabular">
                <ListBulletsIcon className={incognito ? "text-accent" : ""} size={16} />{index + 1} / {items.length}
              </button>
              {activeTagFeed && (
                <button
                  type="button"
                  onClick={restoreSavedPlaylist}
                  className="truncate rounded-full bg-accent px-3 py-1 text-[13px] font-medium text-accent-ink"
                >
                  #{prettyShortTag(activeTagFeed)} ×
                </button>
              )}
            </div>

            <div className="pointer-events-auto flex shrink-0 items-center gap-1.5">
              {speed !== 1 && (
                <button
                  type="button"
                  onClick={() => setSettingsDrawer(o => !o)}
                  className="inline-flex h-9 items-center rounded-full bg-accent px-2.5 font-mono text-[12.5px] font-semibold text-accent-ink tabular"
                >
                  {speed}×
                </button>
              )}

              {/* Sound + Desktop Volume Slider */}
              <div className="group/vol relative flex items-center">
                <button
                  type="button"
                  onClick={toggleMute}
                  title={muted ? "取消静音 (M)" : "静音 (M)"}
                  aria-label={muted ? "取消静音" : "静音"}
                  className={`grid size-10 place-items-center rounded-full backdrop-blur-md transition-colors ${muted ? "bg-accent text-accent-ink" : "bg-black/50 text-white hover:bg-white/20"}`}
                >
                  {muted ? <SpeakerSlashIcon size={17} weight="fill" /> : <SpeakerHighIcon size={17} />}
                </button>
                <div className="hidden items-center rounded-full bg-black/75 px-3 py-1.5 backdrop-blur-xl sm:group-hover/vol:flex sm:absolute sm:right-0 sm:top-11">
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={muted ? 0 : volume}
                    onChange={e => updateVolume(Number(e.target.value))}
                    aria-label="音量"
                    className="h-1.5 w-24 accent-[var(--accent)]"
                  />
                </div>
              </div>

              <button
                type="button"
                onClick={toggleLoop}
                title={loop ? "当前：单条循环 (R)" : "当前：播完自动连播 (R)"}
                className={`inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[13px] backdrop-blur-md transition-colors ${loop ? "bg-black/50 text-white hover:bg-white/20" : "bg-accent font-medium text-accent-ink"}`}
              >
                {loop ? <><RepeatIcon size={14} />循环</> : <><SkipForwardIcon size={14} weight="fill" />连播</>}
              </button>

              <button
                type="button"
                onClick={() => { setSettingsDrawer(o => !o); setTagDrawer(false); setBatchDrawer(false); setConfirmDel(false); }}
                title="播放设置"
                aria-label="播放设置"
                className={`grid size-10 place-items-center rounded-full backdrop-blur-md transition-colors ${settingsDrawer ? "bg-accent text-accent-ink" : "bg-black/50 text-white hover:bg-white/20"}`}
              >
                <SlidersHorizontalIcon size={18} />
              </button>
            </div>
          </div>
        )}

        {cleanMode && (
          <>
            <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 h-[2px] bg-white/15">
              <div className="h-full origin-left bg-accent" style={{ transform: `scaleX(${pct})` }} />
            </div>
            <button
              type="button"
              onClick={() => setCleanMode(false)}
              aria-label="退出清屏"
              className="absolute bottom-[max(1rem,env(safe-area-inset-bottom))] right-4 z-20 inline-flex h-9 items-center gap-1.5 rounded-full bg-black/60 px-3.5 text-[13px] text-white/90 backdrop-blur-md hover:bg-black/80"
            >
              <EyeIcon size={15} />还原
            </button>
          </>
        )}

        {/* Toast / Status Pill */}
        <AnimatePresence>
          {notice && !hold2x && !settingsDrawer && (
            <motion.div
              className="pointer-events-none absolute left-1/2 top-18 z-20 -translate-x-1/2 whitespace-nowrap rounded-full bg-black/80 px-4 py-1.5 text-[13px] text-white backdrop-blur-xl"
              initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }}
            >
              {notice}
            </motion.div>
          )}
        </AnimatePresence>

        {/* 2x Speed Indicator */}
        <AnimatePresence>
          {hold2x && (
            <motion.div
              className="pointer-events-none absolute left-1/2 top-18 z-20 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-black/80 px-4 py-1.5 text-[13px] font-medium text-accent backdrop-blur-xl"
              initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }}
            >
              <FastForwardIcon size={15} weight="fill" />{options?.hold??2}× 倍速播放中
            </motion.div>
          )}
        </AnimatePresence>

        {/* Live Scrubber Preview Time Pill */}
        <AnimatePresence>
          {scrubTime !== null && duration > 0 && (
            <motion.div
              className="pointer-events-none absolute bottom-32 left-1/2 z-20 flex whitespace-nowrap -translate-x-1/2 items-center gap-2 rounded-full bg-black/85 px-4 py-1.5 font-mono text-[15px] font-semibold text-white backdrop-blur-xl tabular"
              style={{ boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.14)" }}
              initial={{ opacity: 0, scale: 0.9, y: 6 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0 }}
            >
              {!dataSaver && (!phone || (!incognito && !covered && budget()==="full")) && playInfo && !failed && <ShortPreview
                src={usingOrigin ? apiBase + playInfo.origin_url : resolveCloudStream(playInfo.ticket, playInfo.qualities, sourcePref).playlistUrl}
                hls={!usingOrigin} time={scrubTime} />}
              <span className="text-accent">{formatClock(scrubTime)}</span>
              {scrubDelta !== null && scrubDelta !== 0 && (
                <span className="rounded-full bg-white/12 px-2 py-0.5 text-[12px] text-white/90">
                  {scrubDelta > 0 ? `+${scrubDelta}s` : `${scrubDelta}s`}
                </span>
              )}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Coordinate Double-Tap Heart Pop */}
        <AnimatePresence>
          {heartPop && (
            <motion.span
              key={heartPop.id}
              className="pointer-events-none fixed z-30 -ml-10 -mt-10 grid size-20 place-items-center text-accent drop-shadow-[0_6px_18px_rgba(0,0,0,0.45)]"
              style={{ left: heartPop.x, top: heartPop.y }}
              initial={{ scale: 0.35, opacity: 0, rotate: -12 }}
              animate={{ scale: 1.15, opacity: 1, rotate: 0 }}
              exit={{ scale: 1.55, opacity: 0, y: -24 }}
              transition={{ duration: 0.48 }}
              onAnimationComplete={() => setHeartPop(null)}
            >
              <HeartIcon size={60} weight="fill" />
            </motion.span>
          )}
        </AnimatePresence>

        {/* Loading (delayed 420ms grace window) / Blocked / Failed overlays */}
        {showSpinner && !failed && !blocked && (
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
        {!playing && !waiting && !blocked && !failed && scrubTime === null && (
          <div className={`pointer-events-none absolute inset-x-0 z-10 flex items-center justify-center gap-2 sm:gap-5 ${belowFrame ? "top-[calc(50%+32vw+52px)]" : "inset-y-0"}`}>
            {!cleanMode && duration >= 10 && (
              <button type="button" aria-label="快退 5 秒" onClick={() => seekBy(-5)}
                className="pointer-events-auto grid size-11 touch-manipulation place-items-center rounded-full bg-black/60 text-white backdrop-blur-md hover:bg-black/80">
                <ArrowCounterClockwiseIcon size={29} /><span className="absolute mt-0.5 text-xs font-semibold">5</span>
              </button>
            )}
            <button type="button" onClick={togglePlay} aria-label="继续播放"
              className="pointer-events-auto grid size-16 place-items-center rounded-full bg-black/55 text-white backdrop-blur-md hover:bg-black/80">
              <PlayIcon size={28} weight="fill" className="translate-x-0.5" />
            </button>
            {!cleanMode && duration >= 10 && (
              <button type="button" aria-label="快进 5 秒" onClick={() => seekBy(5)}
                className="pointer-events-auto grid size-11 touch-manipulation place-items-center rounded-full bg-black/60 text-white backdrop-blur-md hover:bg-black/80">
                <ArrowClockwiseIcon size={29} /><span className="absolute mt-0.5 text-xs font-semibold">5</span>
              </button>
            )}
          </div>
        )}
        {failed && (
          <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center p-6">
            <div className="pointer-events-auto w-full max-w-xs rounded-[16px] bg-black/80 p-5 text-center backdrop-blur-xl" style={{ boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.12)" }}>
              <p className="text-[15px] font-medium">这条短视频暂时无法播放</p>
              {failureHint && <p className="mt-2 text-[13px] text-white/70">{failureHint}</p>}
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                {offerAutoRecovery && !dataSaver && (
                  <button type="button" className="btn btn-primary h-10 px-4 text-[13.5px]" onClick={() => chooseQuality("", true)}>切换自动画质</button>
                )}
                <button type="button" className="btn btn-line h-10 px-4 text-[13.5px] text-white" onClick={() => requestFresh(true)}>
                  <ArrowsClockwiseIcon size={15} />重试
                </button>
                {items.length > 1 && (
                  <button type="button" className="btn btn-primary h-10 px-4 text-[13.5px]" onClick={() => go(1)}>下一条</button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Right-Side Action Rail + Explicit Up/Down Switchers */}
        {!cleanMode && (
          <div style={phone?{left:left?12:"auto",right:left?"auto":12,bottom:landscape?"max(0.75rem,env(safe-area-inset-bottom))":"max(5rem,env(safe-area-inset-bottom))",maxHeight:landscape?"calc(100% - 4.25rem)":"calc(100% - 10rem)",overflowY:"auto",gap:landscape?4:8}:undefined} className={`absolute right-3 z-20 flex flex-col items-center sm:bottom-24 sm:right-5 ${landscape ? "bottom-3 gap-1.5" : "bottom-28 gap-3"}`}>
            {items.length > 1 && !landscape && !failed && (!phone || vh>vw) && (
              <div role="group" aria-label="切换短视频" className="flex flex-col gap-1.5 pb-1 sm:gap-2">
                <button type="button" onClick={() => go(-1)} aria-label="上一条" title="上一条 (↑)"
                  className="grid size-11 place-items-center rounded-full bg-black/55 text-white backdrop-blur-md hover:bg-white/20">
                  <CaretUpIcon size={18} weight="bold" />
                </button>
                <button type="button" onClick={() => go(1)} aria-label="下一条" title="下一条 (↓)"
                  className="grid size-11 place-items-center rounded-full bg-black/55 text-white backdrop-blur-md hover:bg-white/20">
                  <CaretDownIcon size={18} weight="bold" />
                </button>
              </div>
            )}

            <button type="button" onClick={() => void toggleStar()} className="flex flex-col items-center gap-1" aria-label={starred ? "取消收藏" : "收藏"}>
              <span className={`grid size-11 place-items-center rounded-full backdrop-blur-md transition-transform active:scale-90 ${starred ? "bg-accent text-accent-ink" : "bg-black/55 text-white hover:bg-black/75"}`}>
                <HeartIcon size={21} weight={starred ? "fill" : "regular"} />
              </span>
              <span className="text-[12px] font-medium text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">{starred ? "已藏" : "收藏"}</span>
            </button>

            <button type="button" onClick={() => { setTagDrawer(o => !o); setBatchDrawer(false); setSettingsDrawer(false); }} className="flex flex-col items-center gap-1" aria-label="打标签">
              <span className={`grid size-11 place-items-center rounded-full backdrop-blur-md transition-transform active:scale-90 ${tags.length > 0 ? "bg-black/65 text-accent ring-1 ring-accent/55" : "bg-black/55 text-white hover:bg-black/75"}`}>
                <TagIcon size={21} weight={tags.length > 0 ? "fill" : "regular"} />
              </span>
              <span className="text-[12px] font-medium text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">{tags.length > 0 ? `${tags.length} 标签` : "标签"}</span>
            </button>

            {batchClips.length > 1 && (
              <button type="button" onClick={() => { setBatchDrawer(o => !o); setTagDrawer(false); setSettingsDrawer(false); }} className="flex flex-col items-center gap-1" aria-label="本合集">
                <span className="grid size-11 place-items-center rounded-full bg-black/55 text-white backdrop-blur-md transition-transform hover:bg-black/75 active:scale-90">
                  <StackIcon size={21} />
                </span>
                <span className="text-[12px] font-medium text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)] tabular">{current.batch_index}/{batchClips.length}</span>
              </button>
            )}

            <button type="button" onClick={() => setCleanMode(true)} className="flex flex-col items-center gap-1" aria-label="清屏模式">
              <span className="grid size-11 place-items-center rounded-full bg-black/55 text-white backdrop-blur-md transition-transform hover:bg-black/75 active:scale-90">
                <EyeSlashIcon size={20} />
              </span>
              <span className="text-[12px] font-medium text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">清屏</span>
            </button>
          </div>
        )}

        {/* Bottom Info + Scrubber */}
        {!cleanMode && (
          <div style={left?{paddingLeft:80,paddingRight:16}:undefined} className="absolute inset-x-0 bottom-0 z-10 bg-gradient-to-t from-black/85 via-black/45 to-transparent px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-14 pr-20 sm:px-6 sm:pr-24">
            <p className="line-clamp-2 text-[15.5px] font-medium leading-snug text-white">{formatShortTitle(current)}</p>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[13px] text-white/75 tabular">
              {current.date && <span>{current.date}</span>}
              {current.size ? <span>{!phone || current.date?"· ":""}{formatBytes(current.size)}</span> : null}
              {(phone?tags.slice(0,3):tags).map(t => (
                <button key={t} type="button" onClick={() => switchToTagFeed(t)}
                  className="rounded-full bg-white/16 px-2.5 py-0.5 text-[12.5px] text-white transition-colors hover:bg-accent hover:text-accent-ink">
                  #{prettyShortTag(t)}
                </button>
              ))}
            </div>

            <div className="mt-3 flex items-center gap-3">
              <button type="button" onClick={togglePlay} aria-label={playing ? "暂停" : "播放"} className="-mx-2 grid size-10 shrink-0 place-items-center text-white">
                {playing ? <PauseIcon size={18} weight="fill" /> : <PlayIcon size={18} weight="fill" />}
              </button>
              <div
                ref={trackRef}
                style={phone?{height:44,display:duration>0 && duration<6?"none":undefined}:undefined}
                className="group/sbar relative flex h-8 min-w-0 flex-1 cursor-pointer touch-none items-center rounded-md has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent"
                onTouchStart={e => e.stopPropagation()}
                onTouchMove={e => e.stopPropagation()}
                onTouchEnd={e => e.stopPropagation()}
                onPointerDown={e => {
                  e.stopPropagation();
                  const r = ratioAtPointer(e.clientX, e.clientY);
                  if (r === null) return;
                  // Pointer drag tracks our rotated geometry; the native range
                  // provides focus and adjustable semantics to assistive tech.
                  e.preventDefault();
                  progressInput.current?.focus({ preventScroll: true });
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setScrubBaseTime(videoRef.current?.currentTime ?? 0);
                  precision.current={x:e.clientX,y:e.clientY};
                  scrubValRef.current = r * duration;
                  setScrubTime(scrubValRef.current);
                }}
                onPointerMove={e => {
                  if (scrubValRef.current === null) return;
                  e.stopPropagation();
                  const r = ratioAtPointer(e.clientX, e.clientY);
                  if (r !== null) {
                    const st=precision.current;
                    const d=mapRotatedDelta(e.clientX-st.x,e.clientY-st.y,landscape);
                    scrubValRef.current = phone?Math.max(0,Math.min(duration,fineSeek(st,d.x,d.y,r*duration,r*duration))):r*duration;
                    setScrubTime(scrubValRef.current);
                  }
                }}
                onPointerUp={e => {
                  if (scrubValRef.current === null) return;
                  e.stopPropagation();
                  const r = ratioAtPointer(e.clientX, e.clientY);
                  commitSeek(phone && precision.current.fine?scrubValRef.current:r !== null ? r * duration : scrubValRef.current);
                  scrubValRef.current = null;
                  setScrubTime(null);
                  setScrubBaseTime(null);
                }}
                onPointerCancel={() => { scrubValRef.current = null; setScrubTime(null); setScrubBaseTime(null); }}
              >
                <div className={`relative w-full overflow-hidden rounded-full bg-white/25 transition-[height] duration-150 ${scrubTime !== null ? "h-[7px]" : phone?"h-[2px]":"h-[4px] group-hover/sbar:h-[6px]"}`}>
                  <span className="absolute inset-y-0 left-0 origin-left bg-white/30" style={{ width: "100%", transform: `scaleX(${bufPct})` }} />
                  <span className="absolute inset-y-0 left-0 origin-left bg-accent" style={{ width: "100%", transform: `scaleX(${pct})` }} />
                </div>
                {duration > 0 && (
                  <span className={`pointer-events-none absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent shadow-[0_0_0_4px_rgb(196_236_92/0.25)] transition-transform ${scrubTime !== null ? "scale-115" : "scale-0 group-hover/sbar:scale-100"}`}
                    style={{ left: `${pct * 100}%` }} />
                )}
                <input
                  ref={progressInput}
                  type="range"
                  min={0}
                  max={duration}
                  step="any"
                  value={Math.min(duration, Math.max(0, shownTime))}
                  disabled={duration <= 0}
                  aria-label="播放进度"
                  aria-valuetext={`${formatClock(shownTime)}，总时长 ${formatClock(duration)}`}
                  className="absolute inset-0 size-full cursor-pointer opacity-0"
                  onChange={e => commitSeek(Number(e.currentTarget.value))}
                  onKeyDown={e => {
                    const steps: Record<string, number> = { ArrowLeft: -5, ArrowDown: -5, ArrowRight: 5, ArrowUp: 5, PageDown: -10, PageUp: 10 };
                    const delta = steps[e.key];
                    if (delta === undefined && e.key !== "Home" && e.key !== "End") return;
                    e.preventDefault();
                    e.stopPropagation();
                    if (delta !== undefined) seekBy(delta);
                    else commitSeek(e.key === "Home" ? 0 : duration);
                  }}
                />
              </div>
              <span className="shrink-0 whitespace-nowrap font-mono text-[12.5px] text-white/80 tabular">
                {formatClock(shownTime)} / {duration ? formatClock(duration) : "--:--"}
              </span>
            </div>
          </div>
        )}

        {/* Settings Sheet (Speed, Quality, Fit, View, Delete) */}
        <AnimatePresence>
          {settingsDrawer && (
            <motion.div
              className="absolute inset-x-0 bottom-0 z-30 max-h-[85%] overflow-y-auto overscroll-contain rounded-t-[22px] bg-[#141416]/95 p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] backdrop-blur-xl sm:top-16 sm:bottom-auto sm:left-auto sm:right-5 sm:w-[360px] sm:origin-top-right sm:rounded-[22px]"
              style={{ boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.12)" }}
              initial={isDesktop ? { opacity: 0, scale: 0.95, y: -6 } : { y: "100%" }}
              animate={isDesktop ? { opacity: 1, scale: 1, y: 0 } : { y: 0 }}
              exit={isDesktop ? { opacity: 0, scale: 0.95, y: -6 } : { y: "100%" }}
              transition={spring.fluid}
              onClick={e => e.stopPropagation()}
            >
              <div className="flex items-center justify-between">
                <p className="text-[15px] font-semibold">播放设置</p>
                <button type="button" onClick={() => setSettingsDrawer(false)} aria-label="关闭设置"
                  className="grid size-8 place-items-center rounded-full bg-white/10 text-white transition-transform duration-100 hover:bg-white/20 active:scale-95">
                  <XIcon size={16} />
                </button>
              </div>

              <div className="mt-4 space-y-4">
                <div className="flex gap-2">
                  <button className="h-11 flex-1 rounded-xl bg-white/10 text-sm" onClick={() => { setSettingsDrawer(false); setLocked(true); }}><LockSimpleIcon className="mr-1 inline" />防误触</button>
                  {onLock && <button className="h-11 flex-1 rounded-xl bg-white/10 text-sm" onClick={onLock}>立即上锁</button>}
                </div>
                {phone && !incognito && <div className="flex gap-2">{["不感兴趣","减少同类"].map((label,i)=>
                  <button type="button" key={label} className="h-11 flex-1 rounded-xl bg-white/10 text-sm" onClick={()=>{
                    if(i===0)phone.skip.add(current.key);else phone.scores.set(current.key,-6);
                    setSettingsDrawer(false);setNotice("已调整本次推荐");
                    if(items.length>1)go(1);
                  }}>{label}</button>)}</div>}
                <PlaybackDiagnostics video={videoRef} clock={clock} quality={qualityLabel} prepared={prepared}
                  bitrate={isAutoQuality ? playInfo?.qualities?.find(q => qualityShortSide(q) === abrHeight)?.bandwidth : activeQuality?.bandwidth} />
                {allowTouchBrightness && (
                  <div className="flex min-h-10 items-center justify-between gap-3 text-sm">
                    <span>左侧竖滑调节亮度</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={sideGestures}
                      aria-label="左侧竖滑调节亮度"
                      onClick={() => {
                        const next = !sideGestures;
                        setSideGestures(next);
                        phone?.set({ light: next });
                      }}
                      className={`h-8 shrink-0 rounded-full px-3.5 text-[13px] transition-colors ${sideGestures ? "bg-accent font-medium text-accent-ink" : "bg-white/10 text-white/75 hover:bg-white/18"}`}
                    >
                      {sideGestures ? "已开启" : "关闭"}
                    </button>
                  </div>
                )}
                <div className="flex items-center justify-between gap-3">
                  <p className="text-[13px] text-white/65">{phone?"省流时仅加载当前视频，最高 720p":"只加载当前视频，限 ≤720p，不自动播放原画"}</p>
                  <button type="button" aria-pressed={dataSaver} className="h-9 shrink-0 rounded-full bg-white/10 px-3.5 text-[13px]" style={phone && dataSaver?{color:"var(--accent)"}:undefined}
                    onClick={toggleDataSaver}>省流模式</button>
                </div>
                <div>
                  <p className="mb-2 text-[13px] text-white/65">播放倍速</p>
                  <div className="flex flex-wrap gap-1.5">
                    {SHORT_SPEEDS.map(sp => (
                      <button
                        key={sp}
                        type="button"
                        onClick={() => applySpeed(sp)}
                        className={`h-9 rounded-full px-3.5 font-mono text-[13px] tabular transition-transform duration-100 active:scale-95 ${speed === sp ? "bg-accent font-semibold text-accent-ink" : "bg-white/10 text-white hover:bg-white/18"}`}
                      >
                        {sp}×
                      </button>
                    ))}
                  </div>
                </div>

                {canSwitchQuality && playInfo && (
                  <div>
                    <p className="mb-2 text-[13px] text-white/65">视频清晰度{qualityLabel ? `（当前 ${qualityLabel}）` : ""}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {(originOnly || (playInfo.qualities?.filter(q => qualityShortSide(q) <= 1080).length ?? 0) > 1) && (
                        <button type="button" onClick={() => chooseQuality("")}
                          className={`inline-flex h-9 items-center gap-1 rounded-full px-3.5 text-[13px] transition-transform duration-100 active:scale-95 ${isAutoQuality ? "bg-accent font-medium text-accent-ink" : "bg-white/10 text-white hover:bg-white/18"}`}>
                          {isAutoQuality && <CheckIcon size={13} weight="bold" />}自动
                        </button>
                      )}
                      {[...(playInfo.qualities ?? [])].sort((a, b) => b.height - a.height).map(q => {
                        const act = !usingOrigin && !isAutoQuality && activeQuality?.id === q.id;
                        return (
                          <button key={q.id} type="button" onClick={() => chooseQuality(q.name)}
                            className={`inline-flex h-9 items-center gap-1 rounded-full px-3.5 text-[13px] transition-transform duration-100 active:scale-95 ${act ? "bg-accent font-medium text-accent-ink" : "bg-white/10 text-white hover:bg-white/18"}`}>
                            {act && <CheckIcon size={13} weight="bold" />}{q.name}
                          </button>
                        );
                      })}
                      {playInfo.origin_url && (
                        <button type="button" onClick={() => chooseQuality("origin")}
                          className={`inline-flex h-9 items-center gap-1 rounded-full px-3.5 text-[13px] transition-transform duration-100 active:scale-95 ${usingOrigin ? "bg-accent font-medium text-accent-ink" : "bg-white/10 text-white hover:bg-white/18"}`}>
                          {usingOrigin && <CheckIcon size={13} weight="bold" />}原画
                        </button>
                      )}
                    </div>
                  </div>
                )}

                <div>
                  <p className="mb-2 text-[13px] text-white/65">画面与视图</p>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={() => applyFit("contain")}
                      className={`inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[13px] transition-transform duration-100 active:scale-95 ${fitMode === "contain" ? "bg-accent font-medium text-accent-ink" : "bg-white/10 text-white hover:bg-white/18"}`}>
                      <FrameCornersIcon size={15} />完整适应
                    </button>
                    <button type="button" onClick={() => applyFit("cover")}
                      className={`inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[13px] transition-transform duration-100 active:scale-95 ${fitMode === "cover" ? "bg-accent font-medium text-accent-ink" : "bg-white/10 text-white hover:bg-white/18"}`}>
                      <FrameCornersIcon size={15} />铺满全屏
                    </button>
                    <button type="button" onClick={() => { setSettingsDrawer(false); setCleanMode(true); }}
                      className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white/10 px-3.5 text-[13px] text-white transition-transform duration-100 hover:bg-white/18 active:scale-95">
                      <EyeSlashIcon size={15} />清屏模式
                    </button>
                    <button type="button" onClick={() => { setLandscape(l => !l); setSettingsDrawer(false); }}
                      className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white/10 px-3.5 text-[13px] text-white transition-transform duration-100 hover:bg-white/18 active:scale-95 sm:hidden">
                      {landscape ? <CornersInIcon size={15} /> : <CornersOutIcon size={15} />}{landscape ? "退出横屏" : "横屏旋转"}
                    </button>
                  </div>
                </div>

                <div className="border-t border-white/10 pt-3">
                  <button
                    type="button"
                    onClick={() => void deleteCurrent()}
                    className={`flex h-10 w-full items-center justify-center gap-2 rounded-[12px] text-[13.5px] font-medium transition-colors active:scale-[0.98] ${confirmDel ? "bg-danger text-white" : "bg-white/8 text-danger hover:bg-danger/15"}`}
                  >
                    <TrashIcon size={16} />{confirmDel ? "确认永久删除此短视频" : "删除此短视频"}
                  </button>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Quick Tag Drawer */}
        <AnimatePresence>
          {tagDrawer && (
            <motion.div className="absolute inset-x-0 bottom-0 z-30 max-h-[85%] overflow-y-auto overscroll-contain rounded-t-[22px] bg-[#141416]/95 p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] backdrop-blur-xl sm:bottom-6 sm:left-auto sm:right-20 sm:w-[380px] sm:origin-bottom-right sm:rounded-[22px]"
              style={{ boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.12)" }}
              initial={isDesktop ? { opacity: 0, scale: 0.95, y: 6 } : { y: "100%" }}
              animate={isDesktop ? { opacity: 1, scale: 1, y: 0 } : { y: 0 }}
              exit={isDesktop ? { opacity: 0, scale: 0.95, y: 6 } : { y: "100%" }}
              transition={spring.fluid}
              onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between">
                <p className="text-[15px] font-semibold">给这条短视频打标签</p>
                <button type="button" onClick={() => setTagDrawer(false)} aria-label="关闭标签" className="grid size-8 place-items-center rounded-full bg-white/10 text-white"><XIcon size={16} /></button>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                {tagCandidates.map(t => {
                  const active = tags.includes(t);
                  return (
                    <button key={t} type="button" onClick={() => void saveTags(active ? tags.filter(x => x !== t) : [...tags, t])}
                      className={`rounded-full px-3.5 py-1.5 text-[13px] transition-colors ${active ? "bg-accent font-medium text-accent-ink" : "bg-white/10 text-white/85 hover:bg-white/20"}`}>
                      #{prettyShortTag(t)}
                    </button>
                  );
                })}
              </div>
              <form className="mt-4 flex gap-2" onSubmit={e => {
                e.preventDefault();
                const clean = newTag.trim().replace(/^#/, "");
                if (!clean) return;
                setNewTag("");
                if (!tags.includes(clean)) void saveTags([...tags, clean]);
              }}>
                <input className="h-10 flex-1 rounded-[10px] bg-white/10 px-3.5 text-[14px] text-white placeholder:text-white/45 focus:outline-none"
                  value={newTag} onChange={e => setNewTag(e.target.value)} placeholder="输入新标签名…" />
                <button type="submit" className="btn btn-primary h-10 shrink-0 px-4 text-[13.5px]">
                  <PlusIcon size={15} />添加
                </button>
              </form>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Batch Collection Drawer */}
        <AnimatePresence>
          {batchDrawer && batchClips.length > 1 && (
            <motion.div className="absolute inset-x-0 bottom-0 z-30 max-h-[58dvh] overflow-y-auto rounded-t-[22px] bg-[#141416]/95 p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] backdrop-blur-xl sm:bottom-6 sm:left-auto sm:right-20 sm:w-[460px] sm:origin-bottom-right sm:rounded-[22px]"
              style={{ boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.12)" }}
              initial={isDesktop ? { opacity: 0, scale: 0.95, y: 6 } : { y: "100%" }}
              animate={isDesktop ? { opacity: 1, scale: 1, y: 0 } : { y: 0 }}
              exit={isDesktop ? { opacity: 0, scale: 0.95, y: 6 } : { y: "100%" }}
              transition={spring.fluid}
              onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between">
                <p className="text-[15px] font-semibold">同批次合集（共 {batchClips.length} 段）</p>
                <button type="button" onClick={() => setBatchDrawer(false)} aria-label="关闭合集" className="grid size-8 place-items-center rounded-full bg-white/10 text-white"><XIcon size={16} /></button>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                {batchClips.map((clip, bIdx) => {
                  const targetIdx = items.findIndex(x => x.key === clip.key);
                  const active = clip.key === current.key;
                  const cThumb = clip.thumb ? adultImageSrc(clip.thumb) : "";
                  return (
                    <button key={clip.key} type="button"
                      onClick={() => {
                        if (targetIdx >= 0) {
                          setIndex(targetIdx);
                        } else {
                          if (!savedPlaylistRef.current) {
                            savedPlaylistRef.current = { items: playlistItems, index };
                          }
                          setPlaylistItems(batchClips);
                          setIndex(bIdx);
                        }
                        setBatchDrawer(false);
                      }}
                      className={`flex items-center gap-2 rounded-[10px] p-2 text-left transition-colors ${active ? "bg-accent/20 ring-1 ring-accent" : "bg-white/8 hover:bg-white/14"}`}>
                      <div className="h-12 w-16 shrink-0 overflow-hidden rounded-[6px] bg-black/50">
                        {cThumb && <img src={cThumb} alt="" className="size-full object-cover" />}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13px] font-medium">第 {clip.batch_index} 段</p>
                        <p className="text-[12px] text-white/65 tabular">{clip.size ? formatBytes(clip.size) : ""}</p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        </div>
        {phone && (locked || cleanMode || settingsDrawer || tagDrawer || batchDrawer || queueOpen) && <button type="button" aria-label="隐藏并退出" style={cleanMode?undefined:{left:62}} className="absolute left-4 top-[max(12px,env(safe-area-inset-top))] z-[80] grid size-11 place-items-center rounded-full bg-black/65" onClick={hidePrivate}><EyeSlashIcon size={20}/></button>}
        {locked && <div className="absolute inset-0 z-50 grid touch-none place-items-end p-6">
          <button type="button" autoFocus className="flex min-h-12 items-center gap-2 rounded-full bg-black/70 px-5" onClick={() => setLocked(false)}>
            <LockOpenIcon size={20} />解除防误触
          </button>
        </div>}
        {queueOpen && <ShortQueue clips={items} library={allItems} index={index}
          close={closeQueue} secure={onLock} lock={() => { closeQueue(); setLocked(true); }}
          update={list => {
            if (!list.length) { onClose([]); return; }
            setPlaylistItems(list);
            const nextIdx = list.findIndex(it => it.key === current.key);
            setIndex(nextIdx >= 0 ? nextIdx : Math.min(index, list.length - 1));
          }}
          choose={target => {
            if (target === index) { closeQueue(); return; }
            resumeQueue.current = false;
            closeQueue();
            wantsPlayback.current = true;
            setIndex(target);
          }} />}
      </motion.div>
    </div>,
    document.body,
  );
}
