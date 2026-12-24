import { FilmSlateIcon, StarIcon } from "@phosphor-icons/react";
import { posterSrc, type LibraryItem } from "../../api/posters";

export function SeriesRelatedStrip({
  items,
  onSwitchItem,
}: {
  items: LibraryItem[];
  onSwitchItem?: (item: LibraryItem) => void;
}) {
  if (!items.length || !onSwitchItem) return null;
  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[15px] font-semibold text-ink">关联与衍生剧集</h3>
        <span className="text-[12.5px] text-muted tabular">{items.length} 部</span>
      </div>
      <div className="flex gap-3 overflow-x-auto pb-1 [scrollbar-width:none]">
        {items.map(it => (
          <button
            key={`${it.kind}:${it.id}:${it.path}`}
            type="button"
            aria-label={`切换至 ${it.title}`}
            onClick={() => onSwitchItem(it)}
            className="group/rel w-[108px] shrink-0 rounded-[10px] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent hover:opacity-95"
          >
            <div className="relative aspect-[2/3] overflow-hidden rounded-[10px] bg-surface hairline transition-transform duration-300 [@media(hover:hover)]:group-hover/rel:-translate-y-0.5">
              {it.poster ? (
                <img src={posterSrc(it.poster, "w185")} alt="" loading="lazy" className="size-full object-cover" />
              ) : (
                <span className="grid size-full place-items-center text-faint"><FilmSlateIcon size={22} /></span>
              )}
              {it.series_status === "miniseries" && (
                <span className="absolute left-1.5 top-1.5 rounded-full bg-black/70 px-2 py-0.5 text-[12px] font-medium text-white backdrop-blur-md">
                  限定剧
                </span>
              )}
            </div>
            <p className="mt-1.5 line-clamp-2 text-[12.5px] font-medium leading-snug text-ink">{it.title}</p>
            <p className="mt-0.5 flex items-center gap-1.5 text-[12px] text-muted tabular">
              {it.year ? <span>{it.year}</span> : null}
              {it.rating ? (
                <span className="inline-flex items-center gap-0.5">
                  <StarIcon size={10} weight="fill" className="text-accent-text" />{it.rating.toFixed(1)}
                </span>
              ) : null}
            </p>
          </button>
        ))}
      </div>
    </div>
  );
}
