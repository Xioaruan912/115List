import { create } from "zustand";

export interface AudioTrack {
  dir: string;
  name: string;
  src: string;
}

interface AudioState {
  track: AudioTrack | null;
  playing: boolean;
  startTime: number;
  play: (track: AudioTrack, startTime?: number) => void;
  setPlaying: (playing: boolean) => void;
  stop: () => void;
}

export const useAudio = create<AudioState>(set => ({
  track: null,
  playing: false,
  startTime: 0,
  play: (track, startTime = 0) => set({ track, playing: true, startTime }),
  setPlaying: playing => set({ playing }),
  stop: () => set({ track: null, playing: false, startTime: 0 }),
}));
