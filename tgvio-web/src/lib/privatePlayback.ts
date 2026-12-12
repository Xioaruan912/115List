import { adult, getAdultToken, type AdultItem } from "../api/adult";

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

// Serialize writes for one file so a slower periodic update cannot overwrite the exit position.
const pending = new Map<string, Promise<void>>();

export function savePrivatePosition(path: string, pos: number, dur: number): Promise<void> {
  if (!Number.isFinite(pos) || !Number.isFinite(dur) || pos < 0 || dur <= 0) return Promise.resolve();
  const token = getAdultToken();
  const write = async () => {
    if (token !== getAdultToken()) return;
    await adult.progress({ path }, pos, dur);
  };
  const previous = pending.get(path);
  const task = (previous ? previous.then(write) : write()).catch(() => undefined).finally(() => {
    if (pending.get(path) === task) pending.delete(path);
  });
  pending.set(path, task);
  return task;
}
