import type { ShareItem, ShareSave } from "../api/share115";
import type { FsList } from "./types";

export interface ShareReceipt {
  id: string;
  at: number;
  target: string;
  requested: number;
  state: "unconfirmed" | "rejected" | "accepted";
  wrapped: boolean;
  visible: number | null;
}

const prefix = "tgvio-web:share115-receipt:v1:";
const limit = 12;

export function newReceipt(target: string, requested: number): ShareReceipt {
  // getRandomValues also works on HTTP/LAN installations without randomUUID.
  const id = Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, "0")).join("");
  return { id, at: Date.now(), target, requested, state: "unconfirmed", wrapped: false, visible: null };
}

function valid(r: ShareReceipt): boolean {
  return !!r && /^[\da-f]{32}$/.test(r.id) && Number.isSafeInteger(r.at) && r.at > 0 && r.at <= 8.64e15 &&
    typeof r.target === "string" && r.target.startsWith("/") && !r.target.startsWith("//") &&
    Number.isSafeInteger(r.requested) && r.requested > 0 && r.requested <= 500 &&
    ["accepted", "rejected", "unconfirmed"].includes(r.state) && typeof r.wrapped === "boolean" &&
    (r.visible === null || (Number.isSafeInteger(r.visible) && r.visible >= 0 && r.visible <= r.requested));
}

function scopePrefix(scope: string): string { return prefix + encodeURIComponent(scope) + ":"; }

function readAll(scope: string): ShareReceipt[] {
  const keyPrefix = scopePrefix(scope);
  const rows: ShareReceipt[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith(keyPrefix)) continue;
    try {
      const row = JSON.parse(localStorage.getItem(key) || "null") as ShareReceipt;
      if (valid(row) && key === keyPrefix + row.id) rows.push(row);
    } catch { /* a corrupt receipt must not hide the others */ }
  }
  return rows.sort((a, b) => b.at - a.at || b.id.localeCompare(a.id));
}

export function recentReceipts(scope: string | null): ShareReceipt[] {
  try { return scope ? readAll(scope).slice(0, limit) : []; } catch { return []; }
}

// One key per operation: two tabs completing at once cannot overwrite one another.
// Update only existing keys, so clearing history while a transfer runs actually clears it.
export function writeReceipt(scope: string | null, r: ShareReceipt, create = false): boolean {
  if (!scope || !valid(r)) return false;
  const keyPrefix = scopePrefix(scope), key = keyPrefix + r.id;
  try {
    if (!create && localStorage.getItem(key) === null) return false;
    // Whitelist the persisted fields: never serialize the request, reply, names, or errors.
    const { id, at, target, requested, state, wrapped, visible } = r;
    localStorage.setItem(key, JSON.stringify({ id, at, target, requested, state, wrapped, visible }));
    if (create) for (const old of readAll(scope).slice(limit)) localStorage.removeItem(keyPrefix + old.id);
    return true;
  } catch { return false; }
}

export function clearReceipts(scope: string): boolean {
  try {
    const prefix = scopePrefix(scope);
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key?.startsWith(prefix)) localStorage.removeItem(key);
    }
    return true;
  } catch { return false; }
}

// Server "saved" echoes the number of submitted IDs, and "names" comes from the
// source snapshot. Only an existing authorized destination refresh can attest to
// same-name visibility (not provenance, bytes, or whether a file is newly created).
export function visibleShareNames(reply: ShareSave | null, picked: ShareItem[], list: FsList): number | null {
  if (reply?.made || !Array.isArray(reply?.names) || !reply.names.length) return null;
  const source = new Map(picked.map(item => [item.name, item.is_dir]));
  const reported = new Set(reply.names.filter(name => source.has(name)));
  if (!reported.size) return null;
  const visible = new Set((list.content ?? []).filter(obj => reported.has(obj.name) && source.get(obj.name) === obj.is_dir).map(obj => obj.name));
  return visible.size;
}

export function receiptText(r: ShareReceipt): { title: string; detail: string } {
  if (r.state === "rejected") return { title: "请求未受理", detail: "请检查权限和所选条目后再提交。" };
  if (r.state !== "accepted") return { title: "提交结果未确认", detail: "尚无成功回执，请先查看目标目录，不要重复提交。" };
  if (r.wrapped) return { title: "请求已受理", detail: "服务端返回了接收文件夹，文件夹里的内容尚未核实。" };
  if (r.visible === 0) return { title: "请求已受理", detail: "回执时未在目标目录核对到同名条目，不能据此认定转存失败。" };
  if (r.visible === null) return { title: "请求已受理", detail: "尚未在目标目录核实所选条目。" };
  return { title: "请求已受理", detail: `回执时目标目录可见 ${r.visible}/${r.requested} 个同名条目，不能据此认定是本次新增。` };
}
