import { DiscIcon, FilmSlateIcon, FolderOpenIcon, MagnetIcon, StarIcon } from "@phosphor-icons/react";
import { posterSrc, type LibraryItem } from "../../api/posters";
import type { Films, FilmPart } from "../../api/series";
import { basename, join, parent } from "../../lib/path";
import { Sheet } from "../../components/Sheet";
import { resolveFranchiseFindBase } from "../services/resourceQuery";

import type { CollectionTarget } from "../core/detail";
export type { CollectionTarget };

export function CollectionDetail({
  open = true, target, films, allItems, canFind, libraryPaths = [], finderFolder, openFinder, openViewerAt, onOpenDir, handleClose, onSelect,
}: {
  open?: boolean;
  target: CollectionTarget;
  films?: Films | null;
  allItems: LibraryItem[];
  canFind: boolean;
  libraryPaths?: readonly string[];
  finderFolder?: string;
  openFinder: (title: string, base: string) => void;
  openViewerAt: (dir: string, name: string) => void;
  onOpenDir: (dir: string) => void;
  handleClose: () => void;
  onSelect: (item: LibraryItem) => void;
}) {
  const inventory = new Map(allItems.map(item => [item.kind + ":" + item.id, item]));
  const members = [...target.members].sort((a, b) => (a.year ?? 9999) - (b.year ?? 9999));
  const parts: FilmPart[] = films?.parts?.length
    ? films.parts
    : members.map(m => ({
        id: m.id,
        title: m.title,
        original: m.original,
        year: m.year,
        poster: m.poster,
        backdrop: m.backdrop,
        overview: m.overview,
        rating: m.rating,
        place: m.path,
        released: true,
        kind: m.kind,
      }));

  // Merge TMDB parts with full library inventory so cross-folder sequels never read as missing.
  const mergedParts = parts.map(p => {
    const libMatch = members.find(m => m.id === p.id && m.kind === (p.kind ?? "movie")) ?? inventory.get((p.kind ?? "movie") + ":" + p.id);
    return { part: p, owned: libMatch };
  });
  const ownedCount = mergedParts.filter(x => x.owned || x.part.place).length;
  const missingParts = mergedParts.filter(x => !x.owned && !x.part.place && x.part.released);
  const backdrop = films?.backdrop || members.find(m => m.backdrop)?.backdrop || members[0]?.poster;
  const baseDir = target.dir || (members[0]
    ? resolveFranchiseFindBase({
        itemPath: members[0].path,
        isFile: members[0].file,
        libraryPaths,
        finderFolder,
      })
    : (finderFolder || libraryPaths[0] || ""));

  return (
    <Sheet open={open} onClose={handleClose} width={860} title="系列合集">
      <div className="space-y-5">
        <div className="relative overflow-hidden rounded-[16px] bg-stage p-5 text-white sm:p-6" style={{ boxShadow: "inset 0 0 0 1px var(--line)" }}>
          {backdrop && (
            <img src={posterSrc(backdrop, "w780")} alt="" className="absolute inset-0 size-full object-cover opacity-35" />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-stage via-stage/80 to-stage/35" />
          <div className="relative flex flex-wrap items-end justify-between gap-4">
            <div className="min-w-0">
              <h2 className="text-[clamp(22px,3vw,30px)] font-semibold tracking-tight">{target.name}</h2>
              <p className="mt-1.5 flex flex-wrap items-center gap-2.5 text-[14px] text-white/80 tabular">
                <span>共 {mergedParts.length} 部</span>
                <span className="rounded-full bg-accent/20 px-2.5 py-0.5 text-[13px] font-medium text-accent">已入库 {ownedCount} 部</span>
                {missingParts.length > 0 && (
                  <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-[13px] text-white">缺 {missingParts.length} 部</span>
                )}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {canFind && missingParts.length > 0 && (
                <button type="button" className="btn btn-primary h-10 px-4 text-[14px]"
                  onClick={() => openFinder(missingParts.length === 1 ? missingParts[0].part.title : target.name, baseDir || "/影视库")}>
                  <MagnetIcon size={15} />{missingParts.length === 1 ? `找《${missingParts[0].part.title}》` : `找缺的 ${missingParts.length} 部`}
                </button>
              )}
              {baseDir && (
                <button type="button" className="btn h-10 bg-white/12 px-4 text-[14px] text-white hover:bg-white/20"
                  onClick={() => { handleClose(); onOpenDir(baseDir); }}>
                  <FolderOpenIcon size={15} />打开目录
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-4 sm:gap-4">
          {mergedParts.map(({ part, owned }) => {
            const here = !!(owned || part.place);
            const findable = !here && part.released && canFind;
            return (
              <button
                key={`${part.kind ?? "movie"}-${part.id}-${part.title}`}
                type="button"
                disabled={!here && !findable}
                onClick={() => {
                  if (owned) {
                    if (owned.file) openViewerAt(parent(owned.path), basename(owned.path));
                    else onSelect(owned);
                  } else if (part.place) {
                    const resolved = part.place.startsWith("/") ? part.place : join(baseDir, part.place);
                    if (/\.[a-z0-9]{2,4}$/i.test(resolved)) openViewerAt(parent(resolved), basename(resolved));
                    else { handleClose(); onOpenDir(resolved); }
                  } else if (findable) {
                    openFinder(part.title, baseDir || "/影视库");
                  }
                }}
                className={`group/part text-left ${here ? "" : "opacity-55 enabled:hover:opacity-90"}`}
              >
                <div className="relative aspect-[2/3] overflow-hidden rounded-[12px] bg-surface transition-transform duration-300 ease-[var(--ease-expo)] [@media(hover:hover)]:group-enabled/part:group-hover/part:-translate-y-1"
                  style={{ boxShadow: "inset 0 0 0 1px var(--line)" }}>
                  {part.poster || owned?.poster
                    ? <img src={posterSrc(part.poster || owned?.poster, "w342")} alt="" loading="lazy" className="size-full object-cover" />
                    : <span className="grid size-full place-items-center text-faint"><FilmSlateIcon size={28} /></span>}
                  {owned?.iso && (
                    <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-full bg-black/65 px-2.5 py-0.5 text-[12px] font-medium text-white backdrop-blur-md">
                      <DiscIcon size={12} className="text-accent" />ISO
                    </span>
                  )}
                  {!here && (
                    <span className="absolute inset-x-2 bottom-2 flex items-center justify-center gap-1 rounded-full bg-black/70 px-2.5 py-1 text-[12px] font-medium text-white backdrop-blur-md">
                      {findable ? <><MagnetIcon size={12} />找资源</> : part.released ? "未下载" : part.release ? `${part.release.slice(0, 7)} 上映` : "待映"}
                    </span>
                  )}
                </div>
                <p className="mt-2 line-clamp-2 text-[14.5px] font-medium leading-snug text-ink">{part.title}</p>
                <p className="mt-0.5 flex items-center gap-2 text-[13px] text-muted tabular">
                  {part.year ? <span>{part.year}</span> : null}
                  {part.rating ? <span className="inline-flex items-center gap-0.5"><StarIcon size={11} weight="fill" className="text-accent-text" />{part.rating.toFixed(1)}</span> : null}
                </p>
              </button>
            );
          })}
        </div>
      </div>
    </Sheet>
  );
}
