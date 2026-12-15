import { FilmSlateIcon, FolderSimpleIcon } from "@phosphor-icons/react";
import type { ArtworkDecision } from "../hooks/useMediaArtwork";

export function Artwork({ decision, alt = "", className = "" }: {
  decision: ArtworkDecision;
  alt?: string;
  className?: string;
}) {
  if (decision.kind === "mosaic" && decision.mosaic?.length) {
    return (
      <div className={`grid grid-cols-2 grid-rows-2 gap-0.5 overflow-hidden bg-surface ${className}`}>
        {decision.mosaic.slice(0, 4).map((src, i) => (
          <img key={src + i} src={src} alt="" loading="lazy" decoding="async" className="size-full object-cover" />
        ))}
      </div>
    );
  }
  if (decision.src) {
    return <img src={decision.src} alt={alt} loading="lazy" decoding="async" className={`object-cover ${className}`} />;
  }
  return (
    <span className={`grid place-items-center bg-surface text-faint ${className}`}>
      {decision.kind === "folder_icon" ? <FolderSimpleIcon size={28} /> : <FilmSlateIcon size={28} />}
    </span>
  );
}
