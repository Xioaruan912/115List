import type { TransferItem } from "./operationResults";
import { join } from "./path";

const algorithms = [
  { label: "SHA-256", keys: ["sha256", "sha-256"], length: 64 },
  { label: "SHA-1", keys: ["sha1", "sha-1"], length: 40 },
  { label: "MD5", keys: ["md5"], length: 32 },
] as const;
type Algorithm = typeof algorithms[number]["label"];
type Hashes = Readonly<Partial<Record<Algorithm, string>>>;

export interface ContentSnapshot {
  kind: "file" | "directory" | "read" | "metadata";
  size?: number;
  hashes: Hashes;
}
type Pair = { source: ContentSnapshot; target: ContentSnapshot };
export type ContentCheckResult = Pair & (
  | { kind: "matching"; algorithms: Algorithm[] }
  | { kind: "different"; reason: "size" | "hash"; algorithms: Algorithm[] }
  | { kind: "unknown"; reason: "read" | "metadata" | "directory" | "hash" }
);

function isSimpleName(name: string): boolean {
  // /fs/copy uses checkRelativePath, not the nested-name rules of /fs/remove.
  return !!name && name !== "." && name !== ".." && !/[/\\\0]/.test(name);
}

export function contentCheckNames(items: readonly TransferItem[]): string[] {
  return [...new Set(items.filter(item => (item.status === "completed" || item.status === "skipped_conflict") && isSimpleName(item.name))
    .map(item => item.name))];
}

export function contentCheckPaths(src: string, dst: string, name: string): { source: string; target: string } | null {
  if (!isSimpleName(name) || !src.startsWith("/") || !dst.startsWith("/")) return null;
  const source = join(src, name), target = join(dst, name);
  return source !== target ? { source, target } : null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function usableHashes(data: Record<string, unknown>): Hashes {
  const objects = [record(data.hash_info)];
  if (typeof data.hashinfo === "string") {
    try { objects.push(record(JSON.parse(data.hashinfo))); } catch { /* legacy field not usable */ }
  }
  const candidates = objects.flatMap(value => value ? Object.entries(value).map(([key, digest]) => [key.toLowerCase(), digest] as const) : []);
  const known: Partial<Record<Algorithm, string>> = {};
  for (const algorithm of algorithms) {
    // These drivers can label a storage ETag as MD5. Even a hex-only ETag
    // from them is not a reliable whole-file MD5.
    if (algorithm.label === "MD5" && typeof data.provider === "string" &&
        /^(123pan|123panshare|123 open)$/i.test(data.provider)) continue;
    const values = candidates.filter(([key]) => algorithm.keys.some(alias => alias === key)).map(([, digest]) =>
      typeof digest === "string" && digest.length === algorithm.length && /^[0-9a-f]+$/i.test(digest) ? digest.toLowerCase() : null);
    // Aliases and the two encodings must agree if more than one is sent.
    const first = values[0];
    if (first && values.every(value => value === first)) known[algorithm.label] = first;
  }
  return known;
}

function snapshot(name: string, value: unknown): ContentSnapshot {
  if (value === undefined || value === null) return { kind: "read", hashes: {} };
  const data = record(value);
  if (!data || data.name !== name) return { kind: "metadata", hashes: {} };
  if (data.is_dir === true) return { kind: "directory", hashes: {} };
  if (data.is_dir !== false || typeof data.size !== "number" || !Number.isSafeInteger(data.size) || data.size < 0) {
    return { kind: "metadata", hashes: {} };
  }
  return { kind: "file", size: data.size, hashes: usableHashes(data) };
}

export function checkTransferContent(name: string, src: unknown, dst: unknown): ContentCheckResult {
  const source = snapshot(name, src), target = snapshot(name, dst);
  const pair = { source, target };
  if (source.kind !== "file" || target.kind !== "file") {
    const reason = source.kind !== "file" ? source.kind : target.kind !== "file" ? target.kind : "metadata";
    return { ...pair, kind: "unknown", reason };
  }
  const common = algorithms.map(({ label }) => label).filter(key => source.hashes[key] && target.hashes[key]);
  if (source.size !== target.size) return { ...pair, kind: "different", reason: "size", algorithms: common };
  if (!common.length) return { ...pair, kind: "unknown", reason: "hash" };
  const different = common.filter(key => source.hashes[key] !== target.hashes[key]);
  if (different.length) return { ...pair, kind: "different", reason: "hash", algorithms: different };
  return { ...pair, kind: "matching", algorithms: common };
}
