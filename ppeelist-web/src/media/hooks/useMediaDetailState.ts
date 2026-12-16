import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import * as fs from "../../api/fs";
import type { LibraryItem } from "../../api/posters";
import { series as fetchSeries } from "../../api/series";
import { passwordFor } from "../../hooks/useDir";
import { isFilm, kindOf } from "../../lib/kind";
import { isExtraMediaName, parseDiscPartNumber } from "../../lib/playbackPolicy";
import { basename, join, parent } from "../../lib/path";
import { countCompletedInDir, latestActivityUnder, recentProgress } from "../../lib/progress";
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
  pickedVirtualSeason = null,
  selection,
  progressTick,
}: {
  target: MediaDetailTarget | null;
  currentItem: LibraryItem | null;
  pickedSeasonDir: string;
  pickedVirtualSeason?: number | null;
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
    .filter(s => s.folder).sort((a, b) => {
      if ((a.season === 0) !== (b.season === 0)) return a.season === 0 ? 1 : -1;
      return a.season - b.season;
    });
  const seasonPaths = seasons.map(s => join(activeDir, s.folder!));
  const recent = useMemo(() => currentItem ? recentProgress(Infinity) : [], [currentItem, progressTick]);
  const lastActivity = useMemo(() => currentItem && seasonPaths.length > 0 ? latestActivityUnder(seasonPaths) : undefined, [currentItem, seasonPaths, progressTick]);
  const defaultSeasonDir = useMemo(() => {
    if (!seasonPaths.length) return activeDir;
    const resume = recent.find(entry => seasonPaths.includes(parent(entry.path)));
    if (resume) return parent(resume.path);
    if (lastActivity) {
      const idx = seasonPaths.findIndex(p => lastActivity.path === p || lastActivity.path.startsWith(p + "/"));
      if (idx >= 0) {
        const s = seasons[idx];
        if (lastActivity.progress.done && s?.episodes && countCompletedInDir(seasonPaths[idx]) >= s.episodes) {
          const nextIdx = seasons.findIndex((cand, j) => j > idx && cand.season > 0);
          if (nextIdx >= 0) return seasonPaths[nextIdx];
        }
        return seasonPaths[idx];
      }
    }
    return seasonPaths[0];
  }, [seasonPaths, recent, lastActivity, seasons, activeDir]);
  const seriesDir = seasonPaths.includes(pickedSeasonDir) ? pickedSeasonDir : defaultSeasonDir;
  const virtualSeasonArg = seriesDir === activeDir && pickedVirtualSeason !== null ? pickedVirtualSeason : undefined;

  const seasonQuery = useQuery({
    queryKey: ["cinema-detail-series", seriesDir, virtualSeasonArg ?? "auto"],
    queryFn: () => fetchSeries(seriesDir, passwordFor(seriesDir), virtualSeasonArg),
    enabled: shouldFetchSeries && !!seriesDir && (seriesDir !== activeDir || virtualSeasonArg !== undefined),
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    retry: false,
  });
  const seriesQuery = (seriesDir === activeDir && virtualSeasonArg === undefined) ? rootQuery : seasonQuery;

  const shouldListDir = !!seriesDir && !!currentItem && !currentItem.file;
  const dirQuery = useQuery({
    queryKey: ["cinema-detail-list", seriesDir],
    queryFn: ({ signal }) => fs.listDir(seriesDir, passwordFor(seriesDir), false, signal),
    enabled: shouldListDir,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    retry: false,
  });

  const rawEntries = dirQuery.data?.content ?? [];
  const rawVideos = useMemo(() => {
    const list = rawEntries.filter(o => !o.is_dir && isFilm(o as never));
    return [...list].sort((a, b) => b.size - a.size);
  }, [rawEntries]);

  const bdmvFolder = !currentItem?.file && rawVideos.length === 0
    ? rawEntries.find(o => o.is_dir && /^bdmv$/i.test(o.name.trim()))?.name
    : undefined;
  const bdmvStreamDir = bdmvFolder ? join(seriesDir, bdmvFolder, "STREAM") : "";
  const bdmvQuery = useQuery({
    queryKey: ["cinema-detail-list", bdmvStreamDir],
    queryFn: ({ signal }) => fs.listDir(bdmvStreamDir, passwordFor(bdmvStreamDir), false, signal),
    enabled: !!bdmvStreamDir,
    staleTime: 30_000,
    retry: false,
  });
  const bdmvVideos = useMemo(() => {
    if (!bdmvStreamDir) return [];
    const list = (bdmvQuery.data?.content ?? []).filter(o => !o.is_dir && kindOf(o) === "video");
    return [...list].sort((a, b) => b.size - a.size);
  }, [bdmvStreamDir, bdmvQuery.data]);
  const isBdmvStream = !!bdmvStreamDir && bdmvVideos.length > 0;
  const playDir = isBdmvStream ? bdmvStreamDir : seriesDir;
  const videos = isBdmvStream ? bdmvVideos : rawVideos;

  const tv = seriesQuery.data?.series;
  const isTV = currentItem?.kind === "tv" || !!rootSeries || !!tv;
  const mediaKind = currentItem ? resolveMediaKind({ kind: isTV ? "tv" : "movie", cat: currentItem.cat }) : (isTV ? "series" : "movie");
  const mediaCaps = capabilitiesFor(mediaKind, isTV ? "tv" : "movie");
  const kindBadge = mediaKindLabel(mediaKind);
  const unit: "集" | "期" = mediaCaps.hasIssueDates ? "期" : "集";
  const playableEpisodes = (tv?.episodes ?? []).filter(ep => ep.file);
  const movieOrderedFiles = useMemo(() => {
    if (isTV || currentItem?.file) return [];
    const nonExtra = videos.filter(v => !isExtraMediaName(v.name));
    const main = nonExtra.length > 0 ? nonExtra : videos;
    const nonIso = main.filter(v => !/\.iso$/i.test(v.name));
    const ordered = nonIso.length > 0 ? [...nonIso, ...main.filter(v => /\.iso$/i.test(v.name))] : main;
    const hasDisc = ordered.some(v => parseDiscPartNumber(v.name) > 0);
    if (!hasDisc) return ordered.map(v => v.name);
    return [...ordered].sort((a, b) => {
      const pa = parseDiscPartNumber(a.name) || 99;
      const pb = parseDiscPartNumber(b.name) || 99;
      if (pa !== pb) return pa - pb;
      return b.size - a.size;
    }).map(v => v.name);
  }, [isTV, currentItem?.file, videos]);
  const files = currentItem?.file ? [basename(currentItem.path)] : playableEpisodes.length
    ? playableEpisodes.map(ep => ep.file!)
    : isTV ? videos.map(v => v.name).sort((a, b) => a.localeCompare(b, "zh-CN", { numeric: true }))
    : movieOrderedFiles;
  const resume = recent.find(entry => parent(entry.path) === playDir && files.includes(basename(entry.path)));
  const pending = !currentItem?.file && ((isTV && seriesQuery.isPending) || (!files.length && (dirQuery.isPending || (!!bdmvStreamDir && bdmvQuery.isPending))));
  const { primaryVideoName, playbackPath } = selectPlayback(playDir, files, selection, resume?.path, pending);
  const selectedEpisode = currentItem?.file ? undefined : playableEpisodes.find(ep => ep.file === primaryVideoName);
  const seasonNumber = tv?.season || seasons[seasonPaths.indexOf(seriesDir)]?.season;
  const episodeLabel = selectedEpisode ? `${seasonNumber ? `第 ${seasonNumber} 季 ` : ""}第 ${selectedEpisode.episode} ${unit}` : "";

  const virtualSeasons = (tv?.seasons ?? rootSeries?.seasons ?? []).filter(s => s.virtual);
  const allSeasons = rootSeries?.seasons?.length ? rootSeries.seasons : (tv?.seasons ?? []);

  return {
    activeDir,
    rootQuery,
    rootSeries,
    seasons,
    allSeasons,
    virtualSeasons,
    seasonPaths,
    recent,
    seriesDir,
    playDir,
    isBdmvStream,
    rawEntries,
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
