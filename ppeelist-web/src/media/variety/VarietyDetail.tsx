import { Hero } from "../shared/Hero";
import { useMediaArtwork } from "../hooks/useMediaArtwork";
import type { LibraryItem } from "../core/types";
import { DateSelector } from "./DateSelector";
import { IssueList, type VarietyIssueItem } from "./IssueList";

export function VarietyDetail({
  item,
  dates,
  activeDate,
  onSelectDate,
  issues,
  onPlayIssue,
}: {
  item: LibraryItem;
  dates: string[];
  activeDate: string;
  onSelectDate: (d: string) => void;
  issues: VarietyIssueItem[];
  onPlayIssue: (issue: VarietyIssueItem) => void;
}) {
  const artwork = useMediaArtwork({
    mediaKind: "variety",
    role: "work",
    manualPoster: item.manual ? item.poster : undefined,
    seriesPoster: item.poster,
  });

  return (
    <div className="space-y-4">
      <Hero
        title={item.title}
        kindLabel="综艺"
        metaLine={[item.year, item.region].filter(Boolean).join(" · ")}
        rating={item.rating}
        overview={item.overview}
        poster={artwork}
      />
      <DateSelector dates={dates} activeDate={activeDate} onSelect={onSelectDate} />
      <IssueList issues={issues} backdrop={item.backdrop} onPlayIssue={onPlayIssue} />
    </div>
  );
}
