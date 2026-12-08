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
