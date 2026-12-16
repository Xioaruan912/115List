import type { LibraryItem } from "../../api/posters";
import type { SeriesEpisode } from "../../api/series";

export interface CollectionTarget {
  kind: "collection";
  name: string;
  dir?: string;
  members: LibraryItem[];
}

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
