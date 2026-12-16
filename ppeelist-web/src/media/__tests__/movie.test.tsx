import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LibraryItem } from "../../api/posters";
import {
  consumeProportionalSeek,
  listOrdinaryBookmarks,
  stageProportionalSeek,
  toggleOrdinaryBookmark,
} from "../../lib/ordinaryBookmarks";
import { pickNextSequentialVideo } from "../../lib/playbackPolicy";
import { saveProgress } from "../../lib/progress";
import { MovieDetail } from "../movie/MovieDetail";
import { partitionMovieDirectory } from "../movie/movieFiles";

beforeEach(() => {
  localStorage.clear();
});

afterEach(cleanup);

it("partitions movie editions, keeps CD1 before larger CD2, separates extras, and detects ISO/BDMV", () => {
  const res = partitionMovieDirectory("/影视库/星际穿越 (2014)", [
    { name: "Interstellar.2014.CD2.mkv", is_dir: false, size: 9000 },
    { name: "Interstellar.2014.CD1.mkv", is_dir: false, size: 8000 },
    { name: "Interstellar.2014.2160p.DV.Atmos.mkv", is_dir: false, size: 15000 },
    { name: "Interstellar.2014.Sample.mkv", is_dir: false, size: 300 },
    { name: "Interstellar.Featurette.mkv", is_dir: false, size: 500 },
    { name: "Interstellar.2014.iso", is_dir: false, size: 45000 },
    { name: "BDMV", is_dir: true, size: 0 },
  ]);

  expect(res.bdmvStreamDir).toBe("/影视库/星际穿越 (2014)/BDMV/STREAM");
  expect(res.extras.map(e => e.name)).toEqual(["Interstellar.2014.Sample.mkv", "Interstellar.Featurette.mkv"]);
  expect(res.editions.map(e => e.primaryFile)).toEqual([
    "Interstellar.2014.CD1.mkv",
    "Interstellar.2014.2160p.DV.Atmos.mkv",
    "Interstellar.2014.iso",
  ]);
  expect(res.editions[0].parts.map(p => p.label)).toEqual(["CD1", "CD2"]);
  expect(res.editions[1].tags).toEqual(expect.arrayContaining(["4K", "杜比视界", "全景声"]));

  // Sole trailer in a 1-file folder stays playable as main file.
  const solo = partitionMovieDirectory("/影视库/短片", [{ name: "Trailer.mkv", is_dir: false, size: 500 }]);
  expect(solo.extras).toEqual([]);
  expect(solo.editions).toHaveLength(1);
});

it("chains CD1 to CD2 and episodes, while refusing duplicate movie editions or extras", () => {
  expect(
    pickNextSequentialVideo(
      [{ name: "A.CD1.mkv" }, { name: "A.CD2.mkv" }, { name: "Sample.mkv" }],
      "A.CD1.mkv",
    ),
  ).toBe("A.CD2.mkv");

  expect(
    pickNextSequentialVideo(
      [{ name: "Movie.4K.mkv" }, { name: "Movie.1080P.mkv" }],
      "Movie.4K.mkv",
    ),
  ).toBeUndefined();

  expect(
    pickNextSequentialVideo(
      [{ name: "Movie.mkv" }, { name: "Movie.Sample.mkv" }],
      "Movie.mkv",
    ),
  ).toBeUndefined();

  expect(
    pickNextSequentialVideo(
      [{ name: "Show.S01E01.mkv" }, { name: "Show.S01E02.mkv" }],
      "Show.S01E01.mkv",
    ),
  ).toBe("Show.S01E02.mkv");
});

it("auto-labels post-credits bookmarks, toggles within 3s, ignores adult paths, and computes proportional seek", () => {
  const path = "/影视库/沙丘2 (2024)/Dune.Part.Two.mkv";
  const post = toggleOrdinaryBookmark(path, 9200, 10000);
  expect(post.added?.label).toBe("片尾彩蛋");
  expect(listOrdinaryBookmarks(path)).toHaveLength(1);

  const removed = toggleOrdinaryBookmark(path, 9202, 10000);
  expect(removed.removed?.id).toBe(post.added?.id);
  expect(listOrdinaryBookmarks(path)).toHaveLength(0);

  const adult = toggleOrdinaryBookmark("/@private/abc/test.mp4", 100, 3600);
  expect(adult.added).toBeUndefined();

  stageProportionalSeek("/影视库/沙丘2 (2024)/Dune.4K.mkv", 0.45, 4500);
  expect(consumeProportionalSeek("/影视库/沙丘2 (2024)/Dune.4K.mkv", 10000)).toBe(4500);
});

it("renders MovieDetail with cross-version resume, bookmark chips, franchise strip, and separated extras", () => {
  const dir = "/影视库/沙丘2 (2024)";
  saveProgress(`${dir}/Dune.1080p.mkv`, 4500, 10000);
  toggleOrdinaryBookmark(`${dir}/Dune.4K.mkv`, 9200, 10000);

  const onPlayProportional = vi.fn();
  const onPlayAtTime = vi.fn();
  const onSwitchItem = vi.fn();
  const onFindTitle = vi.fn();

  const dune1: LibraryItem = {
    kind: "movie",
    id: 438631,
    title: "沙丘",
    year: 2021,
    rating: 7.8,
    path: "/影视库/沙丘 (2021)",
    at: 100,
  };

  render(
    <MovieDetail
      format="movie"
      dir={dir}
      files={["Dune.4K.mkv", "Dune.1080p.mkv"]}
      videos={[
        { name: "Dune.4K.mkv", size: 20000 },
        { name: "Dune.1080p.mkv", size: 8000 },
        { name: "Dune.Featurette.mkv", size: 400 },
      ]}
      current="Dune.4K.mkv"
      episodes={[]}
      onSelect={vi.fn()}
      onPlay={vi.fn()}
      canFind
      onFind={vi.fn()}
      movieContext={{
        collectionName: "沙丘系列",
        franchiseParts: [
          { id: 438631, kind: "movie", title: "沙丘", year: 2021, released: true, ownedItem: dune1 },
          { id: 693134, kind: "movie", title: "沙丘2", year: 2024, released: true, current: true },
          { id: 999999, kind: "movie", title: "沙丘3", year: 2026, released: true },
        ],
        onSwitchItem,
        onFindTitle,
        onPlayAtTime,
        onPlayProportional,
      }}
    />,
  );

  fireEvent.click(screen.getByRole("button", { name: "按 45% 续播" }));
  expect(onPlayProportional).toHaveBeenCalledWith("Dune.4K.mkv", 0.45, 4500);

  fireEvent.click(screen.getByRole("button", { name: /^片尾彩蛋/ }));
  expect(onPlayAtTime).toHaveBeenCalledWith("Dune.4K.mkv", 9200);

  fireEvent.click(screen.getByRole("button", { name: /沙丘.*2021/i }));
  expect(onSwitchItem).toHaveBeenCalledWith(dune1);

  fireEvent.click(screen.getByRole("button", { name: /沙丘3/i }));
  expect(onFindTitle).toHaveBeenCalledWith("沙丘3");

  expect(screen.getByText("花絮与特典 (1)")).toBeTruthy();
  expect(screen.getByText("Dune.Featurette.mkv")).toBeTruthy();
});
