import { PlayIcon, SubtitlesIcon } from "@phosphor-icons/react";
import { ActionBar } from "../shared/ActionBar";

export function MovieActions({
  onPlay,
  onSubtitle,
  opening,
}: {
  onPlay: () => void;
  onSubtitle?: () => void;
  opening?: boolean;
}) {
  return (
    <ActionBar
      primary={
        <button
          type="button"
          onClick={onPlay}
          className="inline-flex h-10 items-center gap-2 rounded-[10px] bg-accent px-5 text-[14px] font-semibold text-accent-ink transition-transform active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
        >
          <PlayIcon size={16} weight="fill" />
          <span>{opening ? "正在打开…" : "立即播放"}</span>
        </button>
      }
      secondary={
        onSubtitle && (
          <button
            type="button"
            onClick={onSubtitle}
            className="inline-flex h-10 items-center gap-1.5 rounded-[10px] bg-white/10 px-3.5 text-[13px] font-medium text-white transition-colors hover:bg-white/20"
          >
            <SubtitlesIcon size={15} />
            <span>找字幕</span>
          </button>
        )
      }
    />
  );
}
