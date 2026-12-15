import { CaretDownIcon, CheckIcon } from "@phosphor-icons/react";
import { useRef, useState } from "react";
import { Menu } from "./Menu";

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  hint?: string;
  badge?: string;
}

/**
 * A dropdown in the app's own style instead of the browser's: a field-like or
 * translucent stage button, and the choices in the shared menu (a popover that
 * grows out of the button on desktop, a bottom sheet on phones), the current one ticked.
 */
export function Select<T extends string>({ value, options, onChange, disabled, label, className = "", width, tone = "theme", variant = "field", heading }: {
  value: T;
  options: readonly (readonly [T, string] | SelectOption<T>)[];
  onChange: (value: T) => void;
  disabled?: boolean;
  label?: string;
  className?: string;
  width?: number;
  tone?: "theme" | "stage";
  variant?: "field" | "pill";
  heading?: string;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<{ x: number; y: number; width: number } | null>(null);
  const normalized: SelectOption<T>[] = options.map(opt =>
    Array.isArray(opt) ? { value: opt[0], label: opt[1] } : (opt as SelectOption<T>),
  );
  const current = normalized.find(opt => opt.value === value)?.label ?? value;
  const open = (): void => {
    const r = ref.current?.getBoundingClientRect();
    if (r) setAt({ x: r.left, y: r.bottom + 6, width: Math.max(r.width, width ?? 0, 180) });
  };
  const stage = tone === "stage";
  const baseClass = stage
    ? "flex items-center justify-between gap-2 rounded-[11px] bg-white/[0.11] text-left text-white ring-1 ring-inset ring-white/14 backdrop-blur-xl transition-[box-shadow,background-color] hover:bg-white/[0.17] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
    : variant === "pill"
      ? "inline-flex items-center justify-between gap-1.5 text-left transition-[box-shadow,background-color] hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      : "field flex items-center justify-between gap-2 text-left transition-[box-shadow,background-color] hover:bg-[var(--hover)]";
  const activeRing = at
    ? stage
      ? "!bg-white/[0.18] !ring-accent/70 shadow-[0_0_0_3px_rgb(196_236_92/0.16)]"
      : "!shadow-[inset_0_0_0_1px_var(--accent),0_0_0_4px_var(--accent-soft)]"
    : "";

  return (
    <>
      <button
        ref={ref}
        type="button"
        disabled={disabled}
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={!!at}
        data-value={value}
        onClick={open}
        className={`${baseClass} disabled:opacity-50 ${activeRing} ${className}`}
      >
        <span className="min-w-0 truncate">{current}</span>
        <CaretDownIcon
          size={13}
          weight="bold"
          className={`shrink-0 transition-transform duration-200 ${at ? "rotate-180" : ""} ${stage ? "text-white/65" : "text-faint"}`}
        />
      </button>
      <Menu
        open={!!at}
        x={at?.x ?? 0}
        y={at?.y ?? 0}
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
