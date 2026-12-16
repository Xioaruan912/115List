import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LibraryItem } from "../../api/posters";
import { parseSeasonFolderNumber } from "../../lib/playbackPolicy";
import { clearProgress, countCompletedInDir, latestActivityUnder, markPathsWatched, watched } from "../../lib/progress";
import { SeriesDetail } from "../series/SeriesDetail";

beforeEach(() => {
  localStorage.clear();
});
afterEach(cleanup);

it("parses regular and specials season folder names accurately", () => {
  expect(parseSeasonFolderNumber("Season 1")).toBe(1);
  expect(parseSeasonFolderNumber("第二季")).toBe(2);
  expect(parseSeasonFolderNumber("嗜血法医 第十二季")).toBe(12);
  expect(parseSeasonFolderNumber("S03")).toBe(3);
  expect(parseSeasonFolderNumber("Season 0")).toBe(0);
  expect(parseSeasonFolderNumber("Specials")).toBe(0);
});

it("renders SeasonStrip, multi-episode badge, version chips, spoiler guard, batch watched, extras, and related spin-off strip", () => {
  const dir = "/影视库/嗜血法医/Season 2";
  const ep1File = "Dexter.S02E01E02.2160p.WEB-DL.mkv";
  const ep3_4k = "Dexter.S02E03.2160p.DoVi.REMUX.mkv";
  const ep3_hd = "Dexter.S02E03.1080p.mkv";

  const onPlay = vi.fn();
  const onSelect = vi.fn();
  const onPickSeasonDir = vi.fn();
  const onFindSeason = vi.fn();
  const onSwitchItem = vi.fn();

  const spinoff: LibraryItem = {
    kind: "tv",
    id: 131927,
    title: "嗜血法医：杀魔新生",
    year: 2021,
    rating: 8.1,
    series_status: "miniseries",
    path: "/影视库/嗜血法医：杀魔新生 (2021)",
    at: 1000,
  };

  render(
    <SeriesDetail
      format="tv"
      dir={dir}
      files={[ep1File, ep3_4k]}
      videos={[
        { name: ep1File, size: 8000 },
        { name: ep3_4k, size: 12000 },
        { name: ep3_hd, size: 4000 },
      ]}
      current={ep1File}
      episodes={[
        {
          episode: 1,
          start_episode: 1,
          end_episode: 2,
          name: "Alive!",
          overview: "首集重大剧情揭示",
          rating: 8.4,
          file: ep1File,
        },
        {
          episode: 3,
          name: "An Inconvenient Lie",
          overview: "第三集关键反转剧透",
          rating: 8.2,
          file: ep3_4k,
          versions: [
            { file: ep3_4k, size: 12000 },
            { file: ep3_hd, size: 4000 },
          ],
        },
      ]}
      onSelect={onSelect}
      onPlay={onPlay}
      canFind
      onFind={vi.fn()}
      seriesContext={{
        seriesTitle: "嗜血法医",
        activeSeason: 2,
        activeDir: "/影视库/嗜血法医",
        allSeasons: [
          { season: 1, name: "第1季", episodes: 12, folder: "Season 1" },
          { season: 2, name: "第2季", episodes: 12, folder: "Season 2" },
          { season: 3, name: "第3季", episodes: 12, air: "2008-09-28" },
        ],
        seasonsWithFolders: [
          { season: 1, name: "第1季", episodes: 12, folder: "Season 1" },
          { season: 2, name: "第2季", episodes: 12, folder: "Season 2" },
        ],
        seasonPaths: ["/影视库/嗜血法医/Season 1", "/影视库/嗜血法医/Season 2"],
        extraFiles: [{ file: "Dexter.NCOP.mkv", size: 1024 }],
        relatedSeries: [spinoff],
        onPickSeasonDir,
        onFindSeason,
        onSwitchItem,
      }}
    />,
  );

  // SeasonStrip: switch owned Season 1 & search unowned Season 3
  expect(screen.getByText("分季总览")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "切换至第一季" }));
  expect(onPickSeasonDir).toHaveBeenCalledWith("/影视库/嗜血法医/Season 1");
  fireEvent.click(screen.getByRole("button", { name: "搜索第三季整季资源" }));
  expect(onFindSeason).toHaveBeenCalledWith(3);

  // Double-episode badge & multi-version switching
  expect(screen.getByText("E01-E02 合集")).toBeTruthy();
  fireEvent.click(screen.getByTitle(ep3_hd));
  expect(onSelect).toHaveBeenCalledWith(`${dir}/${ep3_hd}`);
  expect(onPlay).toHaveBeenCalledWith(ep3_hd);

  // Spoiler guard masks unwatched episode title & overview
  expect(screen.getByText("第三集关键反转剧透")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "防剧透" }));
  expect(screen.queryByText("第三集关键反转剧透")).toBeNull();
  expect(screen.getAllByText("防剧透保护中").length).toBeGreaterThan(0);

  // Batch mark up to episode 3 watched
  fireEvent.click(screen.getByRole("button", { name: "标记看到第 3 集" }));
  expect(watched(`${dir}/${ep1File}`)).toBe(1);
  expect(watched(`${dir}/${ep3_4k}`)).toBe(1);
  expect(countCompletedInDir(dir)).toBe(2);
  expect(latestActivityUnder([dir])?.progress.done).toBe(true);

  // Reset season progress
  fireEvent.click(screen.getByRole("button", { name: "重置本季" }));
  expect(watched(`${dir}/${ep1File}`)).toBe(0);

  // Mark whole season watched via helper check
  const undo = markPathsWatched([`${dir}/${ep1File}`]);
  expect(watched(`${dir}/${ep1File}`)).toBe(1);
  undo();
  clearProgress([`${dir}/${ep1File}`]);

  // Extras and related spin-off strip
  expect(screen.getByText("本季花絮与特典 (1)")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "切换至 嗜血法医：杀魔新生" }));
  expect(onSwitchItem).toHaveBeenCalledWith(spinoff);
});
