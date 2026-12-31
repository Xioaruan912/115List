import { useCallback, useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { DanmakuLayer } from "../../../components/Danmaku";
import { SubtitleLayer, TranscriptDrawer } from "../../../components/Subtitles";
import "../../../styles/playback.css";
import { DocumentPiPStage } from "../../shared/DocumentPiPStage";
import {
  BrightnessHud, BufferingCapsule, EpisodeDrawer, Flash, FullscreenTopBar, HighEnergyWarningPill, HoldSpeedBadge, LockShield, MicroProgressLine, PausedPlayOrbit, PlaybackErrorCard, SeekPreviewHud, SkipIntroOutroPills, SkipRipple, TopToastPills,
} from "../../shared/Overlays";
import { TouchStage } from "../../shared/TouchStage";
import { bestCloud, useMediaCore } from "../../shared/useMediaCore";
import { useTouchBrightness } from "../../shared/useTouchBrightness";
import type { SpaceAdapter, VideoPlayerProps } from "../../shared/types";
import { useKeyboardShortcuts } from "../../shared/useKeyboardShortcuts";
import { mountIpadAss } from "./assClock";
import { IpadTransportBar } from "./IpadTransportBar";

/**
 * Isolated iPad Player Workspace:
 * - TouchStage with horizontal seek, ±5s double-tap, hold 2x, left-edge gesture brightness (no right-side volume)
 * - Tap-only anchored popovers & single unified fullscreen toggle
 * - Supports external keyboards via useKeyboardShortcuts
 */
export function IpadPlayerWorkspace({
  props,
  space,
}: {
  props: VideoPlayerProps;
  space: SpaceAdapter;
}) {
  // The overlay already fetches and decodes ASS. Feed that same text to
  // intro detection instead of starting a second request on each track.
  const ordinary = space.kind === "ordinary";
  const mediaSpace = useMemo(() => ordinary && space.onSubtitleTextLoaded
    ? { ...space, onSubtitleTextLoaded: undefined } : space, [ordinary, space]);
  const core = useMediaCore(props, mediaSpace);
  const touchBrightness = useTouchBrightness();
  const [docPipControls, setDocPipControls] = useState(false);

  const toggleFullscreen = useCallback((): void => {
    props.onUserActivity?.();
    const v = core.ref.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (document.fullscreenElement) { void document.exitFullscreen(); return; }
    if (props.onToggleWebFullscreen) {
      props.onToggleWebFullscreen();
      return;
    }
    if (core.root.current?.requestFullscreen) {
      void core.root.current.requestFullscreen().catch(() => {
        v?.webkitEnterFullscreen?.();
      });
    } else {
      v?.webkitEnterFullscreen?.();
    }
  }, [core.ref, core.root, props.onToggleWebFullscreen]);

  useKeyboardShortcuts(core, space, {
    toggleFullscreen,
    onToggleWebFullscreen: props.onToggleWebFullscreen,
  });

  const anyMenuOpen = core.speedMenu || core.qualityMenu || core.subMenu || core.danmakuMenu || core.toolsMenu || core.volumeMenu;
  const hidePills = core.toolsMenu || core.speedMenu || core.qualityMenu || core.subMenu;
  const showBuffering = core.phase !== "failed" && !core.stuck && core.phase !== "blocked" && !core.activePreview && touchBrightness.brightnessHud === null && (core.waiting || core.seeking || (core.phase === "loading" && !core.playing));

  return (
    <div
      ref={core.root}
      className={`video-player absolute inset-0 overflow-hidden bg-stage-deep ${core.visible || core.locked ? "" : "cursor-none"}`}
    >
      <DocumentPiPStage
        pipWin={core.docPipWin}
        title={props.meta?.title || props.path.split("/").pop() || ""}
        playing={core.playing}
        muted={core.muted}
        time={core.time}
        duration={core.duration}
        danmakuEnabled={space.danmaku ? space.danmaku.prefs.enabled : undefined}
        canToggleSub={core.canToggleSubQuick}
        subEnabled={!!core.track}
        onTogglePlay={core.toggle}
        onSeekBy={core.seekBy}
        onSeekTo={core.seekTo}
        onToggleMute={() => core.setVolume({ muted: !core.muted })}
        onToggleDanmaku={space.danmaku ? () => space.danmaku!.onPrefs({ ...space.danmaku!.prefs, enabled: !space.danmaku!.prefs.enabled }) : undefined}
        onToggleSub={core.toggleSubtitleQuick}
        onExit={core.exitDocPiP}
        onControlsChange={setDocPipControls}
      >
        {core.renderVideoElement(touchBrightness.brightness)}

        {space.danmaku && (
          <DanmakuLayer
            video={core.element}
            comments={space.danmaku.comments}
            prefs={space.danmaku.prefs}
            delay={space.danmaku.delay}
          />
        )}

        {core.track && (core.localSub || core.urlOfTrack(core.track.name)) && core.phase === "ready" && (
          <div className={core.docPipActive ? "pointer-events-none absolute inset-0 z-[2]" : "contents"}>
            <SubtitleLayer
              mountAss={ordinary ? mountIpadAss : undefined}
              onAssLoaded={ordinary && !space.incognito ? space.onSubtitleTextLoaded : undefined}
              key={core.localSub ? `local:${core.localSub.track.name}` : core.track.name}
              video={core.element}
              track={core.track}
              url={core.localSub ? "" : core.urlOfTrack(core.track.name)}
              localContent={core.localSub?.content}
              delay={core.subDelay}
              lifted={core.docPipActive ? docPipControls : core.visible}
              compact={core.docPipActive}
              nativePipActive={core.nativePipActive}
              previewTime={core.activePreview?.target ?? null}
              style={core.subStyle}
              onFailed={() => { core.setNotice(`字幕「${core.track?.label}」读不出来`); core.setLocalSub(null); core.setTrackName(null); }}
            />
          </div>
        )}
      </DocumentPiPStage>

      <TranscriptDrawer
        open={core.transcriptOpen && !!core.track && core.phase === "ready"}
        onClose={() => core.setTranscriptOpen(false)}
        track={core.track}
        url={core.localSub ? "" : (core.track ? core.urlOfTrack(core.track.name) : "")}
        localContent={core.localSub?.content}
        currentTime={core.time}
        getLiveTime={() => core.ref.current?.currentTime ?? core.time}
        delay={core.subDelay}
        mobileSheet={false}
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
        rotated={false}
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

      {space.danmaku && (
        <HighEnergyWarningPill
          show={!hidePills && !core.locked && core.phase === "ready" && !!space.danmaku.prefs.highEnergyWarn}
          time={core.time}
          markers={space.danmaku.highEnergy ?? []}
          shieldEnabled={space.danmaku.prefs.danmakuShield}
          onEnableShield={() => space.danmaku!.onPrefs({ ...space.danmaku!.prefs, enabled: true, danmakuShield: true })}
          onSkip={target => core.seekTo(target)}
        />
      )}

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
        show={!core.docPipActive && !core.playing && !showBuffering && core.phase === "ready" && !core.flash && !core.scrubbing && !core.locked && !core.activePreview}
        time={core.time}
        duration={core.duration}
        onResume={core.resume}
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
        nextPrewarmed={core.nextPrewarmState === "ready"}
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
        canSkipIntro={core.canSkipIntro}
        phase={core.phase}
        introSecs={core.introSecs}
        introPill={core.introOutro.introPill}
        outroPill={core.introOutro.outroPill}
        onPlayNext={core.playNext}
        onSkipIntro={core.skipIntroNow}
        onSeekTo={core.seekTo}
      />

      <FullscreenTopBar
        show={core.fullscreen && !core.locked}
        visible={core.visible}
        title={props.meta?.title || props.path.split("/").pop() || ""}
        backLabel="退出全屏"
        sleepMode={core.sleepMode}
        sleepRemain={core.sleepRemain}
        onBack={() => { if (document.fullscreenElement) void document.exitFullscreen(); }}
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
        nextFileName={space.next?.fileName}
        nextPrewarmState={core.nextPrewarmState}
        onClose={() => core.setEpisodeDrawerOpen(false)}
      />

      <IpadTransportBar
        core={core}
        space={space}
        props={props}
        touchBrightness={touchBrightness}
        onToggleFullscreen={toggleFullscreen}
      />
    </div>
  );
}
