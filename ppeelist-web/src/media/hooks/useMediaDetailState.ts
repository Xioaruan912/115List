import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import * as fs from "../../api/fs";
import type { LibraryItem } from "../../api/posters";
import { series as fetchSeries } from "../../api/series";
import { passwordFor } from "../../hooks/useDir";
import { kindOf } from "../../lib/kind";
import { basename, join, parent } from "../../lib/path";
import { recentProgress } from "../../lib/progress";
import type { CollectionTarget } from "../core/detail";
import { capabilitiesFor } from "../core/capabilities";
import { mediaKindLabel } from "../core/identity";
import { resolveMediaKind } from "../core/types";
import { selectPlayback } from "../services/playback";

export type MediaDetailTarget =
  | CollectionTarget
  | { kind: "item"; item: LibraryItem };

export function useMediaDetailState({
  target,
  currentItem,
  pickedSeasonDir,
  selection,
  progressTick,
}: {
  target: MediaDetailTarget | null;
  currentItem: LibraryItem | null;
  pickedSeasonDir: string;
  selection: string;
  progressTick: number;
}) {
  const activeDir = useMemo(() => {
    if (!target) return "";
    if (currentItem) return currentItem.file ? parent(currentItem.path) : currentItem.path;
    if (target.kind === "collection") {
      return target.dir || (target.members[0]?.file ? parent(target.members[0].path) : target.members[0]?.path ?? "");
    }
    return "";
  }, [target, currentItem]);

  const shouldFetchSeries = !!activeDir && (
    (target?.kind === "collection" && !currentItem)
    || (!!currentItem && !currentItem.file && (currentItem.kind === "tv" || !!currentItem.collection || !currentItem.id))
  );

  // Keep the root query mounted. Season responses only describe their own children.
  const rootQuery = useQuery({
    queryKey: ["cinema-detail-series", activeDir],
    queryFn: () => fetchSeries(activeDir, passwordFor(activeDir)),
    enabled: shouldFetchSeries,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    retry: false,
  });
  const rootSeries = rootQuery.data?.series;
  const seasons = currentItem?.file ? [] : (rootSeries?.seasons ?? [])
    .filter(s => s.folder).sort((a, b) => (a.season || Infinity) - (b.season || Infinity));
  const seasonPaths = seasons.map(s => join(activeDir, s.folder!));
  const recent = useMemo(() => currentItem ? recentProgress(Infinity) : [], [currentItem, progressTick]);
  const resumeDir = recent.find(entry => seasonPaths.includes(parent(entry.path)));
  const seriesDir = seasonPaths.includes(pickedSeasonDir) ? pickedSeasonDir
    : resumeDir ? parent(resumeDir.path) : seasonPaths[0] || activeDir;

  const seasonQuery = useQuery({
    queryKey: ["cinema-detail-series", seriesDir],
    queryFn: () => fetchSeries(seriesDir, passwordFor(seriesDir)),
    enabled: shouldFetchSeries && !!seriesDir && seriesDir !== activeDir,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    retry: false,
  });
  const seriesQuery = seriesDir === activeDir ? rootQuery : seasonQuery;

  const shouldListDir = !!seriesDir && !!currentItem && !currentItem.file;
  const dirQuery = useQuery({
    queryKey: ["cinema-detail-list", seriesDir],
    queryFn: ({ signal }) => fs.listDir(seriesDir, passwordFor(seriesDir), false, signal),
    enabled: shouldListDir,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    retry: false,
  });

  const videos = useMemo(() => {
    const list = (dirQuery.data?.content ?? []).filter(o => !o.is_dir && kindOf(o) === "video");
    return [...list].sort((a, b) => b.size - a.size);
  }, [dirQuery.data]);

  const tv = seriesQuery.data?.series;
  const isTV = currentItem?.kind === "tv" || !!rootSeries || !!tv;
  const mediaKind = currentItem ? resolveMediaKind({ kind: isTV ? "tv" : "movie", cat: currentItem.cat }) : (isTV ? "series" : "movie");
  const mediaCaps = capabilitiesFor(mediaKind, isTV ? "tv" : "movie");
  const kindBadge = mediaKindLabel(mediaKind);
  const unit: "集" | "期" = mediaCaps.hasIssueDates ? "期" : "集";
  const playableEpisodes = (tv?.episodes ?? []).filter(ep => ep.file);
  const files = currentItem?.file ? [basename(currentItem.path)] : playableEpisodes.length
    ? playableEpisodes.map(ep => ep.file!)
    : isTV ? videos.map(v => v.name).sort((a, b) => a.localeCompare(b, "zh-CN", { numeric: true }))
    : videos.map(v => v.name);
  const resume = recent.find(entry => parent(entry.path) === seriesDir && files.includes(basename(entry.path)));
  const pending = !currentItem?.file && ((isTV && seriesQuery.isPending) || (!files.length && dirQuery.isPending));
  const { primaryVideoName, playbackPath } = selectPlayback(seriesDir, files, selection, resume?.path, pending);
  const selectedEpisode = currentItem?.file ? undefined : playableEpisodes.find(ep => ep.file === primaryVideoName);
  const seasonNumber = tv?.season || seasons[seasonPaths.indexOf(seriesDir)]?.season;
  const episodeLabel = selectedEpisode ? `${seasonNumber ? `第 ${seasonNumber} 季 ` : ""}第 ${selectedEpisode.episode} ${unit}` : "";

  return {
    activeDir,
    rootQuery,
    rootSeries,
    seasons,
    seasonPaths,
    recent,
    seriesDir,
    seriesQuery,
    dirQuery,
    videos,
    tv,
    isTV,
    mediaKind,
    mediaCaps,
    kindBadge,
    unit,
    playableEpisodes,
    files,
    pending,
    primaryVideoName,
    playbackPath,
    selectedEpisode,
    episodeLabel,
  };
}
