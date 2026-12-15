import { useSyncExternalStore } from "react";

export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    notify => {
      if (typeof matchMedia !== "function") return () => {};
      const list = matchMedia(query);
      list.addEventListener("change", notify);
      return () => list.removeEventListener("change", notify);
    },
    () => (typeof matchMedia === "function" ? matchMedia(query).matches : false),
    () => false,
  );
}

export const useIsMobile = (): boolean => useMedia("(max-width: 639px)");
export const useCanHover = (): boolean => useMedia("(hover: hover) and (pointer: fine)");
export const useIsCoarsePointer = (): boolean => useMedia("(pointer: coarse)");

export type FormFactor = "desktop" | "tablet" | "phone";

/**
 * Classifies touch vs desktop form factor without misclassifying iPadOS desktop-mode UAs
 * or JSDOM test stubs where `(hover: hover) and (pointer: fine)` is true.
 */
export function touchFormFactor(vw: number, vh: number, coarsePointer: boolean): FormFactor {
  const isIPadOS = typeof navigator !== "undefined" && (
    /\biPad\b/i.test(navigator.userAgent)
    || (/\bMacintosh\b/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
  );
  if (isIPadOS) return "tablet";
  const fineHover = typeof matchMedia === "function" && matchMedia("(hover: hover) and (pointer: fine)").matches;
  const hasTouchPoints = typeof navigator !== "undefined" && navigator.maxTouchPoints > 0;
  const isTouchDevice = !fineHover && (coarsePointer || hasTouchPoints);
  if (!isTouchDevice) return "desktop";
  return Math.min(vw, vh) < 600 ? "phone" : "tablet";
}
