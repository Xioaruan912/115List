import { get, post } from "../lib/api";
import type { DriverInfo, Meta, Page, RecycleItem, SettingItem, Storage, TaskInfo, TgvioStats, User } from "../lib/types";

export const storages = {
  list: () => get<Page<Storage>>("/admin/storage/list", { page: 1, per_page: 0 }),
  get: (id: number) => get<Storage>("/admin/storage/get", { id }),
  create: (storage: Partial<Storage>) => post<{ id: number }>("/admin/storage/create", storage),
  update: (storage: Partial<Storage>) => post<null>("/admin/storage/update", storage),
  remove: (id: number) => post<null>("/admin/storage/delete", undefined, { id }),
  enable: (id: number) => post<null>("/admin/storage/enable", undefined, { id }),
  disable: (id: number) => post<null>("/admin/storage/disable", undefined, { id }),
  reloadAll: () => post<null>("/admin/storage/load_all"),
};

export const drivers = {
  list: () => get<Record<string, DriverInfo>>("/admin/driver/list"),
};

export const users = {
  list: () => get<Page<User>>("/admin/user/list", { page: 1, per_page: 0 }),
  create: (user: Partial<User>) => post<null>("/admin/user/create", user),
  update: (user: Partial<User>) => post<null>("/admin/user/update", user),
  remove: (id: number) => post<null>("/admin/user/delete", undefined, { id }),
  cancel2fa: (id: number) => post<null>("/admin/user/cancel_2fa", undefined, { id }),
};

export const settings = {
  list: (groups: number[]) => get<SettingItem[]>("/admin/setting/list", { groups: groups.join(",") }),
  save: (items: SettingItem[]) => post<null>("/admin/setting/save", items),
  resetToken: () => post<string>("/admin/setting/reset_token"),
};

export const metas = {
  list: () => get<Page<Meta>>("/admin/meta/list", { page: 1, per_page: 0 }),
  create: (meta: Partial<Meta>) => post<null>("/admin/meta/create", meta),
  update: (meta: Partial<Meta>) => post<null>("/admin/meta/update", meta),
  remove: (id: number) => post<null>("/admin/meta/delete", undefined, { id }),
};

export const TASK_TYPES = [
  ["upload", "上传"],
  ["copy", "复制"],
  ["move", "移动"],
  ["offline_download", "离线下载"],
  ["offline_download_transfer", "离线转存"],
  ["decompress", "解压"],
  ["decompress_upload", "解压上传"],
] as const;

export type TaskType = typeof TASK_TYPES[number][0];

/** 115 keeps finished/failed cloud download records and refuses the same link again. */
export const offlineClean = (all = false) =>
  post<{ removed: number; drives: number; failed: number }>("/admin/ppeelist/offline/clean", { all });

export const tasks = {
  undone: (type: TaskType, signal?: AbortSignal) => get<TaskInfo[] | null>(`/task/${type}/undone`, undefined, signal),
  done: (type: TaskType, signal?: AbortSignal) => get<TaskInfo[] | null>(`/task/${type}/done`, undefined, signal),
  cancel: (type: TaskType, tid: string) => post<null>(`/task/${type}/cancel`, undefined, { tid }),
  remove: (type: TaskType, tid: string) => post<null>(`/task/${type}/delete`, undefined, { tid }),
  retry: (type: TaskType, tid: string) => post<null>(`/task/${type}/retry`, undefined, { tid }),
  clearDone: (type: TaskType) => post<null>(`/task/${type}/clear_done`),
  clearSucceeded: (type: TaskType) => post<null>(`/task/${type}/clear_succeeded`),
  retryFailed: (type: TaskType) => post<null>(`/task/${type}/retry_failed`),
};

export interface CacheBucketInfo {
  id: string;
  label: string;
  files: number;
  bytes: number;
  rebuildable: boolean;
}

export interface CacheStatus {
  total_bytes: number;
  total_files: number;
  buckets: CacheBucketInfo[];
  disk?: { total_bytes: number; used_bytes: number; free_bytes: number };
  policy: {
    max_cache_mb: number;
    last_prune_at?: number;
    last_pruned_bytes?: number;
    last_pruned_files?: number;
  };
}

export const tgvio = {
  stats: () => get<TgvioStats>("/ppeelist/stats"),
  recycle: (offset: number, limit: number) => get<{ items: RecycleItem[] | null; page_bytes: number; has_more: boolean }>("/admin/ppeelist/recycle", { offset, limit }),
  /** Admins type folder passwords too, in the web UI only (WebDAV keeps its bypass). */
  folderLock: (enabled?: boolean) => enabled === undefined ? get<{ enabled: boolean }>("/admin/ppeelist/folder_lock") : post<{ enabled: boolean }>("/admin/ppeelist/folder_lock", { enabled }),
  clean: (ids: string[], password = "") => post<unknown>("/admin/ppeelist/recycle/clean", { ids, password }),
  cacheStatus: () => get<CacheStatus>("/admin/ppeelist/cache"),
  cachePrune: (req: { mode: "orphans" | "lru" | "bucket" | "policy"; bucket?: string; max_cache_mb?: number }) =>
    post<{ result: { removed_files: number; freed_bytes: number }; status: CacheStatus }>("/admin/ppeelist/cache/prune", req),
};
