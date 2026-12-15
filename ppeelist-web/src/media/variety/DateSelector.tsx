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
    <div className="flex flex-wrap gap-1.5">
      {dates.map(d => {
        const active = d === activeDate;
        return (
          <button
            key={d}
            type="button"
            onClick={() => onSelect(d)}
            className={`h-8 rounded-full px-3 text-[12.5px] tabular transition-colors ${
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
