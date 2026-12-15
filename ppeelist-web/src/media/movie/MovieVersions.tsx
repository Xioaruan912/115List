export interface MovieVersionItem {
  path: string;
  name: string;
  tags: string[];
  size?: number;
}

export function MovieVersions({
  versions,
  selectedPath,
  onSelect,
}: {
  versions: MovieVersionItem[];
  selectedPath?: string;
  onSelect: (version: MovieVersionItem) => void;
}) {
  if (versions.length <= 1) return null;
  return (
    <div className="space-y-2">
      <p className="text-[12.5px] font-medium text-muted">可用版本</p>
      <div className="flex flex-wrap gap-2">
        {versions.map(v => {
          const active = v.path === selectedPath;
          return (
            <button
              key={v.path}
              type="button"
              onClick={() => onSelect(v)}
              className={`inline-flex items-center gap-1.5 rounded-[10px] px-3 py-1.5 text-[12.5px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                active ? "bg-accent text-accent-ink font-medium" : "bg-surface text-muted hairline hover:text-ink"
              }`}
            >
              <span>{v.tags.length ? v.tags.join(" · ") : v.name}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
