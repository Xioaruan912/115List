import { useCallback, useEffect, useRef, type MouseEvent, type PointerEvent } from "react";

export const DEFAULT_STEALTH_HOLD_MS = 5000;

/**
 * Quiet long-press / optional triple-tap gesture hook for stealth navigation:
 * - Holding for `holdMs` (default 5000ms / 5s) suppresses the trailing `onClick` and fires `onTrigger`.
 * - Fast taps (< 5000ms) pass cleanly through `handleClick(normalClick)`.
 */
export function useStealthTrigger(
  enabled: boolean,
  onTrigger: () => void,
  options: { allowTriple?: boolean; holdMs?: number } = {},
) {
  const { allowTriple = false, holdMs = DEFAULT_STEALTH_HOLD_MS } = options;
  const timerRef = useRef(0);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const consumedRef = useRef(false);
  const tapsRef = useRef<number[]>([]);
  const latest = useRef({ enabled, onTrigger, allowTriple, holdMs });
  latest.current = { enabled, onTrigger, allowTriple, holdMs };

  const cancel = useCallback(() => {
    clearTimeout(timerRef.current);
    timerRef.current = 0;
    startRef.current = null;
  }, []);

  useEffect(() => cancel, [cancel]);

  const onPointerDown = useCallback((event: PointerEvent) => {
    if (!latest.current.enabled) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    cancel();
    consumedRef.current = false;
    startRef.current = { x: event.clientX, y: event.clientY };
    timerRef.current = window.setTimeout(() => {
      cancel();
      consumedRef.current = true;
      try { navigator.vibrate?.(12); } catch { /* ignore */ }
      latest.current.onTrigger();
    }, latest.current.holdMs);
  }, [cancel]);

  const onPointerMove = useCallback((event: PointerEvent) => {
    const start = startRef.current;
    if (!start) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 18) {
      cancel();
    }
  }, [cancel]);

  const onContextMenu = useCallback((event: MouseEvent) => {
    // Suppress browser context menu when long-pressing touch targets to enter stealth space.
    if (latest.current.enabled && (timerRef.current !== 0 || consumedRef.current)) {
      event.preventDefault();
    }
  }, []);

  const handleClick = useCallback((normalClick?: () => void) => {
    if (consumedRef.current) {
      consumedRef.current = false;
      return;
    }
    if (latest.current.enabled && latest.current.allowTriple) {
      const now = Date.now();
      const recent = tapsRef.current.filter(t => now - t < 600);
      recent.push(now);
      tapsRef.current = recent;
      if (recent.length >= 3) {
        tapsRef.current = [];
        latest.current.onTrigger();
        return;
      }
    }
    normalClick?.();
  }, []);

  return {
    pointerProps: {
      onPointerDown,
      onPointerMove,
      onPointerUp: cancel,
      onPointerCancel: cancel,
      onPointerLeave: cancel,
      onContextMenu,
    },
    handleClick,
  };
}
