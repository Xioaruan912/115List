import { motion, useDragControls, useReducedMotion } from "motion/react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useIsMobile } from "../hooks/useMedia";

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  hint?: string;
  badge?: string;
  active?: boolean;
  danger?: boolean;
  disabled?: boolean;
  run: () => void;
}

export type MenuEntry = MenuItem | "divider" | { heading: string };

export interface MenuAnchorRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

const EDGE = 8;
const GAP = 6;
const UI_EASE = [0.23, 1, 0.32, 1] as const;
const DRAWER_EASE = [0.32, 0.72, 0, 1] as const;

/** A viewport-bounded menu, presented as a bottom sheet on phones. */
export function Menu({
  open,
  x,
  y,
  onClose,
  entries,
  width = 220,
  tone = "theme",
  align = "left",
  maxHeight,
  anchorRect,
  triggerRef,
}: {
  open: boolean;
  x: number;
  y: number;
  onClose: () => void;
  entries: MenuEntry[];
  width?: number;
  tone?: "theme" | "dark";
  align?: "left" | "right";
  maxHeight?: number;
  anchorRect?: MenuAnchorRect | null;
  triggerRef?: RefObject<HTMLElement | null>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const mobile = useIsMobile();
  const reduced = useReducedMotion();
  const drag = useDragControls();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  const canAnimate =
    !reduced &&
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    typeof document !== "undefined" &&
    document.documentElement.dataset.motion !== "lite";

  const [mounted, setMounted] = useState(open);
  const lastEntriesRef = useRef<MenuEntry[]>(entries);
  if (open && entries.length > 0) lastEntriesRef.current = entries;

  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    if (!canAnimate) {
      setMounted(false);
      return;
    }
    const timer = window.setTimeout(() => setMounted(false), mobile ? 200 : 140);
    return () => window.clearTimeout(timer);
  }, [open, canAnimate, mobile]);

  const [place, setPlace] = useState({ left: EDGE, top: EDGE, origin: "50% 0%", above: false });

  useLayoutEffect(() => {
    const box = ref.current;
    if (!open || mobile || !box) return;
    // Measure after max-height/width are applied so even a tall menu can flip
    // or clamp its whole scrollport without covering its own trigger button.
    const { offsetHeight: h, offsetWidth: w } = box;
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = document.documentElement.clientHeight || window.innerHeight;
    if (anchorRect) {
      const belowTop = anchorRect.bottom + GAP;
      const aboveTop = anchorRect.top - GAP - h;
      const flipY = belowTop + h + EDGE > vh && (aboveTop >= EDGE || anchorRect.top > vh - anchorRect.bottom);
      const top = Math.max(EDGE, Math.min(flipY ? aboveTop : belowTop, vh - h - EDGE));

      const rawLeft = align === "right" ? anchorRect.right - w : anchorRect.left;
      const flipX = align === "left"
        ? (rawLeft + w + EDGE > vw && anchorRect.right - w >= EDGE)
        : (rawLeft < EDGE && anchorRect.left + w + EDGE <= vw);
      const targetLeft = flipX ? (align === "left" ? anchorRect.right - w : anchorRect.left) : rawLeft;
      const left = Math.max(EDGE, Math.min(targetLeft, vw - w - EDGE));

      const anchorMidX = (anchorRect.left + anchorRect.right) / 2;
      const ox = w > 28
        ? `${Math.round(Math.max(14, Math.min(w - 14, anchorMidX - left)))}px`
        : (align === "right" || flipX ? "100%" : "0%");
      setPlace({ left, top, origin: `${ox} ${flipY ? "100%" : "0%"}`, above: flipY });
      return;
    }
    const baseLeft = align === "right" ? x - w : x;
    const flipX = align === "left" && x + w + EDGE > vw;
    const flipY = y + h + EDGE > vh && y - h - EDGE >= EDGE;
    setPlace({
      left: Math.max(EDGE, Math.min(flipX ? x - w : baseLeft, vw - w - EDGE)),
      top: Math.max(EDGE, Math.min(flipY ? y - h : y, vh - h - EDGE)),
      origin: `${align === "right" || flipX ? "100%" : "0%"} ${flipY ? "100%" : "0%"}`,
      above: flipY,
    });
  }, [
    open,
    x,
    y,
    width,
    entries.length,
    mobile,
    align,
    maxHeight,
    anchorRect?.top,
    anchorRect?.bottom,
    anchorRect?.left,
    anchorRect?.right,
  ]);

  const pendingFocusRef = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    if (!open) {
      const target = pendingFocusRef.current;
      pendingFocusRef.current = null;
      if (target?.isConnected && !target.closest("[inert]")) {
        target.focus({ preventScroll: true });
      }
      return;
    }
    const box = ref.current;
    if (!box) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    openerRef.current = opener;
    box.focus({ preventScroll: true });

    const activeBtn = box.querySelector<HTMLElement>('[data-active-item="true"]');
    const scroller = mobile ? box.querySelector<HTMLElement>("[data-menu-scroll]") : box;
    if (activeBtn && scroller && scroller.scrollHeight > scroller.clientHeight) {
      const targetTop = activeBtn.offsetTop - scroller.clientHeight / 2 + activeBtn.offsetHeight / 2;
      scroller.scrollTop = Math.max(0, targetTop);
    }

    const close = () => closeRef.current();
    const onDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || box.contains(event.target)) return;
      if (triggerRef?.current?.contains(event.target)) return;
      close();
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
        pendingFocusRef.current = opener;
        opener.focus({ preventScroll: true });
      }
    };
  }, [open, mobile, triggerRef]);

  if (!open && (!mounted || !canAnimate)) return null;

  const shownEntries = open ? entries : lastEntriesRef.current;
  const dark = tone === "dark";
  const rows = shownEntries.map((entry, index) => {
    if (entry === "divider") {
      return <div key={index} role={open ? "separator" : undefined} className={`my-1 h-px ${dark ? "bg-white/10" : "bg-line"} ${mobile ? "mx-3" : "mx-2"}`} />;
    }
    if ("heading" in entry) {
      return <p key={index} className={`truncate font-medium ${dark ? "text-white/45" : "text-faint"} ${mobile ? "px-4 pb-1.5 pt-1 text-center text-[13px]" : "px-2.5 pt-1.5 pb-1 text-[12px]"}`}>{entry.heading}</p>;
    }
    return (
      <button
        type="button"
        role={open ? "menuitem" : undefined}
        tabIndex={open ? undefined : -1}
        data-active-item={entry.active ? "true" : undefined}
        key={index}
        disabled={entry.disabled || !open}
        className={`flex w-full items-center text-left outline-none transition-[background-color,color,transform] duration-150 ease-[var(--ease-expo)] enabled:active:scale-[0.985] disabled:opacity-40 ${mobile ? "min-h-[50px] gap-3.5 rounded-2xl px-4 text-[16px]" : "min-h-9 gap-2.5 rounded-[10px] px-2.5 text-[13.5px]"} ${entry.danger ? "text-danger hover:bg-danger/10 focus-visible:bg-danger/10" : dark ? (entry.active ? "bg-[#c4ec5c]/15 font-medium text-[#c4ec5c]" : "text-white/90 hover:bg-white/10 focus-visible:bg-white/12") : (entry.active ? "bg-accent-soft font-medium text-accent-text" : "hover:bg-[var(--hover)] focus-visible:bg-[var(--hover)]")}`}
        onClick={() => {
          if (!open) return;
          // A menu action may immediately open a dialog; give that dialog
          // a connected return target rather than the disappearing menu row.
          if (openerRef.current?.isConnected) openerRef.current.focus({ preventScroll: true });
          closeRef.current();
          entry.run();
        }}
      >
        <span className={`grid shrink-0 place-items-center ${entry.active ? "opacity-100" : "opacity-80"} ${mobile ? "w-5 [&>svg]:size-[19px]" : "w-4"}`}>{entry.icon}</span>
        <span className="min-w-0 flex-1 truncate">{entry.label}</span>
        {entry.badge && <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10.5px] font-medium ${dark ? "bg-white/12 text-white/75" : "bg-[var(--hover)] text-muted"}`}>{entry.badge}</span>}
        {entry.hint && <kbd className={`shrink-0 font-mono text-[11px] tabular ${dark ? (entry.active ? "text-[#c4ec5c]/80" : "text-white/45") : "text-faint"}`}>{entry.hint}</kbd>}
      </button>
    );
  });

  const darkSurfaceStyle = {
    boxShadow: "inset 0 1px 0 rgb(255 255 255 / 0.14), inset 0 0 0 1px rgb(255 255 255 / 0.10), 0 24px 54px -12px rgb(0 0 0 / 0.78)",
  };
  const themeSurfaceStyle = {
    boxShadow: "inset 0 0 0 1px var(--line-strong), var(--shadow-float)",
  };

  return createPortal(
    mobile ? (
      <div
        aria-hidden={!open || undefined}
        inert={!open || undefined}
        className="pointer-events-none fixed inset-0 z-[66] flex items-end px-2 pt-[max(0.5rem,env(safe-area-inset-top))] pb-[max(0.5rem,env(safe-area-inset-bottom))]"
      >
        <motion.div
          aria-hidden="true"
          className={`absolute inset-0 bg-scrim ${open ? "pointer-events-auto" : "pointer-events-none"}`}
          initial={canAnimate ? { opacity: 0 } : false}
          animate={{ opacity: open ? 1 : 0 }}
          transition={{ duration: canAnimate ? (open ? 0.2 : 0.17) : 0, ease: UI_EASE }}
          onClick={() => { if (open) closeRef.current(); }}
        />
        <motion.div
          ref={ref}
          role={open ? "menu" : undefined}
          tabIndex={open ? -1 : undefined}
          className={`relative flex max-h-full min-h-0 w-full flex-col overflow-hidden rounded-[24px] p-1.5 outline-none backdrop-blur-2xl backdrop-saturate-150 ${open ? "pointer-events-auto" : "pointer-events-none"} ${dark ? "bg-[#141518]/94 text-white" : "bg-raised/96 text-ink"}`}
          style={dark ? darkSurfaceStyle : themeSurfaceStyle}
          initial={canAnimate ? { opacity: 0.6, y: "100%" } : false}
          animate={open ? { opacity: 1, y: 0 } : { opacity: 0, y: "100%" }}
          transition={{ duration: canAnimate ? (open ? 0.26 : 0.19) : 0, ease: DRAWER_EASE }}
          drag={open ? "y" : false}
          dragControls={drag}
          dragListener={false}
          dragConstraints={{ top: 0, bottom: 0 }}
          dragElastic={{ top: 0, bottom: 0.7 }}
          onDragEnd={(_, info) => { if (open && (info.offset.y > 90 || info.velocity.y > 500)) closeRef.current(); }}
          onContextMenu={event => { event.preventDefault(); event.stopPropagation(); }}
        >
          <div aria-hidden="true" className="grid h-5 shrink-0 touch-none place-items-center" onPointerDown={event => { if (open) drag.start(event); }}>
            <span className={`h-1 w-9 rounded-full ${dark ? "bg-white/25" : "bg-line-strong"}`} />
          </div>
          <div data-menu-scroll className="min-h-0 touch-pan-y overflow-y-auto overscroll-contain pb-0.5">{rows}</div>
        </motion.div>
      </div>
    ) : (
      <motion.div
        ref={ref}
        role={open ? "menu" : undefined}
        aria-hidden={!open || undefined}
        inert={!open || undefined}
        tabIndex={open ? -1 : undefined}
        className={`fixed z-[66] max-h-[calc(100vh-1rem)] overflow-y-auto overscroll-contain rounded-[16px] p-1.5 backdrop-blur-2xl backdrop-saturate-150 outline-none supports-[height:100dvh]:max-h-[calc(100dvh-1rem)] ${open ? "pointer-events-auto" : "pointer-events-none"} ${dark ? "bg-[#141518]/92 text-white" : "bg-raised/97 text-ink"}`}
        style={{
          left: place.left,
          top: place.top,
          transformOrigin: place.origin,
          width: `min(${width}px, calc(100vw - 1rem))`,
          ...(maxHeight ? { maxHeight: `min(${maxHeight}px, calc(100dvh - 1rem))` } : {}),
          ...(dark ? darkSurfaceStyle : themeSurfaceStyle),
        }}
        initial={canAnimate ? { opacity: 0, scale: 0.95, y: place.above ? 5 : -5 } : false}
        animate={open ? { opacity: 1, scale: 1, y: 0 } : { opacity: 0, scale: 0.96, y: place.above ? 4 : -4 }}
        transition={{ duration: canAnimate ? (open ? 0.18 : 0.13) : 0, ease: UI_EASE }}
        onContextMenu={event => { event.preventDefault(); event.stopPropagation(); }}
      >
        {rows}
      </motion.div>
    ),
    document.body,
  );
}
