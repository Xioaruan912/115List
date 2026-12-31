import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePlaybackClock } from "../../components/PlaybackDiagnostics";
import { useScrubPreview } from "../../hooks/useScrubPreview";
import { useVideoTracks } from "../../hooks/useVideoTracks";
import { useCast, useMediaSession } from "../../hooks/useMediaSession";
import { useWakeLock } from "../../hooks/useWakeLock";
import type { CloudQuality, CloudVideo, VideoStoryboard } from "../../api/fs";
import { apiBase } from "../../lib/config";
import { buildExternalPlayers } from "../../lib/externalPlayers";
import { createOptimizedHls, getCachedHls, preloadHlsModule, qualityShortSide } from "../../lib/hlsPrewarm";
import { evictPrewarmedCloudVideo, peekPrewarmedCloudVideo } from "../../lib/episodePrewarm";
import { absolute } from "../../lib/links";
import { bufferAhead, isSaveDataEnabled, preloadLevel } from "../../lib/playbackHealth";
import { isEpisodicPlayback, preferredQualityFor, qualityKey } from "../../lib/playbackPolicy";
import {
  LONG_SPEEDS, loadAutoSkipIntro, loadFit, loadPrewarmNext, loadSkipIntro, loadSkipOutro, loadSound, loadSpeed, loadSubStyle, loadVideoSubDelay, saveAutoSkipIntro, saveFit, savePrewarmNext, saveSound, saveSpeed, saveSubStyle, type PreviewFrame, type SubtitleStyle, type VideoFit,
} from "../../lib/playerPrefs";
import { buildHighlightRanges, resolveIntroOutroAction } from "../../lib/segments";
import { formatClock } from "../../lib/progress";
import { decodeSubtitle, rememberSubtitleTrack, rememberedSubtitleTrack, setSubtitlesOff, shiftSubtitleContent, subtitlesOff, takePreferred, type SubtitleTrack } from "../../lib/subtitles";
import type { AudioTrackOption, Phase, SleepMode, Source, SpaceAdapter, VideoPlayerProps } from "./types";
import { hasVideoAudioGraph, releaseVideoAudioGraph } from "./videoAudioGraph";

export function buildScrubberSegments(
  core: { duration: number; suggestion: { intro: number; outro: number } | null; introSecs: number; outroSecs: number; canSkipIntro?: boolean; segments?: import("../../api/segments").MediaSegments | null },
  space: { next?: unknown },
  props: { path?: string; playlist?: { items: unknown[] } },
): Array<{ at: number; label: string }> {
  const segments: Array<{ at: number; label: string }> = [];
  if (core.duration > 180) {
    const isSeries = core.canSkipIntro ?? (props.path
      ? isEpisodicPlayback(props.path, !!space.next)
      : (!!space.next || Boolean(props.playlist && props.playlist.items.length > 1)));
    if (isSeries && core.segments?.intro && core.segments.intro.end > core.segments.intro.start + 8) {
      if (core.segments.intro.start > 3 && core.segments.intro.start < core.duration * 0.45) {
        segments.push({ at: core.segments.intro.start, label: "片头开始" });
      }
      if (core.segments.intro.end < core.duration * 0.5) {
        segments.push({ at: core.segments.intro.end, label: "片头结束" });
      }
    } else {
      const introAt = core.suggestion?.intro || core.introSecs;
      if (isSeries && introAt > 0 && introAt < core.duration * 0.45) {
        segments.push({ at: introAt, label: "片头结束" });
      }
    }
    if (isSeries && core.segments?.outro && core.segments.outro.start > 60 && core.segments.outro.start < core.duration - 5) {
      segments.push({ at: core.segments.outro.start, label: "片尾" });
    } else {
      const outroLen = core.suggestion?.outro || core.outroSecs;
      const outroAt = outroLen > 0 ? core.duration - outroLen : 0;
      if (outroAt > 60 && outroAt < core.duration - 5) {
        segments.push({ at: outroAt, label: "片尾" });
      }
    }
    if (isSeries && core.segments?.chapters?.length) {
      for (const ch of core.segments.chapters) {
        if (ch.kind === "recap" && ch.start > 0 && ch.start < core.duration * 0.3) {
          segments.push({ at: ch.start, label: "前情提要" });
        } else if (ch.kind === "preview" && ch.start > core.duration * 0.6 && ch.start < core.duration - 5) {
          segments.push({ at: ch.start, label: "下集预告" });
        }
      }
    }
  }
  return segments;
}

export function computeHighEnergyDuckFactor(
  active: boolean,
  time: number,
  markers: readonly { at: number; intensity: "major" | "minor" }[] | undefined,
): number {
  if (!active || !markers?.length) return 1;
  let factor = 1;
  for (const m of markers) {
    if (time >= m.at - 1.5 && time <= m.at + 4.5) {
      factor = Math.min(factor, m.intensity === "major" ? 0.35 : 0.55);
    }
  }
  return factor;
}

export function externalPlayers(url: string, subUrl?: string, title?: string): { label: string; href: string }[] {
  return buildExternalPlayers({ streamUrl: url, subUrl, title }).filter(p => p.kind !== "connector");
}

export function bestCloud(qualities: CloudQuality[]): CloudQuality {
  const sorted = [...qualities].sort((a, b) => qualityShortSide(b) - qualityShortSide(a));
  return sorted.find(q => qualityShortSide(q) > 0 && qualityShortSide(q) <= 1080) ?? sorted[sorted.length - 1];
}

function firstSource(info: CloudVideo | null, scope: string): Source {
  const preferred = preferredQualityFor(scope);
  if (!info || !info.qualities.length || preferred === "origin") return { kind: "origin" };
  if (!preferred || preferred === "auto") {
    const abrCandidates = info.qualities.filter(q => qualityShortSide(q) <= 1080);
    if (abrCandidates.length > 1) return { kind: "abr", seed: bestCloud(info.qualities) };
  }
  return { kind: "cloud", quality: info.qualities.find(q => q.name === preferred) ?? bestCloud(info.qualities) };
}

type PlaybackCheckpoint = { time: number | null; paused: boolean };
const CLOUD_LOOKUP_LIMIT_MS = 10_000;
type PlaybackRecovery = {
  checkpoint: PlaybackCheckpoint | null;
  request: AbortController | null;
  queued: boolean;
  restoring: boolean;
  attempted: boolean;
  waitForNetwork: boolean;
};

function cancelRefresh(recovery: PlaybackRecovery): void {
  const request = recovery.request;
  recovery.request = null;
  request?.abort();
}

interface PrivateControls {
  shield:boolean;
  sound:()=>{volume:number;muted:boolean};
  hear:(muted:boolean)=>void;
  get:()=>{longSpeed:number;longFit:VideoFit};
  set:(value:{longSpeed?:number;longFit?:VideoFit})=>void;
}
export function useMediaCore(props: VideoPlayerProps, space: SpaceAdapter, controls?:PrivateControls) {
  const qualityScope=controls?"phone-private":space.prefScope;
  const {
    path, src, fallback, chrome, cloud, subtitles, onUploadSubtitle, meta, onAspect,
    onControlsChange, onLockedChange, onToggleChrome,
  } = props;

  const root = useRef<HTMLDivElement>(null);
  const dock = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLVideoElement>(null);
  const clock = usePlaybackClock(ref, path);

  const [url, setUrl] = useState(src);
  const [phase, setPhase] = useState<Phase>("loading");
  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(true);
  const [seeking, setSeeking] = useState(false);
  const seekStartedAtRef = useRef(0);
  const [remaining, setRemaining] = useState(false);
  const [keyFocus, setKeyFocus] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [buffered, setBuffered] = useState<[number, number][]>([]);
  const transfer = space.kind === "ordinary" ? props.miniReturn : undefined;
  const [{ volume, muted }, setSound] = useState(() => {
    const sound = controls?.sound() ?? loadSound(space.speedScope);
    return transfer ? { ...sound, muted: transfer.muted } : sound;
  });
  const [speed, setSpeed] = useState(() => controls?.get().longSpeed??loadSpeed(LONG_SPEEDS, 1, space.speedScope));
  const [fitMode, setFitMode] = useState<VideoFit>(() => controls?.get().longFit??loadFit(space.prefScope));
  const [mirrored, setMirrored] = useState(false);
  const [speedMenu, setSpeedMenu] = useState(false);
  const [toolsMenu, setToolsMenu] = useState(false);
  const [volumeMenu, setVolumeMenu] = useState(false);
  const [qualityMenu, setQualityMenu] = useState(false);
  const [subMenu, setSubMenu] = useState(false);
  const [danmakuMenu, setDanmakuMenu] = useState(false);
  const [episodeDrawerOpen, setEpisodeDrawerOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);
  const [scrubPreview, setScrubPreview] = useState<number | null>(null);
  const [swipeHud, setSwipeHud] = useState<{ target: number; delta: number } | null>(null);
  const [hold2x, setHold2xState] = useState(false);
  const [holdArrow3x, setHoldArrow3xState] = useState(false);
  const hold2xRef = useRef(false);
  const holdArrow3xRef = useRef(false);
  const setHold2x = useCallback((on: boolean) => {
    hold2xRef.current = on;
    setHold2xState(on);
  }, []);
  const setHoldArrow3x = useCallback((on: boolean) => {
    holdArrow3xRef.current = on;
    setHoldArrow3xState(on);
  }, []);
  const [sleepMode, setSleepMode] = useState<SleepMode>("off");
  const [sleepRemain, setSleepRemain] = useState(0);
  const [flash, setFlash] = useState<{ id: number; kind: "play" | "pause" } | null>(null);
  const [skip, setSkip] = useState<{ id: number; side: -1 | 1; secs: number } | null>(null);
  const [resumed, setResumed] = useState(0);
  const [stuck, setStuck] = useState(false);
  const [size, setSize] = useState("");
  const [isVerticalVideo, setIsVerticalVideo] = useState(false);
  const [ended, setEnded] = useState(false);
  const [locked, setLocked] = useState(false);
  const [lockHint, setLockHint] = useState(false);
  const lockHintTimer = useRef(0);
  const privacyPause = useRef(space.kind === "private-long" && document.hidden);
  const [hidden, setHidden] = useState(privacyPause.current);

  const folderKey = path.slice(0, Math.max(1, path.lastIndexOf("/")));
  const [introSecs, setIntroSecs] = useState<number>(() => loadSkipIntro(folderKey, 90));
  const [introSkipped, setIntroSkipped] = useState(false);
  const [userSeekedIntoIntro, setUserSeekedIntoIntro] = useState(false);
  const [autoSkipIntro, setAutoSkipIntro] = useState<boolean>(() => loadAutoSkipIntro());
  const [outroSecs, setOutroSecs] = useState<number>(() => loadSkipOutro(folderKey, 0));
  const outroTriggeredRef = useRef(false);
  const [audioTracks, setAudioTracks] = useState<AudioTrackOption[]>([]);
  const [abrHeight, setAbrHeight] = useState(0);
  const [prewarmNext, setPrewarmNext] = useState<boolean>(() => loadPrewarmNext());
  const [nextPrewarmState, setNextPrewarmState] = useState<"idle" | "warming" | "ready">("idle");
  const nextPrewarmStateRef = useRef<"idle" | "warming" | "ready">("idle");
  nextPrewarmStateRef.current = nextPrewarmState;
  const nextPrewarmKeyRef = useRef("");
  const nextPrewarmSeqRef = useRef(0);
  const nextRequest = useRef<AbortController | null>(null);
  const fromTime = useRef(0);
  const saved = useRef(0);
  const progressAt = useRef(performance.now());

  const initialPrewarmed = useMemo(
    () => (cloud ? peekPrewarmedCloudVideo(path, props.danmakuContext?.password, space.kind !== "ordinary") : undefined),
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const [prepared, setPrepared] = useState<boolean>(() => Boolean(initialPrewarmed?.ticket));
  const [cloudInfo, setCloudInfo] = useState<CloudVideo | null | undefined>(() =>
    cloud ? (initialPrewarmed ?? undefined) : null,
  );
  useEffect(() => {
    space.onCloudInfoChange?.(cloudInfo);
    if (cloudInfo?.storyboard?.dur && cloudInfo.storyboard.dur > 0) {
      space.onDurationChange?.(cloudInfo.storyboard.dur);
    }
  }, [cloudInfo, space]);
  const [source, setSource] = useState<Source | null>(() =>
    cloud ? (initialPrewarmed ? firstSource(initialPrewarmed, qualityScope) : null) : { kind: "origin" },
  );
  const [reloadKey, setReloadKey] = useState(0);
  const [videoDomKey, setVideoDomKey] = useState(0);
  const [notice, setNotice] = useState("");

  const recovery = useRef<PlaybackRecovery>({
    checkpoint: transfer ? { time: transfer.time, paused: transfer.paused } : null,
    request: null, queued: !!transfer, restoring: false, attempted: false, waitForNetwork: false,
  });
  const cloudRef = useRef(cloud);
  cloudRef.current = cloud;
  const shouldPlay = useRef(!transfer?.paused);
  const lastPosition = useRef<number | null>(null);
  const initialResumeApplied = useRef(false);
  const attemptedCloud = useRef(false);
  const mediaClock = useRef<number | null>(null);
  const mediaVersion = useRef(0);
  const recoveryBaseline = useRef(0);
  useEffect(() => () => cancelRefresh(recovery.current), []);
  useEffect(() => () => nextRequest.current?.abort(), []);
  useEffect(() => { void preloadHlsModule(); }, []);

  // Active controls tracking when outside Viewer chrome is absent
  const [active, setActive] = useState(true);
  useEffect(() => {
    if (chrome !== undefined) return;
    const element = root.current;
    if (!element) return;
    let timer = window.setTimeout(() => setActive(false), 3000);
    const wake = (): void => { setActive(true); clearTimeout(timer); timer = window.setTimeout(() => setActive(false), 3000); };
    element.addEventListener("pointermove", wake);
    element.addEventListener("pointerdown", wake);
    return () => { clearTimeout(timer); element.removeEventListener("pointermove", wake); element.removeEventListener("pointerdown", wake); };
  }, [chrome]);

  useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(() => setFlash(null), 420);
    return () => clearTimeout(timer);
  }, [flash]);

  const flashLockHint = useCallback((ms = 2200) => {
    clearTimeout(lockHintTimer.current);
    setLockHint(true);
    lockHintTimer.current = window.setTimeout(() => setLockHint(false), ms);
  }, []);
  useEffect(() => { onLockedChange?.(locked); }, [locked, onLockedChange]);
  useEffect(() => () => { clearTimeout(lockHintTimer.current); onLockedChange?.(false); }, [onLockedChange]);

  // Subtitles
  const { tracks, urlOfTrack, embeddedHint } = useVideoTracks(cloudInfo, subtitles);
  const [trackName, setTrackName] = useState<string | null>(() => {
    if (subtitlesOff()) return null;
    const names = tracks.map(t => t.name);
    const rem = space.rememberTrack ? rememberedSubtitleTrack(path) : null;
    return (rem && names.includes(rem)) ? rem : (tracks[0]?.name ?? null);
  });
  const [localSub, setLocalSub] = useState<{ track: SubtitleTrack; content: string } | null>(() => transfer?.localSub ?? null);
  const lastQuickTrackRef = useRef<{ trackName: string | null; localSub: { track: SubtitleTrack; content: string } | null }>({
    trackName: null,
    localSub: transfer?.localSub ?? null,
  });
  const mountedPathRef = useRef(path);
  const [savingLocalSub, setSavingLocalSub] = useState(false);
  const [subStyle, setSubStyle] = useState<SubtitleStyle>(loadSubStyle);
  const track = localSub?.track ?? tracks.find(item => item.name === trackName) ?? null;
  const trackNames = tracks.map(item => item.name).join("\n");
  useEffect(() => {
    const names = tracks.map(t => t.name);
    const savedSub = takePreferred(names);
    if (savedSub) {
      setLocalSub(null);
      setTrackName(savedSub);
      if (space.rememberTrack) rememberSubtitleTrack(path, savedSub);
      return;
    }
    if (subtitlesOff()) return;
    const rem = space.rememberTrack ? rememberedSubtitleTrack(path) : null;
    if (rem && names.includes(rem)) {
      if (trackName !== rem) setTrackName(rem);
      return;
    }
    if (trackName && names.includes(trackName)) return;
    setTrackName(tracks[0]?.name ?? null);
  }, [trackNames, path, space.rememberTrack]); // eslint-disable-line react-hooks/exhaustive-deps
  const [subDelay, setSubDelay] = useState(() => loadVideoSubDelay(path, folderKey));
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const [bakingDelay, setBakingDelay] = useState(false);
  const [loopRange, setLoopRange] = useState<{ a: number | null; b: number | null }>({ a: null, b: null });

  const updateSubStyle = (next: SubtitleStyle): void => {
    setSubStyle(next);
    if(!controls || !space.incognito)saveSubStyle(next);
  };
  const onPickLocalSub = (file: File): void => {
    if (file.size > 4 * 1024 * 1024) { setNotice("字幕文件不能超过 4 MB"); return; }
    void file.arrayBuffer().then(buf => {
      const content = decodeSubtitle(buf);
      const low = file.name.toLowerCase();
      const format: SubtitleTrack["format"] = low.endsWith(".ass") || low.endsWith(".ssa") ? "ass" : low.endsWith(".vtt") ? "vtt" : "srt";
      setLocalSub({ track: { name: file.name, label: file.name, format, rank: 0 }, content });
      space.onSubtitleTextLoaded?.(content, format);
      setSubtitlesOff(false);
      setNotice(`已加载本地字幕：${file.name}`);
    }).catch(() => setNotice("读取本地字幕失败"));
  };
  const onSaveLocalSub = async (): Promise<void> => {
    if (!localSub || !onUploadSubtitle || savingLocalSub) return;
    setSavingLocalSub(true);
    try {
      const savedName = await onUploadSubtitle(localSub.track.name, localSub.content, false);
      setLocalSub(null);
      setTrackName(savedName);
      setNotice(`已保存到网盘：${savedName}`);
    } catch {
      setNotice("保存字幕到网盘失败");
    } finally {
      setSavingLocalSub(false);
    }
  };
  const activeTrackUrl = track && !localSub ? urlOfTrack(track.name) : "";
  useEffect(() => {
    if (!activeTrackUrl || !track || track.format !== "ass" || !space.onSubtitleTextLoaded || space.incognito) return;
    const ctrl = new AbortController();
    void fetch(activeTrackUrl, { signal: ctrl.signal })
      .then(r => (r.ok ? r.arrayBuffer() : null))
      .then(buf => {
        if (!buf || ctrl.signal.aborted) return;
        space.onSubtitleTextLoaded?.(decodeSubtitle(buf), "ass");
      })
      .catch(() => undefined);
    return () => ctrl.abort();
  }, [activeTrackUrl, track?.name, track?.format, space.incognito]); // eslint-disable-line react-hooks/exhaustive-deps
  const bakeSubtitleDelay = async (rawContent?: string): Promise<void> => {
    if (!track || !onUploadSubtitle || bakingDelay || Math.abs(subDelay) < 0.1) return;
    setBakingDelay(true);
    try {
      let text = rawContent ?? localSub?.content ?? "";
      if (!text && activeTrackUrl) {
        const resp = await fetch(activeTrackUrl);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        text = decodeSubtitle(await resp.arrayBuffer());
      }
      if (!text) {
        setNotice("字幕尚未加载完成，请稍后再试");
        return;
      }
      const shifted = shiftSubtitleContent(text, track.format, subDelay);
      let targetSubName = localSub ? localSub.track.name : track.name;
      if (targetSubName.startsWith("__cloud__:") || targetSubName.startsWith("__embed__:")) {
        const videoBase = (path.split("/").pop() || "subtitle").replace(/\.[^.]+$/, "");
        targetSubName = `${videoBase}.synced.${track.format}`;
      }
      const savedName = await onUploadSubtitle(targetSubName, shifted, true);
      setLocalSub(null);
      setTrackName(savedName);
      if (space.rememberTrack) rememberSubtitleTrack(path, savedName);
      setSubDelay(space.clearSubDelayPref(path, folderKey));
      setNotice("已写入校准版字幕，外部播放器同步生效");
    } catch {
      setNotice("写入校准字幕失败");
    } finally {
      setBakingDelay(false);
    }
  };

  useWakeLock(playing);

  useEffect(() => {
    setIntroSecs(loadSkipIntro(folderKey, 90));
    setOutroSecs(loadSkipOutro(folderKey, 0));
    setSubDelay(loadVideoSubDelay(path, folderKey));
    setIntroSkipped(false);
    setUserSeekedIntoIntro(false);
    setLoopRange({ a: null, b: null });
    if (mountedPathRef.current !== path) {
      mountedPathRef.current = path;
      setLocalSub(null);
      lastQuickTrackRef.current = { trackName: null, localSub: null };
    }
    outroTriggeredRef.current = false;
    nextPrewarmKeyRef.current = "";
    nextPrewarmSeqRef.current += 1;
    nextRequest.current?.abort();
    nextRequest.current = null;
    setNextPrewarmState("idle");
    setAbrHeight(0);
    setAudioTracks([]);
  }, [folderKey, path]);

  const suggestion = useMemo(
    () => space.readIntroOutroSuggestion(folderKey, path),
    [space, folderKey, path],
  );
  const canSkipIntro = useMemo(
    () => isEpisodicPlayback(path, !!space.next),
    [path, space.next],
  );
  const segments = space.segments ?? null;
  const introOutro = useMemo(
    () =>
      resolveIntroOutroAction({
        canSkipIntro,
        locked,
        phaseReady: phase === "ready",
        time,
        duration,
        introSkipped,
        userSeekedIntoIntro,
        autoSkipIntro,
        introSecs,
        outroSecs,
        hasNext: !!space.next,
        suggestion,
        segments,
      }),
    [canSkipIntro, locked, phase, time, duration, introSkipped, userSeekedIntoIntro, autoSkipIntro, introSecs, outroSecs, space.next, suggestion, segments],
  );
  const highlightRanges = useMemo(
    () => (canSkipIntro ? buildHighlightRanges(duration, segments) : []),
    [canSkipIntro, duration, segments],
  );

  const toggleAutoSkipIntro = (nextVal: boolean): void => {
    setAutoSkipIntro(saveAutoSkipIntro(nextVal));
    setNotice(nextVal ? "已开启自动跳过精准识别的片头" : "已关闭自动跳过片头");
  };

  const markSegmentNow = async (kind: "intro" | "outro" | "clear"): Promise<void> => {
    if (!space.onMarkSegment) return;
    const live = ref.current?.currentTime ?? time;
    try {
      if (kind === "intro") {
        const end = Math.round(live);
        const start = segments?.intro && segments.intro.start < end - 12 ? segments.intro.start : 0;
        await space.onMarkSegment("intro", start, end, undefined, duration);
        setIntroSecs(space.saveIntroSecsPref(folderKey, end));
        setNotice(`已标记片头结束于 ${formatClock(end)}`);
      } else if (kind === "outro") {
        const start = Math.round(live);
        const remain = Math.max(0, Math.round(duration - live));
        await space.onMarkSegment("outro", start, duration, remain, duration);
        setOutroSecs(space.saveOutroSecsPref(folderKey, remain));
        setNotice(`已标记片尾开始于 ${formatClock(start)}`);
      } else {
        await space.onMarkSegment("clear", undefined, undefined, undefined, duration);
        setNotice("已清除手动片头片尾标记");
      }
    } catch {
      setNotice("保存片头片尾标记失败");
    }
  };

  const updateIntroSecs = (nextVal: number): void => {
    const savedVal = space.saveIntroSecsPref(folderKey, nextVal);
    setIntroSecs(savedVal);
    setNotice(`片头跳过已设为 ${savedVal} 秒`);
  };
  const updateOutroSecs = (nextVal: number): void => {
    const savedVal = space.saveOutroSecsPref(folderKey, nextVal);
    setOutroSecs(savedVal);
    outroTriggeredRef.current = false;
    setNotice(savedVal > 0 ? `将在剩余 ${savedVal} 秒时自动切到下一集` : "已关闭自动跳过片尾");
  };
  const skipIntroNow = useCallback((): void => {
    const v = ref.current;
    if (!v || !duration) return;
    const target = introOutro.introPill?.target ?? Math.min(duration - 5, suggestion?.intro && time < suggestion.intro ? suggestion.intro : time + introSecs);
    v.currentTime = target;
    setTime(target);
    setIntroSkipped(true);
    if (!introOutro.introPill?.exact) space.saveIntroSecsPref(folderKey, introSecs);
    setNotice("已跳到 " + formatClock(target));
  }, [duration, introOutro.introPill, suggestion?.intro, time, introSecs, space, folderKey]);

  // Auto-skip verified intro exactly once per episode when the user enabled it.
  useEffect(() => {
    if (!introOutro.shouldAutoSkipIntro || !introOutro.introPill?.exact) return;
    const v = ref.current;
    if (!v || v.paused || !duration) return;
    const target = introOutro.introPill.target;
    if (target <= v.currentTime + 2) return;
    v.currentTime = target;
    setTime(target);
    setIntroSkipped(true);
    setNotice(`已自动跳过片头 · ${formatClock(target)}`);
  }, [introOutro.shouldAutoSkipIntro, introOutro.introPill, duration]);

  // Sleep timer
  const applySleep = (mode: SleepMode): void => {
    setSleepMode(mode);
    if (typeof mode === "number") {
      setSleepRemain(mode * 60);
      setNotice(`定时停止：${mode} 分钟后暂停`);
    } else if (mode === "episode") {
      setSleepRemain(0);
      setNotice("定时停止：播完本集后暂停");
    } else {
      setSleepRemain(0);
      setNotice("已关闭定时停止");
    }
  };
  useEffect(() => {
    if (typeof sleepMode !== "number") return;
    const timer = window.setInterval(() => {
      setSleepRemain(prev => {
        if (prev <= 1) {
          ref.current?.pause();
          setSleepMode("off");
          setNotice("定时已到，已自动暂停");
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [sleepMode]);

  const playNext = useCallback((): void => {
    if (duration > 600 && time > duration - 240) space.recordSkipSample(folderKey, "outro", path, duration - time);
    if (!space.next) return;
    space.next.play();
  }, [duration, time, space, folderKey, path]);

  const [element, setElement] = useState<HTMLVideoElement | null>(null);
  useMediaSession(element, space.sessionMeta, playing, space.next ? playNext : undefined);
  const cast = useCast(element);
  const hlsRef = useRef<{ destroy: () => void; audioTrack?: number; audioTracks?: Array<{ id?: number; name?: string; lang?: string }> } | null>(null);

  // Cloud lookup (skips network when synchronously hydrated from next-episode prewarm cache)
  useEffect(() => {
    if (!cloud || initialPrewarmed !== undefined) return;
    const load = new AbortController();
    const timeout = window.setTimeout(() => {
      load.abort();
      setCloudInfo(null);
    }, CLOUD_LOOKUP_LIMIT_MS);
    void (async () => {
      try {
        const info = await cloud(load.signal);
        if (!load.signal.aborted) setCloudInfo(info.ticket ? info : null);
      } catch {
        if (!load.signal.aborted) setCloudInfo(null);
      } finally {
        clearTimeout(timeout);
      }
    })();
    return () => { clearTimeout(timeout); load.abort(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!source && cloudInfo !== undefined) setSource(firstSource(cloudInfo, qualityScope));
  }, [cloudInfo, source, qualityScope]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 4000);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => () => {
    hlsRef.current?.destroy();
    releaseVideoAudioGraph(ref.current);
  }, []);

  const applySpeed = useCallback((nextSpeed: number) => {
    setSpeed(nextSpeed);
    if(controls)controls.set({longSpeed:nextSpeed});else if (!space.incognito) saveSpeed(nextSpeed, space.speedScope);
    const v = ref.current;
    if (v) v.playbackRate = nextSpeed;
  }, [space.incognito, space.speedScope,controls]);

  const toggleFit = useCallback(() => {
    setFitMode(cur => {
      const nextFit: VideoFit = cur === "contain" ? "cover" : "contain";
      if(controls)controls.set({longFit:nextFit});else if (!space.incognito) saveFit(space.prefScope, nextFit);
      setNotice(nextFit === "cover" ? "画面：铺满裁剪" : "画面：完整适应");
      return nextFit;
    });
  }, [space.incognito, space.prefScope,controls]);

  const setFitModeAndSave = useCallback((mode: VideoFit) => {
    setFitMode(mode);
    if(controls)controls.set({longFit:mode});else if (!space.incognito) saveFit(space.prefScope, mode);
  }, [space.incognito, space.prefScope,controls]);

  const showFailure = useCallback(() => {
    recovery.current.restoring = false;
    clock.failures++;
    setPhase("failed");
    setWaiting(false);
    setSeeking(false);
    setStuck(false);
  }, [clock]);

  const captureCheckpoint = useCallback((): PlaybackCheckpoint => {
    const r = recovery.current;
    const v = ref.current;
    const position = v && Number.isFinite(v.currentTime) && (v.currentTime > 0 || (initialResumeApplied.current && v.readyState >= 1))
      ? v.currentTime : lastPosition.current;
    return r.checkpoint ??= { time: position, paused: !shouldPlay.current };
  }, []);

  const reloadCloud = useCallback((manual = false) => {
    if (!source || source.kind === "origin") return;
    const r = recovery.current;
    if (r.request || r.queued) return;
    const requestEntry = cloudRef.current;
    if (!requestEntry || (!manual && r.attempted)) {
      showFailure();
      return;
    }
    recoveryBaseline.current = captureCheckpoint().time ?? 0;
    if (navigator.onLine === false) {
      r.waitForNetwork = true;
      showFailure();
      return;
    }
    r.waitForNetwork = false;
    r.attempted = true;
    const request = new AbortController();
    r.request = request;
    evictPrewarmedCloudVideo(path, props.danmakuContext?.password, space.kind !== "ordinary");
    setPrepared(false);
    const timeout = window.setTimeout(() => {
      if (r.request !== request) return;
      cancelRefresh(r);
      showFailure();
    }, 12_000);
    request.signal.addEventListener("abort", () => clearTimeout(timeout), { once: true });
    setPhase("loading");
    setWaiting(true);
    setStuck(false);
    progressAt.current = performance.now();
    void (async () => {
      try {
        const info = await requestEntry(request.signal);
        if (r.request !== request) return;
        if (!info.ticket || !info.qualities.length) { showFailure(); return; }
        const seed = bestCloud(info.qualities);
        const refreshed: Source = source.kind === "abr" ? { kind: "abr", seed } : {
          kind: "cloud", quality: info.qualities.find(q => q.id === source.quality.id) ?? seed,
        };
        r.queued = true;
        setCloudInfo(info);
        setSource(refreshed);
      } catch {
        if (r.request === request) showFailure();
      } finally {
        clearTimeout(timeout);
        if (r.request === request) r.request = null;
      }
    })();
  }, [source, showFailure, captureCheckpoint, path, props.danmakuContext?.password, space.kind]);

  useEffect(() => {
    const onOnline = () => {
      const r = recovery.current;
      if (!r.waitForNetwork) return;
      if (source?.kind !== "origin") { reloadCloud(true); return; }
      r.waitForNetwork = false;
      r.queued = true;
      setReloadKey(k => k + 1);
      setPhase("loading"); setWaiting(true); setStuck(false);
      progressAt.current = performance.now();
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [reloadCloud, source]);

  const switchTo = useCallback((nextSource: Source, message = "", rememberChoice = true) => {
    const r = recovery.current;
    captureCheckpoint();
    cancelRefresh(r);
    r.waitForNetwork = false;
    r.restoring = false;
    r.attempted = false;
    r.queued = true;
    if (nextSource.kind === "origin") {
      setUrl(src);
      // Once MediaElementAudioSourceNode has been bound during MSE/HLS playback,
      // switching the same <video> element to a cross-origin redirect without CORS
      // causes Web Audio taint protection to output silence. Remounting <video>
      // closes the old AudioContext and restores native audio seamlessly.
      if (hasVideoAudioGraph(ref.current)) {
        setVideoDomKey(k => k + 1);
      }
    }
    setAbrHeight(0);
    setPhase("loading"); setWaiting(true); setStuck(false); setQualityMenu(false);
    setSource(nextSource);
    if (message) setNotice(message);
    if (rememberChoice && !space.incognito) try {
      localStorage.setItem(
        qualityKey(qualityScope),
        nextSource.kind === "origin" ? "origin" : nextSource.kind === "abr" ? "auto" : nextSource.quality.name,
      );
    } catch { /* ignore */ }
  }, [captureCheckpoint, src, space.incognito, qualityScope]);

  const originFailed = useCallback(() => {
    const r = recovery.current;
    if (r.queued) return;
    if (navigator.onLine === false) {
      captureCheckpoint();
      r.waitForNetwork = true;
      showFailure();
      return;
    }
    if (cloudInfo && cloudInfo.qualities.length > 0 && !attemptedCloud.current) {
      const quality = bestCloud(cloudInfo.qualities);
      switchTo({ kind: "cloud", quality }, `原画未能播放，正在尝试云端 ${quality.name}`, false);
    } else if (url !== fallback) {
      captureCheckpoint();
      r.queued = true;
      setUrl(fallback);
      setPhase("loading"); setWaiting(true); setStuck(false);
      progressAt.current = performance.now();
    } else showFailure();
  }, [cloudInfo, switchTo, url, fallback, captureCheckpoint, showFailure]);

  // Attach chosen source
  useEffect(() => {
    const v = ref.current;
    if (!v || !source) return;
    hlsRef.current?.destroy();
    hlsRef.current = null;
    setSeeking(false);
    let cancelled = false;
    let retryTimer = 0;
    const r = recovery.current;
    mediaVersion.current++;
    r.restoring = r.queued || (r.restoring && !!r.checkpoint);
    r.queued = false;
    mediaClock.current = null;
    progressAt.current = performance.now();
    const start = (): void => {
      v.volume = volume;
      v.muted = controls?.shield || muted;
      v.playbackRate = speed;
      progressAt.current = performance.now();
      if (r.restoring || privacyPause.current || (space.kind === "private-long" && document.hidden)) return;
      v.play().catch((error: unknown) => {
        if (!cancelled && error instanceof DOMException && error.name === "NotAllowedError") setPhase(state => state === "failed" ? state : "blocked");
      });
    };
    if (source.kind === "origin") {
      v.src = url;
      start();
      return () => { cancelled = true; };
    }
    attemptedCloud.current = true;
    if (!cloudInfo?.ticket) { showFailure(); return; }
    const playlistUrl = source.kind === "abr"
      ? `${apiBase}/ppeelist/hls/${cloudInfo.ticket}/auto/index.m3u8`
      : `${apiBase}/ppeelist/hls/${cloudInfo.ticket}/${encodeURIComponent(source.quality.id)}/index.m3u8`;
    const native = v.canPlayType("application/vnd.apple.mpegurl") !== "" && /Apple/.test(navigator.vendor);
    if (native) {
      v.src = playlistUrl;
      v.load();
      start();
    } else {
      const attachHls = (Hls: typeof import("hls.js").default) => {
        if (cancelled) return;
        if (!Hls.isSupported()) {
          if (v.canPlayType("application/vnd.apple.mpegurl")) { v.src = playlistUrl; v.load(); start(); } else showFailure();
          return;
        }
        const startPos = r.restoring && r.checkpoint?.time && r.checkpoint.time > 1 ? r.checkpoint.time : -1;
        const hls = createOptimizedHls(Hls, "long", startPos);
        hlsRef.current = hls;
        const syncHlsAudio = () => {
          const list = hls.audioTracks ?? [];
          if (list.length <= 1) { setAudioTracks([]); return; }
          setAudioTracks(list.map((tr, i) => ({
            index: i,
            label: tr.name || tr.lang?.toUpperCase() || `音轨 ${i + 1}`,
            active: i === hls.audioTrack,
            kind: "hls" as const,
          })));
        };
        hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, syncHlsAudio);
        hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, syncHlsAudio);
        hls.on(Hls.Events.MANIFEST_PARSED, syncHlsAudio);
        hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
          const lv = hls.levels?.[data.level];
          const ss = lv ? (lv.width > 0 && lv.height > 0 ? Math.min(lv.width, lv.height) : lv.height) : 0;
          if (ss > 0) setAbrHeight(ss);
        });
        let netRetries = 0;
        let mediaRetries = 0;
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (cancelled || !data.fatal) return;
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && (data.response?.code === 410 || navigator.onLine === false)) {
            clearTimeout(retryTimer);
            reloadCloud();
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetries < 2) {
            mediaRetries++;
            hls.recoverMediaError();
          } else if (data.type === Hls.ErrorTypes.NETWORK_ERROR && netRetries < 2) {
            netRetries++;
            clearTimeout(retryTimer);
            retryTimer = window.setTimeout(() => { if (!cancelled) hls.startLoad(); }, 800 * netRetries);
          } else if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            reloadCloud();
          } else {
            showFailure();
          }
        });
        hls.loadSource(playlistUrl);
        hls.attachMedia(v);
        start();
      };
      const syncHls = getCachedHls();
      if (syncHls) {
        attachHls(syncHls);
      } else {
        void preloadHlsModule().then(attachHls).catch(() => { if (!cancelled) showFailure(); });
      }
    }
    return () => { cancelled = true; clearTimeout(retryTimer); };
  }, [source, url, reloadKey, videoDomKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Next episode prewarm state machine (reuse ticket, quality-aligned HLS, bandwidth yield)
  const activeQualityPref = useMemo(() => {
    if (source?.kind === "origin") return "origin";
    if (source?.kind === "abr") return "auto";
    if (source?.kind === "cloud") return source.quality.name;
    return preferredQualityFor(qualityScope) || "auto";
  }, [source, qualityScope]);
  const nextPrewarmKey = space.next ? `${space.next.key || space.next.title}|${activeQualityPref}` : "";

  useEffect(() => {
    if (nextPrewarmKeyRef.current && nextPrewarmKeyRef.current !== nextPrewarmKey) {
      nextRequest.current?.abort();
      nextRequest.current = null;
      nextPrewarmSeqRef.current += 1;
      nextPrewarmKeyRef.current = "";
      setNextPrewarmState("idle");
    }
  }, [nextPrewarmKey]);

  const triggerNextPrewarm = useCallback((forceManual = false) => {
    const nextEp = space.next;
    const docPipWinNow = typeof document !== "undefined"
      ? (window as Window & { documentPictureInPicture?: { window: Window | null } }).documentPictureInPicture?.window
      : null;
    const pipOpenNow = Boolean(
      (docPipWinNow && !docPipWinNow.closed)
      || (typeof document !== "undefined" && document.pictureInPictureElement)
      || ((ref.current as (HTMLVideoElement & { webkitPresentationMode?: string }) | null)?.webkitPresentationMode === "picture-in-picture"),
    );
    if (!nextEp?.prewarm || !nextPrewarmKey || hidden || space.incognito) return;
    if (!forceManual && document.hidden && !playing && !ended && !pipOpenNow) return;
    if (!forceManual && (!prewarmNext || isSaveDataEnabled())) return;
    if (
      nextPrewarmKeyRef.current === nextPrewarmKey &&
      (nextPrewarmStateRef.current === "warming" || nextPrewarmStateRef.current === "ready")
    ) {
      return;
    }
    const provenHealthy = phase === "ready" && !waiting && Boolean(ref.current && bufferAhead(ref.current) >= 10);
    nextRequest.current?.abort();
    const ctrl = new AbortController();
    nextRequest.current = ctrl;
    const seq = ++nextPrewarmSeqRef.current;
    nextPrewarmKeyRef.current = nextPrewarmKey;
    setNextPrewarmState("warming");
    void Promise.resolve(nextEp.prewarm(ctrl.signal, activeQualityPref, provenHealthy))
      .then(result => {
        if (nextPrewarmSeqRef.current !== seq || ctrl.signal.aborted) return;
        const ok = result !== false;
        setNextPrewarmState(ok ? "ready" : "idle");
        if (!ok && nextPrewarmKeyRef.current === nextPrewarmKey) nextPrewarmKeyRef.current = "";
      })
      .catch(() => {
        if (nextPrewarmSeqRef.current !== seq || ctrl.signal.aborted) return;
        setNextPrewarmState("idle");
        if (nextPrewarmKeyRef.current === nextPrewarmKey) nextPrewarmKeyRef.current = "";
      });
  }, [space.next, nextPrewarmKey, hidden, space.incognito, playing, ended, prewarmNext, phase, waiting, activeQualityPref]);

  const togglePrewarmNext = useCallback((on: boolean) => {
    const savedVal = savePrewarmNext(on);
    setPrewarmNext(savedVal);
    if (!savedVal) {
      nextRequest.current?.abort();
      nextRequest.current = null;
      nextPrewarmSeqRef.current += 1;
      nextPrewarmKeyRef.current = "";
      setNextPrewarmState("idle");
      setNotice("已关闭提前预热下一集");
    } else {
      setNotice("已开启提前预热下一集");
    }
  }, []);

  const prewarmNextOnIntent = useCallback(() => {
    triggerNextPrewarm(false);
  }, [triggerNextPrewarm]);

  const manualPrewarmNext = useCallback(() => {
    triggerNextPrewarm(true);
  }, [triggerNextPrewarm]);

  // Yield bandwidth if the current episode sustains a mid-playback stall (debounced so
  // transient MSE segment-boundary waiting ticks do not kill in-flight prewarm calls).
  useEffect(() => {
    if (nextPrewarmState !== "warming" || !playing || !waiting || phase !== "ready") return;
    const timer = window.setTimeout(() => {
      const lowBuffer = ref.current ? bufferAhead(ref.current) < 1.5 : true;
      if (!lowBuffer || nextPrewarmStateRef.current !== "warming") return;
      nextRequest.current?.abort();
      nextRequest.current = null;
      nextPrewarmSeqRef.current += 1;
      nextPrewarmKeyRef.current = "";
      setNextPrewarmState("idle");
    }, 800);
    return () => window.clearTimeout(timer);
  }, [nextPrewarmState, playing, waiting, phase]);

  // Automatic progress, outro, countdown, and drawer triggers
  useEffect(() => {
    const docPipWinNow = typeof document !== "undefined"
      ? (window as Window & { documentPictureInPicture?: { window: Window | null } }).documentPictureInPicture?.window
      : null;
    const pipOpenNow = Boolean(
      (docPipWinNow && !docPipWinNow.closed)
      || (typeof document !== "undefined" && document.pictureInPictureElement)
      || ((ref.current as (HTMLVideoElement & { webkitPresentationMode?: string }) | null)?.webkitPresentationMode === "picture-in-picture"),
    );
    if (!space.next?.prewarm || !prewarmNext || hidden || space.incognito || isSaveDataEnabled()) return;
    if (document.hidden && !playing && !ended && !pipOpenNow) return;
    if (sleepMode === "episode" && !episodeDrawerOpen) return;
    if (
      nextPrewarmKeyRef.current === nextPrewarmKey &&
      (nextPrewarmState === "warming" || nextPrewarmState === "ready")
    ) {
      return;
    }
    const intentTrigger =
      ended ||
      episodeDrawerOpen ||
      Boolean(introOutro.outroPill?.show && introOutro.outroPill.mode === "next");
    if (intentTrigger && (!waiting || ended)) {
      triggerNextPrewarm(false);
      return;
    }
    if (!playing || waiting || seeking || duration <= 20) return;
    if (ref.current && bufferAhead(ref.current) < Math.min(6, Math.max(0, duration - time - 0.2))) return;
    const outroLen = suggestion?.outro || outroSecs;
    const exactOutroReady = Boolean(segments?.outro?.start && segments.outro.start > 30 && time >= Math.max(15, segments.outro.start - 75));
    const fixedOutroReady = outroLen > 0 && duration - time <= outroLen + 75;
    const regularWindow = duration > 60 && ((time / duration >= 0.78 && duration - time <= 420) || duration - time <= 180);
    const shortWindow = duration <= 60 && (duration - time <= 25 || time / duration >= 0.65);
    if (exactOutroReady || fixedOutroReady || regularWindow || shortWindow) {
      triggerNextPrewarm(false);
    }
  }, [
    space.next, nextPrewarmKey, nextPrewarmState, prewarmNext, hidden, space.incognito,
    sleepMode, ended, episodeDrawerOpen, introOutro.outroPill, playing, waiting, seeking,
    time, duration, segments?.outro?.start, suggestion?.outro, outroSecs, triggerNextPrewarm,
  ]);

  // Stall fallback to ABR
  useEffect(() => {
    if (source?.kind !== "cloud" || !cloudInfo || phase !== "ready" || !playing || !waiting || scrubbing || hidden) return;
    const options = cloudInfo.qualities.filter(q => qualityShortSide(q) > 0 && qualityShortSide(q) <= 1080);
    if (options.length < 2 || !options.some(q => qualityShortSide(q) < qualityShortSide(source.quality))) return;
    const timer = window.setTimeout(() => {
      const v = ref.current;
      const r = recovery.current;
      if (!v || v.paused || v.seeking || v.ended || document.hidden || navigator.onLine === false || !shouldPlay.current ||
          r.queued || r.request || r.restoring || r.waitForNetwork || bufferAhead(v) > 1) return;
      switchTo({ kind: "abr", seed: bestCloud(options) }, "缓冲较慢，本次改用自动画质", false);
    }, 5500);
    return () => window.clearTimeout(timer);
  }, [source, cloudInfo, phase, playing, waiting, scrubbing, hidden, switchTo]);

  // Long stall recovery / error UI
  useEffect(() => {
    if (phase === "failed" || phase === "blocked") return;
    const timer = window.setInterval(() => {
      const v = ref.current;
      if (!v) return;
      const quiet = performance.now() - progressAt.current;
      const stalled = shouldPlay.current && (phase === "loading" || waiting) && quiet > (duration ? 20_000 : 14_000);
      const r = recovery.current;
      if (stalled && r.request) return;
      if (stalled && source && source.kind !== "origin" && !r.attempted && !r.waitForNetwork && shouldPlay.current) {
        reloadCloud();
        return;
      }
      setStuck(stalled);
    }, 1000);
    return () => clearInterval(timer);
  }, [waiting, duration, phase, source, reloadCloud]);

  // Clear stuck seeking/waiting flags on iOS/iPadOS WebKit HLS
  useEffect(() => {
    if (!seeking && !waiting) return;
    let lastPos = ref.current?.currentTime ?? null;
    const timer = window.setInterval(() => {
      const v = ref.current;
      const r = recovery.current;
      if (!v || r.request || r.queued || r.restoring) return;
      const nowPos = v.currentTime;
      const delta = lastPos !== null ? nowPos - lastPos : 0;
      lastPos = nowPos;
      const maxStep = Math.max(1.5, (v.playbackRate || 1) * 1.2);
      if (!v.paused && delta > 0.03 && delta < maxStep) {
        setSeeking(false);
        setWaiting(false);
        if (v.videoWidth > 0) setPhase(p => (p === "loading" ? "ready" : p));
        return;
      }
      const age = performance.now() - seekStartedAtRef.current;
      if (seeking && age > 350 && !v.seeking && v.readyState >= 3) {
        setSeeking(false);
      } else if (seeking && v.paused && age > 800 && !v.seeking && v.readyState >= 2) {
        setSeeking(false);
      }
      if (waiting && !v.seeking && v.readyState >= 3 && (!v.paused || !shouldPlay.current)) {
        setWaiting(false);
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, [seeking, waiting]);

  // Private-session tab hide curtain
  useEffect(() => {
    if (space.kind !== "private-long") return;
    const change = () => {
      setHidden(document.hidden);
      if (!document.hidden) return;
      privacyPause.current = true;
      shouldPlay.current = false;
      setEnded(false);
      ref.current?.pause();
      if (document.pictureInPictureElement === ref.current && document.exitPictureInPicture) {
        void document.exitPictureInPicture().catch(() => undefined);
      }
    };
    document.addEventListener("visibilitychange", change);
    return () => document.removeEventListener("visibilitychange", change);
  }, [space.kind]);

  // Flush final position on unmount, tab hide, or page close so last seconds are never lost
  const flushRef = useRef(space.flushOnUnmount);
  flushRef.current = space.flushOnUnmount;
  const incognitoRef = useRef(space.incognito);
  incognitoRef.current = space.incognito;
  useLayoutEffect(() => {
    const flushNow = () => {
      const v = ref.current;
      if (incognitoRef.current || !v || !(v.currentTime > 0) || outroTriggeredRef.current) return;
      flushRef.current(path, v.currentTime, v.duration);
    };
    const onVisibility = () => {
      if (document.hidden) flushNow();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", flushNow);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", flushNow);
      flushNow();
    };
  }, [path]);

  useEffect(() => {
    if (!resumed) return;
    const timer = window.setTimeout(() => setResumed(0), 5200);
    return () => clearTimeout(timer);
  }, [resumed]);

  useEffect(() => {
    const check = (): void => {
      const fs = document.fullscreenElement;
      const container = props.fullscreenContainerRef?.current ?? root.current;
      const active = !!fs && (fs === container || fs === root.current || (!!root.current && fs.contains(root.current)));
      setFullscreen(active);
      if (!fs) try { screen.orientation?.unlock?.(); } catch { /* not locked */ }
    };
    check();
    document.addEventListener("fullscreenchange", check);
    return () => document.removeEventListener("fullscreenchange", check);
  }, [props.fullscreenContainerRef]);

  // Storyboard preview frames
  const [previewFrames, setPreviewFrames] = useState<PreviewFrame[]>([]);
  const [activeSpriteUrl, setActiveSpriteUrl] = useState("");
  const pinnedImagesRef = useRef<HTMLImageElement[]>([]);
  const liveSnapAttemptedRef = useRef(false);

  const preloadAndPinSprite = useCallback((spriteUrl: string, signal?: AbortSignal): Promise<void> => {
    if (!spriteUrl) return Promise.resolve();
    return new Promise<void>(resolve => {
      if (signal?.aborted) { resolve(); return; }
      const img = new Image();
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        if(!controls || !signal?.aborted)pinnedImagesRef.current = [img, ...pinnedImagesRef.current.slice(0, 1)];
        resolve();
      };
      img.onload = () => {
        if (typeof img.decode === "function") void img.decode().then(done, done);
        else done();
      };
      img.onerror = done;
      img.src = spriteUrl;
      if (img.complete && img.naturalWidth > 0) {
        if (typeof img.decode === "function") void img.decode().then(done, done);
        else done();
      }
      signal?.addEventListener("abort", ()=>{if(controls && !settled)img.removeAttribute("src");done()}, { once: true });
    });
  }, [controls]);

  const applyVideoStoryboard = useCallback(async (sb: VideoStoryboard, signal: AbortSignal): Promise<boolean> => {
    if (!sb.ready || !sb.sprite_url || !sb.frames?.length) return false;
    const cols = Math.max(1, sb.cols || 6);
    const rows = Math.max(1, sb.rows || 1);
    const tileW = sb.tile_w || 240;
    const tileH = sb.tile_h || 135;
    const fullUrl = sb.sprite_url.startsWith("http") || sb.sprite_url.startsWith("blob:") || sb.sprite_url.startsWith("data:")
      ? sb.sprite_url
      : `${apiBase}${sb.sprite_url.startsWith("/") ? "" : "/"}${sb.sprite_url}`;
    await preloadAndPinSprite(fullUrl, signal);
    if (signal.aborted) return false;
    setActiveSpriteUrl(fullUrl);
    setPreviewFrames(sb.frames.map(f => ({
      at: f.at,
      url: fullUrl,
      sprite: { cols, rows, col: f.col, row: f.row, tileW, tileH },
    })));
    return true;
  }, [preloadAndPinSprite]);

  const [originSamplerArmed, setOriginSamplerArmed] = useState(false);

  useEffect(() => {
    setPreviewFrames([]);
    setActiveSpriteUrl("");
    pinnedImagesRef.current = [];
    liveSnapAttemptedRef.current = false;
    setOriginSamplerArmed(false);
  }, [path, url]);

  const level = preloadLevel();
  const cloudStoryboardReady = !hidden && !document.hidden && !isSaveDataEnabled() && (level !== "off" || phase === "ready") && (phase === "ready" || duration > 1);
  const canRunOriginSampler = !cloudInfo?.ticket && !hidden && !document.hidden && !space.incognito && level !== "off" && duration > 1;
  useEffect(() => {
    if (originSamplerArmed || !canRunOriginSampler) return;
    if (phase === "ready" && !waiting && !!ref.current && bufferAhead(ref.current) >= Math.min(2.5, Math.max(0.5, duration - time))) {
      setOriginSamplerArmed(true);
    }
  }, [originSamplerArmed, canRunOriginSampler, phase, waiting, duration, time]);
  const originSamplerReady = canRunOriginSampler && originSamplerArmed;
  useScrubPreview(
    cloudInfo?.ticket ? cloudStoryboardReady : originSamplerReady,
    cloudInfo,
    space.incognito || (!!controls && (!cloudInfo || !cloudStoryboardReady || controls.shield)),
    url,
    duration,
    applyVideoStoryboard,
    preloadAndPinSprite,
    setActiveSpriteUrl,
    setPreviewFrames,
  );

  const effectivePreviewFrames = previewFrames.length > 0 ? previewFrames : (space.extraPreviewFrames ?? []);

  // PiP (Chromium Document PiP with live subtitles & danmaku, falling back to native <video> PiP)
  type DocPiPApi = { window: Window | null; requestWindow: (opts?: { width?: number; height?: number }) => Promise<Window> };
  const docPipApi = typeof window !== "undefined"
    ? (window as Window & { documentPictureInPicture?: DocPiPApi }).documentPictureInPicture
    : undefined;
  const canDocPiP = space.kind === "ordinary" && !space.sensitiveMedia && !space.incognito && !controls && !!docPipApi && typeof docPipApi.requestWindow === "function";
  const [docPipWin, setDocPipWin] = useState<Window | null>(() =>
    canDocPiP && docPipApi?.window && !docPipApi.window.closed ? docPipApi.window : null,
  );
  const docPipActive = !!docPipWin && !docPipWin.closed;
  const exitDocPiP = useCallback(() => {
    setDocPipWin(cur => {
      if (cur && !cur.closed) {
        try { cur.close(); } catch { /* ignore */ }
      }
      return null;
    });
  }, []);
  useEffect(() => {
    if (!docPipWin) return;
    if (space.sensitiveMedia || space.incognito || hidden) exitDocPiP();
  }, [docPipWin, space.sensitiveMedia, space.incognito, hidden, exitDocPiP]);
  useEffect(() => {
    if (!docPipWin) return;
    const onHide = () => exitDocPiP();
    window.addEventListener("private-hide", onHide);
    return () => window.removeEventListener("private-hide", onHide);
  }, [docPipWin, exitDocPiP]);

  type WebKitPiPVideo = HTMLVideoElement & {
    webkitSupportsPresentationMode?: (mode: "picture-in-picture") => boolean;
    webkitPresentationMode?: string;
    webkitSetPresentationMode?: (mode: "inline" | "picture-in-picture") => void;
  };
  const pipElement = element as WebKitPiPVideo | null;
  const standardPiP = typeof document !== "undefined" && !!document.pictureInPictureEnabled && typeof pipElement?.requestPictureInPicture === "function";
  const webKitPiP = !!pipElement?.webkitSetPresentationMode && !!pipElement.webkitSupportsPresentationMode?.("picture-in-picture");
  const pip = canDocPiP || standardPiP || webKitPiP;
  const [nativePipState, setNativePipState] = useState(false);
  useEffect(() => {
    if (!pipElement) return;
    const sync = (): void => setNativePipState(document.pictureInPictureElement === pipElement || pipElement.webkitPresentationMode === "picture-in-picture");
    const events = ["enterpictureinpicture", "leavepictureinpicture", "webkitpresentationmodechanged"];
    for (const event of events) pipElement.addEventListener(event, sync);
    sync();
    return () => { for (const event of events) pipElement.removeEventListener(event, sync); };
  }, [pipElement]);
  const pipActive = docPipActive || nativePipState;
  const nativePipActive = nativePipState && !docPipActive;
  const togglePiP = async (): Promise<void> => {
    setToolsMenu(false);
    if (docPipWin && !docPipWin.closed) {
      exitDocPiP();
      return;
    }
    if (pipElement && document.pictureInPictureElement === pipElement) {
      try { await document.exitPictureInPicture(); } catch { /* ignore */ }
      return;
    }
    if (pipElement?.webkitPresentationMode === "picture-in-picture") {
      pipElement.webkitSetPresentationMode?.("inline");
      return;
    }
    if (canDocPiP && docPipApi) {
      try {
        const win = await docPipApi.requestWindow({ width: 420, height: 236 });
        setDocPipWin(win);
        return;
      } catch {
        // Fall through to native <video> Picture-in-Picture
      }
    }
    if (!pipElement || !(standardPiP || webKitPiP)) return;
    try {
      if (standardPiP) await pipElement.requestPictureInPicture();
      else pipElement.webkitSetPresentationMode?.("picture-in-picture");
    } catch {
      setNotice("暂时无法开启画中画，请先播放视频后再试");
    }
  };

  const canToggleSubQuick = tracks.length > 0 || !!localSub || !!lastQuickTrackRef.current.localSub;
  const toggleSubtitleQuick = useCallback(() => {
    if (track) {
      lastQuickTrackRef.current = { trackName: localSub ? null : track.name, localSub };
      setLocalSub(null);
      setTrackName(null);
      if (space.rememberTrack) setSubtitlesOff(true);
      return;
    }
    if (space.rememberTrack) setSubtitlesOff(false);
    if (lastQuickTrackRef.current.localSub) {
      setLocalSub(lastQuickTrackRef.current.localSub);
      setTrackName(null);
      return;
    }
    const rem = space.rememberTrack ? rememberedSubtitleTrack(path) : null;
    const candidate = (lastQuickTrackRef.current.trackName && tracks.some(t => t.name === lastQuickTrackRef.current.trackName))
      ? lastQuickTrackRef.current.trackName
      : (rem && tracks.some(t => t.name === rem))
        ? rem
        : (tracks[0]?.name ?? null);
    setTrackName(candidate);
    if (candidate && space.rememberTrack) rememberSubtitleTrack(path, candidate);
  }, [track, localSub, space.rememberTrack, path, tracks]);

  const toggle = useCallback(() => {
    const v = ref.current;
    if (!v || phase === "failed") return;
    const r = recovery.current;
    if (r.checkpoint && (r.request || r.queued || r.restoring)) {
      r.checkpoint.paused = !r.checkpoint.paused;
      shouldPlay.current = !r.checkpoint.paused;
      if (r.checkpoint.paused && !v.paused) v.pause();
      return;
    }
    if (v.paused) {
      shouldPlay.current = true;
      if (phase === "blocked") { setPhase("loading"); setWaiting(true); progressAt.current = performance.now(); }
      void v.play().catch(() => setPhase("blocked"));
      setFlash({ id: Date.now(), kind: "play" });
    } else {
      shouldPlay.current = false;
      v.pause();
      setFlash({ id: Date.now(), kind: "pause" });
    }
  }, [phase]);

  // The play-only button remains clickable during its exit animation.
  const resume = useCallback(() => {
    const r = recovery.current;
    const restoring = r.checkpoint && (r.request || r.queued || r.restoring);
    if (restoring ? r.checkpoint?.paused : ref.current?.paused) toggle();
  }, [toggle]);

  const seekBy = useCallback((delta: number) => {
    const v = ref.current;
    if (!v || !Number.isFinite(v.duration) || v.duration <= 0) return;
    v.currentTime = Math.max(0, Math.min(v.duration - 0.1, v.currentTime + delta));
    setTime(v.currentTime);
    setSkip({ id: Date.now(), side: delta < 0 ? -1 : 1, secs: Math.abs(delta) });
  }, []);

  const seekTo = useCallback((target: number) => {
    const v = ref.current;
    const maxPos = v && Number.isFinite(v.duration) && v.duration > 0 ? Math.max(0, v.duration - 0.1) : Infinity;
    const clamped = Math.max(0, Math.min(maxPos, target));
    if (v) v.currentTime = clamped;
    setTime(clamped);
  }, []);

  const duckFactorRef = useRef(1);
  const setVolume = useCallback((nextSound: { volume?: number; muted?: boolean }): void => {
    setSound(state => {
      const value = { ...state, ...nextSound };
      const v = ref.current;
      if (v) {
        v.volume = Math.max(0, Math.min(1, value.volume * duckFactorRef.current));
        v.muted = value.muted;
      }
      if(controls)controls.hear(value.muted);else if (!space.incognito) saveSound(value, space.speedScope);
      return value;
    });
  }, [space.incognito, space.speedScope,controls]);

  const switchAudioTrack = useCallback((index: number) => {
    const picked = audioTracks.find(t => t.index === index);
    if (!picked) return;
    if (picked.kind === "hls" && hlsRef.current) {
      hlsRef.current.audioTrack = index;
      setAudioTracks(prev => prev.map(t => ({ ...t, active: t.index === index })));
      setNotice(`音轨已切至：${picked.label}`);
      return;
    }
    const v = ref.current as (HTMLVideoElement & { audioTracks?: { length: number; [k: number]: { enabled: boolean } } }) | null;
    if (v?.audioTracks && v.audioTracks.length > index) {
      for (let i = 0; i < v.audioTracks.length; i++) v.audioTracks[i].enabled = i === index;
      setAudioTracks(prev => prev.map(t => ({ ...t, active: t.index === index })));
      setNotice(`音轨已切至：${picked.label}`);
    }
  }, [audioTracks]);

  const captureScreenshot = useCallback((mode: "download" | "clipboard" = "download") => {
    const v = ref.current;
    if (!v || !v.videoWidth || !v.videoHeight) { setNotice("画面尚未加载完成"); return; }
    try {
      const canvas = document.createElement("canvas");
      canvas.width = v.videoWidth;
      canvas.height = v.videoHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) { setNotice("当前浏览器不支持画布截图"); return; }
      if (mirrored) {
        ctx.translate(canvas.width, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
      const capturedClock = formatClock(v.currentTime);
      const downloadFromCanvas = () => {
        const dataUrl = canvas.toDataURL("image/png");
        const rawName = (meta?.title || path.split("/").pop() || "screenshot").replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|]+/g, "_");
        const stamp = capturedClock.replace(/:/g, "-");
        const a = document.createElement("a");
        a.href = dataUrl;
        a.download = `${rawName}-${stamp}.png`;
        a.click();
        setNotice(`已保存截图 ${capturedClock}`);
      };
      if (mode === "clipboard" && typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        canvas.toBlob(blob => {
          if (!blob) { downloadFromCanvas(); return; }
          void navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]).then(
            () => setNotice(`已复制当前画面 ${capturedClock}`),
            () => downloadFromCanvas(),
          );
        }, "image/png");
        return;
      }
      downloadFromCanvas();
    } catch {
      setNotice("当前视频源受跨域限制，切换转码或同源播放后可截图");
    }
  }, [meta?.title, mirrored, path]);

  const closeAllMenus = useCallback((): void => {
    setSpeedMenu(false);
    setQualityMenu(false);
    setSubMenu(false);
    setDanmakuMenu(false);
    setToolsMenu(false);
    setVolumeMenu(false);
    setTranscriptOpen(false);
  }, []);

  const anyOverlayOpen = speedMenu || qualityMenu || subMenu || danmakuMenu || toolsMenu || volumeMenu || episodeDrawerOpen || transcriptOpen;
  const prevOverlayOpenRef = useRef(false);
  useEffect(() => {
    if (anyOverlayOpen || prevOverlayOpenRef.current) {
      props.onUserActivity?.();
    }
    prevOverlayOpenRef.current = anyOverlayOpen;
  }, [anyOverlayOpen, props.onUserActivity]); // eslint-disable-line react-hooks/exhaustive-deps

  const visible = !locked && (keyFocus || (chrome ?? active) || !playing || scrubbing || anyOverlayOpen);
  useEffect(() => { onControlsChange?.(visible); }, [visible, onControlsChange]);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  // Measure real control bar height excluding gradient padding for paused orbit / subtitles
  useLayoutEffect(() => {
    const container = root.current;
    const bar = dock.current;
    if (!container || !bar || !visible || typeof ResizeObserver === "undefined") return;
    const controls = bar.firstElementChild as HTMLElement | null;
    if (!controls) return;
    const measure = () => container.style.setProperty("--transport-height", (bar.offsetHeight - controls.offsetTop + 8) + "px");
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(bar, { box: "border-box" });
    return () => {
      observer.disconnect();
      container.style.removeProperty("--transport-height");
    };
  }, [visible, phase]);

  const players = useMemo(
    () => externalPlayers(absolute(src), activeTrackUrl ? absolute(activeTrackUrl) : undefined, meta?.title),
    [src, activeTrackUrl, meta?.title],
  );
  const showCover = phase !== "ready" || (waiting && time === 0);
  const activePreview = swipeHud ? { target: swipeHud.target, delta: swipeHud.delta } : scrubPreview !== null ? { target: scrubPreview, delta: null as number | null } : null;

  const toggleControls = useCallback(() => {
    if (onToggleChrome) onToggleChrome();
    else setActive(v => !v);
  }, [onToggleChrome]);

  const bindVideoRef = useCallback((node: HTMLVideoElement | null) => {
    if (!node && ref.current) {
      releaseVideoAudioGraph(ref.current);
    }
    ref.current = node;
    setElement(node);
  }, []);

  // Video element props builder so PC has NO brightness filter while iPad/Phone pass theirs
  const renderVideoElement = (brightnessFilter?: number): ReactNode => (
    <video
      key={videoDomKey}
      ref={bindVideoRef}
      {...{ "x-webkit-airplay": "allow" }}
      playsInline
      preload="metadata"
      className={`absolute inset-0 size-full transition-transform duration-200 ${fitMode === "cover" ? "object-cover" : "object-contain"}`}
      style={{
        transform: mirrored ? "scaleX(-1)" : undefined,
        ...(brightnessFilter !== undefined && brightnessFilter < 1 ? { filter: `brightness(${brightnessFilter})` } : {}),
      }}
      onLoadedMetadata={event => {
        const v = event.currentTarget as HTMLVideoElement & {
          audioTracks?: { length: number; [k: number]: { enabled: boolean; label?: string; language?: string } };
        };
        v.playbackRate = speed;
        const dur = v.duration || 0;
        setDuration(dur);
        if (dur > 0) space.onDurationChange?.(dur);
        if (v.videoWidth && v.videoHeight) {
          onAspect?.(v.videoWidth / v.videoHeight);
          setSize(`${v.videoWidth}×${v.videoHeight}`);
          setIsVerticalVideo(v.videoHeight > v.videoWidth);
        }
        if (!hlsRef.current && v.audioTracks && v.audioTracks.length > 1) {
          const list: AudioTrackOption[] = [];
          for (let i = 0; i < v.audioTracks.length; i++) {
            const tr = v.audioTracks[i];
            list.push({
              index: i,
              label: tr.label || tr.language?.toUpperCase() || `音轨 ${i + 1}`,
              active: !!tr.enabled,
              kind: "native",
            });
          }
          setAudioTracks(list);
        }
        const r = recovery.current;
        const initialTarget = (): number | null => {
          if (initialResumeApplied.current) return null;
          initialResumeApplied.current = true;
          const jumpTo = space.readResumeAt(path, Number.isFinite(v.duration) ? v.duration : undefined);
          if (jumpTo <= 0) return null;
          setResumed(jumpTo);
          return jumpTo;
        };
        const clampSeek = (seek: number): number => Math.max(0, Math.min(seek, Number.isFinite(v.duration) ? v.duration - 0.1 : Infinity));
        if (r.restoring && r.checkpoint) {
          const { time: seek, paused } = r.checkpoint;
          const target = clampSeek(seek ?? lastPosition.current ?? initialTarget() ?? v.currentTime);
          initialResumeApplied.current = true;
          v.currentTime = target;
          lastPosition.current = target;
          recoveryBaseline.current = target;
          setTime(target);
          r.restoring = false;
          r.checkpoint = null;
          if (paused) {
            setWaiting(false);
            setPhase("ready");
          } else {
            const version = mediaVersion.current;
            void v.play().catch((error: unknown) => {
              if (ref.current === v && mediaVersion.current === version && error instanceof DOMException && error.name === "NotAllowedError") {
                setPhase(state => state === "failed" ? state : "blocked");
              }
            });
          }
        } else {
          const target = initialTarget();
          if (target !== null) v.currentTime = clampSeek(target);
          lastPosition.current = v.currentTime;
        }
        progressAt.current = performance.now();
      }}
      onDurationChange={event => {
        const dur = event.currentTarget.duration || 0;
        setDuration(dur);
        if (dur > 0) space.onDurationChange?.(dur);
      }}
      onLoadedData={event => {
        const v = event.currentTarget;
        if (!controls && !liveSnapAttemptedRef.current && previewFrames.length === 0 && !space.incognito && v.videoWidth > 0 && v.videoHeight > 0) {
          liveSnapAttemptedRef.current = true;
          try {
            const c = document.createElement("canvas");
            c.width = 240;
            c.height = 135;
            const ctx = c.getContext("2d");
            if (ctx) {
              ctx.drawImage(v, 0, 0, 240, 135);
              const snap = c.toDataURL("image/jpeg", 0.72);
              if (snap) setPreviewFrames(prev => prev.length ? prev : [{ at: v.currentTime || 0, url: snap }]);
            }
          } catch { /* ignore cross-origin canvas */ }
        }
      }}
      onSeeking={event => {
        // Ignore synthetic "seeking" events dispatched by AssLayer resync when the
        // video element itself is not actually seeking, so the buffering spinner never flashes.
        if (!event.currentTarget.seeking) return;
        fromTime.current = lastPosition.current ?? 0;
        seekStartedAtRef.current = performance.now();
        mediaClock.current = null;
        setSeeking(true);
      }}
      onSeeked={event => {
        const to = event.currentTarget.currentTime;
        const from = fromTime.current;
        if (duration > 600 && !recovery.current.restoring && !recovery.current.queued) {
          if (segments?.intro && to >= segments.intro.start && to < segments.intro.end - 3 && from > segments.intro.end - 2) {
            setUserSeekedIntoIntro(true);
          }
          if (from > 1 && to - from > 15) {
            if (from < 50 && to < 240) space.recordSkipSample(folderKey, "intro", path, to);
            if (from < 360 && to - from >= 55 && to - from <= 135) space.recordSkipSpan?.(folderKey, path, to - from);
            if (duration - to < 8 && duration - from < 240) space.recordSkipSample(folderKey, "outro", path, duration - from);
          }
        }
        setSeeking(false);
        setTime(to);
        if (!recovery.current.queued && !recovery.current.restoring) lastPosition.current = to;
        if (recovery.current.attempted) recoveryBaseline.current = to;
      }}
      onPlay={event => {
        if (space.kind === "private-long" && (document.hidden || queueOpen || controls?.shield)) { event.currentTarget.pause(); return; }
        privacyPause.current = false;
        shouldPlay.current = true;
        if (recovery.current.checkpoint) recovery.current.checkpoint.paused = false;
        event.currentTarget.playbackRate = holdArrow3x ? 3 : hold2x ? Math.max(2, speed) : speed;
        setPlaying(true);
        setEnded(false);
      }}
      onPause={event => {
        setPlaying(false);
        const r = recovery.current;
        if (r.request || r.queued || r.restoring || event.currentTarget.error) return;
        shouldPlay.current = false;
        if (r.checkpoint) r.checkpoint.paused = true;
        space.writeProgress(path, event.currentTarget.currentTime, event.currentTarget.duration);
      }}
      onPlaying={event => {
        setWaiting(false); setSeeking(false); setStuck(false);
        if (event.currentTarget.videoWidth === 0) {
          if (source?.kind === "origin") originFailed(); else showFailure();
          event.currentTarget.pause();
        } else {
          setPhase("ready");
        }
      }}
      onWaiting={() => setWaiting(true)}
      onCanPlay={() => { setWaiting(false); setSeeking(false); }}
      onCanPlayThrough={() => { setWaiting(false); setSeeking(false); }}
      onProgress={event => {
        const ranges = event.currentTarget.buffered;
        const next = Array.from({ length: ranges.length }, (_, i) => [ranges.start(i), ranges.end(i)] as [number, number]);
        setBuffered(prev => {
          if (
            prev.length === next.length &&
            prev.every((pair, i) => Math.abs(pair[0] - next[i][0]) < 0.5 && Math.abs(pair[1] - next[i][1]) < 0.5)
          ) {
            return prev;
          }
          return next;
        });
      }}
      onTimeUpdate={event => {
        const v = event.currentTarget;
        const r = recovery.current;
        if (r.queued || r.restoring) return;
        if ((r.attempted || r.waitForNetwork) && !v.paused && !v.seeking && v.currentTime - recoveryBaseline.current >= 0.25) {
          cancelRefresh(r);
          r.attempted = false;
          r.checkpoint = null;
          r.waitForNetwork = false;
          setPhase("ready");
          setWaiting(false);
          setStuck(false);
        }
        lastPosition.current = v.currentTime;
        if (loopRange.a !== null && loopRange.b !== null && loopRange.b > loopRange.a + 0.5 && v.currentTime >= loopRange.b) {
          v.currentTime = loopRange.a;
          setTime(loopRange.a);
          return;
        }
        setTime(v.currentTime);
        if (!v.paused) {
          const prevClock = mediaClock.current;
          const delta = prevClock !== null ? v.currentTime - prevClock : 0;
          const maxStep = Math.max(1.5, (v.playbackRate || 1) * 1.2);
          if (!r.request && prevClock !== null && delta > 0.03 && delta < maxStep) {
            if (seeking) setSeeking(false);
            if (waiting) setWaiting(false);
            if (phase === "loading" && v.videoWidth > 0) setPhase("ready");
          }
          if (!v.seeking && v.currentTime !== mediaClock.current) {
            mediaClock.current = v.currentTime;
            progressAt.current = performance.now();
          }
        }
        if (
          outroSecs > 0
          && space.next
          && sleepMode !== "episode"
          && !outroTriggeredRef.current
          && v.duration > outroSecs + 60
          && v.currentTime > 30
          && v.duration - v.currentTime <= outroSecs
        ) {
          outroTriggeredRef.current = true;
          space.writeProgress(path, v.duration, v.duration);
          setNotice("跳过片尾 · 即将播放下一集");
          playNext();
          return;
        }
        if (Math.abs(v.currentTime - saved.current) < 4) return;
        saved.current = v.currentTime;
        space.writeProgress(path, v.currentTime, v.duration);
      }}
      onRateChange={event => { if (!hold2xRef.current && !holdArrow3xRef.current) setSpeed(event.currentTarget.playbackRate); }}
      onEnded={event => {
        setPlaying(false);
        setSeeking(false);
        setWaiting(false);
        space.writeProgress(path, event.currentTarget.duration, event.currentTarget.duration);
        if (sleepMode === "episode") {
          setSleepMode("off");
          setEnded(false);
          setNotice("本集已播完，定时停止生效");
          return;
        }
        setEnded(true);
      }}
      onError={event => {
        if (source?.kind !== "origin") {
          if (!hlsRef.current && event.currentTarget.error?.code !== 1) reloadCloud();
          return;
        }
        originFailed();
      }}
    />
  );

  space.bindRuntime?.({
    setNotice,
    getTime: () => ref.current?.currentTime ?? time,
  });

  const audioLimiterActive = !!space.danmaku?.audioLimiterActive;
  const highEnergyMarkers = space.danmaku?.duckMarkers ?? space.danmaku?.highEnergy;
  // Pure native <video>.volume ducking during high-energy windows: works across all
  // browsers, Safari native HLS, and 302-redirected 115 CDN streams without ever
  // binding MediaElementAudioSourceNode (which silences non-CORS or WebKit HLS audio).
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    const factor = computeHighEnergyDuckFactor(audioLimiterActive, time, highEnergyMarkers);
    duckFactorRef.current = factor;
    const target = Math.max(0, Math.min(1, volume * factor));
    const startVol = v.volume;
    if (Math.abs(startVol - target) <= 0.005) return;
    if (typeof requestAnimationFrame !== "function") {
      v.volume = target;
      return;
    }
    let raf = 0;
    const started = performance.now();
    const dur = target < startVol ? 160 : 320;
    const step = (now: number) => {
      const t = Math.min(1, (now - started) / dur);
      v.volume = Math.max(0, Math.min(1, startVol + (target - startVol) * t));
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [audioLimiterActive, highEnergyMarkers, time, volume, url]);

  return {
    root, dock, ref, element, clock,
    url, setUrl, phase, setPhase, playing, waiting, setWaiting, seeking,
    remaining, setRemaining, keyFocus, setKeyFocus, time, setTime, duration, buffered,
    volume, muted, setVolume, speed, applySpeed, fitMode, setFitModeAndSave, toggleFit, mirrored, setMirrored,
    speedMenu, setSpeedMenu, toolsMenu, setToolsMenu, volumeMenu, setVolumeMenu, qualityMenu, setQualityMenu,
    subMenu, setSubMenu, danmakuMenu, setDanmakuMenu, episodeDrawerOpen, setEpisodeDrawerOpen, queueOpen, setQueueOpen,
    fullscreen, setFullscreen, scrubbing, setScrubbing, setScrubPreview, swipeHud, setSwipeHud,
    hold2x, setHold2x, holdArrow3x, setHoldArrow3x, sleepMode, sleepRemain, applySleep,
    flash, skip, setSkip, resumed, setResumed, stuck, setStuck, size, isVerticalVideo,
    ended, setEnded, locked, setLocked, lockHint, setLockHint, flashLockHint, hidden,
    cloudInfo, source, setReloadKey, notice, setNotice, recovery, progressAt,
    tracks, urlOfTrack, embeddedHint, track, trackName, setTrackName, localSub, setLocalSub, savingLocalSub, subStyle, updateSubStyle,
    subDelay, setSubDelay, transcriptOpen, setTranscriptOpen, bakingDelay, bakeSubtitleDelay, onPickLocalSub, onSaveLocalSub,
    canToggleSubQuick, toggleSubtitleQuick,
    introSecs, introSkipped, canSkipIntro, updateIntroSecs, outroSecs, updateOutroSecs, skipIntroNow, suggestion,
    segments, highlightRanges, introOutro, autoSkipIntro, toggleAutoSkipIntro, markSegmentNow, canMarkSegment: !!space.onMarkSegment,
    audioTracks, switchAudioTrack, abrHeight, loopRange, setLoopRange,
    previewFrames: effectivePreviewFrames, activeSpriteUrl, prepared,
    prewarmNext, togglePrewarmNext, nextPrewarmState, prewarmNextOnIntent, manualPrewarmNext, activeQualityPref,
    pip, pipActive, docPipWin, docPipActive, nativePipActive, exitDocPiP, togglePiP, cast, players, showCover, activePreview, visible, visibleRef,
    playNext, toggle, resume, seekBy, seekTo, captureScreenshot, switchTo, reloadCloud, captureCheckpoint,
    closeAllMenus, toggleControls, renderVideoElement, folderKey, anyOverlayOpen,
  };
}

export type MediaCore = ReturnType<typeof useMediaCore>;
