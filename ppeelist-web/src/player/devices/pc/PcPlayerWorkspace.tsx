import { useCallback, useState, type WheelEvent } from "react";
import { AnimatePresence, motion } from "motion/react";
import { DanmakuLayer } from "../../../components/Danmaku";
import { SubtitleLayer, TranscriptDrawer } from "../../../components/Subtitles";
import { apiBase } from "../../../lib/config";
import { formatClock } from "../../../lib/progress";
import "../../../styles/playback.css";
import { DocumentPiPStage } from "../../shared/DocumentPiPStage";
import {
  BufferingCapsule, EpisodeDrawer, Flash, FullscreenTopBar, HighEnergyWarningPill, HoldSpeedBadge, LockShield, MicroProgressLine, PausedPlayOrbit, PlaybackErrorCard, SeekPreviewHud, SkipIntroOutroPills, SkipRipple, TopToastPills,
} from "../../shared/Overlays";
import { bestCloud, useMediaCore } from "../../shared/useMediaCore";
import type { SpaceAdapter, VideoPlayerProps } from "../../shared/types";
import { PcContextMenu } from "./PcContextMenu";
import { PcShortcutsModal } from "./PcShortcutsModal";
import { PcStage } from "./PcStage";
import { PcStatsOverlay } from "./PcStatsOverlay";
import { PcTransportBar } from "./PcTransportBar";
import { PcVolumeHud } from "./PcVolumeHud";
import { usePcAudioBoost } from "./usePcAudioBoost";
import { useKeyboardShortcuts } from "../../shared/useKeyboardShortcuts";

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
  const audioBoost = usePcAudioBoost(core);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);
  const [activeSubText, setActiveSubText] = useState("");
  const [docPipControls, setDocPipControls] = useState(false);

  const toggleFullscreen = useCallback((): void => {
    const v = core.ref.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (document.fullscreenElement) { void document.exitFullscreen(); return; }
    const target = props.fullscreenContainerRef?.current ?? core.root.current;
    if (target?.requestFullscreen) {
      void target.requestFullscreen().catch(() => {
        if (props.onToggleWebFullscreen) props.onToggleWebFullscreen();
        else v?.webkitEnterFullscreen?.();
      });
    } else if (props.onToggleWebFullscreen) {
      props.onToggleWebFullscreen();
    } else {
      v?.webkitEnterFullscreen?.();
    }
  }, [core.ref, core.root, props.fullscreenContainerRef, props.onToggleWebFullscreen]);

  const stepFrame = useCallback((dir: -1 | 1): void => {
    const v = core.ref.current;
    if (!v || !Number.isFinite(v.duration) || v.duration <= 0) return;
    if (!v.paused) v.pause();
    const nextTime = Math.max(0, Math.min(v.duration - 0.04, v.currentTime + dir * (1 / 24)));
    v.currentTime = nextTime;
    core.setTime(nextTime);
    core.setNotice(`${dir > 0 ? "下一帧" : "上一帧"} · ${formatClock(nextTime)}`);
  }, [core]);

  const canMinimize = !!props.onMinimize && space.kind === "ordinary" && !space.sensitiveMedia && !space.incognito;
  const handleMinimize = useCallback((): void => {
    if (!canMinimize || !props.onMinimize) return;
    const v = core.ref.current;
    const startTime = v && v.readyState >= 1 ? v.currentTime : core.time || 0;
    const paused = v?.paused ?? true;
    if (v && !v.paused) v.pause();
    const srcObj = core.source;
    const ticket = core.cloudInfo?.ticket;
    const isCloudHls = !!srcObj && srcObj.kind !== "origin" && !!ticket;
    const activeUrl = isCloudHls
      ? (srcObj.kind === "cloud"
        ? `${apiBase}/ppeelist/hls/${ticket}/${encodeURIComponent(srcObj.quality.id)}/index.m3u8`
        : `${apiBase}/ppeelist/hls/${ticket}/auto/index.m3u8`)
      : (core.url || props.src);
    props.onMinimize({
      paused,
      startTime,
      activeUrl,
      isHls: isCloudHls,
      volume: core.volume,
      muted: core.muted,
      speed: core.speed,
      qualityPref: core.activeQualityPref,
      cloudInfo: core.cloudInfo,
      trackName: core.localSub ? null : core.trackName,
      localSub: core.localSub,
      subDelay: core.subDelay,
      subStyle: core.subStyle,
      danmakuSnapshot: space.danmaku
        ? {
            loaded: !space.danmaku.loading && (Boolean(space.danmaku.matched) || (space.danmaku.rawComments?.length ?? 0) > 0),
            comments: space.danmaku.rawComments ?? space.danmaku.comments,
            matched: space.danmaku.matched,
            horrorMode: !!space.danmaku.horrorMode,
            highEnergy: space.danmaku.highEnergy ?? [],
          }
        : null,
      danmakuDelay: space.danmaku?.delay ?? 0,
    });
  }, [canMinimize, props, space.danmaku, core.ref, core.time, core.url, core.source, core.activeQualityPref, core.cloudInfo, core.volume, core.muted, core.speed, core.trackName, core.localSub, core.subDelay, core.subStyle]);

  useKeyboardShortcuts(core, space, {
    toggleFullscreen,
    onToggleWebFullscreen: props.onToggleWebFullscreen,
    shortcutsOpen,
    onToggleShortcuts: () => setShortcutsOpen(v => !v),
    statsOpen,
    onCloseStats: () => setStatsOpen(false),
    contextMenuOpen: !!contextMenu,
    onCloseContextMenu: () => setContextMenu(null),
    onStepFrame: stepFrame,
    onVolumeStep: audioBoost.stepPcVolume,
    onToggleMute: audioBoost.togglePcMute,
  });

  const anyMenuOpen = core.speedMenu || core.qualityMenu || core.subMenu || core.danmakuMenu || core.toolsMenu || core.volumeMenu;
  const hidePills = core.toolsMenu || core.speedMenu || core.qualityMenu || core.subMenu;
  const showBuffering = core.phase !== "failed" && !core.stuck && core.phase !== "blocked" && !core.activePreview && (core.waiting || core.seeking || (core.phase === "loading" && !core.playing));

  const onStageWheel = (event: WheelEvent<HTMLDivElement>): void => {
    if (core.locked || core.queueOpen || core.episodeDrawerOpen || core.transcriptOpen || shortcutsOpen || anyMenuOpen || !!contextMenu) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest(".transport-tools, .transport-captions, .transport-quality, .transport-rate, .transport-danmaku, .transport-volume, [data-no-stage-wheel]")) return;
    if (Math.abs(event.deltaY) < 4) return;
    audioBoost.stepPcVolume(event.deltaY < 0 ? 0.05 : -0.05);
  };

  return (
    <div
      ref={core.root}
      onWheel={onStageWheel}
      className={`video-player absolute inset-0 overflow-hidden bg-stage-deep ${core.visible || core.locked ? "" : "cursor-none"}`}
    >
      {/* PC renders <video> without any software filter */}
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
        onToggleMute={audioBoost.togglePcMute}
        onToggleDanmaku={space.danmaku ? () => space.danmaku!.onPrefs({ ...space.danmaku!.prefs, enabled: !space.danmaku!.prefs.enabled }) : undefined}
        onToggleSub={core.toggleSubtitleQuick}
        onExit={core.exitDocPiP}
        onControlsChange={setDocPipControls}
      >
        {core.renderVideoElement(undefined)}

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
              interactiveCues={!core.docPipActive}
              onCopyCue={() => core.setNotice("已复制台词")}
              onActiveTextChange={setActiveSubText}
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
        contextMenuOpen={!!contextMenu}
        onCloseEpisodeDrawer={() => core.setEpisodeDrawerOpen(false)}
        closeAllMenus={core.closeAllMenus}
        onCloseContextMenu={() => setContextMenu(null)}
        onOpenContextMenu={pos => { core.closeAllMenus(); setContextMenu(pos); }}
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

      <PcVolumeHud
        show={audioBoost.hudOpen}
        volume={audioBoost.effectiveVolume}
        muted={core.muted}
      />

      <PcStatsOverlay
        open={statsOpen}
        onClose={() => setStatsOpen(false)}
        videoRef={core.ref}
        clock={core.clock}
        source={core.source}
        cloudInfo={core.cloudInfo}
        abrHeight={core.abrHeight}
        fitMode={core.fitMode}
        speed={core.speed}
        effectiveVolume={audioBoost.effectiveVolume}
      />

      <PcContextMenu
        pos={contextMenu}
        containerWidth={core.root.current?.clientWidth || window.innerWidth}
        containerHeight={core.root.current?.clientHeight || window.innerHeight}
        time={core.time}
        fitMode={core.fitMode}
        mirrored={core.mirrored}
        statsOpen={statsOpen}
        activeSubtitleText={activeSubText}
        primaryPlayer={!space.incognito ? core.players[0] : undefined}
        canMinimize={canMinimize}
        onClose={() => setContextMenu(null)}
        onCopyFrame={() => core.captureScreenshot("clipboard")}
        onDownloadFrame={() => core.captureScreenshot("download")}
        onCopyTimestamp={() => {
          const stamp = formatClock(core.time);
          void navigator.clipboard?.writeText(stamp).then(
            () => core.setNotice(`已复制时间点 ${stamp}`),
            () => core.setNotice(`时间点 ${stamp}`),
          );
        }}
        onCopySubtitle={() => {
          if (!activeSubText) return;
          void navigator.clipboard?.writeText(activeSubText).then(
            () => core.setNotice("已复制台词"),
            () => core.setNotice("已复制台词"),
          );
        }}
        onToggleFit={core.toggleFit}
        onToggleMirror={() => core.setMirrored(m => !m)}
        onMinimize={canMinimize ? handleMinimize : undefined}
        onToggleStats={() => setStatsOpen(v => !v)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
      />

      <PcShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />

      <PcTransportBar
        core={core}
        space={space}
        props={props}
        isNarrow={isNarrow}
        allowHover={allowHover}
        effectiveVolume={audioBoost.effectiveVolume}
        shortcutsOpen={shortcutsOpen}
        onChangePcVolume={audioBoost.setPcVolume}
        onTogglePcMute={audioBoost.togglePcMute}
        onToggleShortcuts={() => setShortcutsOpen(v => !v)}
        onMinimize={canMinimize ? handleMinimize : undefined}
        onToggleFullscreen={toggleFullscreen}
      />
    </div>
  );
}
