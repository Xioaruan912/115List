import { useLayoutEffect, useRef, type RefObject } from "react";

const keyboardStops = "a[href], button, input:not([type=hidden]), select, textarea, summary, [tabindex], [contenteditable=true], video[controls], audio[controls]";
const overlay = 'dialog[open], [role="dialog"][aria-modal="true"], [role="menu"]';

function visible(node: HTMLElement | null): node is HTMLElement {
  if (!node?.isConnected || node.matches(":disabled") || node.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  if (typeof node.checkVisibility === "function") return node.checkVisibility({ visibilityProperty: true });
  for (let parent: HTMLElement | null = node; parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    if (style.display === "none" || style.visibility === "hidden") return false;
  }
  return true;
}

function focus(node: HTMLElement | null): boolean {
  if (!visible(node)) return false;
  node.focus({ preventScroll: true });
  return document.activeElement === node;
}

function focusCurrentView(): void {
  const main = [...document.querySelectorAll<HTMLElement>('#root main, #root [role="main"]')].find(visible)
    ?? document.querySelector<HTMLElement>('#root [data-view="active"]');
  if (!visible(main) || focus(main)) return;
  main.setAttribute("tabindex", "-1");
  if (focus(main)) main.addEventListener("blur", () => { if (main.getAttribute("tabindex") === "-1") main.removeAttribute("tabindex"); }, { once: true });
  else main.removeAttribute("tabindex");
}

type OverlayFocusOptions = {
  layer: RefObject<HTMLElement | null>;
  present: boolean;
  /** Read current app state, not the state at the time the portal opened. */
  canReturn: () => boolean;
  canTakeFocus?: () => boolean;
  initial?: string;
  loop?: boolean;
  restoreCurrentViewAfterNavigation?: boolean;
  fallback?: () => HTMLElement | null;
};

/** Focus a portal without scroll. Never restore over a newer overlay or a focus move the user already made. */
export function useOverlayFocus(options: OverlayFocusOptions): void {
  const latest = useRef(options);
  latest.current = options;
  useLayoutEffect(() => {
    const layer = options.layer.current;
    if (!options.present || !layer) return;
    const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      && !document.activeElement.closest(overlay) ? document.activeElement : null;
    const route = location.pathname + location.search + location.hash;
    const first = (): void => {
      const target = options.initial ? layer.querySelector<HTMLElement>(options.initial) : null;
      if (!focus(target)) focus(layer);
    };
    if (options.canTakeFocus?.() !== false) first();
    const onTab = (event: KeyboardEvent): void => {
      if (event.key !== "Tab" || event.defaultPrevented || latest.current.canTakeFocus?.() === false) return;
      const nodes = [...layer.querySelectorAll<HTMLElement>(keyboardStops)].filter(node => node.tabIndex >= 0 && visible(node));
      const index = nodes.indexOf(document.activeElement as HTMLElement);
      if (index >= 0 && (event.shiftKey ? index > 0 : index < nodes.length - 1)) return;
      event.preventDefault();
      focus(nodes[event.shiftKey ? nodes.length - 1 : 0] ?? layer);
    };
    const onFocus = (event: FocusEvent): void => {
      if (latest.current.canTakeFocus?.() !== false && event.target instanceof Node && !layer.contains(event.target)) first();
    };
    if (options.loop) {
      window.addEventListener("keydown", onTab, true);
      window.addEventListener("focusin", onFocus);
    }
    return () => {
      window.removeEventListener("keydown", onTab, true);
      window.removeEventListener("focusin", onFocus);
      requestAnimationFrame(() => {
        const current = latest.current;
        if (!current.canReturn()) return;
        const active = document.activeElement;
        if (active instanceof HTMLElement && active !== document.body && active !== document.documentElement
            && !layer.contains(active) && visible(active)) return;
        const sameRoute = route === location.pathname + location.search + location.hash;
        if (sameRoute && (focus(opener) || focus(current.fallback?.() ?? null))) return;
        if (sameRoute || current.restoreCurrentViewAfterNavigation) focusCurrentView();
      });
    };
  }, [options.present]); // eslint-disable-line react-hooks/exhaustive-deps -- options are opening snapshots except guarded return.
}
