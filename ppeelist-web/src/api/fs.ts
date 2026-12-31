import { get, post } from "../lib/api";
import type { FsGet, FsList, Obj, Page, SearchNode } from "../lib/types";

export function listDir(path: string, password = "", refresh = false, signal?: AbortSignal): Promise<FsList> {
  return post<FsList>("/fs/list", { path, password, page: 1, per_page: 0, refresh }, undefined, signal);
}

export function getObj(path: string, password = "", signal?: AbortSignal): Promise<FsGet> {
  return post<FsGet>("/fs/get", { path, password }, undefined, signal);
}

export function dirs(path: string, password = "", forceRoot = false): Promise<Pick<Obj, "name" | "modified">[] | null> {
  return post("/fs/dirs", { path, password, force_root: forceRoot });
}

export const mkdir = (path: string) => post<null>("/fs/mkdir", { path });
export const rename = (path: string, name: string, overwrite = false) => post<null>("/fs/rename", { path, name, overwrite });
export const remove = (dir: string, names: string[], signal?: AbortSignal) => post<null>("/fs/remove", { dir, names }, undefined, signal);

export interface TransferOptions { overwrite?: boolean; skip_existing?: boolean; merge?: boolean; receipt_version?: 1 }

export function move(srcDir: string, dstDir: string, names: string[], options: TransferOptions = {}, signal?: AbortSignal): Promise<unknown> {
  return post("/fs/move", { src_dir: srcDir, dst_dir: dstDir, names, ...options }, undefined, signal);
}

export function copy(srcDir: string, dstDir: string, names: string[], options: TransferOptions = {}, signal?: AbortSignal): Promise<unknown> {
  return post("/fs/copy", { src_dir: srcDir, dst_dir: dstDir, names, ...options }, undefined, signal);
}

/** A hit of the site's own search: a name in a folder someone has opened, or a TMDB title. */
export interface SiteHit { parent: string; name: string; is_dir: boolean; size?: number; poster?: import("./posters").Poster }

/** Search names and TMDB titles without OpenList's drive index. `folders`: how many folders it knows. */
export const siteSearch = (q: string, limit = 40) => get<{ items: SiteHit[]; folders: number }>("/ppeelist/search", { q, limit });

export function search(parent: string, keywords: string, scope = 0, perPage = 100, password = ""): Promise<Page<SearchNode>> {
  return post("/fs/search", { parent, keywords, scope, page: 1, per_page: perPage, password });
}

export interface OfflineBatchReceipt {
  requested: number;
  accepted: number;
  share_links: number;
  share_items: number;
  tasks: number;
  unconfirmed: number;
  not_attempted: number;
}

export function offlineDownload(path: string, urls: string[], tool: string, deletePolicy: string, receipt = false): Promise<{ shares?: number; receipt?: OfflineBatchReceipt }> {
  return post("/fs/add_offline_download", { path, urls, tool, delete_policy: deletePolicy, ...(receipt ? { receipt } : {}) });
}

/** Tools usable for a destination folder, including the folder's own drive (115, PikPak, …) even without a temporary path. */
export const offlineTools = (path: string) => get<string[]>("/public/offline_download_tools", { path });

/** Offline download built into a drive: files land in the drive directly, nothing passes through the server. */
export const nativeOfflineTools = ["115 Cloud", "115 Open", "123Pan", "123 Open", "PikPak", "Thunder", "ThunderX", "ThunderBrowser", "GuangYaPan"];

export interface ArchiveNode extends Obj { children: ArchiveNode[] | null }
export interface ArchiveMeta {
  comment: string;
  encrypted: boolean;
  content: ArchiveNode[] | null;
  raw_url: string;
  sign: string;
}

export function archiveMeta(path: string, password: string, archivePass: string): Promise<ArchiveMeta> {
  return post("/fs/archive/meta", { path, password, archive_pass: archivePass });
}

export function archiveList(path: string, password: string, archivePass: string, innerPath: string): Promise<Page<Obj>> {
  return post("/fs/archive/list", { path, password, archive_pass: archivePass, inner_path: innerPath, page: 1, per_page: 0 });
}

export interface DecompressOptions { archivePass: string; innerPath: string; intoNewDir: boolean; overwrite: boolean }

export function decompress(srcDir: string, dstDir: string, names: string[], options: DecompressOptions): Promise<unknown> {
  return post("/fs/archive/decompress", {
    src_dir: srcDir, dst_dir: dstDir, name: names, archive_pass: options.archivePass, inner_path: options.innerPath,
    cache_full: false, put_into_new_dir: options.intoNewDir, overwrite: options.overwrite,
  });
}

/** A version of a video the drive transcoded itself (115 keeps 4K, 1080P and lower). */
export interface CloudQuality { id: string; name: string; width: number; height: number; bandwidth: number }

export interface CloudSubtitle { id: string; title: string; lang?: string; format: "ass" | "srt" | "vtt" }

import type { ChapterMark } from "./segments";

export interface EmbeddedSubStream {
  index: number;
  codec: string;
  lang?: string;
  title?: string;
  label: string;
  bitmap: boolean;
  format?: "ass" | "srt" | "vtt";
  extractable: boolean;
}

export interface VideoStoryboardTile {
  idx: number;
  at: number;
  col: number;
  row: number;
}

export interface VideoStoryboard {
  ready: boolean;
  partial?: boolean;
  pending: boolean;
  dur?: number;
  cols?: number;
  rows?: number;
  tile_w?: number;
  tile_h?: number;
  sprite_url?: string;
  frames: VideoStoryboardTile[];
}

/** The drive's transcodes of a video, and a ticket for /ppeelist/hls. Empty when there are none. */
export interface CloudVideo {
  qualities: CloudQuality[];
  ticket?: string;
  reason?: string;
  private?: boolean;
  subtitles?: CloudSubtitle[];
  storyboard?: VideoStoryboard;
}

export function cloudVideo(path: string, password: string, prewarm?: boolean, quality?: string, signal?: AbortSignal): Promise<CloudVideo> {
  const endpoint = prewarm ? "/ppeelist/video?prewarm=1" : "/ppeelist/video";
  return post<CloudVideo>(endpoint, { path, password, lazy: true, ...(prewarm ? { prewarm: true } : {}), ...(quality ? { quality } : {}) }, undefined, signal);
}

export function cloudVideoInShare(share: string, sharePwd: string, path: string, signal?: AbortSignal): Promise<CloudVideo> {
  return post<CloudVideo>("/ppeelist/video", { share, share_pwd: sharePwd, path }, undefined, signal);
}

export function cloudTracks(ticket:string,signal:AbortSignal){return get<{subtitles:CloudSubtitle[]|null}>("/ppeelist/video/cloud-subs",{ticket},signal);}

export function videoStreams(ticket: string, signal?: AbortSignal): Promise<{ streams: EmbeddedSubStream[]; chapters?: ChapterMark[] }> {
  return get<{ streams: EmbeddedSubStream[]; chapters?: ChapterMark[] }>("/ppeelist/video/streams", { ticket }, signal);
}

export function videoStoryboard(ticket: string, signal?: AbortSignal): Promise<VideoStoryboard> {
  return get<VideoStoryboard>("/ppeelist/video/storyboard", { ticket }, signal);
}
