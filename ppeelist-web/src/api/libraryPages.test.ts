import { beforeEach, expect, it, vi } from "vitest";
import { get } from "../lib/api";
import { library, type LibraryItem } from "./posters";
vi.mock("../lib/api", () => ({ get: vi.fn(), post: vi.fn() }));
beforeEach(() => vi.mocked(get).mockReset());
const title = (id:number): LibraryItem => ({kind:"movie",title:String(id),id,path:"/"+id,at:1});

it("follows the server cursor so a later title is included in search and grouping", async () => {
  vi.mocked(get).mockResolvedValueOnce({items:[title(1)], blur:true, next_cursor:"1.movie.1"})
    .mockResolvedValueOnce({items:[title(2)],blur:true,next_cursor:""});
  const page = await library();
  expect(page.items.map(i=>i.id)).toEqual([1,2]);
  expect(vi.mocked(get).mock.calls[1][1]).toEqual({cursor:"1.movie.1"});
  expect(page.blur).toBe(true);
});
it("does not replace a complete library with a partial one if page two fails", async () => {
  vi.mocked(get).mockResolvedValueOnce({items:[title(1)],blur:false,next_cursor:"p1"}).mockRejectedValueOnce(new Error("offline"));
  await expect(library()).rejects.toThrow("offline");
});
it("still works with a server returning one legacy response", async () => {
  vi.mocked(get).mockResolvedValueOnce({items:[title(1)], blur:false});
  expect((await library()).items).toEqual([title(1)]);
  expect(get).toHaveBeenCalledTimes(1);
});

it("reuses a complete snapshot when nothing changed", async () => {
  const previous = { items: [title(1)], blur: false, revision: "v1" };
  vi.mocked(get).mockResolvedValueOnce({ items: [], blur: false, total: 1, revision: "v1", base: "v1" });
  expect(await library(undefined, previous)).toBe(previous);
  expect(get).toHaveBeenCalledWith("/ppeelist/library", { sync: 1, since: "v1" }, undefined);
});

it("merges changed, removed, added and moved titles, matching kind and ID across ties", async () => {
  const movie = title(1);
  const tv = { ...title(1), kind: "tv" as const };
  const previous = { items: [movie, title(2), title(3), tv], blur: false, revision: "v1" };
  const changed = { ...title(3), path: "/moved", at: 10 };
  const update = { ...tv, episode_counts: [12] };
  vi.mocked(get).mockResolvedValueOnce({
    items: [changed, title(5), update], removed: ["movie/2"], total: 4, blur: true, revision: "v2", base: "v1",
  });
  const merged = await library(undefined, previous);
  expect(merged.items).toEqual([changed, movie, title(5), update]);
  expect(merged.items[1]).toBe(movie);
  expect(merged.blur).toBe(true);
  expect(previous.items[2].path).toBe("/3");
  expect(get).toHaveBeenCalledTimes(1);
});

it("restarts at page one instead of mixing revisions when changes arrive mid-pagination", async () => {
  vi.mocked(get).mockResolvedValueOnce({ items: [title(1)], blur: false, total: 2, revision: "v1", next_cursor: "p" })
    .mockResolvedValueOnce({ items: [title(2)], blur: false, total: 2, revision: "v2" })
    .mockResolvedValueOnce({ items: [title(3)], blur: false, total: 2, revision: "v2", next_cursor: "q" })
    .mockResolvedValueOnce({ items: [title(2)], blur: false, total: 2, revision: "v2" });
  const snapshot = await library();
  expect(snapshot.items).toEqual([title(3), title(2)]);
  expect(snapshot.revision).toBe("v2");
});

it("requests a full snapshot for a diff whose base or total cannot be trusted", async () => {
  const previous = { items: [title(1)], blur: false, revision: "v1" };
  vi.mocked(get).mockResolvedValueOnce({ items: [], blur: false, total: 2, revision: "v2", base: "v1" })
    .mockResolvedValueOnce({ items: [title(2)], blur: false, total: 1, revision: "v3" });
  expect((await library(undefined, previous)).items).toEqual([title(2)]);
  expect(vi.mocked(get).mock.calls[1][1]).toEqual({ sync: 1, since: undefined });
});
