import { create } from "zustand";

export interface MiniReturn {
  time: number;
  paused: boolean;
  muted: boolean;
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
