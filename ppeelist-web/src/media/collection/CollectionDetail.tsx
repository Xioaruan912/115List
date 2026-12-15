import { Hero } from "../shared/Hero";
import { PosterCard } from "../shared/PosterCard";
import { resolveArtwork, useMediaArtwork } from "../hooks/useMediaArtwork";
import type { LibraryItem } from "../core/types";

export function CollectionDetail({
  name,
  members,
  onOpenMember,
}: {
  name: string;
  members: LibraryItem[];
  onOpenMember: (item: LibraryItem) => void;
}) {
  const childPosters = members.map(m => m.poster).filter((p): p is string => !!p);
  const artwork = useMediaArtwork({
    mediaKind: "collection",
    role: "collection_dir",
    childPosters,
  });

  return (
    <div className="space-y-4">
      <Hero
        title={name}
        kindLabel="合集"
        metaLine={`共 ${members.length} 部作品`}
        poster={artwork}
      />
      <div className="grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-5">
        {members.map(member => (
          <PosterCard
            key={member.path}
            title={member.title}
            subtitle={member.year ? String(member.year) : undefined}
            artwork={resolveArtwork({
              mediaKind: member.kind === "tv" ? "series" : "movie",
              role: "work",
              moviePoster: member.poster,
              seriesPoster: member.poster,
            })}
            onClick={() => onOpenMember(member)}
          />
        ))}
      </div>
    </div>
  );
}
