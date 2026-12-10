import { motion, useDragControls, useReducedMotion } from "motion/react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useIsMobile } from "../hooks/useMedia";

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  run: () => void;
}

export type MenuEntry = MenuItem | "divider" | { heading: string };

const EDGE = 8;

/** A viewport-bounded menu, presented as a bottom sheet on phones. */
export function Menu({ open, x, y, onClose, entries, width = 220 }: {
  open: boolean;
  x: number;
  y: number;
  onClose: () => void;
  entries: MenuEntry[];
  width?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const mobile = useIsMobile();
  const reduced = useReducedMotion();
  const drag = useDragControls();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const [place, setPlace] = useState({ left: EDGE, top: EDGE });

  useLayoutEffect(() => {
    const box = ref.current;
    if (!open || mobile || !box) return;
    // Measure after max-height/width are applied so even a tall menu can flip
    // or clamp its whole scrollport, not just move the top edge on screen.
    const { offsetHeight: h, offsetWidth: w } = box;
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = document.documentElement.clientHeight || window.innerHeight;
    const flipX = x + w + EDGE > vw;
    const flipY = y + h + EDGE > vh;
    setPlace({
      left: Math.max(EDGE, Math.min(flipX ? x - w : x, vw - w - EDGE)),
      top: Math.max(EDGE, Math.min(flipY ? y - h : y, vh - h - EDGE)),
    });
  }, [open, x, y, width, entries.length, mobile]);

  useLayoutEffect(() => {
    const box = ref.current;
    if (!open || !box) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    openerRef.current = opener;
    box.focus({ preventScroll: true });
    const close = () => closeRef.current();
    const onDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !box.contains(event.target)) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (!(event.target instanceof Node) || !box.contains(event.target)) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        close();
        return;
      }
      const backwards = event.key === "ArrowUp" || (event.key === "Tab" && event.shiftKey);
      if (!["ArrowDown", "ArrowUp", "Home", "End", "Tab"].includes(event.key)) return;
      const items = [...box.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)')];
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === "Tab" && index >= 0 && (backwards ? index > 0 : index < items.length - 1)) return;
      // Keep focus on visible content. Native focus scrolling updates the
      // list for wrapped Tab and arrow navigation as well as Home/End.
      event.preventDefault();
      event.stopImmediatePropagation();
      const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
        : backwards ? (index <= 0 ? items.length - 1 : index - 1)
        : index >= items.length - 1 ? 0 : index + 1;
      items[next]?.focus();
    };
    window.addEventListener("keydown", onKey, true);
    if (!mobile) {
      window.addEventListener("pointerdown", onDown, true);
      window.addEventListener("resize", close);
    }
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("resize", close);
      if (opener?.isConnected && document.activeElement !== opener &&
          (document.activeElement === document.body || box.contains(document.activeElement))) {
        opener.focus({ preventScroll: true });
      }
    };
  }, [open, mobile]);

  if (!open) return null;

  const rows = entries.map((entry, index) => {
    if (entry === "divider") return <div key={index} role="separator" className={`my-1 h-px bg-line ${mobile ? "mx-3" : "mx-2"}`} />;
    if ("heading" in entry) return <p key={index} className={`truncate text-faint ${mobile ? "px-4 pb-1.5 pt-1 text-center text-[13px]" : "px-2.5 pt-1.5 pb-1 text-[12px]"}`}>{entry.heading}</p>;
    return (
      <button type="button" role="menuitem" key={index} disabled={entry.disabled}
        className={`flex w-full items-center text-left outline-none transition-colors disabled:opacity-40 ${mobile ? "min-h-[50px] gap-3.5 rounded-2xl px-4 text-[16px]" : "min-h-9 gap-2.5 rounded-[10px] px-2.5 text-[13.5px]"} ${entry.danger ? "text-danger hover:bg-danger/10 focus-visible:bg-danger/10" : "hover:bg-[var(--hover)] focus-visible:bg-[var(--hover)]"}`}
        onClick={() => {
          // A menu action may immediately open a dialog; give that dialog
          // a connected return target rather than the disappearing menu row.
          if (openerRef.current?.isConnected) openerRef.current.focus({ preventScroll: true });
          closeRef.current();
          entry.run();
        }}>
        <span className={`grid shrink-0 place-items-center opacity-80 ${mobile ? "w-5 [&>svg]:size-[19px]" : "w-4"}`}>{entry.icon}</span>
        <span className="min-w-0 flex-1 truncate">{entry.label}</span>
        {entry.hint && <kbd className="shrink-0 font-mono text-[11px] text-faint">{entry.hint}</kbd>}
      </button>
    );
  });

  return createPortal(
    mobile ? (
      <div className="pointer-events-none fixed inset-0 z-[66] flex items-end px-2 pt-[max(0.5rem,env(safe-area-inset-top))] pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        <div className="pointer-events-auto absolute inset-0 bg-scrim" aria-hidden="true" onClick={() => closeRef.current()} />
        <motion.div ref={ref} role="menu" tabIndex={-1}
          className="pointer-events-auto relative flex max-h-full min-h-0 w-full flex-col overflow-hidden rounded-[24px] bg-raised p-1.5 outline-none hairline"
          style={{ boxShadow: "var(--shadow-float)" }}
          initial={reduced ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: reduced ? 0 : 0.15 }}
          drag="y" dragControls={drag} dragListener={false}
          dragConstraints={{ top: 0, bottom: 0 }} dragElastic={{ top: 0, bottom: 0.7 }}
          onDragEnd={(_, info) => { if (info.offset.y > 90 || info.velocity.y > 500) closeRef.current(); }}
          onContextMenu={event => { event.preventDefault(); event.stopPropagation(); }}
        >
          <div aria-hidden="true" className="grid h-5 shrink-0 touch-none place-items-center" onPointerDown={event => drag.start(event)}>
            <span className="h-1 w-9 rounded-full bg-line-strong" />
          </div>
          <div className="min-h-0 touch-pan-y overflow-y-auto overscroll-contain">{rows}</div>
        </motion.div>
      </div>
    ) : (
      <motion.div ref={ref} role="menu" tabIndex={-1}
        className="fixed z-[66] max-h-[calc(100vh-1rem)] overflow-y-auto overscroll-contain rounded-2xl bg-raised/95 p-1.5 backdrop-blur-xl outline-none hairline supports-[height:100dvh]:max-h-[calc(100dvh-1rem)]"
        style={{ ...place, width: `min(${width}px, calc(100vw - 1rem))`, boxShadow: "var(--shadow-float)" }}
        initial={reduced ? false : { opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: reduced ? 0 : 0.12 }}
        onContextMenu={event => { event.preventDefault(); event.stopPropagation(); }}
      >
        {rows}
      </motion.div>
    ),
    document.body,
  );
}
