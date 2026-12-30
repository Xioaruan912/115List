import {
  ArrowClockwiseIcon, ArrowCounterClockwiseIcon, BookmarkSimpleIcon, CornersInIcon, CornersOutIcon, LockSimpleIcon, MoonIcon, PauseIcon, PictureInPictureIcon, PlayIcon, ScreencastIcon, SkipForwardIcon,
} from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { DanmakuMenu } from "../../../components/Danmaku";
import { Scrubber } from "../../../components/Scrubber";
import { SubtitleMenu } from "../../../components/Subtitles";
import { spring } from "../../../lib/motion";
import { formatClock } from "../../../lib/progress";
import { QualityMenuControl, SpeedMenuControl, ToolsMenuControl } from "../../shared/Menus";
import { IconButton } from "../../shared/Overlays";
import type { MediaCore } from "../../shared/useMediaCore";
import { bestCloud, buildScrubberSegments } from "../../shared/useMediaCore";
import type { TouchBrightnessController } from "../../shared/useTouchBrightness";
import type { SpaceAdapter, VideoPlayerProps } from "../../shared/types";

/**
 * Phone Transport Bar:
 * - Supports both portrait (BottomSheetPortal drawers) and 90°-rotated landscape (`100cqh`-bounded popovers)
 * - Compact DanmakuMenu composer
 * - Single Fullscreen / Landscape toggle button
 * - ToolsMenu includes gesture brightness toggle + reset
 */
export function PhoneTransportBar({
  core,controls,
  space,
  props,
  cssLandscape,
  isPortraitSheet,
  touchBrightness,
  onExitRotatedForSubtitleSearch,
  onToggleFullscreen,
}: {
  core: MediaCore;
  controls?: {bar:React.ReactNode;more:boolean};
  space: SpaceAdapter;
  props: VideoPlayerProps;
  cssLandscape: boolean;
  isPortraitSheet: boolean;
  touchBrightness: TouchBrightnessController;
  onExitRotatedForSubtitleSearch: () => void;
  onToggleFullscreen: () => void;
}) {
  if (core.phase === "failed" || core.phase === "blocked" || core.locked) return null;

  const isPortraitViewport = typeof window !== "undefined" && window.innerHeight > window.innerWidth;
  const isFullscreenActive = core.fullscreen || cssLandscape || (!isPortraitViewport && !!props.webFullscreen);
  const segments = buildScrubberSegments(core, space, props);

  return (
    <motion.div
      onPointerDown={() => props.onUserActivity?.()}
      onFocus={e => core.setKeyFocus(e.target.matches(":focus-visible"))}
      onBlur={() => core.setKeyFocus(false)}
      ref={core.dock}
      data-landscape={cssLandscape || undefined}
      data-visible={core.visible}
      className={`transport-dock pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/92 via-black/55 to-transparent pt-10 ${core.anyOverlayOpen ? "z-[5]" : "z-[2]"} ${cssLandscape ? "pb-3 pl-[max(1rem,env(safe-area-inset-top))] pr-[max(1rem,env(safe-area-inset-bottom))]" : "px-2.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:px-4"}`}
      initial={false}
      animate={{ opacity: core.visible ? 1 : 0, y: core.visible ? 0 : 12 }}
      transition={spring.snappy}
    >
      <div style={{ pointerEvents: core.visible ? "auto" : "none" }}>
        {controls?controls.bar:space.renderTopQueueBar?.({
          closeAllMenus: core.closeAllMenus,
          pauseVideo: () => core.ref.current?.pause(),
          openQueue: () => core.setQueueOpen(true),
        })}
        {!controls && core.duration > 0 && (
          <div className="transport-status pointer-events-none hidden items-center justify-between gap-3 text-[13px] text-white/75">
            <span className="truncate">{core.size ? core.size.replace("×", " × ") : "视频"}{core.speed !== 1 && " · " + core.speed + "×"}</span>
            <span className="shrink-0 tabular">{Math.min(100, Math.floor(core.time / core.duration * 100))}%</span>
          </div>
        )}
        <Scrubber
          video={core.ref.current}
          time={core.time}
          duration={core.duration}
          buffered={core.buffered}
          bookmarks={space.bookmarks}
          segments={segments}
          highlightRanges={core.highlightRanges}
          previewFrames={core.previewFrames}
          heatmap={space.danmaku?.enabled ? space.danmaku.heatmap : null}
          highEnergy={space.danmaku?.highEnergy}
          loopRange={core.loopRange}
          rotated={cssLandscape}
          onScrub={core.setScrubbing}
          onPreview={core.setScrubPreview}
          onSeek={core.seekTo}
        />
        <div style={controls?{flexWrap:"wrap"}:undefined} className="transport-line flex flex-wrap items-center gap-0.5 text-white sm:flex-nowrap sm:gap-1">
          <div style={controls?{flex:"0 1 auto",gap:0}:undefined} className="transport-play flex items-center gap-0.5">
            <IconButton label={core.playing ? "暂停" : "播放"} active={!core.playing} onClick={core.toggle}>
              <AnimatePresence mode="popLayout" initial={false}>
                <motion.span key={core.playing ? "pause" : "play"} initial={{ scale: 0.4, opacity: 0, rotate: -40 }} animate={{ scale: 1, opacity: 1, rotate: 0 }} exit={{ scale: 0.4, opacity: 0 }} transition={spring.pop}>
                  {core.playing ? <PauseIcon size={19} weight="fill" /> : <PlayIcon size={19} weight="fill" />}
                </motion.span>
              </AnimatePresence>
            </IconButton>
            {space.next && (
              <span
                className="transport-next"
                title={`下一集：${space.next.title}${core.nextPrewarmState === "ready" ? "（已预热）" : ""}`}
                onFocus={core.prewarmNextOnIntent}
              >
                <IconButton label="下一集" onClick={core.playNext}><SkipForwardIcon size={19} weight="fill" /></IconButton>
              </span>
            )}
            <IconButton label="后退 10 秒" onClick={() => core.seekBy(-10)}>
              <ArrowCounterClockwiseIcon size={23} /><span className="absolute mt-0.5 text-[9px] font-semibold">10</span>
            </IconButton>
            <IconButton label="前进 10 秒" onClick={() => core.seekBy(10)}>
              <ArrowClockwiseIcon size={23} /><span className="absolute mt-0.5 text-[9px] font-semibold">10</span>
            </IconButton>
          </div>

          <button type="button" className="transport-clock inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap px-2 font-mono text-[12.5px] text-white tabular"
            title={core.remaining ? "显示总时长" : "显示剩余时间"} aria-label={core.remaining ? "显示总时长" : "显示剩余时间"} onClick={() => core.setRemaining(v => !v)}>
            {formatClock(core.time)}
            <span className="text-white/45">/</span>
            <motion.span key={String(core.remaining)} initial={{ opacity: .3, y: 4 }} animate={{ opacity: 1, y: 0 }}
              className="text-white/75">{!core.duration ? "--:--" : core.remaining ? "−" + formatClock(Math.max(0, core.duration - core.time) / core.speed) : formatClock(core.duration)}</motion.span>
          </button>

          {core.sleepMode !== "off" && !cssLandscape && (
            <span className="ml-1 hidden items-center gap-1 rounded-full bg-white/10 px-2 py-0.5 font-mono text-[11px] text-accent tabular md:inline-flex">
              <MoonIcon size={11} weight="fill" />
              {core.sleepMode === "episode" ? "本集完" : formatClock(core.sleepRemain)}
            </span>
          )}

          <span className="transport-space flex-1" />

          {controls && <IconButton label={isFullscreenActive ? "退出全屏" : "全屏"} onClick={onToggleFullscreen}>{isFullscreenActive ? <CornersInIcon size={19}/> : <CornersOutIcon size={19}/>}</IconButton>}
          {(!controls || controls.more) && <>
          {controls && <span aria-hidden className="basis-full"/>}
          {space.danmaku && (
            <DanmakuMenu
              open={core.danmakuMenu}
              onOpen={open => { if (open) core.closeAllMenus(); core.setDanmakuMenu(open); }}
              prefs={space.danmaku.prefs}
              onPrefs={space.danmaku.onPrefs}
              delay={space.danmaku.delay}
              onDelay={space.danmaku.onDelay}
              count={space.danmaku.rawCount ?? space.danmaku.comments.length}
              matched={space.danmaku.matched}
              privateMode={space.danmaku.privateMode}
              loading={space.danmaku.loading}
              mobileSheet={isPortraitSheet}
              horrorMode={space.danmaku.horrorMode}
              highEnergyCount={space.danmaku.allHighEnergyCount ?? space.danmaku.highEnergy?.length ?? 0}
              onSearch={space.danmaku.onSearch}
              onSelectEpisode={space.danmaku.onSelectEpisode}
              onImportLocal={space.danmaku.onImportLocal}
            />
          )}

          {props.playlist && props.playlist.items.length > 1 && (
            <motion.button type="button" whileTap={{ scale: 0.92 }}
              aria-label="选集"
              aria-expanded={core.episodeDrawerOpen}
              onClick={() => { core.closeAllMenus(); core.setEpisodeDrawerOpen(v => !v); }}
              className={`flex h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 text-[12.5px] font-medium transition-colors sm:touch:h-11 ${core.episodeDrawerOpen ? "bg-accent text-accent-ink" : "text-white hover:bg-white/12"}`}>
              选集
            </motion.button>
          )}

          <QualityMenuControl
            cloudInfo={core.cloudInfo}
            source={core.source}
            abrHeight={core.abrHeight}
            size={core.size}
            open={core.qualityMenu}
            mobileSheet={isPortraitSheet}
            allowHover={false}
            onOpenHover={() => undefined}
            onCloseHover={() => undefined}
            onToggleOpen={() => { const nextOpen = !core.qualityMenu; core.closeAllMenus(); core.setQualityMenu(nextOpen); }}
            onClose={() => core.setQualityMenu(false)}
            onSwitchTo={nextSrc => core.switchTo(nextSrc)}
            bestCloudFn={bestCloud}
          />

          <SpeedMenuControl
            speed={core.speed}
            open={core.speedMenu}
            mobileSheet={isPortraitSheet}
            allowHover={false}
            onOpenHover={() => undefined}
            onCloseHover={() => undefined}
            onToggleOpen={() => { const nextOpen = !core.speedMenu; core.closeAllMenus(); core.setSpeedMenu(nextOpen); }}
            onClose={() => core.setSpeedMenu(false)}
            onApplySpeed={core.applySpeed}
          />

          <SubtitleMenu
            tracks={core.tracks}
            current={core.track}
            localName={core.localSub?.track.name}
            savingLocal={core.savingLocalSub}
            delay={core.subDelay}
            style={core.subStyle}
            mobileSheet={isPortraitSheet}
            open={core.subMenu}
            onOpen={open => { if (open) core.closeAllMenus(); core.setSubMenu(open); }}
            onPick={chosen => {
              core.setLocalSub(null);
              core.setTrackName(chosen?.name ?? null);
              if (space.rememberTrack) {
                import("../../../lib/subtitles").then(m => {
                  m.setSubtitlesOff(!chosen);
                  if (chosen) m.rememberSubtitleTrack(props.path, chosen.name);
                });
              }
              core.setSubMenu(false);
            }}
            onDelay={nextDelay => core.setSubDelay(space.saveSubDelayPref(props.path, nextDelay))}
            onStyle={core.updateSubStyle}
            onPickLocal={core.onPickLocalSub}
            onSaveLocal={props.onUploadSubtitle ? () => void core.onSaveLocalSub() : undefined}
            embeddedHint={core.embeddedHint}
            onOpenExternal={core.players[0] ? () => { location.href = core.players[0].href; } : undefined}
            onOpenTranscript={core.track && core.phase === "ready" ? () => { core.setSubMenu(false); core.setTranscriptOpen(true); } : undefined}
            onBakeDelay={props.onUploadSubtitle && core.track && Math.abs(core.subDelay) >= 0.1 ? () => { core.setSubMenu(false); void core.bakeSubtitleDelay(); } : undefined}
            bakingDelay={core.bakingDelay}
            onSearch={props.onSearchSubtitles ? () => {
              core.setSubMenu(false);
              core.ref.current?.pause();
              onExitRotatedForSubtitleSearch();
              if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
              props.onSearchSubtitles?.();
            } : undefined}
          />

          {space.onBookmarkAction && (
            <IconButton label="添加时间点书签" onClick={space.onBookmarkAction} active={space.bookmarks.length > 0}>
              <BookmarkSimpleIcon size={19} weight={space.bookmarks.length > 0 ? "fill" : "regular"} />
            </IconButton>
          )}

          <ToolsMenuControl
            videoRef={core.ref}
            clock={core.clock}
            source={core.source}
            cloudInfo={core.cloudInfo}
            abrHeight={core.abrHeight}
            prepared={core.prepared}
            open={core.toolsMenu}
            mobileSheet={isPortraitSheet}
            showPipInSheet={core.pip && isPortraitSheet}
            pipActive={core.pipActive}
            fitMode={core.fitMode}
            mirrored={core.mirrored}
            sleepMode={core.sleepMode}
            loopRange={core.loopRange}
            outroSecs={core.outroSecs}
            introSecs={core.introSecs}
            duration={core.duration}
            time={core.time}
            hasNext={!!space.next}
            audioTracks={core.audioTracks}
            touchBrightness={touchBrightness}
            onToggleOpen={() => { const nextOpen = !core.toolsMenu; core.closeAllMenus(); core.setToolsMenu(nextOpen); }}
            onClose={() => core.setToolsMenu(false)}
            onSetFitMode={core.setFitModeAndSave}
            onToggleMirrored={() => core.setMirrored(m => !m)}
            onTogglePiP={() => void core.togglePiP()}
            onScreenshot={core.captureScreenshot}
            onSwitchAudioTrack={core.switchAudioTrack}
            onSetLoopRange={core.setLoopRange}
            onApplySleep={core.applySleep}
            onUpdateIntroSecs={core.updateIntroSecs}
            onUpdateOutroSecs={core.updateOutroSecs}
            onSeekTo={core.seekTo}
            onNotice={core.setNotice}
            canSkipIntro={core.canSkipIntro}
            segments={core.segments}
            autoSkipIntro={core.autoSkipIntro}
            onToggleAutoSkipIntro={core.toggleAutoSkipIntro}
            canMarkSegment={core.canMarkSegment}
            onMarkSegment={kind => void core.markSegmentNow(kind)}
            prewarmNext={core.prewarmNext}
            nextPrewarmState={core.nextPrewarmState}
            onTogglePrewarmNext={core.togglePrewarmNext}
            onManualPrewarmNext={core.manualPrewarmNext}
          />

          {core.cast.available && (
            <IconButton label="投屏" onClick={() => void core.cast.cast().catch((error: unknown) => {
              if (error instanceof DOMException && error.name === "NotSupportedError") core.setNotice(core.source?.kind === "cloud" ? "云端转码不能投屏，切到原画再试" : "这个视频不能投屏");
              else if (!(error instanceof DOMException && error.name === "NotAllowedError")) core.setNotice("没有投屏成功");
            })}><ScreencastIcon size={19} /></IconButton>
          )}

          {core.pip && cssLandscape && (
            <IconButton label={core.pipActive ? "退出画中画" : "画中画"} active={core.pipActive} onClick={() => void core.togglePiP()}>
              <PictureInPictureIcon size={19} />
            </IconButton>
          )}

          <IconButton label="锁定屏幕防误触" onClick={() => { core.closeAllMenus(); core.setLocked(true); core.flashLockHint(1800); }}>
            <LockSimpleIcon size={18} />
          </IconButton>

          </>}
          {!controls && <IconButton label={isFullscreenActive ? "退出全屏" : "全屏"} onClick={onToggleFullscreen}>
            {isFullscreenActive ? <CornersInIcon size={19} /> : <CornersOutIcon size={19} />}
          </IconButton>}
        </div>
      </div>
    </motion.div>
  );
}
