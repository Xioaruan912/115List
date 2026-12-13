import { expect, it, vi } from "vitest";
import { adult, type AdultItem } from "../api/adult";
import { privatePicks, bookmarkSeconds, isFinished, isInProgress, savePrivatePosition, startTime } from "./privatePlayback";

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
