import type { ReactNode, RefObject } from "react";
import type { AdultBookmark } from "../../api/adult";
import type { CloudQuality, CloudVideo } from "../../api/fs";
import type { DanmakuAnime, DanmakuComment, DanmakuMatch, HighEnergyMarker } from "../../api/danmaku";
import type { DanmakuHeatmap } from "../../lib/danmaku";
import type { MediaSegments } from "../../api/segments";
import type { DanmakuPrefs, PreviewFrame } from "../../lib/playerPrefs";
import type { SessionMeta } from "../../hooks/useMediaSession";
import type { SubtitleTrack } from "../../lib/subtitles";
import type { NextEpisode } from "../../components/NextUp";

import type { MiniReturn } from "../../stores/miniVideo";

export type VideoPlayerProps = {
  miniReturn?: MiniReturn;
  path: string;
  onLandscapeChange?: (on: boolean) => void;
  onControlsChange?: (shown: boolean) => void;
  onLockedChange?: (locked: boolean) => void;
  onToggleChrome?: () => void;
  /** What the lock screen and notifications show. */
  meta?: SessionMeta;
  /** Subtitle files beside the video and how to read one. */
  subtitles?: { tracks: SubtitleTrack[]; urlOf: (name: string) => string };
  /** The next episode of the folder, offered when this one ends. */
  next?: NextEpisode;
  /** Open the online subtitle search for this video. */
  onSearchSubtitles?: () => void;
  /** Upload a locally picked or calibrated subtitle beside the video on 115; absent on read-only folders. */
  onUploadSubtitle?: (filename: string, content: string, replaceExisting?: boolean) => Promise<string>;
  /** Asks for the drive's own transcodes (115); absent for other storages. */
  cloud?: (signal?: AbortSignal) => Promise<CloudVideo>;
  src: string;
  fallback: string;
  thumb: string;
  /** Whether the surrounding chrome is showing; omit to let the player track activity itself. */
  chrome?: boolean;
  onAspect?: (aspect: number) => void;
  /** Whether the viewer is in browser-window fullscreen (网页全屏). */
  webFullscreen?: boolean;
  onToggleWebFullscreen?: () => void;
  /** Default to rotated landscape on portrait phones (ordinary media library only). */
  defaultLandscape?: boolean;
  onManualPortraitChange?: (manualPortrait: boolean) => void;
  /** Close the outer viewer directly from rotated landscape top bar. */
  onClose?: () => void;
  /** Reset the outer viewer chrome idle timer on control bar interaction. */
  onUserActivity?: () => void;
  /** Sibling video playlist for in-player 选集 drawer. */
  playlist?: {
    items: Array<{ name: string; title: string; size: number }>;
    current: string;
    onSelect: (name: string) => void;
  };
  /** Danmaku context (folder password + optional same-folder .xml file). */
  danmakuContext?: { password?: string; sidecarXmlUrl?: string };
  onDownload: () => void;
  onCopy: () => void;
  /** Stable non-remounting container for OS fullscreen carry-over across episode switches. */
  fullscreenContainerRef?: RefObject<HTMLElement | null>;
  /** Minimize current PC playback into the floating in-page mini-player. */
  onMinimize?: (state: {
    startTime: number;
    activeUrl: string;
    paused: boolean;
    isHls: boolean;
    volume: number;
    muted: boolean;
    speed: number;
    qualityPref?: string;
    cloudInfo?: CloudVideo | null;
    trackName?: string | null;
    localSub?: { track: SubtitleTrack; content: string } | null;
    subDelay?: number;
    subStyle?: import("../../lib/playerPrefs").SubtitleStyle;
    danmakuSnapshot?: {
      loaded: boolean;
      comments: DanmakuComment[];
      matched: DanmakuMatch | null;
      horrorMode: boolean;
      highEnergy: HighEnergyMarker[];
    } | null;
    danmakuDelay?: number;
  }) => void;
};

export type Phase = "loading" | "ready" | "blocked" | "failed";
export type SleepMode = "off" | "episode" | 15 | 30 | 60;
export type Source = { kind: "origin" } | { kind: "abr"; seed: CloudQuality } | { kind: "cloud"; quality: CloudQuality };

export interface AudioTrackOption {
  index: number;
  label: string;
  active: boolean;
  kind: "hls" | "native";
}

export interface DanmakuIntegration {
  enabled: boolean;
  prefs: DanmakuPrefs;
  onPrefs: (next: DanmakuPrefs) => void;
  delay: number;
  onDelay: (sec: number) => void;
  comments: DanmakuComment[];
  rawComments?: DanmakuComment[];
  rawCount?: number;
  matched: DanmakuMatch | null;
  loading: boolean;
  heatmap: DanmakuHeatmap | null;
  privateMode: boolean;
  horrorMode?: boolean;
  highEnergy?: HighEnergyMarker[];
  duckMarkers?: HighEnergyMarker[];
  allHighEnergyCount?: number;
  audioLimiterActive?: boolean;
  segments?: MediaSegments | null;
  onSearch: (q: string) => Promise<DanmakuAnime[]>;
  onSelectEpisode: (key: string | string[]) => Promise<void>;
  onImportLocal: (file: File) => void;
}

export interface SpaceAdapter {
  kind: "ordinary" | "private-long";
  prefScope: "long" | "private";
  speedScope: "" | ":private";
  incognito: boolean;
  sensitiveMedia: boolean;
  allowAutoRotatePhone: boolean;
  next?: NextEpisode;
  bookmarks: AdultBookmark[];
  extraPreviewFrames?: PreviewFrame[];
  sessionMeta: SessionMeta;
  danmaku?: DanmakuIntegration;
  bindRuntime?: (rt: { setNotice: (msg: string) => void; getTime: () => number }) => void;
  onCloudInfoChange?: (info: CloudVideo | null | undefined) => void;
  onDurationChange?: (duration: number) => void;
  onToggleDanmakuKey?: () => void;
  onAddBookmarkKey?: () => void;
  onBookmarkAction?: () => void;
  /** Private-space extras: hidden black curtain, queue pill, queue drawer. */
  hiddenOverlay?: boolean;
  renderTopQueueBar?: (args: { closeAllMenus: () => void; pauseVideo: () => void; openQueue: () => void }) => ReactNode;
  renderQueueDrawer?: (args: {
    open: boolean;
    onClose: () => void;
    previewFrames: PreviewFrame[];
    seekTo: (at: number) => void;
    allowBrightnessToggle?: boolean;
    sideGestures?: boolean;
    onToggleSideGestures?: (on: boolean) => void;
  }) => ReactNode;
  /** Progress persistence & resume hooks. */
  readResumeAt: (path: string, duration?: number) => number;
  writeProgress: (path: string, pos: number, dur: number) => void;
  flushOnUnmount: (path: string, pos: number, dur: number) => void;
  /** Subtitle track memory & intro/outro suggestion hooks. */
  rememberTrack: boolean;
  segments?: MediaSegments | null;
  onSubtitleTextLoaded?: (content: string, format: "ass" | "srt" | "vtt") => void;
  onMarkSegment?: (kind: "intro" | "outro" | "clear", start?: number, end?: number, remain?: number, duration?: number) => Promise<void>;
  readIntroOutroSuggestion: (folderKey: string, path: string) => { intro: number; outro: number } | null;
  recordSkipSample: (folderKey: string, kind: "intro" | "outro", path: string, seconds: number) => void;
  recordSkipSpan?: (folderKey: string, path: string, spanSeconds: number) => void;
  saveIntroSecsPref: (folderKey: string, nextVal: number) => number;
  saveOutroSecsPref: (folderKey: string, nextVal: number) => number;
  saveSubDelayPref: (path: string, delay: number) => number;
  clearSubDelayPref: (path: string, folderKey: string) => number;
}
