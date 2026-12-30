import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { consumeSeekTarget, privateProgressSignal } from "../../../api/adult";
import type { CloudVideo } from "../../../api/fs";
import { hasExplicitPassword } from "../../../hooks/useDir";
import {
  consumeOrdinarySeek,
  consumeProportionalSeek,
  formatBookmarkNotice,
  listOrdinaryBookmarks,
  subscribeOrdinaryBookmarks,
  toggleOrdinaryBookmark,
} from "../../../lib/ordinaryBookmarks";
import { markVideoSegment, type MediaSegments } from "../../../api/segments";
import { loadOrPrewarmSegments, peekPrewarmedCloudVideo, peekPrewarmedSegments } from "../../../lib/episodePrewarm";
import { inferSegmentsFromAssText, mergeMediaSegments } from "../../../lib/segments";
import { isEpisodicPlayback, skipSpanSuggestion, skipSuggestion } from "../../../lib/playbackPolicy";
import {
  clearVideoSubDelay,
  saveSkipIntro,
  saveSkipOutro,
  saveSubDelay,
} from "../../../lib/playerPrefs";
import { savePrivatePosition } from "../../../lib/privatePlayback";
import { resumeAt, saveProgress } from "../../../lib/progress";
import { DeviceWorkspaceRouter } from "../../shared/DeviceWorkspaceRouter";
import type { SpaceAdapter, VideoPlayerProps } from "../../shared/types";
import { useOrdinaryDanmaku } from "./useOrdinaryDanmaku";

const EMPTY_BOOKMARKS: SpaceAdapter["bookmarks"] = [];

/**
 * Ordinary media library / file-browser / share-link video workspace.
 * Supports progress persistence, intro/outro learning, subtitle track memory,
 * danmaku matching/sending, and phone auto-landscape. If a 115 cloud ticket
 * resolves with `private: true`, progress/subtitles/danmaku automatically switch
 * to private-safe handling without touching local ordinary history.
 */
export function OrdinaryVideoPlayer(props: VideoPlayerProps) {
  const { path, thumb, meta, next, cloud, danmakuContext } = props;
  const hasCloud = Boolean(cloud);
  const [cloudInfo, setCloudInfo] = useState<CloudVideo | null | undefined>(() =>
    hasCloud ? peekPrewarmedCloudVideo(path, danmakuContext?.password, false) : null,
  );

  useEffect(() => {
    setCloudInfo(hasCloud ? peekPrewarmedCloudVideo(path, danmakuContext?.password, false) : null);
  }, [path, hasCloud, danmakuContext?.password]);

  const folderKey = path.slice(0, Math.max(1, path.lastIndexOf("/")));
  const cloudReady = cloudInfo !== undefined;
  const sensitiveMedia = hasExplicitPassword(path) || !!cloudInfo?.private;
  const privateOrProtected = sensitiveMedia || hasExplicitPassword(folderKey);
  const rememberTrack = !sensitiveMedia && cloudReady;
  const writeSignal = useMemo(() => privateProgressSignal(), [path]);

  const runtimeRef = useRef<{ setNotice: (msg: string) => void; getTime: () => number }>({
    setNotice: () => {},
    getTime: () => 0,
  });
  const durationRef = useRef(0);
  const [durationSec, setDurationSec] = useState(0);
  const [apiSegments, setApiSegments] = useState<MediaSegments | null>(() =>
    privateOrProtected ? null : peekPrewarmedSegments(path),
  );
  const [assSegments, setAssSegments] = useState<MediaSegments | null>(null);
  const [segInitDone, setSegInitDone] = useState(() =>
    privateOrProtected ? false : Boolean(peekPrewarmedSegments(path)),
  );
  const segFetchedWithDurRef = useRef(false);
  const [bookmarks, setBookmarks] = useState<SpaceAdapter["bookmarks"]>(() =>
    privateOrProtected ? EMPTY_BOOKMARKS : listOrdinaryBookmarks(path).map(b => ({ at: b.time, label: b.label })),
  );

  useEffect(() => {
    durationRef.current = 0;
    setDurationSec(0);
    const cachedSeg = privateOrProtected ? null : peekPrewarmedSegments(path);
    setApiSegments(cachedSeg);
    setAssSegments(null);
    setSegInitDone(Boolean(cachedSeg));
    segFetchedWithDurRef.current = false;
    if (privateOrProtected) {
      setBookmarks(EMPTY_BOOKMARKS);
      return;
    }
    const sync = () => setBookmarks(listOrdinaryBookmarks(path).map(b => ({ at: b.time, label: b.label })));
    sync();
    return subscribeOrdinaryBookmarks(sync);
  }, [path, privateOrProtected]);

  const onBookmarkAction = useCallback(() => {
    if (privateOrProtected) return;
    const res = toggleOrdinaryBookmark(path, runtimeRef.current.getTime(), durationRef.current);
    setBookmarks(res.list.map(b => ({ at: b.time, label: b.label })));
    const msg = formatBookmarkNotice(res.added, res.removed);
    if (msg) runtimeRef.current.setNotice(msg);
  }, [path, privateOrProtected]);

  const onNotice = useCallback((msg: string) => {
    runtimeRef.current.setNotice(msg);
  }, []);

  const getTime = useCallback(() => runtimeRef.current.getTime(), []);

  const danmaku = useOrdinaryDanmaku({
    path,
    password: danmakuContext?.password,
    sidecarXmlUrl: danmakuContext?.sidecarXmlUrl,
    cloudReady,
    sensitiveMedia,
    rememberTrack,
    onNotice,
    getTime,
  });

  const sessionMeta = useMemo(
    () => (sensitiveMedia ? { title: "视频播放" } : meta ?? { title: path.split("/").pop() ?? "", artwork: thumb }),
    [sensitiveMedia, meta, path, thumb],
  );

  const isEpisodic = isEpisodicPlayback(path, !!next);
  const canQueryServerSegments = path.startsWith("/") && !privateOrProtected && isEpisodic;
  useEffect(() => {
    if (!cloudReady || !canQueryServerSegments) return;
    const dur = durationRef.current > 0 ? durationRef.current : undefined;
    if (dur) segFetchedWithDurRef.current = true;
    const ctrl = new AbortController();
    void loadOrPrewarmSegments(
      {
        path,
        password: danmakuContext?.password,
        ticket: cloudInfo?.ticket,
        duration: dur,
      },
      ctrl.signal,
    )
      .then(res => {
        if (ctrl.signal.aborted) return;
        if (res && !res.private) {
          setApiSegments(prev => mergeMediaSegments(prev, res));
        }
        setSegInitDone(true);
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setSegInitDone(true);
      });
    return () => ctrl.abort();
  }, [path, cloudReady, canQueryServerSegments, cloudInfo?.ticket, danmakuContext?.password]);

  useEffect(() => {
    if (!cloudReady || !canQueryServerSegments || !segInitDone) return;
    if (durationSec <= 0 || segFetchedWithDurRef.current) return;
    if (apiSegments?.intro || (apiSegments?.duration && apiSegments.duration > 0)) {
      segFetchedWithDurRef.current = true;
      return;
    }
    segFetchedWithDurRef.current = true;
    const ctrl = new AbortController();
    void loadOrPrewarmSegments(
      {
        path,
        password: danmakuContext?.password,
        ticket: cloudInfo?.ticket,
        duration: durationSec,
      },
      ctrl.signal,
    )
      .then(res => {
        if (ctrl.signal.aborted) return;
        if (res && !res.private) {
          setApiSegments(prev => mergeMediaSegments(prev, res));
        }
      })
      .catch(() => undefined);
    return () => ctrl.abort();
  }, [path, cloudReady, canQueryServerSegments, segInitDone, durationSec > 0, cloudInfo?.ticket, danmakuContext?.password]); // eslint-disable-line react-hooks/exhaustive-deps

  const mergedSegments = useMemo(
    () =>
      privateOrProtected || !isEpisodic
        ? null
        : mergeMediaSegments(mergeMediaSegments(apiSegments, assSegments), danmaku.segments),
    [privateOrProtected, isEpisodic, apiSegments, assSegments, danmaku.segments],
  );

  const onSubtitleTextLoaded = useCallback(
    (content: string, format: "ass" | "srt" | "vtt") => {
      if (privateOrProtected || !isEpisodic || format !== "ass") return;
      const inferred = inferSegmentsFromAssText(content, durationRef.current);
      if (inferred) setAssSegments(prev => mergeMediaSegments(prev, inferred));
    },
    [privateOrProtected, isEpisodic],
  );

  const onMarkSegment = useCallback(
    async (kind: "intro" | "outro" | "clear", start?: number, end?: number, remain?: number, dur?: number) => {
      if (privateOrProtected) return;
      const res = await markVideoSegment({
        path,
        kind,
        start,
        end,
        remain,
        duration: dur ?? (durationRef.current > 0 ? durationRef.current : undefined),
      });
      if (kind === "clear") {
        setApiSegments(null);
      }
      setApiSegments(res);
    },
    [path, privateOrProtected],
  );

  const space: SpaceAdapter = useMemo(
    () => ({
      kind: "ordinary",
      prefScope: "long",
      speedScope: "",
      incognito: false,
      sensitiveMedia,
      allowAutoRotatePhone: true,
      next,
      bookmarks,
      onAddBookmarkKey: privateOrProtected ? undefined : onBookmarkAction,
      onBookmarkAction: privateOrProtected ? undefined : onBookmarkAction,
      sessionMeta,
      danmaku,
      onToggleDanmakuKey: danmaku.toggleEnabled,
      bindRuntime: rt => {
        runtimeRef.current = rt;
      },
      onCloudInfoChange: setCloudInfo,
      onDurationChange: dur => {
        if (Number.isFinite(dur) && dur > 0) {
          durationRef.current = dur;
          setDurationSec(prev => (prev > 0 ? prev : dur));
          danmaku.updateDuration(dur);
        }
      },
      readResumeAt: (p, dur) =>
        consumeOrdinarySeek(p)
        ?? consumeSeekTarget(p)
        ?? (privateOrProtected ? 0 : (resumeAt(p) || (consumeProportionalSeek(p, dur) ?? 0))),
      writeProgress: (p, pos, dur) => {
        if (Number.isFinite(dur) && dur > 0) durationRef.current = dur;
        danmaku.updateDuration(dur);
        if (privateOrProtected) {
          if (!writeSignal.aborted && pos > 0 && dur > 0) void savePrivatePosition(p, pos, dur);
          return;
        }
        saveProgress(p, pos, dur);
      },
      flushOnUnmount: (p, pos, dur) => {
        if (privateOrProtected) {
          if (!writeSignal.aborted && pos > 0 && dur > 0) void savePrivatePosition(p, pos, dur);
          return;
        }
        saveProgress(p, pos, dur);
      },
      rememberTrack,
      segments: mergedSegments,
      onSubtitleTextLoaded: privateOrProtected ? undefined : onSubtitleTextLoaded,
      onMarkSegment: canQueryServerSegments ? onMarkSegment : undefined,
      readIntroOutroSuggestion: (fk, p) => {
        const learn = isEpisodicPlayback(p, !!next) && !sensitiveMedia && cloudReady;
        if (!learn) return null;
        return {
          intro: skipSuggestion(fk, "intro", p),
          outro: skipSuggestion(fk, "outro", p),
        };
      },
      recordSkipSample: (fk, kind, p, seconds) => {
        if (!isEpisodicPlayback(p, !!next) || sensitiveMedia || !cloudReady) return;
        skipSuggestion(fk, kind, p, seconds);
      },
      recordSkipSpan: (fk, p, spanSeconds) => {
        if (!isEpisodicPlayback(p, !!next) || sensitiveMedia || !cloudReady) return;
        skipSpanSuggestion(fk, p, spanSeconds);
      },
      saveIntroSecsPref: (fk, nextVal) =>
        sensitiveMedia ? Math.max(15, Math.min(600, nextVal)) : saveSkipIntro(fk, nextVal),
      saveOutroSecsPref: (fk, nextVal) =>
        sensitiveMedia ? Math.max(0, Math.min(300, nextVal)) : saveSkipOutro(fk, nextVal),
      saveSubDelayPref: (p, delay) => (rememberTrack ? saveSubDelay(p, delay) : delay),
      clearSubDelayPref: (p, fk) => (rememberTrack ? clearVideoSubDelay(p, fk) : 0),
    }),
    [
      sensitiveMedia,
      privateOrProtected,
      rememberTrack,
      cloudReady,
      writeSignal,
      next,
      sessionMeta,
      danmaku,
      bookmarks,
      onBookmarkAction,
      mergedSegments,
      onSubtitleTextLoaded,
      onMarkSegment,
    ],
  );

  return <DeviceWorkspaceRouter props={props} space={space} />;
}
