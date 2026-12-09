import * as fs from "../api/fs";
import { refreshCover } from "../hooks/useCover";
import { dirKey, fetchDir } from "../hooks/useDir";
import { toast, useToasts } from "../stores/toast";
import { useUi } from "../stores/ui";
import * as flip from "./flip";
import { absolute, copyText, downloadUrl } from "./links";
import { ApiError, getProfileHeaders, getToken } from "./api";
import { isCrossMoveRefused, isDestinationCheckRefused, reason } from "./errors";
import { checkRemovedNames, deleteSummary, readTransferReceipt, transferSummary, type DeleteResult, type TransferResult } from "./operationResults";
import { saveTransferReceipt } from "./transferReceiptHistory";
import { maySaveTransferReceipt, transferReceiptScope } from "./transferReceiptScope";
import { join } from "./path";
import { queryClient } from "./query";
import type { FsList, Obj } from "./types";

/** Re-read a directory from the drive (not the server cache) and update every view of it. */
export async function reload(dir: string, hard = true, announce = false, observer?: { current: () => boolean; onRead?: (list: FsList) => void }): Promise<void> {
  try {
    const data = await fetchDir(dir, hard);
    if (observer && !observer.current()) return;
    queryClient.setQueryData(dirKey(dir), data);
    refreshCover(dir, data);
    observer?.onRead?.(data);
    if (announce) toast.success("已重新读取", `${(data.content ?? []).length} 项，和网盘一致`);
  } catch (error) {
    if (observer && !observer.current()) return;
    if (announce) toast.error("没有读到最新内容", error);
    await queryClient.invalidateQueries({ queryKey: dirKey(dir) });
  }
}

/** Apply a local change at once so the grid animates without waiting for a reload. */
function patchDir(dir: string, change: (items: Obj[]) => Obj[]): void {
  queryClient.setQueryData<FsList>(dirKey(dir), data => data ? { ...data, content: change(data.content ?? []) } : data);
}

export async function mkdir(dir: string, name: string): Promise<boolean> {
  try {
    await fs.mkdir(join(dir, name));
    const now = new Date().toISOString();
    flip.capture();
    patchDir(dir, items => [...items, { name, is_dir: true, size: 0, modified: now, created: now, sign: "", thumb: "", type: 1, hashinfo: "" }]);
    toast.success("已新建文件夹", name);
    void reload(dir, false);
    return true;
  } catch (error) {
    toast.error("新建失败", error);
    return false;
  }
}

export async function rename(dir: string, obj: Obj, name: string): Promise<boolean> {
  try {
    await fs.rename(join(dir, obj.name), name);
    flip.capture();
    patchDir(dir, items => items.map(item => item.name === obj.name ? { ...item, name } : item));
    useUi.getState().clearSelection();
    toast.success("已重命名", name);
    void reload(dir, false);
    return true;
  } catch (error) {
    toast.error("重命名失败", error);
    return false;
  }
}

const operationIdentity = () => JSON.stringify([getToken(), getProfileHeaders()]);

function rejectedBeforeWrite(error: unknown): boolean {
  // These envelope codes in the file handlers are request/auth/preflight rejects.
  return error instanceof ApiError && [400, 401, 403, 423].includes(error.code);
}

async function bounded<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      run(controller.signal),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => {
          controller.abort();
          reject(new Error("未在规定时间收到响应"));
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

async function checkDirectory(dir: string, current: () => boolean): Promise<FsList | undefined> {
  if (!current()) return;
  const key = dirKey(dir);
  const original = queryClient.getQueryData<FsList>(key);
  try {
    const listing = await bounded(4_000, signal => fetchDir(dir, true, signal));
    if (!current()) return;
    // A truncated or malformed response isn't a new snapshot; don't let it
    // hide entries. Nor should a late read overwrite a newer cached view.
    const content = listing?.content;
    if (!(content === null && listing.total === 0) &&
        (!Array.isArray(content) || listing.total !== content.length || content.some(item => typeof item?.name !== "string"))) return;
    if (queryClient.getQueryData(key) !== original) return;
    if (original !== listing) flip.capture();
    queryClient.setQueryData(key, listing);
    refreshCover(dir, listing);
    return listing;
  } catch {
    // One read only. The next manual check can re-read without resubmitting.
  }
}

function deselectConfirmed(dir: string, original: Set<string>, names: readonly string[]) {
  if (!names.length) return;
  const ui = useUi.getState();
  if (ui.selectionDir !== dir || ui.selected !== original) return;
  const confirmed = new Set(names);
  const retained = [...ui.selected].filter(name => !confirmed.has(name));
  if (retained.length) ui.select(dir, retained);
  else ui.clearSelection();
}

export async function remove(dir: string, names: string[], announce = true): Promise<DeleteResult> {
  const identity = operationIdentity();
  const current = () => operationIdentity() === identity;
  const selected = useUi.getState().selected;
  let accepted = false;
  try {
    await bounded(30_000, signal => fs.remove(dir, names, signal));
    accepted = true;
  } catch (error) {
    if (!current()) return { kind: "stale" };
    if (rejectedBeforeWrite(error)) {
      const result: DeleteResult = { kind: "rejected", reason: reason(error) };
      if (announce) useToasts.getState().push({ tone: "error", title: "未开始删除", detail: deleteSummary(result) });
      return result;
    }
  }
  if (!current()) return { kind: "stale" };
  const listing = await checkDirectory(dir, current);
  if (!current()) return { kind: "stale" };
  const checked = checkRemovedNames(listing, names);
  deselectConfirmed(dir, selected, checked.absent);
  const result: DeleteResult = { kind: "checked", accepted, names: checked };
  const allAbsent = checked.absent.length === names.length;
  if (announce) useToasts.getState().push({
    tone: allAbsent && accepted ? "success" : "info",
    title: allAbsent && accepted ? "已核对删除结果" : "删除结果需核对",
    detail: deleteSummary(result),
  }, 10000);
  return result;
}

export async function transfer(mode: "move" | "copy", src: string, dst: string, names: string[], options: fs.TransferOptions = {}, announce = true): Promise<TransferResult> {
  const identity = operationIdentity();
  const current = () => operationIdentity() === identity;
  const selected = useUi.getState().selected;
  const label = mode === "move" ? "移动" : "复制";
  const availableHistoryScope = transferReceiptScope();
  const historyScope = availableHistoryScope && maySaveTransferReceipt(src, dst, names) ? availableHistoryScope : null;
  let result: TransferResult;
  try {
    const request = mode === "move" ? fs.move : fs.copy;
    const response = await bounded(60_000, signal => request(src, dst, names, { ...options, receipt_version: 1 }, signal));
    result = readTransferReceipt(response, names);
  } catch (error) {
    result = rejectedBeforeWrite(error) || isDestinationCheckRefused(error) || (mode === "move" && isCrossMoveRefused(error))
      ? { kind: "rejected", taskIds: [], reason: reason(error) }
      : { kind: "unknown", taskIds: [] };
  }
  if (!current()) return { kind: "stale", taskIds: [] };
  if (historyScope && transferReceiptScope() === historyScope && maySaveTransferReceipt(src, dst, names)) {
    saveTransferReceipt(historyScope, mode, names.length, result);
  }

  const items = result.kind === "receipt" ? result.items : [];
  const completed = items.filter(item => item.status === "completed");
  const needsRecheck = completed.length > 0 || result.kind === "unknown" || items.some(item => item.status === "uncertain");
  if (needsRecheck) {
    // Refresh one source listing, without assuming pending items disappeared.
    // Destination cache becomes stale but we don't immediately request another drive listing.
    if (mode === "move") void checkDirectory(src, current).then(listing => {
      if (!listing || !current()) return;
      const absent = checkRemovedNames(listing, completed.map(item => item.name)).absent;
      deselectConfirmed(src, selected, absent);
    });
    void queryClient.invalidateQueries({ queryKey: dirKey(dst), exact: true, refetchType: "none" });
  }
  if (announce) {
    useToasts.getState().push({
      tone: result.kind === "rejected" ? "error" : completed.length === names.length ? "success" : "info",
      title: `${label}结果`,
      detail: transferSummary(result, names.length),
      ...(result.taskIds.length ? { action: { label: "查看传输", run: () => useUi.getState().setUploads(true) } } : {}),
    }, 12000);
  }
  return result;
}

export function download(dir: string, obj: Obj): void {
  const link = document.createElement("a");
  link.href = downloadUrl(join(dir, obj.name), obj);
  link.download = obj.name;
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
}

export async function copyLinks(dir: string, objs: Obj[]): Promise<void> {
  try {
    await copyText(objs.map(obj => absolute(downloadUrl(join(dir, obj.name), obj))).join("\n"));
    toast.success(objs.length === 1 ? "已复制链接" : `已复制 ${objs.length} 条链接`);
  } catch (error) {
    toast.error("复制失败", error);
  }
}

/**
 * What "按 TMDB 整理命名" works on for a selection in `dir`: each chosen folder
 * whole, and the chosen files of `dir` itself (its own name left alone).
 */
export function tmdbTargets(dir: string, chosen: Obj[]): { path: string; only?: string[] }[] {
  const targets: { path: string; only?: string[] }[] = chosen.filter(item => item.is_dir).map(item => ({ path: join(dir, item.name) }));
  const files = chosen.filter(item => !item.is_dir).map(item => item.name);
  if (files.length && dir !== "/") targets.unshift({ path: dir, only: files });
  return targets;
}
