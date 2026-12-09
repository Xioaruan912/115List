import { XIcon } from "@phosphor-icons/react";
import { motion, useDragControls, useReducedMotion, type PanInfo } from "motion/react";
import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useIsMobile } from "../hooks/useMedia";

const layers: HTMLElement[] = [];
const topLayer = () => layers[layers.length - 1];
let rootWasInert = false;
const tabbable = "a[href], button, input:not([type=hidden]), select, textarea, summary, [tabindex], video[controls]";

function focusable(layer: HTMLElement) {
  return [...layer.querySelectorAll<HTMLElement>(tabbable)].filter(node => {
    if (node.tabIndex < 0 || node.matches(":disabled") || node.closest("[inert], [hidden]")) return false;
    const style = getComputedStyle(node);
    return style.visibility !== "hidden" && node.checkVisibility?.({ visibilityProperty: true }) !== false;
  });
}

const focusLayer = (layer: HTMLElement) => layer.focus({ preventScroll: true });

/**
 * Modal surface. A centred card on wide screens that settles in on a spring; a
 * bottom sheet on phones that follows the finger and closes when flung down.
 */
export function Sheet({ open, onClose, title, children, footer, width = 460 }: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
}) {
  const mobile = useIsMobile();
  const reduced = useReducedMotion();
  const drag = useDragControls();
  const titleId = useId();
  const layerRef = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);
  const restoreRef = useRef<HTMLElement | null>(null);
  // Capture before mounting descendants: React autoFocus can move focus during commit.
  if (open && !wasOpen.current) restoreRef.current = document.activeElement as HTMLElement | null;
  wasOpen.current = open;

  // The latest onClose, without making the effect below run again: it moves the
  // focus, and running it on every render (a ticked box) scrolled the sheet back to the top.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useLayoutEffect(() => {
    const layer = layerRef.current;
    if (!open || !layer) return;
    const restore = restoreRef.current;
    const root = document.getElementById("root");
    const previous = topLayer();
    if (previous) previous.setAttribute("inert", "");
    else if (root) {
      rootWasInert = root.hasAttribute("inert");
      root.setAttribute("inert", "");
    }
    layers.push(layer);
    if (!layer.contains(document.activeElement)) focusLayer(layer);
    previous?.setAttribute("aria-hidden", "true");
    const outsideMenu = (target: EventTarget | null) => target instanceof Element && !!target.closest('[role="menu"]') && !layer.contains(target);
    const onKey = (event: KeyboardEvent): void => {
      if (topLayer() !== layer || outsideMenu(event.target)) return;
      if (event.key === "Escape") {
        event.stopImmediatePropagation();
        event.preventDefault();
        closeRef.current();
      }
      if (event.key !== "Tab") return;
      const nodes = focusable(layer);
      const current = nodes.indexOf(document.activeElement as HTMLElement);
      if (current >= 0 && (event.shiftKey ? current > 0 : current < nodes.length - 1)) return;
      event.preventDefault();
      (nodes[event.shiftKey ? nodes.length - 1 : 0] ?? layer).focus({ preventScroll: true });
    };
    const onFocus = (event: FocusEvent) => {
      if (topLayer() === layer && !(event.target instanceof Node && layer.contains(event.target)) && !outsideMenu(event.target)) focusLayer(layer);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("focusin", onFocus);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("focusin", onFocus);
      const top = topLayer() === layer;
      const index = layers.indexOf(layer);
      if (index !== -1) layers.splice(index, 1);
      if (!top) return;
      const next = topLayer();
      next?.removeAttribute("inert");
      next?.removeAttribute("aria-hidden");
      if (!next && !rootWasInert) root?.removeAttribute("inert");
      if (restore?.isConnected && !restore.closest("[inert]") && (!next || next.contains(restore))) {
        restore.focus({ preventScroll: true });
      } else if (next) focusLayer(next);
    };
  }, [open]);

  const onDragEnd = (_: unknown, info: PanInfo): void => {
    if (info.offset.y > 110 || info.velocity.y > 600) onClose();
  };

  if (!open) return null;
  return createPortal(
        <div ref={layerRef} className="fixed inset-0 z-[65] flex items-end justify-center outline-none sm:items-center sm:p-6" role="dialog" aria-modal="true" aria-labelledby={titleId} data-sheet-layer tabIndex={-1}
          onContextMenu={event => event.stopPropagation()}>
          <div
            className="absolute inset-0 bg-scrim"
            aria-hidden="true"
            onClick={onClose}
          />
          <motion.div
            className="relative flex max-h-[88dvh] w-full flex-col overflow-hidden bg-raised hairline sm:rounded-[var(--radius-sheet)] rounded-t-[var(--radius-sheet)]"
            style={{ maxWidth: mobile ? undefined : width, boxShadow: "var(--shadow-float)" }}
            initial={reduced ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: reduced ? 0 : 0.16 }}
            drag={mobile ? "y" : false}
            dragControls={drag}
            dragListener={false}
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0, bottom: 0.7 }}
            onDragEnd={onDragEnd}
          >
            {mobile && <div className="grid h-6 shrink-0 touch-none place-items-center" aria-hidden="true" onPointerDown={event => drag.start(event)}>
              <span className="h-1 w-10 rounded-full bg-line-strong" />
            </div>}
            <header className="flex shrink-0 items-center justify-between gap-4 px-5 pt-4 pb-2">
              <h2 id={titleId} className="text-[17px] font-semibold tracking-tight">{title}</h2>
              <button type="button" className="icon-btn -mr-2" onClick={onClose} aria-label="关闭"><XIcon size={18} /></button>
            </header>
            <div className={`min-h-0 flex-1 overscroll-contain overflow-y-auto px-5 pt-1 ${footer ? "pb-5" : "pb-[max(1.25rem,env(safe-area-inset-bottom))]"}`}>{children}</div>
            {footer && <footer className="flex shrink-0 justify-end gap-2 border-t border-line px-5 py-3.5 pb-[max(0.9rem,env(safe-area-inset-bottom))]">{footer}</footer>}
          </motion.div>
        </div>,
    document.body,
  );
}
