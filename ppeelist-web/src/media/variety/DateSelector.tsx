import { motion } from "motion/react";
import { spring } from "../../lib/motion";

export function DateSelector({
  dates,
  activeDate,
  onSelect,
}: {
  dates: string[];
  activeDate: string;
  onSelect: (date: string) => void;
}) {
  if (!dates.length) return null;
  return (
    <div role="group" aria-label="播出月份" className="-mx-1 flex max-w-full items-center gap-1.5 overflow-x-auto px-1 py-0.5 [scrollbar-width:none]">
      {dates.map(d => {
        const active = d === activeDate;
        return (
          <button
            key={d}
            type="button"
            aria-pressed={active}
            onClick={() => onSelect(d)}
            className={`relative h-8 shrink-0 rounded-full px-3.5 text-[13px] font-medium tabular transition-colors touch:h-11 ${
              active ? "text-accent-ink" : "bg-surface text-muted hairline hover:text-ink"
            }`}
          >
            {active && <motion.span layoutId="variety-date-pill" className="absolute inset-0 rounded-full bg-accent" transition={spring.snappy} />}
            <span className="relative">{d}</span>
          </button>
        );
      })}
    </div>
  );
}
