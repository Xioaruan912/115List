import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ListBulletsIcon, LockSimpleIcon, XIcon } from "@phosphor-icons/react";
import {
  adult,
  adultImageSrc,
  consumeSeekTarget,
  getAdultToken,
  privateProgressSignal,
  type AdultBookmark,
} from "../../../api/adult";
import { MovieQueue, PrivateCinema } from "../../../components/PrivateCinema";
import { SceneStrip } from "../../../components/SceneStrip";
import { preloadLevel } from "../../../lib/playbackHealth";
import { type PreviewFrame } from "../../../lib/playerPrefs";
import { privatePlaybackItem, savePrivatePosition, updatePrivateItem } from "../../../lib/privatePlayback";
import { formatClock } from "../../../lib/progress";
import { DeviceWorkspaceRouter } from "../../shared/DeviceWorkspaceRouter";
import type { SpaceAdapter, VideoPlayerProps } from "../../shared/types";

const NOOP_DELAY = () => 0;

/**
 * Private long-video workspace (PrivateCinema / adult paths).
 * Isolates incognito mode, `:private` speed/sound scopes, private bookmarks,
 * adult storyboard fallback frames, MovieQueue drawer, privacy black curtain,
 * and neutral lock-screen metadata.
 */
export function PrivateLongVideoPlayer(props: VideoPlayerProps) {
  const { path, next: directoryNext } = props;
  const cinema = useContext(PrivateCinema);
  const incognito = !!cinema?.incognito;
  const phone=!!cinema?.phone;
  const next = cinema ? cinema.next : directoryNext;

  const writeSignal = useMemo(() => privateProgressSignal(), [path, incognito]);
  const [bookmarks, setBookmarks] = useState<AdultBookmark[]>([]);
  const [extraPreviewFrames, setExtraPreviewFrames] = useState<PreviewFrame[]>([]);
  const adultBookmarksRef = useRef<AdultBookmark[] | null>(null);
  const bookmarkWrite = useRef<string | null>(null);

  const runtimeRef = useRef<{ setNotice: (msg: string) => void; getTime: () => number }>({
    setNotice: () => {},
    getTime: () => 0,
  });

  useEffect(() => {
    setBookmarks([]);
    setExtraPreviewFrames([]);
    adultBookmarksRef.current = null;
    bookmarkWrite.current = null;
  }, [path]);

  useEffect(() => {
    let alive = true;
    privatePlaybackItem(path)
      .then(match => {
        if (!alive) return;
        const list = match?.bookmarks ?? [];
        if (!adultBookmarksRef.current) {
          adultBookmarksRef.current = list;
          setBookmarks(list);
        }
        if (!phone && match?.key && !incognito && preloadLevel() !== "off") {
          void adult
            .storyboard(match.key)
            .then(async sb => {
              if (!alive || !sb.ready || !sb.frames?.length) return;
              const urls: PreviewFrame[] = sb.frames.map(f => ({
                at: f.at,
                url: adultImageSrc(f.url),
              }));
              await Promise.all(
                urls.map(u => {
                  const img = new Image();
                  img.src = u.url;
                  return typeof img.decode === "function"
                    ? img.decode().catch(() => undefined)
                    : Promise.resolve();
                }),
              );
              if (!alive) return;
              setExtraPreviewFrames(prev => (prev.length >= urls.length ? prev : urls));
            })
            .catch(() => undefined);
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [path, incognito,phone]);

  const addAdultBookmark = useCallback(async () => {
    if (bookmarkWrite.current) return;
    const currentPos = runtimeRef.current.getTime();
    bookmarkWrite.current = path;
    const at = Math.max(0, Math.floor(currentPos));
    try {
      const token = getAdultToken();
      const existing =
        adultBookmarksRef.current ?? (await privatePlaybackItem(path))?.bookmarks ?? [];
      if (token !== getAdultToken()) return;
      if (existing.some(b => Math.floor(b.at) === at)) {
        runtimeRef.current.setNotice("该时间已有书签");
        return;
      }
      const nextList = [...existing, { at, label: formatClock(at) }].sort((a, b) => a.at - b.at);
      const { item } = await adult.bookmarks({ path }, nextList);
      if (token !== getAdultToken()) return;
      if (item) updatePrivateItem(item.key, { bookmarks: nextList });
      adultBookmarksRef.current = nextList;
      setBookmarks(nextList);
      runtimeRef.current.setNotice(`已添加书签 ${formatClock(at)}`);
    } catch {
      runtimeRef.current.setNotice("书签保存失败");
    } finally {
      bookmarkWrite.current = null;
    }
  }, [path]);

  const space: SpaceAdapter = useMemo(
    () => ({
      kind: "private-long",
      prefScope: "private",
      speedScope: ":private",
      incognito,
      sensitiveMedia: true,
      allowAutoRotatePhone: false,
      next,
      bookmarks,
      extraPreviewFrames,
      sessionMeta: { title: "视频播放" },
      onAddBookmarkKey: () => {
        void addAdultBookmark();
      },
      onBookmarkAction: () => {
        void addAdultBookmark();
      },
      bindRuntime: rt => {
        runtimeRef.current = rt;
      },
      renderTopQueueBar: cinema
        ? ({ closeAllMenus, pauseVideo, openQueue }) => (
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className="min-h-11 rounded-full bg-black/70 px-3 text-sm text-white"
                onClick={() => window.dispatchEvent(new Event("private-hide"))}
              >
                隐藏
              </button>
              <button
                type="button"
                className="flex min-h-10 items-center gap-1.5 rounded-full bg-black/70 px-3 text-sm text-white ring-1 ring-white/25 hover:bg-white/20"
                aria-label="播放队列"
                onClick={() => {
                  closeAllMenus();
                  pauseVideo();
                  openQueue();
                }}
              >
                <ListBulletsIcon size={18} />
                {incognito ? "无痕 · " : ""}队列 {cinema.queue.length || ""}
              </button>
            </div>
          )
        : undefined,
      renderQueueDrawer: cinema
        ? ({
            open,
            onClose,
            previewFrames,
            seekTo,
            allowBrightnessToggle,
            sideGestures,
            onToggleSideGestures,
          }) =>
            open ? (
              <div
                className="absolute inset-0 z-30 flex cursor-default items-end justify-center bg-black/50 sm:justify-end"
                onClick={onClose}
              >
                <div
                  role="dialog"
                  aria-label="播放队列"
                  className="max-h-[85%] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-3xl bg-[#171719] p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-white sm:m-4 sm:rounded-3xl"
                  onClick={e => e.stopPropagation()}
                >
                  <div className="flex items-center justify-between">
                    <strong>播放队列</strong>
                    <button
                      type="button"
                      autoFocus
                      aria-label="关闭队列"
                      className="grid size-11 place-items-center"
                      onClick={onClose}
                    >
                      <XIcon size={20} />
                    </button>
                  </div>
                  <MovieQueue playing />
                  {allowBrightnessToggle && onToggleSideGestures && (
                    <label className="flex min-h-11 items-center justify-between text-sm">
                      左侧竖滑调节亮度
                      <input
                        className="size-5"
                        type="checkbox"
                        checked={!!sideGestures}
                        onChange={e => onToggleSideGestures(e.target.checked)}
                      />
                    </label>
                  )}
                  {!incognito && (
                    <SceneStrip
                      frames={previewFrames}
                      seek={at => {
                        seekTo(at);
                        onClose();
                      }}
                    />
                  )}
                  <button
                    type="button"
                    className="mt-2 h-11 w-full rounded-xl bg-white/10"
                    onClick={cinema.lock}
                  >
                    <LockSimpleIcon className="mr-2 inline" />
                    立即上锁
                  </button>
                </div>
              </div>
            ) : null
        : undefined,
      readResumeAt: p => consumeSeekTarget(p) ?? 0,
      writeProgress: (p, pos, dur) => {
        if (incognito || writeSignal.aborted || pos <= 0 || dur <= 0) return;
        void savePrivatePosition(p, pos, dur);
      },
      flushOnUnmount: (p, pos, dur) => {
        if (incognito || writeSignal.aborted || pos <= 0 || dur <= 0) return;
        void savePrivatePosition(p, pos, dur);
      },
      rememberTrack: false,
      readIntroOutroSuggestion: () => null,
      recordSkipSample: () => {},
      saveIntroSecsPref: (_folderKey, nextVal) => Math.max(15, Math.min(600, nextVal)),
      saveOutroSecsPref: (_folderKey, nextVal) => Math.max(0, Math.min(300, nextVal)),
      saveSubDelayPref: (_p, delay) => delay,
      clearSubDelayPref: NOOP_DELAY,
    }),
    [incognito, next, bookmarks, extraPreviewFrames, addAdultBookmark, cinema, writeSignal],
  );

  return <DeviceWorkspaceRouter props={props} space={space} />;
}
