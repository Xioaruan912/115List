import { post } from "../lib/api";

export interface SegmentRange {
  start: number;
  end: number;
  source?: string;
  confidence?: number;
  label?: string;
}

export interface ChapterMark {
  start: number;
  end: number;
  title?: string;
  kind?: string;
}

export interface MediaSegments {
  intro?: SegmentRange | null;
  recap?: SegmentRange | null;
  outro?: SegmentRange | null;
  preview?: SegmentRange | null;
  chapters?: ChapterMark[];
  duration?: number;
  episodic?: boolean;
  private?: boolean;
}

export function fetchVideoSegments(
  params: {
    path: string;
    password?: string;
    share?: string;
    share_pwd?: string;
    ticket?: string;
    duration?: number;
  },
  signal?: AbortSignal,
): Promise<MediaSegments> {
  return post<MediaSegments>("/ppeelist/video/segments", params, undefined, signal);
}

export function markVideoSegment(params: {
  path: string;
  kind: "intro" | "outro" | "clear";
  start?: number;
  end?: number;
  remain?: number;
  duration?: number;
}): Promise<MediaSegments> {
  return post<MediaSegments>("/ppeelist/video/segments/mark", params);
}
