import type { LibraryItem } from "../../api/posters";
import type { SeriesEpisode } from "../../api/series";

export interface CollectionTarget {
  kind: "collection";
  name: string;
  dir?: string;
  members: LibraryItem[];
}

export interface FranchisePart {
  id: number;
  kind?: "movie" | "tv";
  title: string;
  year?: number;
  release?: string;
  poster?: string;
  rating?: number;
  released?: boolean;
  ownedItem?: LibraryItem;
  current?: boolean;
}

export interface DetailMovieContext {
  collectionName?: string;
  franchiseParts?: FranchisePart[];
  isBdmvStream?: boolean;
  onSwitchItem?: (item: LibraryItem) => void;
  onFindTitle?: (title: string) => void;
  onOpenExternal?: () => void;
  onPlayAtTime?: (file: string, timeSec: number) => void;
  onPlayProportional?: (file: string, ratio: number, fallbackTimeSec: number) => void;
}

export interface DetailProps {
  format: "movie" | "tv";
  dir: string;
  files: string[];
  videos: { name: string; size: number }[];
  rawEntries?: readonly { name: string; is_dir: boolean; size: number; type?: number }[];
  current?: string;
  episodes: SeriesEpisode[];
  backdrop?: string;
  onSelect: (path: string) => void;
  onPlay: (file: string) => void;
  canFind: boolean;
  onFind: (number: number) => void;
  movieContext?: DetailMovieContext;
}
