import type { SeriesEpisode } from "../../api/series";

export interface DetailProps {
  format: "movie" | "tv";
  dir: string;
  files: string[];
  videos: { name: string; size: number }[];
  current?: string;
  episodes: SeriesEpisode[];
  backdrop?: string;
  onSelect: (path: string) => void;
  onPlay: (file: string) => void;
  canFind: boolean;
  onFind: (number: number) => void;
}
