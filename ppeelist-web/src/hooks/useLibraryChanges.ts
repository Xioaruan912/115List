import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { get } from "../lib/api";
import { pullProgress } from "../lib/progress";

// Reconnect after each bounded long poll. Periodic sync covers missed notifications.
export function useLibraryChanges(enabled: boolean, scope: string) {
  const client = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    let timer: number | undefined;
    let current: AbortController | undefined;
    const stop = () => {
      clearTimeout(timer);
      current?.abort();
    };
    async function listen() {
      if (document.hidden || !navigator.onLine) return;
      const ctrl = (current = new AbortController());
      let delay = 12000;
      try {
        const event = await get<{ library: boolean; progress: boolean; organized?: boolean }>(
          "/ppeelist/library/changes",
          undefined,
          ctrl.signal,
        );
        if (ctrl.signal.aborted || typeof event.library !== "boolean") return;
        if (event.library)
          for (const key of ["library", "library-news", "library-duplicates", "watchlist"])
            void client.invalidateQueries({ queryKey: [key] }, { cancelRefetch: false });
        if (event.organized) {
          for (const key of [
            "list",
            "posters",
            "series",
            "cinema-detail-series",
            "cinema-detail-list",
            "organize",
            "organize-recent",
            "library-consolidate",
          ])
            void client.invalidateQueries({ queryKey: [key] });
        }
        if (event.progress) void pullProgress();
        delay = 300;
      } catch {
        /* backoff */
      } finally {
        if (!ctrl.signal.aborted) timer = window.setTimeout(listen, delay);
      }
    }
    const restart = () => {
      stop();
      void listen();
    };
    restart();
    document.addEventListener("visibilitychange", restart);
    window.addEventListener("online", restart);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", restart);
      window.removeEventListener("online", restart);
    };
  }, [client, enabled, scope]);
}
