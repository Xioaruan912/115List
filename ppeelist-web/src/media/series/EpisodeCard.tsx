import { PlayIcon } from "@phosphor-icons/react";
import { Artwork } from "../shared/Artwork";
import { useMediaArtwork } from "../hooks/useMediaArtwork";

export function EpisodeCard({
  episodeNumber,
  title,
  still,
  backdrop,
  available,
  progressRatio = 0,
  onPlay,
}: {
  episodeNumber: number;
  title: string;
  still?: string;
  backdrop?: string;
  available: boolean;
  progressRatio?: number;
  onPlay?: () => void;
}) {
  const artwork = useMediaArtwork({
    mediaKind: "series",
    role: "episode",
    episodeStill: still,
    seriesBackdrop: backdrop,
  });

  return (
    <button
      type="button"
      disabled={!available}
      onClick={onPlay}
      className={`group flex items-center gap-3 rounded-[14px] p-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
        available ? "bg-surface hover:bg-raised" : "bg-surface/40 opacity-50 cursor-not-allowed"
      }`}
    >
      <div className="relative aspect-video w-28 shrink-0 overflow-hidden rounded-[10px] bg-black/20">
        <Artwork decision={artwork} className="size-full" />
        {available && (
          <span className="absolute inset-0 grid place-items-center bg-black/30 opacity-0 transition-opacity group-hover:opacity-100">
            <PlayIcon size={18} weight="fill" className="text-white" />
          </span>
        )}
        {progressRatio > 0 && (
          <span className="absolute inset-x-0 bottom-0 h-1 bg-black/40">
            <span className="block h-full bg-accent" style={{ width: `${Math.min(100, Math.round(progressRatio * 100))}%` }} />
          </span>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-[12px] font-medium text-muted tabular">第 {episodeNumber} 集</p>
        <p className="truncate text-[13.5px] font-medium text-ink">{title || `第 ${episodeNumber} 集`}</p>
      </div>
    </button>
  );
}
