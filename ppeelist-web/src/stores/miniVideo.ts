import { create } from "zustand";
import type { DanmakuComment, DanmakuMatch, HighEnergyMarker } from "../api/danmaku";
import type { CloudVideo } from "../api/fs";
import type { SubtitleStyle } from "../lib/playerPrefs";
import type { SubtitleTrack } from "../lib/subtitles";

export interface MiniDanmakuSnapshot {
  loaded: boolean;
  comments: DanmakuComment[];
  matched: DanmakuMatch | null;
  horrorMode: boolean;
  highEnergy: HighEnergyMarker[];
}

export interface MiniReturn {
  time: number;
  paused: boolean;
  muted: boolean;
  localSub?: { track: SubtitleTrack; content: string } | null;
}

export interface MiniVideoItem {
  paused: boolean;
  dir: string;
  name: string;
  path: string;
  title: string;
  src: string;
  fallback: string;
  activeUrl: string;
  isHls: boolean;
  password: string;
  cloudCapable: boolean;
  thumb: string;
  startTime: number;
  volume: number;
  muted: boolean;
  speed: number;
  qualityPref?: string;
  cloudInfo?: CloudVideo | null;
  subtitles?: { tracks: SubtitleTrack[]; urlOf: (name: string) => string };
  trackName?: string | null;
  localSub?: { track: SubtitleTrack; content: string } | null;
  subDelay?: number;
  subStyle?: SubtitleStyle;
  sidecarXmlUrl?: string;
  danmakuSnapshot?: MiniDanmakuSnapshot | null;
  danmakuDelay?: number;
  nextPrewarm?: {
    key: string;
    prewarm: (signal?: AbortSignal, qualityPref?: string, provenHealthy?: boolean) => Promise<boolean | void> | void;
  };
}

interface MiniVideoState {
  item: MiniVideoItem | null;
  start: (item: MiniVideoItem) => void;
  stop: () => void;
}

export const useMiniVideo = create<MiniVideoState>(set => ({
  item: null,
  start: item => set({ item }),
  stop: () => set({ item: null }),
}));
