import { EpisodeCard } from "./EpisodeCard";

export interface SeriesEpisodeItem {
  episode: number;
  name: string;
  still?: string;
  file?: string;
  progressRatio?: number;
}

export function EpisodeList({
  episodes,
  backdrop,
  onPlayEpisode,
}: {
  episodes: SeriesEpisodeItem[];
  backdrop?: string;
  onPlayEpisode: (ep: SeriesEpisodeItem) => void;
}) {
  if (!episodes.length) {
    return <p className="py-4 text-[13px] text-muted">本季暂无可播放剧集</p>;
  }
  return (
    <div className="grid gap-2.5 sm:grid-cols-2">
      {episodes.map(ep => (
        <EpisodeCard
          key={ep.episode}
          episodeNumber={ep.episode}
          title={ep.name}
          still={ep.still}
          backdrop={backdrop}
          available={!!ep.file}
          progressRatio={ep.progressRatio}
          onPlay={() => ep.file && onPlayEpisode(ep)}
        />
      ))}
    </div>
  );
}
