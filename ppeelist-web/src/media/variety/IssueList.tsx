import { PlayIcon } from "@phosphor-icons/react";
import { Artwork } from "../shared/Artwork";
import { useMediaArtwork } from "../hooks/useMediaArtwork";

export interface VarietyIssueItem {
  label: string;
  date?: string;
  file?: string;
  still?: string;
}

export function IssueList({
  issues,
  backdrop,
  onPlayIssue,
}: {
  issues: VarietyIssueItem[];
  backdrop?: string;
  onPlayIssue: (issue: VarietyIssueItem) => void;
}) {
  if (!issues.length) return <p className="py-4 text-[13px] text-muted">暂无可播放期数</p>;
  return (
    <div className="grid gap-2.5 sm:grid-cols-2">
      {issues.map((issue, idx) => {
        const art = useMediaArtwork({
          mediaKind: "variety",
          role: "issue",
          issueStill: issue.still,
          showBackdrop: backdrop,
        });
        return (
          <button
            key={issue.label + idx}
            type="button"
            disabled={!issue.file}
            onClick={() => issue.file && onPlayIssue(issue)}
            className="flex items-center gap-3 rounded-[14px] bg-surface p-2 text-left hover:bg-raised disabled:opacity-50"
          >
            <div className="relative aspect-video w-28 shrink-0 overflow-hidden rounded-[10px]">
              <Artwork decision={art} className="size-full" />
              {issue.file && (
                <span className="absolute right-1.5 bottom-1.5 grid size-6 place-items-center rounded-full bg-black/60 text-white">
                  <PlayIcon size={12} weight="fill" />
                </span>
              )}
            </div>
            <div className="min-w-0 flex-1">
              {issue.date && <p className="text-[11.5px] text-muted tabular">{issue.date}</p>}
              <p className="truncate text-[13.5px] font-medium text-ink">{issue.label}</p>
            </div>
          </button>
        );
      })}
    </div>
  );
}
