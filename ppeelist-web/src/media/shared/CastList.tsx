import { UserIcon } from "@phosphor-icons/react";
import type { PersonCredit } from "../../api/libraryExtra";
import { posterSrc } from "../../api/posters";

export function CastList({ cast, onSelect }: { cast: PersonCredit[]; onSelect?: (person: PersonCredit) => void }) {
  if (!cast.length) return null;
  return (
    <div className="flex gap-3 overflow-x-auto pb-1">
      {cast.map(person => (
        <button
          key={`${person.id}-${person.role ?? person.job ?? ""}`}
          type="button"
          onClick={() => onSelect?.(person)}
          className="group flex w-20 shrink-0 flex-col items-center text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-[10px] p-1"
        >
          <div className="size-14 overflow-hidden rounded-full bg-surface hairline">
            {person.avatar ? (
              <img src={posterSrc(person.avatar, "w185")} alt={person.name} loading="lazy" className="size-full object-cover" />
            ) : (
              <span className="grid size-full place-items-center text-faint"><UserIcon size={20} /></span>
            )}
          </div>
          <span className="mt-1.5 w-full truncate text-[12px] font-medium text-ink">{person.name}</span>
          {(person.role || person.job) && (
            <span className="w-full truncate text-[11px] text-muted">{person.role || person.job}</span>
          )}
        </button>
      ))}
    </div>
  );
}
