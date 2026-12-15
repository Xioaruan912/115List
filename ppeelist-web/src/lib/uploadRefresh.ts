import type { QueryClient } from "@tanstack/react-query";
import { refreshCover } from "../hooks/useCover";
import { dirKey } from "../hooks/useDir";
import type { FsList } from "./types";

// Coalesce bursts without throwing away earlier destinations. Keep the 115
// listing budget flat: only refetch active directories, one at a time.
export function uploadRefresh(client: QueryClient) {
  const changed = new Set<string>();
  let timer: number | undefined;
  let running = false;
  async function drain() {
    timer = undefined;
    if (running) return;
    running = true;
    try {
      while (changed.size) {
        const path = changed.values().next().value!;
        changed.delete(path);
        const queryKey = dirKey(path);
        const query = client.getQueryCache().find({ queryKey, exact: true });
        if (!query) continue;
        await client.invalidateQueries({ queryKey, exact: true });
        const list = client.getQueryData<FsList>(queryKey);
        if (list && !query.state.isInvalidated && query === client.getQueryCache().find({ queryKey, exact: true })) {
          refreshCover(path, list);
        }
      }
    } finally { running = false; }
  }
  return (path: string) => {
    changed.add(path);
    timer ??= window.setTimeout(() => void drain(), 600);
  };
}
