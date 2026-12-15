export interface TransferTaskLink {
  type: "copy" | "move";
  ids: readonly string[];
}

export function makeTransferTaskLink(type: TransferTaskLink["type"], ids: readonly string[]): TransferTaskLink | null {
  const exactIds = [...new Set(ids.filter(id => typeof id === "string" && id.trim()))];
  return exactIds.length ? { type, ids: exactIds } : null;
}

export function matchingTransferTasks<T extends { task: { id: string } }>(
  target: TransferTaskLink,
  groups: readonly { type: string; rows: readonly T[] }[],
): T[] {
  const candidates = groups.find(group => group.type === target.type)?.rows ?? [];
  const byId = new Map(candidates.map(row => [row.task.id, row]));
  return target.ids.flatMap(id => { const row = byId.get(id); return row ? [row] : []; });
}

export function transferTaskLookupState(read: { pending: boolean; failed: boolean }, matches: number, requested: number) {
  if (read.failed) return "failed";
  if (read.pending) return "loading";
  if (!matches) return "missing";
  return matches < requested ? "partial" : "matched";
}
