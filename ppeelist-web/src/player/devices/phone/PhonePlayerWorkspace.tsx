import { useCallback } from "react";
import { AnimatePresence, motion } from "motion/react";
import { DanmakuLayer } from "../../../components/Danmaku";
import { SubtitleLayer, TranscriptDrawer } from "../../../components/Subtitles";
import "../../../styles/playback.css";
import {
  BrightnessHud, BufferingCapsule, EpisodeDrawer, Flash, FullscreenTopBar, HoldSpeedBadge, LockShield, MicroProgressLine, PausedPlayOrbit, PlaybackErrorCard, SeekPreviewHud, SkipIntroOutroPills, SkipRipple, TopToastPills,
} from "../../shared/Overlays";
import { TouchStage } from "../../shared/TouchStage";
import { bestCloud, useMediaCore } from "../../shared/useMediaCore";
import { useTouchBrightness } from "../../shared/useTouchBrightness";
import type { SpaceAdapter, VideoPlayerProps } from "../../shared/types";
import { PhoneTransportBar } from "./PhoneTransportBar";
import { usePhoneOrientation } from "./usePhoneOrientation";

/**
 * Isolated Phone Player Workspace:
 * - Automatic 90°-rotated landscape stage for portrait phones in ordinary library
 * - TouchStage with rotated axis mapping (horizontal seek, ±5s double-tap, hold 2x, left-edge gesture brightness)
 * - Zero right-side volume swipe
 */
export function PhonePlayerWorkspace({
  props,
  space,
  isNarrow,
}: {
  props: VideoPlayerProps;
  space: SpaceAdapter;
  isNarrow: boolean;
}) {
  const core = useMediaCore(props, space);
  const touchBrightness = useTouchBrightness();

  const { cssLandscape, setRotatedLandscape, toggleLandscapeOrPortrait } = usePhoneOrientation({
    defaultLandscape: space.allowAutoRotatePhone && !!props.defaultLandscape,
    isVerticalVideo: core.isVerticalVideo,
    onLandscapeChange: props.onLandscapeChange,
    onManualPortraitChange: props.onManualPortraitChange,
    onFullscreenSync: core.setFullscreen,
  });

  const lockLandscape = (): void => {
    const v = core.ref.current;
    const orientation = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
    const isPortraitVideo = !!v && v.videoHeight > v.videoWidth && v.videoWidth > 0;
    if (isPortraitVideo) return;
    void orientation?.lock?.("landscape").catch(() => undefined);
  };

  const toggleFullscreen = useCallback((): void => {
    const v = core.ref.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (toggleLandscapeOrPortrait()) return;
    if (document.fullscreenElement) { void document.exitFullscreen(); return; }
    if (core.root.current?.requestFullscreen) {
      void core.root.current.requestFullscreen().then(lockLandscape, () => {
        if (typeof window !== "undefined" && window.innerHeight > window.innerWidth) setRotatedLandscape(true);
        else if (props.onToggleWebFullscreen) props.onToggleWebFullscreen();
        else v?.webkitEnterFullscreen?.();
      });
    } else if (props.onToggleWebFullscreen) {
      props.onToggleWebFullscreen();
    } else {
      v?.webkitEnterFullscreen?.();
    }
  }, [core.ref, core.root, props.onToggleWebFullscreen, setRotatedLandscape, toggleLandscapeOrPortrait]); // eslint-disable-line react-hooks/exhaustive-deps

  const isPortraitSheet = !cssLandscape && isNarrow;
  const anyMenuOpen = core.speedMenu || core.qualityMenu || core.subMenu || core.danmakuMenu || core.toolsMenu || core.volumeMenu;
  const hidePills = core.toolsMenu || core.speedMenu || core.qualityMenu || core.subMenu;
  const showBuffering = core.phase !== "failed" && !core.stuck && core.phase !== "blocked" && !core.activePreview && touchBrightness.brightnessHud === null && (core.waiting || core.seeking || (core.phase === "loading" && !core.playing));

  return (
    <div
      ref={core.root}
      className={`video-player absolute inset-0 overflow-hidden bg-stage-deep ${core.visible || core.locked ? "" : "cursor-none"}`}
    >
      {core.renderVideoElement(touchBrightness.brightness)}

      {space.danmaku && (
        <DanmakuLayer
          video={core.ref.current}
          comments={space.danmaku.comments}
          prefs={space.danmaku.prefs}
          delay={space.danmaku.delay}
        />
      )}

      {core.track && (core.localSub || core.urlOfTrack(core.track.name)) && core.phase === "ready" && (
        <SubtitleLayer
          key={core.localSub ? `local:${core.localSub.track.name}` : core.track.name}
          video={core.ref.current}
          track={core.track}
          url={core.localSub ? "" : core.urlOfTrack(core.track.name)}
          localContent={core.localSub?.content}
          delay={core.subDelay}
          lifted={core.visible}
          previewTime={core.activePreview?.target ?? null}
          style={core.subStyle}
          onFailed={() => { core.setNotice(`字幕「${core.track?.label}」读不出来`); core.setLocalSub(null); core.setTrackName(null); }}
        />
      )}

      <TranscriptDrawer
        open={core.transcriptOpen && !!core.track && core.phase === "ready"}
        onClose={() => core.setTranscriptOpen(false)}
        track={core.track}
        url={core.localSub ? "" : (core.track ? core.urlOfTrack(core.track.name) : "")}
        localContent={core.localSub?.content}
        currentTime={core.time}
        delay={core.subDelay}
        mobileSheet={isPortraitSheet}
        onSeek={core.seekTo}
        onDelay={(nextDelay, cue) => {
          const savedVal = space.saveSubDelayPref(props.path, nextDelay);
          core.setSubDelay(savedVal);
          if (cue) core.setNotice(`已按台词校准（${savedVal > 0 ? "+" : ""}${savedVal.toFixed(1)}s）`);
        }}
        onBakeDelay={props.onUploadSubtitle ? raw => void core.bakeSubtitleDelay(raw) : undefined}
        bakingDelay={core.bakingDelay}
      />

      <AnimatePresence>
        {core.showCover && (
          <motion.div key="cover" className="pointer-events-none absolute inset-0" initial={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.6 } }}>
            {props.thumb && <img src={props.thumb} alt="" referrerPolicy="no-referrer" className="absolute inset-0 size-full scale-110 object-cover opacity-45 blur-2xl" />}
            <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgb(6_6_7/0.2)_0%,rgb(6_6_7/0.85)_75%)]" />
          </motion.div>
        )}
      </AnimatePresence>

      <TouchStage
        rotated={cssLandscape}
        locked={core.locked}
        phase={core.phase}
        playing={core.playing}
        duration={core.duration}
        time={core.time}
        speed={core.speed}
        visibleRef={core.visibleRef}
        videoRef={core.ref}
        episodeDrawerOpen={core.episodeDrawerOpen}
        anyMenuOpen={anyMenuOpen}
        closeAllMenus={core.closeAllMenus}
        onCloseEpisodeDrawer={() => core.setEpisodeDrawerOpen(false)}
        onTogglePlay={core.toggle}
        onToggleControls={core.toggleControls}
        onSeekBy={core.seekBy}
        onSeekTo={core.seekTo}
        onSetHold2x={core.setHold2x}
        onSwipeHudChange={core.setSwipeHud}
        onToggleFullscreen={toggleFullscreen}
        touchBrightness={touchBrightness}
      />

      {core.activeSpriteUrl && (
        <img src={core.activeSpriteUrl} alt="" aria-hidden decoding="sync" className="pointer-events-none absolute left-0 top-0 size-px opacity-0" />
      )}

      <SeekPreviewHud
        activePreview={core.activePreview}
        duration={core.duration}
        previewFrames={core.previewFrames}
        allowLiveDecoder={space.kind === "private-long" && !space.incognito && !core.hidden}
        source={core.source}
        url={core.url}
        cloudInfo={core.cloudInfo}
      />

      <BrightnessHud brightnessHud={touchBrightness.brightnessHud} />

      <HoldSpeedBadge hold2x={core.hold2x} holdArrow3x={core.holdArrow3x} speed={core.speed} />

      <BufferingCapsule
        show={showBuffering}
        phase={core.phase}
        seeking={core.seeking}
        source={core.source}
        url={core.url}
        fallback={props.fallback}
      />

      <Flash flash={core.flash} />

      <PausedPlayOrbit
        show={!core.playing && core.phase === "ready" && !core.flash && !core.scrubbing && !core.locked && !core.activePreview}
        time={core.time}
        duration={core.duration}
        onToggle={core.toggle}
      />

      <SkipRipple skip={core.skip} onClear={id => core.setSkip(cur => cur?.id === id ? null : cur)} />

      <PlaybackErrorCard
        phase={core.phase}
        stuck={core.stuck}
        waitForNetwork={core.recovery.current.waitForNetwork}
        source={core.source}
        cloudInfo={core.cloudInfo}
        bestCloudFn={bestCloud}
        players={core.players}
        onToggle={core.toggle}
        onSwitchTo={core.switchTo}
        onDownload={props.onDownload}
        onCopy={props.onCopy}
        onContinueWaiting={() => { core.setStuck(false); core.progressAt.current = performance.now(); }}
        onRetry={() => {
          if (core.source && core.source.kind !== "origin") { core.reloadCloud(true); return; }
          const r = core.recovery.current;
          if (r.queued) return;
          core.captureCheckpoint();
          r.queued = true;
          core.setUrl(`${props.src}${props.src.includes("?") ? "&" : "?"}_=${Date.now()}`);
          core.setReloadKey(k => k + 1);
          core.setPhase("loading"); core.setWaiting(true); core.setStuck(false);
          core.progressAt.current = performance.now();
        }}
      />

      <TopToastPills
        notice={core.notice}
        resumed={core.resumed}
        hidePills={hidePills}
        onRestartFromBeginning={() => { core.seekTo(0); core.setResumed(0); }}
        showNextUp={core.ended && !core.hidden && !core.queueOpen && !!space.next && core.phase === "ready" && !hidePills}
        next={space.next}
        onPlayNext={core.playNext}
        onCancelNextUp={() => core.setEnded(false)}
      />

      {space.hiddenOverlay && <div className="absolute inset-0 z-[100] bg-black" />}
      {space.renderQueueDrawer?.({
        open: core.queueOpen,
        onClose: () => core.setQueueOpen(false),
        previewFrames: core.previewFrames,
        seekTo: at => { core.seekTo(at); core.setQueueOpen(false); },
        allowBrightnessToggle: true,
        sideGestures: touchBrightness.sideGestures,
        onToggleSideGestures: touchBrightness.setSideGesturesEnabled,
      })}

      <LockShield
        locked={core.locked}
        lockHint={core.lockHint}
        onFlash={() => core.flashLockHint(2400)}
        onUnlock={() => { core.setLocked(false); core.setLockHint(false); }}
      />

      <SkipIntroOutroPills
        locked={core.locked}
        next={space.next}
        suggestion={core.suggestion}
        outroSecs={core.outroSecs}
        time={core.time}
        duration={core.duration}
        introSkipped={core.introSkipped}
        phase={core.phase}
        introSecs={core.introSecs}
        onPlayNext={core.playNext}
        onSkipIntro={core.skipIntroNow}
      />

      <FullscreenTopBar
        show={(cssLandscape || core.fullscreen) && !core.locked}
        visible={core.visible}
        title={props.meta?.title || props.path.split("/").pop() || ""}
        backLabel={cssLandscape && props.onClose ? "关闭播放" : "退出全屏"}
        sleepMode={core.sleepMode}
        sleepRemain={core.sleepRemain}
        onBack={() => {
          if (cssLandscape && props.onClose) { props.onClose(); return; }
          if (cssLandscape) setRotatedLandscape(false);
          else if (document.fullscreenElement) void document.exitFullscreen();
        }}
      />

      <MicroProgressLine
        show={core.playing && !core.visible && !core.locked && core.phase === "ready"}
        time={core.time}
        duration={core.duration}
      />

      <EpisodeDrawer
        open={core.episodeDrawerOpen}
        playlist={props.playlist}
        path={props.path}
        onClose={() => core.setEpisodeDrawerOpen(false)}
      />

      <PhoneTransportBar
        core={core}
        space={space}
        props={props}
        cssLandscape={cssLandscape}
        isPortraitSheet={isPortraitSheet}
        touchBrightness={touchBrightness}
        onExitRotatedForSubtitleSearch={() => { if (cssLandscape) setRotatedLandscape(false); }}
        onToggleFullscreen={toggleFullscreen}
      />
    </div>
  );
}
