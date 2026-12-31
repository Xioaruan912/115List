import {
  ArrowClockwiseIcon,
  ArrowCounterClockwiseIcon,
  ArrowsOutSimpleIcon,
  ChatTextIcon,
  PauseIcon,
  PlayIcon,
  SpeakerHighIcon,
  SpeakerSlashIcon,
  SubtitlesIcon,
  SubtitlesSlashIcon,
  XIcon,
} from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "wouter";
import { isAdultPath } from "../api/adult";
import type { DanmakuComment, HighEnergyMarker } from "../api/danmaku";
import { cloudVideo, type CloudVideo } from "../api/fs";
import { hasExplicitPassword } from "../hooks/useDir";
import { useVideoTracks } from "../hooks/useVideoTracks";
import { buildShieldDanmaku, detectClientHighEnergy, parseDanmakuFile } from "../lib/danmaku";
import {
  loadOrPrewarmCloudVideo,
  loadOrPrewarmDanmaku,
  peekPrewarmedCloudVideo,
  peekPrewarmedDanmaku,
} from "../lib/episodePrewarm";
import { createOptimizedHls, preloadHlsModule } from "../lib/hlsPrewarm";
import { spring } from "../lib/motion";
import { bufferAhead, isSaveDataEnabled } from "../lib/playbackHealth";
import {
  DEFAULT_SUB_STYLE,
  loadDanmakuDelay,
  loadDanmakuPrefs,
  loadPrewarmNext,
  loadVideoSubDelay,
  saveDanmakuPrefs,
  type DanmakuPrefs,
} from "../lib/playerPrefs";
import { formatClock, saveProgress } from "../lib/progress";
import {
  rememberSubtitleTrack,
  rememberedSubtitleTrack,
  setSubtitlesOff,
  subtitlesOff,
  type SubtitleTrack,
} from "../lib/subtitles";
import { useMiniVideo } from "../stores/miniVideo";
import { useProfiles } from "../stores/profiles";
import { useSession } from "../stores/session";
import { useUi } from "../stores/ui";
import { DanmakuLayer } from "./Danmaku";
import { SubtitleLayer } from "./Subtitles";

export function MiniVideoPlayer() {
  const item = useMiniVideo(s => s.item);
  const stop = useMiniVideo(s => s.stop);
  const [location] = useLocation();
  const status = useSession(s => s.status);
  const activeLocked = useProfiles(s => s.activeLocked);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null);
  const bindVideoRef = useCallback((node: HTMLVideoElement | null) => {
    videoRef.current = node;
    setVideoEl(node);
  }, []);
  const hlsRef = useRef<{ destroy: () => void } | null>(null);
  const savedAtRef = useRef(0);
  const [playing, setPlaying] = useState(true);
  const [waiting, setWaiting] = useState(false);
  const [ended, setEnded] = useState(false);
  const [muted, setMuted] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [introReveal, setIntroReveal] = useState(true);
  const prewarmCtrlRef = useRef<AbortController | null>(null);
  const prewarmKeyRef = useRef("");
  const prewarmStateRef = useRef<"idle" | "warming" | "ready">("idle");

  const [cloudInfo, setCloudInfo] = useState<CloudVideo | null | undefined>(null);
  const [localSub, setLocalSub] = useState<{ track: SubtitleTrack; content: string } | null>(null);
  const [trackName, setTrackName] = useState<string | null>(null);
  const [subDelay, setSubDelay] = useState(0);
  const lastTrackRef = useRef<{ trackName: string | null; localSub: { track: SubtitleTrack; content: string } | null }>({
    trackName: null,
    localSub: null,
  });

  const [danmakuPrefs, setDanmakuPrefs] = useState<DanmakuPrefs>(() => loadDanmakuPrefs());
  const [danmakuDelay, setDanmakuDelay] = useState(0);
  const [rawComments, setRawComments] = useState<DanmakuComment[]>([]);
  const [highEnergy, setHighEnergy] = useState<HighEnergyMarker[]>([]);
  const [danmakuLoaded, setDanmakuLoaded] = useState(false);

  const isSensitive = !!item && (
    isAdultPath(item.path)
    || hasExplicitPassword(item.dir)
    || hasExplicitPassword(item.path)
    || Boolean(item.password)
    || !!cloudInfo?.private
  );

  // Hydrate subtitle, cloud info, and danmaku state whenever a new mini-player item starts
  useEffect(() => {
    if (!item) {
      prewarmCtrlRef.current?.abort();
      prewarmCtrlRef.current = null;
      prewarmKeyRef.current = "";
      prewarmStateRef.current = "idle";
      setWaiting(false);
      setEnded(false);
      setCloudInfo(null);
      setLocalSub(null);
      setTrackName(null);
      setSubDelay(0);
      setRawComments([]);
      setHighEnergy([]);
      setDanmakuLoaded(false);
      return;
    }
    setIntroReveal(true);
    setWaiting(false);
    setEnded(false);
    prewarmCtrlRef.current?.abort();
    prewarmCtrlRef.current = null;
    prewarmKeyRef.current = "";
    prewarmStateRef.current = "idle";
    const timer = window.setTimeout(() => setIntroReveal(false), 1800);

    const initialCloud = item.cloudInfo !== undefined
      ? item.cloudInfo
      : (item.cloudCapable ? peekPrewarmedCloudVideo(item.path, item.password, false) : null);
    setCloudInfo(initialCloud);

    const folderKey = item.path.slice(0, Math.max(1, item.path.lastIndexOf("/")));
    setLocalSub(item.localSub ?? null);
    setTrackName(item.trackName !== undefined ? item.trackName : null);
    setSubDelay(item.subDelay ?? loadVideoSubDelay(item.path, folderKey));
    lastTrackRef.current = {
      trackName: item.trackName ?? null,
      localSub: item.localSub ?? null,
    };

    const prefsNow = loadDanmakuPrefs();
    setDanmakuPrefs(prefsNow);
    setDanmakuDelay(item.danmakuDelay ?? loadDanmakuDelay(item.path));

    if (item.danmakuSnapshot?.loaded) {
      setRawComments(item.danmakuSnapshot.comments);
      setHighEnergy(item.danmakuSnapshot.highEnergy);
      setDanmakuLoaded(true);
    } else {
      const cachedDm = !item.sidecarXmlUrl && item.path.startsWith("/") ? peekPrewarmedDanmaku(item.path) : null;
      if (cachedDm && cachedDm.enabled && !cachedDm.private) {
        setRawComments(cachedDm.comments ?? []);
        setHighEnergy(Array.isArray(cachedDm.high_energy) ? cachedDm.high_energy : []);
        setDanmakuLoaded(true);
      } else {
        setRawComments([]);
        setHighEnergy([]);
        setDanmakuLoaded(false);
      }
    }

    return () => window.clearTimeout(timer);
  }, [item]);

  // Privacy & session guard: never expose mini-player on private/locked/unauthenticated routes
  useEffect(() => {
    if (!item) return;
    if (
      status !== "ready"
      || activeLocked
      || isAdultPath(item.path)
      || hasExplicitPassword(item.dir)
      || hasExplicitPassword(item.path)
      || Boolean(item.password)
      || !!cloudInfo?.private
      || location.startsWith("/@private")
      || location.startsWith("/@space")
      || location.startsWith("/@login")
    ) {
      stop();
    }
  }, [item, status, activeLocked, cloudInfo?.private, location, stop]);

  useEffect(() => {
    if (!item) return;
    const onHide = () => {
      prewarmCtrlRef.current?.abort();
      prewarmCtrlRef.current = null;
      prewarmKeyRef.current = "";
      prewarmStateRef.current = "idle";
      stop();
    };
    window.addEventListener("private-hide", onHide);
    return () => window.removeEventListener("private-hide", onHide);
  }, [item, stop]);

  // Abort prewarming when mini-player unmounts or switches items
  useEffect(() => {
    return () => {
      prewarmCtrlRef.current?.abort();
      prewarmCtrlRef.current = null;
      prewarmKeyRef.current = "";
      prewarmStateRef.current = "idle";
    };
  }, [item?.nextPrewarm?.key]);

  // Yield bandwidth on sustained stall in mini-player
  useEffect(() => {
    if (prewarmStateRef.current !== "warming" || !playing || !waiting) return;
    const timer = window.setTimeout(() => {
      const lowBuffer = videoRef.current ? bufferAhead(videoRef.current) < 1.5 : true;
      if (!lowBuffer || prewarmStateRef.current !== "warming") return;
      prewarmCtrlRef.current?.abort();
      prewarmCtrlRef.current = null;
      prewarmKeyRef.current = "";
      prewarmStateRef.current = "idle";
    }, 800);
    return () => window.clearTimeout(timer);
  }, [playing, waiting]);

  // Next-episode prewarming inside PC mini-player so watching through the final window still prewarms
  useEffect(() => {
    const nextPrewarm = item?.nextPrewarm;
    if (!item || !nextPrewarm || isSensitive || !loadPrewarmNext() || isSaveDataEnabled()) return;
    const prewarmKey = `${nextPrewarm.key}|${item.qualityPref || "auto"}`;
    if (prewarmKeyRef.current === prewarmKey && (prewarmStateRef.current === "warming" || prewarmStateRef.current === "ready")) {
      return;
    }
    const regularWindow = duration > 60 && ((time / duration >= 0.78 && duration - time <= 420) || duration - time <= 180);
    const shortWindow = duration > 20 && duration <= 60 && (duration - time <= 25 || time / duration >= 0.65);
    const shouldPrewarm = ended || (
      playing && !waiting && duration > 20 && (regularWindow || shortWindow)
      && (!videoRef.current || bufferAhead(videoRef.current) >= Math.min(6, Math.max(0, duration - time - 0.2)))
    );
    if (!shouldPrewarm) return;
    const provenHealthy = !waiting && Boolean(videoRef.current && bufferAhead(videoRef.current) >= 10);
    prewarmCtrlRef.current?.abort();
    const ctrl = new AbortController();
    prewarmCtrlRef.current = ctrl;
    prewarmKeyRef.current = prewarmKey;
    prewarmStateRef.current = "warming";
    void Promise.resolve(nextPrewarm.prewarm(ctrl.signal, item.qualityPref, provenHealthy))
      .then(result => {
        if (prewarmCtrlRef.current !== ctrl || ctrl.signal.aborted) return;
        const ok = result !== false;
        prewarmStateRef.current = ok ? "ready" : "idle";
        if (!ok && prewarmKeyRef.current === prewarmKey) prewarmKeyRef.current = "";
      })
      .catch(() => {
        if (prewarmCtrlRef.current !== ctrl || ctrl.signal.aborted) return;
        prewarmStateRef.current = "idle";
        if (prewarmKeyRef.current === prewarmKey) prewarmKeyRef.current = "";
      });
  }, [item, isSensitive, playing, waiting, ended, time, duration]);

  // Resolve cloud ticket only when minimized before cloud metadata finished loading
  useEffect(() => {
    if (!item || !item.cloudCapable || cloudInfo !== undefined || isSensitive) return;
    const ctrl = new AbortController();
    void loadOrPrewarmCloudVideo({ path: item.path, password: item.password, privateSpace: false, signal: ctrl.signal })
      .then(info => {
        if (!ctrl.signal.aborted) setCloudInfo(info.ticket ? info : null);
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setCloudInfo(null);
      });
    return () => ctrl.abort();
  }, [item, cloudInfo, isSensitive]);

  const { tracks, urlOfTrack } = useVideoTracks(cloudInfo, item?.subtitles);

  // If minimized before subtitle tracks finished resolving and subtitles are not explicitly off, pick remembered/default track
  useEffect(() => {
    if (!item || item.trackName === null || localSub || trackName || subtitlesOff() || !tracks.length) return;
    const rem = rememberedSubtitleTrack(item.path);
    const chosen = (rem && tracks.some(t => t.name === rem)) ? rem : tracks[0].name;
    setTrackName(chosen);
    lastTrackRef.current = { trackName: chosen, localSub: null };
  }, [item, localSub, trackName, tracks]);

  const activeTrack = useMemo(
    () => localSub?.track ?? tracks.find(t => t.name === trackName) ?? null,
    [localSub, tracks, trackName],
  );
  const activeTrackUrl = activeTrack && !localSub ? urlOfTrack(activeTrack.name) : "";
  const canToggleSub = tracks.length > 0 || Boolean(localSub) || Boolean(lastTrackRef.current.localSub);

  // Load danmaku only when enabled, not yet loaded, and item is ordinary non-sensitive media
  useEffect(() => {
    if (!item || isSensitive || !danmakuPrefs.enabled || danmakuLoaded) return;
    const ctrl = new AbortController();
    if (item.sidecarXmlUrl) {
      void fetch(item.sidecarXmlUrl, { signal: ctrl.signal })
        .then(r => (r.ok ? r.text() : ""))
        .then(xml => {
          if (ctrl.signal.aborted) return;
          if (xml) {
            const parsed = parseDanmakuFile(xml, "sidecar.xml");
            setRawComments(parsed);
            setHighEnergy(detectClientHighEnergy(parsed));
          }
          setDanmakuLoaded(true);
        })
        .catch(() => undefined);
      return () => ctrl.abort();
    }
    if (!item.path.startsWith("/")) return;
    void loadOrPrewarmDanmaku(item.path, "", ctrl.signal)
      .then(res => {
        if (ctrl.signal.aborted || !res.enabled || res.private) return;
        setRawComments(res.comments ?? []);
        setHighEnergy(Array.isArray(res.high_energy) ? res.high_energy : []);
        setDanmakuLoaded(true);
      })
      .catch(() => undefined);
    return () => ctrl.abort();
  }, [item, isSensitive, danmakuPrefs.enabled, danmakuLoaded]);

  const danmakuComments = useMemo(() => {
    if (!danmakuPrefs.enabled || !danmakuPrefs.danmakuShield || !highEnergy.length) {
      return rawComments;
    }
    return [...rawComments, ...buildShieldDanmaku(highEnergy)].sort((a, b) => a.t - b.t);
  }, [danmakuPrefs.enabled, danmakuPrefs.danmakuShield, highEnergy, rawComments]);

  const flushCurrentProgress = useCallback(() => {
    const v = videoRef.current;
    if (!item || !v || isSensitive) return;
    if (v.currentTime > 0 && Number.isFinite(v.duration) && v.duration >= 60) {
      saveProgress(item.path, v.currentTime, v.duration);
    }
  }, [item, isSensitive]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v || !item) return;

    let cancelled = false;
    let fellBack = false;
    let activeSeekHandler: (() => void) | null = null;
    const clearSeekOnce = () => {
      if (activeSeekHandler) {
        v.removeEventListener("loadedmetadata", activeSeekHandler);
        activeSeekHandler = null;
      }
    };
    const registerSeekOnce = () => {
      clearSeekOnce();
      if (!(item.startTime > 0)) return;
      const seekOnce = () => {
        if (!cancelled && Number.isFinite(v.duration) && item.startTime < v.duration - 0.5) {
          v.currentTime = item.startTime;
        }
        clearSeekOnce();
      };
      activeSeekHandler = seekOnce;
      v.addEventListener("loadedmetadata", seekOnce);
    };

    const targetSpeed = item.speed || 1;
    savedAtRef.current = item.startTime;
    setPlaying(!item.paused);
    setMuted(item.muted);
    v.muted = item.muted;
    v.volume = Math.min(1, Math.max(0, item.volume));
    v.defaultPlaybackRate = targetSpeed;
    v.playbackRate = targetSpeed;
    setTime(item.startTime);

    const attachDirect = (url: string) => {
      if (cancelled) return;
      hlsRef.current?.destroy();
      hlsRef.current = null;
      registerSeekOnce();
      v.src = url;
      v.defaultPlaybackRate = targetSpeed;
      v.playbackRate = targetSpeed;
      if (!item.paused) void v.play().catch(() => setPlaying(false));
    };

    const attachHls = async (url: string) => {
      if (v.canPlayType("application/vnd.apple.mpegurl") !== "" && /Apple/.test(navigator.vendor)) {
        attachDirect(url);
        return;
      }
      const HlsCtor = await preloadHlsModule();
      if (cancelled || !HlsCtor.isSupported()) {
        if (!cancelled) attachDirect(item.fallback || item.src);
        return;
      }
      hlsRef.current?.destroy();
      const instance = createOptimizedHls(HlsCtor, "long", item.startTime > 1 ? item.startTime : -1);
      instance.on(HlsCtor.Events.ERROR, (_ev, data) => {
        if (cancelled || !data.fatal) return;
        if (!fellBack) {
          fellBack = true;
          attachDirect(item.fallback || item.src);
        }
      });
      registerSeekOnce();
      instance.loadSource(url);
      instance.attachMedia(v);
      hlsRef.current = instance;
      if (!item.paused) void v.play().catch(() => setPlaying(false));
    };

    if (item.isHls && item.activeUrl) {
      void attachHls(item.activeUrl);
    } else {
      attachDirect(item.activeUrl || item.src);
    }

    const onError = () => {
      if (cancelled || fellBack) return;
      fellBack = true;
      if (item.fallback) {
        attachDirect(item.fallback);
      } else if (item.cloudCapable && !item.isHls) {
        void cloudVideo(item.path, item.password).catch(() => undefined);
      }
    };
    v.addEventListener("error", onError);

    return () => {
      cancelled = true;
      clearSeekOnce();
      v.removeEventListener("error", onError);
      hlsRef.current?.destroy();
      hlsRef.current = null;
      v.removeAttribute("src");
      v.load();
    };
  }, [item]);

  const handleClose = () => {
    flushCurrentProgress();
    stop();
  };

  const handleExpand = () => {
    if (!item) return;
    const v = videoRef.current;
    const resume = v && v.readyState >= 1 ? v.currentTime : time;
    flushCurrentProgress();
    stop();
    useUi.getState().openViewer(item.dir, item.name, null, {
      time: resume,
      paused: v?.paused ?? item.paused,
      muted: v?.muted ?? item.muted,
      localSub,
    });
  };

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) void v.play().catch(() => undefined);
    else v.pause();
  };

  const seekBy = (delta: number) => {
    const v = videoRef.current;
    if (!v || !Number.isFinite(v.duration) || v.duration <= 0) return;
    v.currentTime = Math.max(0, Math.min(v.duration - 0.2, v.currentTime + delta));
    setTime(v.currentTime);
  };

  const toggleMute = () => {
    const v = videoRef.current;
    if (!v) return;
    const next = !v.muted;
    v.muted = next;
    setMuted(next);
  };

  const toggleDanmaku = () => {
    const next = { ...danmakuPrefs, enabled: !danmakuPrefs.enabled };
    setDanmakuPrefs(next);
    saveDanmakuPrefs(next);
  };

  const toggleSubtitle = () => {
    if (!item) return;
    if (activeTrack) {
      lastTrackRef.current = { trackName: localSub ? null : activeTrack.name, localSub };
      setLocalSub(null);
      setTrackName(null);
      setSubtitlesOff(true);
      return;
    }
    setSubtitlesOff(false);
    if (lastTrackRef.current.localSub) {
      setLocalSub(lastTrackRef.current.localSub);
      setTrackName(null);
      return;
    }
    const candidate = (lastTrackRef.current.trackName && tracks.some(t => t.name === lastTrackRef.current.trackName))
      ? lastTrackRef.current.trackName
      : (rememberedSubtitleTrack(item.path) && tracks.some(t => t.name === rememberedSubtitleTrack(item.path)))
        ? rememberedSubtitleTrack(item.path)
        : (tracks[0]?.name ?? null);
    setTrackName(candidate);
    if (candidate) rememberSubtitleTrack(item.path, candidate);
  };

  const ratio = duration > 0 ? Math.min(1, Math.max(0, time / duration)) : 0;
  const showControls = hovered || !playing || introReveal;
  const btnFocus = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70";

  return (
    <AnimatePresence>
      {item && (
        <motion.aside
          data-testid="mini-video-player"
          aria-label={`小窗播放：${item.title}`}
          onMouseEnter={() => setHovered(true)}
          onMouseMove={() => { if (!hovered) setHovered(true); }}
          onMouseLeave={() => setHovered(false)}
          className="fixed bottom-5 right-5 z-50 aspect-video w-[min(calc(100vw-1.5rem),368px)] overflow-hidden rounded-[14px] bg-stage-deep text-white ring-1 ring-black/15 dark:ring-white/15 [container-type:size]"
          style={{ boxShadow: "var(--shadow-float)" }}
          initial={{ opacity: 0, y: 20, scale: 0.94 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 16, scale: 0.94 }}
          transition={spring.snappy}
        >
          <video
            ref={bindVideoRef}
            playsInline
            poster={item.thumb || undefined}
            className="size-full cursor-pointer object-contain"
            onClick={togglePlay}
            onPlay={e => {
              e.currentTarget.playbackRate = item.speed || 1;
              setEnded(false);
              setPlaying(true);
            }}
            onPlaying={() => setWaiting(false)}
            onCanPlay={() => setWaiting(false)}
            onWaiting={() => setWaiting(true)}
            onPause={() => {
              setPlaying(false);
              setWaiting(false);
              flushCurrentProgress();
            }}
            onEnded={() => {
              setPlaying(false);
              setWaiting(false);
              setEnded(true);
              flushCurrentProgress();
            }}
            onLoadedMetadata={e => {
              e.currentTarget.playbackRate = item.speed || 1;
              setDuration(e.currentTarget.duration || 0);
            }}
            onDurationChange={e => setDuration(e.currentTarget.duration || 0)}
            onTimeUpdate={e => {
              const cur = e.currentTarget.currentTime;
              setTime(cur);
              if (Math.abs(cur - savedAtRef.current) >= 5) {
                savedAtRef.current = cur;
                flushCurrentProgress();
              }
            }}
          />

          {!isSensitive && (
            <DanmakuLayer
              video={videoEl}
              comments={danmakuComments}
              prefs={danmakuPrefs}
              delay={danmakuDelay}
            />
          )}

          {activeTrack && (localSub || activeTrackUrl) && (
            <div className="pointer-events-none absolute inset-0 z-[2]">
              <SubtitleLayer
                key={localSub ? `mini-local:${localSub.track.name}` : `mini:${activeTrack.name}`}
                video={videoEl}
                track={activeTrack}
                url={localSub ? "" : activeTrackUrl}
                localContent={localSub?.content}
                delay={subDelay}
                lifted={showControls}
                compact
                style={item.subStyle ?? DEFAULT_SUB_STYLE}
                interactiveCues={false}
                onFailed={() => {
                  setLocalSub(null);
                  setTrackName(null);
                }}
              />
            </div>
          )}

          <div
            className={`pointer-events-none absolute inset-x-0 top-0 z-[3] flex items-center justify-between gap-2 bg-gradient-to-b from-black/82 via-black/40 to-transparent px-3 pb-5 pt-2 transition-opacity duration-200 ${showControls ? "opacity-100" : "opacity-0"}`}
          >
            <p className="min-w-0 flex-1 truncate text-[12px] font-medium text-white/95">{item.title}</p>
            <div className="pointer-events-auto flex shrink-0 items-center gap-1">
              <button
                type="button"
                aria-label="返回大屏"
                title="返回大屏"
                onClick={handleExpand}
                className={`grid size-7 place-items-center rounded-full bg-white/12 text-white transition-colors hover:bg-white/22 ${btnFocus}`}
              >
                <ArrowsOutSimpleIcon size={14} />
              </button>
              <button
                type="button"
                aria-label="关闭小窗"
                title="关闭小窗"
                onClick={handleClose}
                className={`grid size-7 place-items-center rounded-full bg-white/12 text-white transition-colors hover:bg-white/22 ${btnFocus}`}
              >
                <XIcon size={14} />
              </button>
            </div>
          </div>

          <div
            className={`pointer-events-none absolute inset-x-0 bottom-0 z-[3] bg-gradient-to-t from-black/88 via-black/55 to-transparent px-2.5 pb-2 pt-6 transition-opacity duration-200 ${showControls ? "opacity-100" : "opacity-0"}`}
          >
            <div
              role="slider"
              aria-label="小窗进度"
              aria-valuemin={0}
              aria-valuemax={Math.round(duration)}
              aria-valuenow={Math.round(time)}
              tabIndex={0}
              onClick={e => {
                const v = videoRef.current;
                if (!v || !duration) return;
                const rect = e.currentTarget.getBoundingClientRect();
                const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
                const maxPos = duration > 0.2 ? duration - 0.1 : duration;
                v.currentTime = Math.min(maxPos, frac * duration);
                setTime(v.currentTime);
              }}
              onKeyDown={e => {
                const v = videoRef.current;
                if (!v || !duration) return;
                if (e.key === "ArrowLeft") { e.preventDefault(); seekBy(-5); }
                else if (e.key === "ArrowRight") { e.preventDefault(); seekBy(5); }
                else if (e.key === "Home") { e.preventDefault(); v.currentTime = 0; setTime(0); }
                else if (e.key === "End") { e.preventDefault(); const t = Math.max(0, duration - 0.2); v.currentTime = t; setTime(t); }
              }}
              className={`pointer-events-auto mb-1.5 flex h-3 cursor-pointer items-center rounded-sm ${btnFocus}`}
            >
              <div className="relative h-[3px] w-full overflow-hidden rounded-full bg-white/22">
                <span className="absolute inset-y-0 left-0 bg-accent" style={{ width: `${ratio * 100}%` }} />
              </div>
            </div>

            <div className="pointer-events-auto flex items-center gap-0.5">
              <button
                type="button"
                aria-label={playing ? "暂停" : "播放"}
                onClick={togglePlay}
                className={`grid size-7 shrink-0 place-items-center rounded-full bg-accent text-accent-ink ${btnFocus}`}
              >
                {playing ? <PauseIcon size={13} weight="fill" /> : <PlayIcon size={13} weight="fill" className="translate-x-px" />}
              </button>
              <button
                type="button"
                aria-label="后退 5 秒"
                onClick={() => seekBy(-5)}
                className={`grid size-7 place-items-center rounded-full text-white/85 transition-colors hover:bg-white/15 ${btnFocus}`}
              >
                <ArrowCounterClockwiseIcon size={14} />
              </button>
              <button
                type="button"
                aria-label="前进 5 秒"
                onClick={() => seekBy(5)}
                className={`grid size-7 place-items-center rounded-full text-white/85 transition-colors hover:bg-white/15 ${btnFocus}`}
              >
                <ArrowClockwiseIcon size={14} />
              </button>
              <span className="ml-1 font-mono text-[11px] text-white/80 tabular">
                {formatClock(time)}{duration > 0 ? ` / ${formatClock(duration)}` : ""}
              </span>
              <span className="flex-1" />
              {!isSensitive && (
                <button
                  type="button"
                  aria-label={danmakuPrefs.enabled ? "关闭弹幕" : "开启弹幕"}
                  title={danmakuPrefs.enabled ? "关闭弹幕" : "开启弹幕"}
                  aria-pressed={danmakuPrefs.enabled}
                  onClick={toggleDanmaku}
                  className={`grid size-7 place-items-center rounded-full transition-colors hover:bg-white/15 ${danmakuPrefs.enabled ? "text-accent" : "text-white/65"} ${btnFocus}`}
                >
                  <ChatTextIcon size={14} weight={danmakuPrefs.enabled ? "fill" : "regular"} />
                </button>
              )}
              {canToggleSub && (
                <button
                  type="button"
                  aria-label={activeTrack ? "关闭字幕" : "开启字幕"}
                  title={activeTrack ? "关闭字幕" : "开启字幕"}
                  aria-pressed={!!activeTrack}
                  onClick={toggleSubtitle}
                  className={`grid size-7 place-items-center rounded-full transition-colors hover:bg-white/15 ${activeTrack ? "text-accent" : "text-white/65"} ${btnFocus}`}
                >
                  {activeTrack ? <SubtitlesIcon size={14} weight="fill" /> : <SubtitlesSlashIcon size={14} />}
                </button>
              )}
              <button
                type="button"
                aria-label={muted ? "取消静音" : "静音"}
                onClick={toggleMute}
                className={`grid size-7 place-items-center rounded-full text-white/85 transition-colors hover:bg-white/15 ${btnFocus}`}
              >
                {muted ? <SpeakerSlashIcon size={14} /> : <SpeakerHighIcon size={14} />}
              </button>
            </div>
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
