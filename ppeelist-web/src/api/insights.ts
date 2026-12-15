import { get } from "../lib/api";

export interface InsightCountStat {
  name: string;
  count: number;
}

export interface InsightStalledItem {
  key: string;
  kind: "movie" | "tv";
  id: number;
  title: string;
  year?: number;
  poster?: string;
  play_path: string;
  dir_path: string;
  progress_pct: number;
  position_sec: number;
  duration_sec: number;
  last_at: number;
}

export interface InsightVersionCopy {
  path: string;
  dir: string;
  name: string;
  file?: boolean;
  size: number;
  tags?: string[];
  score: number;
  recommended_keep?: boolean;
}

export interface InsightVersionGroup {
  key: string;
  kind: "movie" | "tv";
  id: number;
  title: string;
  year?: number;
  season?: number;
  poster?: string;
  reclaimable_bytes: number;
  copies: InsightVersionCopy[];
}

export interface InsightLargestTitle {
  key: string;
  kind: "movie" | "tv";
  id: number;
  title: string;
  year?: number;
  poster?: string;
  path: string;
  size: number;
}

export interface LibraryInsightsResponse {
  footprint: {
    total_hours: number;
    month_completed: number;
    year_completed: number;
    movies_completed: number;
    episodes_completed: number;
    top_genres: InsightCountStat[];
    top_studios: InsightCountStat[];
    stalled: InsightStalledItem[];
  };
  storage: {
    total_indexed_bytes: number;
    movie_bytes: number;
    tv_bytes: number;
    uhd_count: number;
    reclaimable_bytes: number;
    multi_version_count: number;
    version_groups: InsightVersionGroup[];
    largest_titles: InsightLargestTitle[];
  };
}

export const libraryInsights = {
  get: () => get<LibraryInsightsResponse>("/ppeelist/library/insights"),
};
