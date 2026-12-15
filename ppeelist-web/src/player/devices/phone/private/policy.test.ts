import { describe, expect, it } from "vitest";
import { diversify, fineSeek, phoneBudget, resumeAt, shiftItem } from "./policy";
import { borderTrim } from "./useShortZoom";

describe("private phone playback", () => {
  it("rewinds only automatic starts", () => {
    expect(resumeAt(45)).toBe(41);
    expect(resumeAt(3)).toBe(0);
    expect(resumeAt(45, 45)).toBe(45);
    expect(resumeAt(0, 0)).toBe(0);
  });
  it("keeps mobile and unknown network speculation below wifi", () => {
    expect(phoneBudget("full", "wifi")).toBe("full");
    expect(phoneBudget("light", "wifi")).toBe("light");
    expect(phoneBudget("full", "cellular")).toBe("light");
    expect(phoneBudget("full")).toBe("light");
    expect(phoneBudget("off", "wifi")).toBe("off");
    expect(phoneBudget("full", "none")).toBe("off");
  });
  it("anchors fine seeking and cancels a drag returned to its origin", () => {
    const st = {};
    expect(fineSeek(st, 42, -46, 42, 30)).toBe(42);
    expect(fineSeek(st, 66, -65, 60, 30)).toBe(44);
    expect(fineSeek(st, 3, -3, 35, 30)).toBe(30);
    expect(fineSeek(st, 32, -4, 35, 30)).toBe(35);
  });
  it("moves an item without mutating the playing list", () => {
    const input = ["a", "b", "c", "d"];
    expect(shiftItem(input, 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(shiftItem(input, 3, 1)).toEqual(["a", "d", "b", "c"]);
    expect(shiftItem(input, 2, -1)).toBe(input);
    expect(input).toEqual(["a", "b", "c", "d"]);
  });
  it("mixes topics while leaving the original library intact", () => {
    const ranked = ["x", "y", "z", "k"].map((key, i) => ({ key, tags: [i < 2 ? "a" : "b"] }));
    expect(diversify(ranked, new Set(["z"])).map((it) => it.key)).toEqual(["x", "k", "y"]);
    expect(ranked.map((it) => it.key)).toEqual(["x", "y", "z", "k"]);
  });
  it("ignores fades and one-sided dark regions during crop detection", () => {
    const data = new Uint8ClampedArray(32 * 32 * 4);
    expect(borderTrim(data, true)).toBe(0);
    data.fill(180, 32 * 4 * 3);
    expect(borderTrim(data, true)).toBe(0);
    data.fill(0, 32 * 4 * 29);
    expect(borderTrim(data, true)).toBe(3);
    expect(borderTrim(data, false)).toBe(0);
  });
});
