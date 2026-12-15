import { useCallback, useEffect, type WheelEvent } from "react";
import { AnimatePresence, motion } from "motion/react";
import { DanmakuLayer } from "../../../components/Danmaku";
import { SubtitleLayer, TranscriptDrawer } from "../../../components/Subtitles";
import "../../../styles/playback.css";
import {
  BufferingCapsule, EpisodeDrawer, Flash, FullscreenTopBar, HoldSpeedBadge, LockShield, MicroProgressLine, PausedPlayOrbit, PlaybackErrorCard, SeekPreviewHud, SkipIntroOutroPills, SkipRipple, TopToastPills,
} from "../../shared/Overlays";
import { bestCloud, useMediaCore } from "../../shared/useMediaCore";
import type { SpaceAdapter, VideoPlayerProps } from "../../shared/types";
import { PcStage } from "./PcStage";
import { PcTransportBar } from "./PcTransportBar";
import { useKeyboardShortcuts } from "./usePcShortcuts";

/**
 * Isolated PC Player Workspace:
 * - Zero brightness filter, zero brightness state, zero brightness HUD or UI controls
 * - Mouse click / double-click / wheel volume + full keyboard shortcuts
 */
export function PcPlayerWorkspace({
  props,
  space,
  isNarrow,
  allowHover,
}: {
  props: VideoPlayerProps;
  space: SpaceAdapter;
  isNarrow: boolean;
  allowHover: boolean;
}) {
  const core = useMediaCore(props, space);

  const toggleFullscreen = useCallback((): void => {
    const v = core.ref.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (document.fullscreenElement) { void document.exitFullscreen(); return; }
    if (core.root.current?.requestFullscreen) {
      void core.root.current.requestFullscreen().catch(() => {
        if (props.onToggleWebFullscreen) props.onToggleWebFullscreen();
        else v?.webkitEnterFullscreen?.();
      });
    } else if (props.onToggleWebFullscreen) {
      props.onToggleWebFullscreen();
    } else {
      v?.webkitEnterFullscreen?.();
    }
  }, [core.ref, core.root, props.onToggleWebFullscreen]);

  useEffect(() => {
    if (space.kind !== "private-long") return;
    // Carry fullscreen across next-episode in desktop cinema if active
  }, [space.kind]);

  useKeyboardShortcuts(core, space, {
    toggleFullscreen,
    onToggleWebFullscreen: props.onToggleWebFullscreen,
  });

  const onStageWheel = (event: WheelEvent<HTMLDivElement>): void => {
    if (core.locked || core.queueOpen || core.episodeDrawerOpen || core.transcriptOpen) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest(".transport-tools, .transport-captions, .transport-quality, .transport-rate")) return;
    if (Math.abs(event.deltaY) < 4) return;
    const cur = core.muted ? 0 : core.volume;
    const nextVol = Math.round(Math.min(1, Math.max(0, cur + (event.deltaY < 0 ? 0.05 : -0.05))) * 100) / 100;
    core.setVolume({ volume: nextVol, muted: nextVol === 0 });
    core.setNotice(nextVol === 0 ? "已静音" : `音量 ${Math.round(nextVol * 100)}%`);
  };

  const anyMenuOpen = core.speedMenu || core.qualityMenu || core.subMenu || core.danmakuMenu || core.toolsMenu || core.volumeMenu;
  const hidePills = core.toolsMenu || core.speedMenu || core.qualityMenu || core.subMenu;
  const showBuffering = core.phase !== "failed" && !core.stuck && core.phase !== "blocked" && !core.activePreview && (core.waiting || core.seeking || (core.phase === "loading" && !core.playing));

  return (
    <div
      ref={core.root}
      onWheel={onStageWheel}
      className={`video-player absolute inset-0 overflow-hidden bg-stage-deep ${core.visible || core.locked ? "" : "cursor-none"}`}
    >
      {/* PC renders <video> without any software brightness filter */}
      {core.renderVideoElement(undefined)}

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
        mobileSheet={isNarrow}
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

      <PcStage
        locked={core.locked}
        phase={core.phase}
        episodeDrawerOpen={core.episodeDrawerOpen}
        anyMenuOpen={anyMenuOpen}
        onCloseEpisodeDrawer={() => core.setEpisodeDrawerOpen(false)}
        closeAllMenus={core.closeAllMenus}
        onTogglePlay={core.toggle}
        onToggleFullscreen={toggleFullscreen}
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
        onClose={() => core.setEpisodeDrawerOpen(false)}
      />

      <PcTransportBar
        core={core}
        space={space}
        props={props}
        isNarrow={isNarrow}
        allowHover={allowHover}
        onToggleFullscreen={toggleFullscreen}
      />
    </div>
  );
}
