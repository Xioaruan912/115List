import { ApiError, getToken } from "./api";
import { queryClient } from "./query";
import { adult, getAdultToken, privateProgressSignal, type AdultItem, type AdultStatus } from "../api/adult";

type Progress = Pick<AdultItem, "pos" | "dur">;

export function isFinished(it: Progress): boolean {
  return !!it.dur && !!it.pos && it.pos >= it.dur * 0.9;
}

export function isInProgress(it: Progress): boolean {
  return !!it.dur && !!it.pos && it.pos > 15 && !isFinished(it);
}

export function startTime(item: Progress, requested?: number) {
  return requested ?? (isInProgress(item) ? item.pos! : 0);
}

// A bare number retains the original minutes shortcut. Accept Chinese keyboards too.
export function bookmarkSeconds(value: string, duration?: number): number | null {
  const text = value.trim().replaceAll("：", ":");
  if (!/^\d+(?::[0-5]?\d){0,2}$/.test(text)) return null;
  const parts = text.split(":").map(Number);
  const at = parts.length === 1 ? parts[0] * 60 : parts.reduce((t, n) => t * 60 + n);
  return Number.isSafeInteger(at) && (!duration || at < duration) ? at : null;
}

type Library = Awaited<ReturnType<typeof adult.library>>;
const libraryKey = ["adult-library"];

// For playback from the vault the library is already available. Standalone
// files outside that route may need the old lookup to resolve a release folder.
export async function privatePlaybackItem(path: string): Promise<AdultItem | undefined> {
  const lib = queryClient.getQueryData<Library>(libraryKey) ?? await adult.library();
  const clean = path.replace(/\/+$/, "");
  return lib.items.find(it => it.path === clean || (it.is_dir && clean.startsWith(it.path + "/")));
}

export function updatePrivateItem(key: string, fields: Pick<AdultItem, "pos" | "dur" | "watched_at" | "bookmarks">): void {
  queryClient.setQueryData<Library>(libraryKey, prev => {
    if (!prev) return undefined;
    const index = prev.items.findIndex(it => it.key === key);
    if (index < 0) return undefined;
    const items = prev.items.slice();
    items[index] = { ...items[index], ...fields };
    return { ...prev, items };
  });
}

// Only keep the latest position per file in memory. Serialize requests so
// that a delayed periodic update cannot overwrite the exit position.
type PositionJob = { task: Promise<void>; timer?: number; dispose: () => void };
const pending = new Map<string, PositionJob>();
const retryDelays = [2000, 8000, 30000];

export function savePrivatePosition(path: string, pos: number, dur: number): Promise<void> {
  if (!Number.isFinite(pos) || !Number.isFinite(dur) || pos < 0 || dur <= 0) return Promise.resolve();
  const signal = privateProgressSignal();
  const account = getToken();
  const previous = pending.get(path);
  previous?.dispose();
  const dispose = () => {
    window.clearTimeout(job.timer);
    if (pending.get(path) === job) pending.delete(path);
    signal.removeEventListener("abort", dispose);
  };
  const job: PositionJob = { task: Promise.resolve(), dispose };
  pending.set(path, job);
  signal.addEventListener("abort", dispose, { once: true });
  const current = () => !signal.aborted && account === getToken() && pending.get(path) === job;
  const write = async (attempt = 0): Promise<void> => {
    if (!current()) return dispose();
    try {
      const { ok, item } = await adult.progress({ path }, pos, dur);
      if (ok) {
        if (current() && item) updatePrivateItem(item.key, { pos: item.pos, dur: item.dur, watched_at: item.watched_at });
        return dispose();
      }
    } catch (error) {
      if (error instanceof ApiError && [401, 403, 404, 423].includes(error.code)) return dispose();
    }
    const status = queryClient.getQueryData<AdultStatus>(["adult-status"]);
    const unlocked = status ? status.unlocked && (!status.has_password || !!getAdultToken()) : !!getAdultToken();
    if (!current() || !unlocked || attempt >= retryDelays.length) return dispose();
    job.timer = window.setTimeout(() => { job.task = write(attempt + 1); }, retryDelays[attempt]);
  };
  job.task = previous ? previous.task.then(() => write()) : write();
  return job.task;
}

// Codes group different editions for discovery only. Never discard uncoded items.
export function privatePicks(pool: AdultItem[], library: AdultItem[], seen: Set<string>) {
  const affinity = new Map<string, number>();
  const features = (it: AdultItem) => [
    ...(it.genres ?? []).map(g => "genre:" + g),
    ...(it.actors ?? []).map(a => "actor:" + a),
    ...(it.series ? ["series:" + it.series] : []),
  ];
  for (const it of library) {
    if (!it.starred && !isFinished(it)) continue;
    for (const feature of features(it)) affinity.set(feature, (affinity.get(feature) ?? 0) + (it.starred ? 2 : 1));
  }
  const rank = pool.map(item => {
    const key = item.code?.trim().toUpperCase() || "file:" + item.key;
    const taste = features(item).reduce((n, f) => n + (affinity.get(f) ?? 0), 0);
    const score = Math.min(taste, 5) + (item.rating ?? 0) / 10 + Math.random() * 2
      - (seen.has(key) ? 40 : 0) - (isFinished(item) ? 20 : isInProgress(item) ? 10 : 0);
    return { item, key, score };
  }).sort((a,b) => b.score - a.score);
  const distinct = new Map<string, AdultItem>();
  for (const row of rank) if (!distinct.has(row.key)) distinct.set(row.key, row.item);
  return [...distinct.values()];
}
