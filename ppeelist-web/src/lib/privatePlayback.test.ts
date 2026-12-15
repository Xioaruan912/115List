import { afterEach, expect, it, vi } from "vitest";
import { queryClient } from "./query";
import { adult, cancelPrivateProgress, setAdultToken, type AdultItem } from "../api/adult";
import { privatePlaybackItem, privatePicks, bookmarkSeconds, isFinished, isInProgress, savePrivatePosition, startTime } from "./privatePlayback";

it("honors explicit seeks and uses one completion boundary", () => {
  const partial = { pos: 89, dur: 100 };
  expect(startTime(partial)).toBe(89);
  expect(startTime(partial, 0)).toBe(0);
  expect(isInProgress({ pos: 15, dur: 100 })).toBe(false);
  expect(isFinished({ pos: 90, dur: 100 })).toBe(true);
  expect(startTime({ pos: 90, dur: 100 })).toBe(0);
});

it("accepts minute shortcuts and Chinese separators but rejects invalid times", () => {
  expect(bookmarkSeconds("00:00")).toBe(0);
  expect(bookmarkSeconds("2")).toBe(120);
  expect(bookmarkSeconds("1：02：03")).toBe(3723);
  for (const invalid of ["", ":", "1:", "-1", "2:00", "0:60", "1:60:00", "1.2"]) {
    expect(bookmarkSeconds(invalid, 120)).toBeNull();
  }
});

it("writes the exit position after an earlier update settles", async () => {
  let finish!: () => void;
  const spy = vi.spyOn(adult, "progress").mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ ok: true });
  })).mockResolvedValue({ ok: true });
  try {
    const first = savePrivatePosition("/example", 23, 100);
    const last = savePrivatePosition("/example", 26, 100);
    expect(spy).toHaveBeenCalledTimes(1);
    finish();
    await Promise.all([first, last]);
    expect(spy).toHaveBeenLastCalledWith({ path: "/example" }, 26, 100);
  } finally { spy.mockRestore(); }
});

it("recommends within filters and groups only coded editions", () => {
  const library: AdultItem[] = ["A", "a", "B", "", ""].map((code, i) => ({
    key: String(i), name: String(i), dir: "/", path: "/" + i, at: i, code,
  }));
  library[0].starred = true;
  library[0].genres = ["科幻"];
  library[2].genres = ["科幻"];
  const picks = privatePicks(library, library, new Set(["A"]));
  expect(picks).toHaveLength(4);
  expect(picks[0].key).toBe("2");
  expect(picks[3].code.toUpperCase()).toBe("A");
  expect(privatePicks([], library, new Set())).toEqual([]);
});

afterEach(() => {
  setAdultToken("");
  queryClient.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("retries only the latest failed position and updates only the matching cached fields", async () => {
  vi.useFakeTimers();
  setAdultToken("unlocked");
  const item = { key: "test", path: "/example", is_dir: true, starred: true, bookmarks: [{ at: 21 }] };
  queryClient.setQueryData(["adult-library"], { items: [item] });
  const lookup = vi.spyOn(adult, "library");
  const spy = vi.spyOn(adult, "progress").mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ ok: false })
    .mockResolvedValue({ ok: true, item: { ...item, name: "test", code: "", dir: "/", at: 0, pos: 32, dur: 100, watched_at: 5, starred: false } });
  const path = "/example/clip";
  await savePrivatePosition(path, 20, 100);
  await savePrivatePosition(path, 32, 100);
  await vi.advanceTimersByTimeAsync(2500);
  expect(spy.mock.calls.map(call => call[1])).toEqual([20, 32, 32]);
  expect(await privatePlaybackItem(path)).toEqual({ ...item, pos: 32, dur: 100, watched_at: 5 });
  expect(lookup).not.toHaveBeenCalled();
  expect(JSON.stringify(localStorage)).not.toContain(path);
  expect(JSON.stringify(sessionStorage)).not.toContain(path);
});

it.each(["lock", "incognito", "new-session"])("revokes delayed progress on %s", async reason => {
  vi.useFakeTimers();
  setAdultToken("session-a");
  const spy = vi.spyOn(adult, "progress").mockRejectedValue(new Error("offline"));
  await savePrivatePosition("/example", 23, 100);
  if (reason === "incognito") cancelPrivateProgress();
  else setAdultToken(reason === "lock" ? "" : "session-b");
  await vi.advanceTimersByTimeAsync(60000);
  expect(spy).toHaveBeenCalledOnce();
});

it("drops queued updates after relocking even if a previous request returns late", async () => {
  setAdultToken("session");
  let finish!: () => void;
  const spy = vi.spyOn(adult, "progress").mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ ok: true });
  }));
  const first = savePrivatePosition("/example", 20, 100);
  const last = savePrivatePosition("/example", 30, 100);
  setAdultToken("");
  setAdultToken("session");
  finish();
  await Promise.all([first, last]);
  expect(spy).toHaveBeenCalledOnce();
});
