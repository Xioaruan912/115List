import type { ReactNode } from "react";
import { Artwork } from "./Artwork";
import { Rating } from "./Rating";
import type { ArtworkDecision } from "../hooks/useMediaArtwork";

export function Hero({
  title,
  kindLabel,
  metaLine,
  rating,
  overview,
  backdropSrc,
  poster,
  actions,
  extra,
}: {
  title: string;
  kindLabel?: string;
  metaLine?: string;
  rating?: number;
  overview?: string;
  backdropSrc?: string;
  poster: ArtworkDecision;
  actions?: ReactNode;
  extra?: ReactNode;
}) {
  return (
    <div className="detail-hero relative overflow-hidden rounded-[22px] bg-[#121215] p-5 text-white sm:p-6">
      {backdropSrc && (
        <img
          src={backdropSrc}
          alt=""
          aria-hidden
          className="pointer-events-none absolute inset-0 size-full object-cover opacity-30 blur-[2px] scale-105"
        />
      )}
      <div className="relative z-10 flex flex-col gap-5 sm:flex-row sm:items-end">
        <div className="w-28 shrink-0 overflow-hidden rounded-[14px] bg-white/10 shadow-xl sm:w-36 aspect-[2/3]">
          <Artwork decision={poster} className="size-full" />
        </div>
        <div className="min-w-0 flex-1 space-y-2.5">
          {kindLabel && (
            <span className="inline-flex items-center rounded-full bg-white/10 px-2.5 py-0.5 text-[11.5px] font-medium text-white/85">
              {kindLabel}
            </span>
          )}
          <h2 className="text-xl font-semibold tracking-[-0.03em] text-white sm:text-2xl">{title}</h2>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-white/75">
            {metaLine && <span>{metaLine}</span>}
            <Rating value={rating} className="text-white" />
          </div>
          {overview && <p className="line-clamp-3 max-w-[65ch] text-[13.5px] leading-relaxed text-white/80">{overview}</p>}
          {actions && <div className="pt-1">{actions}</div>}
          {extra}
        </div>
      </div>
    </div>
  );
}
