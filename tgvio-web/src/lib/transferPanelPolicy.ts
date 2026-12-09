import { ApiError } from "./api";

export function canRetryTaskRead(failures: number, error: unknown): boolean {
  if (failures >= 3) return false;
  if (error instanceof TypeError) return true; // fetch network failure
  return error instanceof ApiError && ([0, 408, 429].includes(error.code) || error.code >= 500);
}

export const taskReadBackoff = (attempt: number): number => 3000 * 2 ** Math.min(attempt, 2);

export async function clearSuccessfulGroups<T>(
  types: readonly T[],
  clear: (type: T) => Promise<unknown>,
  refresh: (type: T) => Promise<unknown>,
) {
  const keys = [...new Set(types)];
  const cleared = await Promise.allSettled(keys.map(type => Promise.resolve().then(() => clear(type))));
  // The first error must not leave other groups with a stale cached history.
  const refreshed = await Promise.allSettled(keys.map(type => Promise.resolve().then(() => refresh(type))));
  return {
    confirmed: keys.filter((_, i) => cleared[i].status === "fulfilled"),
    unconfirmed: keys.filter((_, i) => cleared[i].status === "rejected"),
    notRefreshed: keys.filter((_, i) => refreshed[i].status === "rejected"),
  };
}
