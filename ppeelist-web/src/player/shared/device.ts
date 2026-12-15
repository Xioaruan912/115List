import { useSyncExternalStore } from "react";
import { useCanHover, useIsCoarsePointer, useIsMobile } from "../../hooks/useMedia";

export type PlayerDevice = "pc" | "ipad" | "phone";

/**
 * Classifies the playback device into three strictly isolated workspaces:
 * - "pc": Desktop browsers, laptops, and Windows/macOS touchscreen PCs with mouse/trackpad
 * - "ipad": Touch tablets (including iPadOS Safari desktop-mode UAs where maxTouchPoints > 1)
 * - "phone": Touch phones (short side < 600px)
 */
export function resolvePlayerDevice(vw: number, vh: number, coarsePointer: boolean): PlayerDevice {
  const isIPadOS = typeof navigator !== "undefined" && (
    /\biPad\b/i.test(navigator.userAgent)
    || (/\bMacintosh\b/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
  );
  if (isIPadOS) return "ipad";

  const fineHover = typeof matchMedia === "function" && matchMedia("(hover: hover) and (pointer: fine)").matches;
  const hasTouch = coarsePointer || (typeof navigator !== "undefined" && navigator.maxTouchPoints > 0);
  if (fineHover || !hasTouch) return "pc";

  return Math.min(vw, vh) < 600 ? "phone" : "ipad";
}

function readViewport(): { w: number; h: number } {
  if (typeof window === "undefined") return { w: 1024, h: 768 };
  return { w: window.innerWidth, h: window.innerHeight };
}

let cachedViewport = readViewport();
function subscribeViewport(notify: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onResize = () => {
    const next = readViewport();
    if (next.w !== cachedViewport.w || next.h !== cachedViewport.h) {
      cachedViewport = next;
      notify();
    }
  };
  window.addEventListener("resize", onResize);
  window.addEventListener("orientationchange", onResize);
  return () => {
    window.removeEventListener("resize", onResize);
    window.removeEventListener("orientationchange", onResize);
  };
}

function getViewportSnapshot(): { w: number; h: number } {
  const next = readViewport();
  if (next.w !== cachedViewport.w || next.h !== cachedViewport.h) {
    cachedViewport = next;
  }
  return cachedViewport;
}

const SERVER_VIEWPORT = { w: 1024, h: 768 };

export interface PlayerDeviceInfo {
  device: PlayerDevice;
  vw: number;
  vh: number;
  isNarrow: boolean;
  canHover: boolean;
  coarsePointer: boolean;
}

export function usePlayerDevice(): PlayerDeviceInfo {
  const { w: vw, h: vh } = useSyncExternalStore(subscribeViewport, getViewportSnapshot, () => SERVER_VIEWPORT);
  const coarsePointer = useIsCoarsePointer();
  const canHover = useCanHover();
  const isNarrow = useIsMobile();
  const device = resolvePlayerDevice(vw, vh, coarsePointer);
  return { device, vw, vh, isNarrow, canHover, coarsePointer };
}
