import { useEffect } from "react";

interface WakeLockSentinelLike {
  released?: boolean;
  release: () => Promise<void>;
}

/**
 * Acquires the browser Screen Wake Lock while `active` is true (e.g. video playing),
 * re-acquires when returning to a visible tab, and releases cleanly on pause or unmount.
 */
export function useWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active || typeof navigator === "undefined") return;
    const wl = (navigator as Navigator & {
      wakeLock?: { request: (type: "screen") => Promise<WakeLockSentinelLike> };
    }).wakeLock;
    if (!wl) return;

    let cancelled = false;
    let sentinel: WakeLockSentinelLike | null = null;

    const acquire = (): void => {
      if (cancelled || document.visibilityState !== "visible") return;
      void wl.request("screen").then(lock => {
        if (cancelled) {
          void lock.release().catch(() => undefined);
          return;
        }
        sentinel = lock;
      }).catch(() => undefined);
    };

    acquire();
    const onVis = (): void => {
      if (document.visibilityState === "visible" && (!sentinel || sentinel.released)) {
        acquire();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVis);
      if (sentinel) {
        const s = sentinel;
        sentinel = null;
        void s.release().catch(() => undefined);
      }
    };
  }, [active]);
}
