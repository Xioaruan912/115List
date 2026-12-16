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
    <div role="group" aria-label="播出月份" className="flex gap-1.5 overflow-x-auto p-1">
      {dates.map(d => {
        const active = d === activeDate;
        return (
          <button
            key={d}
            type="button"
            aria-pressed={active}
            onClick={() => onSelect(d)}
            className={`h-11 shrink-0 rounded-[10px] px-3 text-sm tabular transition-colors ${
              active ? "bg-accent text-accent-ink font-medium" : "bg-surface text-muted hairline hover:text-ink"
            }`}
          >
            {d}
          </button>
        );
      })}
    </div>
  );
}
