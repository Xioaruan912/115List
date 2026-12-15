export function SeasonSelector({
  seasons,
  activeSeason,
  onSelect,
}: {
  seasons: { season: number; name: string }[];
  activeSeason: number;
  onSelect: (season: number) => void;
}) {
  if (!seasons.length) return null;
  return (
    <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="季度选择">
      {seasons.map(s => {
        const active = s.season === activeSeason;
        return (
          <button
            key={s.season}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onSelect(s.season)}
            className={`h-8 rounded-full px-3.5 text-[12.5px] tabular transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
              active ? "bg-accent text-accent-ink font-medium" : "bg-surface text-muted hairline hover:text-ink"
            }`}
          >
            {s.name}
          </button>
        );
      })}
    </div>
  );
}
