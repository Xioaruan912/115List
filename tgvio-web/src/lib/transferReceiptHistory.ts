import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { transferStatusLabels, type TransferResult, type TransferStatus } from "./operationResults";

export const RECEIPT_STORAGE_KEY = "tgvio-web:transfer-receipt-counts-v1";
export const RECEIPT_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_RECEIPTS = 20;
const statuses = Object.keys(transferStatusLabels) as TransferStatus[];

type Counts = Partial<Record<TransferStatus, number>>;
interface ReceiptSummary {
  at: number;
  mode: "copy" | "move";
  total: number;
  outcome: "receipt" | "rejected" | "unknown";
  counts?: Counts;
}
interface ScopedSummary extends ReceiptSummary { scope: string }

/** The input is the account/profile identity, never credentials. Only the digest is persisted. */
export const receiptScopeKey = (actor: string, deployment: string): string =>
  bytesToHex(sha256(utf8ToBytes(JSON.stringify([deployment, actor]))));

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const isScope = (value: unknown): value is string => typeof value === "string" && /^[\da-f]{64}$/.test(value);

let revision = 0;
const listeners = new Set<() => void>();
export const receiptHistoryRevision = () => revision;
export function subscribeReceiptHistory(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function decode(value: unknown, now: number): ScopedSummary | null {
  if (!isRecord(value)) return null;
  const { scope, at, mode, total, outcome } = value;
  if (!isScope(scope) || !isCount(at) || at > now || now - at >= RECEIPT_TTL_MS || !isCount(total) ||
      (mode !== "copy" && mode !== "move") || (outcome !== "receipt" && outcome !== "rejected" && outcome !== "unknown")) return null;
  const summary: ScopedSummary = { scope, at, mode, total, outcome };
  if (outcome !== "receipt") return summary;
  if (!isRecord(value.counts)) return null;
  const counts: Counts = {};
  for (const status of statuses) {
    const count = value.counts[status];
    if (count === undefined) continue;
    if (!isCount(count)) return null;
    counts[status] = count;
  }
  if (Object.values(counts).reduce((sum, count) => sum + count, 0) !== total) return null;
  return { ...summary, counts };
}

function write(entries: ScopedSummary[]) {
  try {
    if (!entries.length) sessionStorage.removeItem(RECEIPT_STORAGE_KEY);
    else sessionStorage.setItem(RECEIPT_STORAGE_KEY, JSON.stringify(entries));
  } catch { /* Storage blocked: the live receipt is unaffected. */ }
}

function publish() {
  revision++;
  listeners.forEach(listener => listener());
}

function load(now: number): ScopedSummary[] {
  try {
    const raw = sessionStorage.getItem(RECEIPT_STORAGE_KEY);
    if (!raw) return [];
    if (raw.length > 32_000) { write([]); return []; }
    const parsed: unknown = JSON.parse(raw);
    const entries = Array.isArray(parsed)
      ? parsed.flatMap(value => { const item = decode(value, now); return item ? [item] : []; })
        .sort((first, second) => second.at - first.at).slice(0, MAX_RECEIPTS)
      : [];
    if (!entries.length || JSON.stringify(entries) !== raw) write(entries);
    return entries;
  } catch {
    write([]);
    return [];
  }
}

export function readReceiptHistory(scope: string | null, now = Date.now()): ReceiptSummary[] {
  return scope ? load(now).filter(entry => entry.scope === scope).map(({ scope: _, ...entry }) => entry) : [];
}

export function clearReceiptHistory(scope: string, now = Date.now()) {
  if (!isScope(scope)) return;
  write(load(now).filter(entry => entry.scope !== scope));
  publish();
}

export function saveTransferReceipt(scope: string, mode: ReceiptSummary["mode"], total: number, result: TransferResult, at = Date.now()) {
  if (!isScope(scope) || !isCount(total) || result.kind === "stale") return;
  const entry: ScopedSummary = { scope, mode, total, at, outcome: result.kind };
  if (result.kind === "receipt") {
    const counts: Counts = {};
    for (const { status } of result.items) counts[status] = (counts[status] ?? 0) + 1;
    entry.counts = counts;
  }
  const safe = decode(entry, at);
  if (!safe) return;
  write([safe, ...load(at)].slice(0, MAX_RECEIPTS));
  publish();
}
