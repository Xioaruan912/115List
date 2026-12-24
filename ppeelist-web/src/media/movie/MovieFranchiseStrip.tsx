import { FilmSlateIcon, MagnetIcon, StarIcon } from "@phosphor-icons/react";
import { posterSrc, type LibraryItem } from "../../api/posters";
import type { FranchisePart } from "../core/detail";

export function MovieFranchiseStrip({
  collectionName,
  parts,
  canFind,
  onSelectOwned,
  onFindTitle,
}: {
  collectionName?: string;
  parts: FranchisePart[];
  canFind?: boolean;
  onSelectOwned?: (item: LibraryItem) => void;
  onFindTitle?: (title: string) => void;
}) {
  if (parts.length <= 1) return null;
  const ownedCount = parts.filter(p => !!p.ownedItem).length;

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[15px] font-semibold text-ink">
          {collectionName ? `${collectionName.replace(/[（(]系列[）)]$|系列$|\s*Collection$/i, "").trim()} · 系列时间线` : "所属系列时间线"}
        </h3>
        <span className="text-[12.5px] text-muted tabular">已入库 {ownedCount}/{parts.length} 部</span>
      </div>
      <div className="flex gap-3 overflow-x-auto pb-1 [scrollbar-width:none]">
        {parts.map((part, idx) => {
          const owned = part.ownedItem;
          const isCurrent = !!part.current;
          const findable = !owned && !isCurrent && !!part.released && !!canFind && !!onFindTitle;
          const clickable = (!!owned && !isCurrent && !!onSelectOwned) || findable;

          const titleWithYear = part.year ? `${part.title} (${part.year})` : part.title;
          const ariaLabel = isCurrent
            ? `当前影片：${titleWithYear}`
            : owned
              ? `切换至 ${titleWithYear}`
              : findable
                ? `搜索 ${titleWithYear} 资源`
                : titleWithYear;

          return (
            <button
              key={`${part.kind ?? "movie"}-${part.id}-${idx}`}
              type="button"
              aria-label={ariaLabel}
              disabled={!clickable}
              onClick={() => {
                if (owned && !isCurrent && onSelectOwned) onSelectOwned(owned);
                else if (findable) onFindTitle!(part.title);
              }}
              className={`group/fr w-[108px] shrink-0 rounded-[10px] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${isCurrent ? "" : owned ? "hover:opacity-95" : "opacity-65 enabled:hover:opacity-95"}`}
            >
              <div
                className={`relative aspect-[2/3] overflow-hidden rounded-[10px] bg-surface transition-transform duration-300 [@media(hover:hover)]:group-enabled/fr:group-hover/fr:-translate-y-0.5 ${
                  isCurrent ? "ring-2 ring-accent" : "hairline"
                }`}
              >
                {part.poster || owned?.poster ? (
                  <img src={posterSrc(part.poster || owned?.poster, "w185")} alt="" loading="lazy" className="size-full object-cover" />
                ) : (
                  <span className="grid size-full place-items-center text-faint"><FilmSlateIcon size={22} /></span>
                )}
                {isCurrent && (
                  <span className="absolute left-1.5 top-1.5 rounded-full bg-accent px-2 py-0.5 text-[12px] font-semibold text-accent-ink">
                    当前
                  </span>
                )}
                {!owned && !isCurrent && (
                  <span className="absolute inset-x-1.5 bottom-1.5 flex items-center justify-center gap-1 rounded-full bg-black/75 px-2 py-0.5 text-[12px] font-medium text-white backdrop-blur-md">
                    {findable ? <><MagnetIcon size={11} />找资源</> : part.released ? "未入库" : part.release ? part.release.slice(0, 7) : "待映"}
                  </span>
                )}
              </div>
              <p className={`mt-1.5 line-clamp-2 text-[12.5px] font-medium leading-snug ${isCurrent ? "text-accent-text" : "text-ink"}`}>
                {part.title}
              </p>
              <p className="mt-0.5 flex items-center gap-1.5 text-[12px] text-muted tabular">
                {part.year ? <span>{part.year}</span> : null}
                {part.rating ? <span className="inline-flex items-center gap-0.5"><StarIcon size={10} weight="fill" className="text-accent-text" />{part.rating.toFixed(1)}</span> : null}
              </p>
            </button>
          );
        })}
      </div>
    </div>
  );
}
