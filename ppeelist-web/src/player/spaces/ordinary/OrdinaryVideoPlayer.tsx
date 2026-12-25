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
import { isEpisodicPlayback, skipSuggestion } from "../../../lib/playbackPolicy";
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
    hasCloud ? undefined : null,
  );

  useEffect(() => {
    setCloudInfo(hasCloud ? undefined : null);
  }, [path, hasCloud]);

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
  const [bookmarks, setBookmarks] = useState<SpaceAdapter["bookmarks"]>(() =>
    privateOrProtected ? EMPTY_BOOKMARKS : listOrdinaryBookmarks(path).map(b => ({ at: b.time, label: b.label })),
  );

  useEffect(() => {
    durationRef.current = 0;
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
    ],
  );

  return <DeviceWorkspaceRouter props={props} space={space} />;
}
