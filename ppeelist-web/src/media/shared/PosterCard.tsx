import type { ReactNode } from "react";
import { Artwork } from "./Artwork";
import type { ArtworkDecision } from "../hooks/useMediaArtwork";

export function PosterCard({
  title,
  subtitle,
  artwork,
  badge,
  onClick,
  onPointerDown,
  onContextMenu,
}: {
  title: string;
  subtitle?: string;
  artwork: ArtworkDecision;
  badge?: ReactNode;
  onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onPointerDown?: () => void;
  onContextMenu?: (e: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      onPointerDown={onPointerDown}
      onContextMenu={onContextMenu}
      className="tile group/card text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
    >
      <div
        className="relative aspect-[2/3] overflow-hidden rounded-[14px] bg-surface transition-transform duration-300 ease-[var(--ease-expo)] group-hover/card:-translate-y-1"
        style={{ boxShadow: "inset 0 0 0 1px var(--line), var(--shadow-lift)" }}
      >
        <Artwork decision={artwork} className="absolute inset-0 size-full" />
        {badge}
      </div>
      <p className="mt-2 truncate text-[13.5px] font-medium text-ink">{title}</p>
      {subtitle && <p className="truncate text-[12px] text-muted tabular">{subtitle}</p>}
    </button>
  );
}
