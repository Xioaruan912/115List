import { CaretDownIcon, CheckIcon } from "@phosphor-icons/react";
import { useRef, useState } from "react";
import { Menu, type MenuAnchorRect } from "./Menu";

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  hint?: string;
  badge?: string;
}

interface SelectState extends MenuAnchorRect {
  width: number;
}

/**
 * A dropdown in the app's own style instead of the browser's: a field-like or
 * translucent stage button, and the choices in the shared menu (a popover that
 * grows out of the button on desktop, a bottom sheet on phones), the current one ticked.
 */
export function Select<T extends string>({
  id,
  value,
  options,
  onChange,
  disabled,
  label,
  placeholder,
  className = "",
  width,
  tone = "theme",
  variant = "field",
  heading,
}: {
  id?: string;
  value: T;
  options: readonly (readonly [T, string] | SelectOption<T>)[];
  onChange: (value: T) => void;
  disabled?: boolean;
  label?: string;
  placeholder?: string;
  className?: string;
  width?: number;
  tone?: "theme" | "stage";
  variant?: "field" | "pill";
  heading?: string;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<SelectState | null>(null);
  const normalized: SelectOption<T>[] = options.map(opt =>
    Array.isArray(opt) ? { value: opt[0], label: opt[1] } : (opt as SelectOption<T>),
  );
  const matched = normalized.find(opt => opt.value === value);
  const current = matched?.label ?? (value === "" && placeholder ? placeholder : value);
  const isPlaceholder = !matched && value === "" && !!placeholder;

  const openMenu = (): void => {
    const r = ref.current?.getBoundingClientRect();
    if (r) {
      setAt({
        top: r.top,
        bottom: r.bottom,
        left: r.left,
        right: r.right,
        width: Math.max(r.width, width ?? 0, 180),
      });
    }
  };

  const toggle = (): void => {
    if (at) setAt(null);
    else openMenu();
  };

  const stage = tone === "stage";
  const baseClass = stage
    ? "flex items-center justify-between gap-2 rounded-[11px] bg-white/[0.11] text-left text-white ring-1 ring-inset ring-white/14 backdrop-blur-xl transition-[transform,box-shadow,background-color] duration-150 ease-[var(--ease-expo)] enabled:hover:bg-white/[0.17] enabled:active:scale-[0.985] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
    : variant === "pill"
      ? "inline-flex items-center justify-between gap-1.5 text-left transition-[transform,box-shadow,background-color] duration-150 ease-[var(--ease-expo)] enabled:hover:bg-[var(--hover)] enabled:active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      : "field flex items-center justify-between gap-2 text-left transition-[transform,box-shadow,background-color] duration-150 ease-[var(--ease-expo)] enabled:hover:bg-[var(--hover)] enabled:active:scale-[0.99]";
  const activeRing = at
    ? stage
      ? "!bg-white/[0.18] !ring-accent/70 shadow-[0_0_0_3px_rgb(196_236_92/0.16)]"
      : "!shadow-[inset_0_0_0_1px_var(--accent),0_0_0_4px_var(--accent-soft)]"
    : "";

  return (
    <>
      <button
        id={id}
        ref={ref}
        type="button"
        disabled={disabled}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={!!at}
        data-value={value}
        onClick={toggle}
        onKeyDown={event => {
          if (!at && !disabled && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault();
            openMenu();
          }
        }}
        className={`${baseClass} disabled:opacity-50 ${activeRing} ${className}`}
      >
        <span className={`min-w-0 truncate ${isPlaceholder ? "text-faint" : ""}`}>{current}</span>
        <CaretDownIcon
          size={13}
          weight="bold"
          className={`shrink-0 transition-transform duration-200 ease-[var(--ease-expo)] ${at ? "rotate-180" : ""} ${stage ? "text-white/65" : "text-faint"}`}
        />
      </button>
      <Menu
        open={!!at}
        x={at?.left ?? 0}
        y={(at?.bottom ?? 0) + 6}
        anchorRect={at}
        triggerRef={ref}
        width={at?.width}
        maxHeight={340}
        tone={stage ? "dark" : "theme"}
        onClose={() => setAt(null)}
        entries={[
          ...(heading ? [{ heading }] : []),
          ...normalized.map(opt => {
            const selected = opt.value === value;
            return {
              label: opt.label,
              hint: opt.hint,
              badge: opt.badge,
              active: selected,
              icon: selected
                ? <CheckIcon size={14} weight="bold" className={stage ? "text-accent" : "text-accent-text"} />
                : <span className="size-3.5" />,
              run: () => { if (opt.value !== value) onChange(opt.value); },
            };
          }),
        ]}
      />
    </>
  );
}
