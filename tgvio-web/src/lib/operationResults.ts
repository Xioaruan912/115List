export const COPY_REQUIRED_NEXT_STEP = "请先手动复制并核对目标内容，再决定是否删除源文件。";

export const transferStatusLabels = {
  completed: "已完成",
  queued: "已排队，尚未确认完成",
  skipped_conflict: "同名冲突，已跳过",
  copy_required: "未执行移动，源文件已保留",
  uncertain: "已尝试，结果未确认",
  unattempted: "未执行",
} as const;

export type TransferStatus = keyof typeof transferStatusLabels;
export interface TransferItem { name: string; status: TransferStatus; task_id?: string }

export type TransferResult =
  | { kind: "receipt"; items: TransferItem[]; taskIds: string[] }
  | { kind: "unknown"; taskIds: string[] }
  | { kind: "rejected"; taskIds: []; reason: string }
  | { kind: "stale"; taskIds: [] };

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" ? value as Record<string, unknown> : undefined;

/** A legacy acknowledgement or a malformed receipt cannot certify any item. */
export function readTransferReceipt(value: unknown, names: readonly string[]): TransferResult {
  const response = record(value);
  const receipt = record(response?.receipt);
  const legacyIds = Array.isArray(response?.tasks)
    ? response.tasks.map(task => record(task)?.id).filter((id): id is string => typeof id === "string" && !!id.trim())
    : [];
  const unknown: TransferResult = { kind: "unknown", taskIds: [...new Set(legacyIds)] };
  if (!receipt || receipt.version !== 1 || !Array.isArray(receipt.items) || receipt.items.length !== names.length) return unknown;
  const items: TransferItem[] = [];
  for (let index = 0; index < names.length; index++) {
    const item = record(receipt.items[index]);
    if (!item || item.name !== names[index] || typeof item.status !== "string" ||
        !Object.prototype.hasOwnProperty.call(transferStatusLabels, item.status)) return unknown;
    const status = item.status as TransferStatus;
    const id = item.task_id;
    if (status === "queued") {
      if (typeof id !== "string" || !id.trim()) return unknown;
      items.push({ name: names[index], status, task_id: id });
    } else {
      if (id !== undefined) return unknown;
      items.push({ name: names[index], status });
    }
  }
  return { kind: "receipt", items, taskIds: [...new Set(items.flatMap(item => item.task_id ? [item.task_id] : []))] };
}

export interface RemovedNames { absent: string[]; present: string[]; unchecked: string[] }

export type DeleteResult =
  | { kind: "checked"; accepted: boolean; names: RemovedNames }
  | { kind: "rejected"; reason: string }
  | { kind: "stale" };

export function checkRemovedNames(listing: unknown, names: readonly string[]): RemovedNames {
  const list = record(listing);
  const items = list?.content === null && list.total === 0 ? [] : list?.content;
  const result: RemovedNames = { absent: [], present: [], unchecked: [] };
  if (!Array.isArray(items) || list?.total !== items.length || items.some(item => typeof record(item)?.name !== "string")) {
    return { ...result, unchecked: [...names] };
  }
  const present = new Set(items.map(item => record(item)?.name));
  for (const name of names) {
    if (!name || /[/\\]/.test(name) || name === "." || name === "..") result.unchecked.push(name);
    else if (present.has(name)) result.present.push(name);
    else result.absent.push(name);
  }
  return result;
}

export function transferSummary(result: TransferResult, count: number): string {
  if (result.kind === "rejected") return `服务器拒绝请求，未开始处理。 ${result.reason}`;
  if (result.kind !== "receipt") {
    const tasks = result.taskIds.length ? `服务器返回 ${result.taskIds.length} 个任务编号；` : "";
    return `${tasks}${count} 项没有逐项结果，不能确认是否完成。请先核对，不要重复提交。`;
  }
  const summary = (Object.keys(transferStatusLabels) as TransferStatus[]).flatMap(status => {
    const count = result.items.filter(item => item.status === status).length;
    return count ? [`${count} 项${transferStatusLabels[status]}`] : [];
  }).join("；");
  return result.items.some(item => item.status === "copy_required")
    ? `${summary}。${COPY_REQUIRED_NEXT_STEP}`
    : summary;
}

export function deleteSummary(result: DeleteResult): string {
  if (result.kind === "rejected") return `服务器拒绝删除，未开始处理。 ${result.reason}`;
  if (result.kind !== "checked") return "未能确认删除结果。";
  const { absent, present, unchecked } = result.names;
  const counts = [
    absent.length ? `目录列表中未见 ${absent.length} 项` : "",
    present.length ? `核对时仍可见 ${present.length} 项` : "",
    unchecked.length ? `${unchecked.length} 项未能核对` : "",
  ].filter(Boolean).join("；");
  return `${result.accepted ? "服务器已应答。" : "服务器未确认删除结果。"}${counts}。${!result.accepted || present.length || unchecked.length ? "请先核对目录，不要重复提交。" : ""}`;
}
