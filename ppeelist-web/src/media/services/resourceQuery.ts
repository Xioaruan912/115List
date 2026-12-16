export function buildEpisodeFindQuery(title: string, season: number | undefined, episode: number): string {
  const tag = `S${String(season ?? 1).padStart(2, "0")}E${String(episode).padStart(2, "0")}`;
  return `${title} ${tag}`;
}
