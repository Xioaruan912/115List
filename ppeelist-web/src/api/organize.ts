import { get, post } from "../lib/api";

/** Folders waiting to be organized (made by 找资源, not yet through 按 TMDB 整理命名), kept on the server. */
export const organize = {
  /** names: waiting in dir; done: organized (by 按 TMDB 整理命名 or by hand); self: dir's own state. */
  pending: (dir: string) =>
    get<{ names: string[]; done: string[]; self: "" | "pending" | "done" }>("/ppeelist/organize", { dir }),
  /** pending true: waiting; false: organized. */
  mark: (paths: string[], pending: boolean) => post<null>("/ppeelist/organize", { paths, pending }),
  /**
   * What the server's organizer did lately with downloads 找资源 made (shown paths, newest first),
   * and what it is doing now (active).
   */
  recent: () =>
    get<{
      items: AutoNote[];
      active: { path: string; state: AutoState }[];
      removed?: { path: string; size: number; at: string }[];
    }>("/ppeelist/organize/recent"),
  /** What 按 TMDB 整理命名 would call each (same rules as the server's planner): "" unknown to TMDB, "~" a series' episode. */
  check: (dir: string, folders: string[], files: string[]) =>
    post<{ wants: Record<string, string> }>("/ppeelist/organize/check", { dir, folders, files }),
};

export type AutoState = "identifying" | "verifying" | "queued" | "downloading" | "waiting" | "organizing";

export interface AutoNote {
  path: string;
  at: string;
  done: boolean;
  /** giveup: the download never finished and the organizer let it go. */
  retry_at?: string;
  report?: {
    videos: number;
    bytes: number;
    episodes: number;
    versions: number;
    sidecars: number;
    extras: number;
    gaps?: string[];
    aired?: number;
    missing?: number;
    missing_labels?: string[];
    copies?: number;
    changes: number;
    verified: boolean;
  };
  why?: "missing" | "person" | "error" | "giveup";
  batch?: string;
  /** Why a person has to look; folder: where, below path. */
  need?: string;
  folder?: string;
}

/** What the organizer is doing, as a sentence. */
export const AUTO_STATE: Record<AutoState, string> = {
  queued: "等待整理",
  identifying: "识别影片与季集",
  verifying: "核对文件和集数",
  downloading: "正在下载。下载完成后会马上自动整理，不用在这里等。",
  waiting: "下载完了，正在等文件全部出现在网盘里，随后自动整理。",
  organizing: "正在自动整理：改名、删广告、拆掉多余的一层文件夹。",
};

/** Why the organizer left a folder to a person. */
export function needText(note: AutoNote): string {
  if (note.why === "giveup") return "等待文件超时";
  if (note.why === "missing") return "源目录已不存在";
  if (note.need === "network") return "网络异常，稍后自动重试";
  if (note.need === "limit") return "网盘限流，稍后自动重试";
  if (note.why === "error") return "整理时出错了，可以打开「整理」再试一次";
  const what: Record<string, string> = {
    integrity: "整理前后文件不一致，已暂停",
    verify: "目录仍在变化，需要复查",
    locked: "目录受保护",
    confirm: "需确认影片或目录归属",
    "no-match": "没认出这是哪部片或哪部剧",
    "pick-season": "要你选这是第几季",
    season: "要你选这是第几季",
    "no-episode": "有视频认不出是第几集",
    version: "同一部（同一集）有几个版本，要你选留哪个",
    several: "一个文件夹里有好几部，要你确认",
    unknown: "有视频认不出是哪部",
    exists: "已经有同名的文件夹，需要手动合并",
  };
  const text = what[note.need ?? ""] ?? "有拿不准的地方";
  return note.folder ? `${text}（${note.folder.replace(/^\//, "")}）` : text;
}
