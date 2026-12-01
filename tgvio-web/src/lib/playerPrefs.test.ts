import { beforeEach, describe, expect, it } from "vitest";
import {
  LONG_SPEEDS,
  loadFit,
  loadSkipIntro,
  loadSound,
  loadSpeed,
  mapRotatedDelta,
  saveFit,
  saveSkipIntro,
  saveSound,
  saveSpeed,
  swipeSeekSeconds,
} from "./playerPrefs";

describe("playerPrefs", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("persists and clamps sound settings", () => {
    expect(loadSound()).toEqual({ volume: 1, muted: false });
    saveSound({ volume: 1.5, muted: true });
    expect(loadSound()).toEqual({ volume: 1, muted: true });
    saveSound({ volume: 0.4, muted: false });
    expect(loadSound()).toEqual({ volume: 0.4, muted: false });
  });

  it("persists allowed speeds and falls back on unknown values", () => {
    expect(loadSpeed(LONG_SPEEDS)).toBe(1);
    saveSpeed(1.5);
    expect(loadSpeed(LONG_SPEEDS)).toBe(1.5);
    saveSpeed(9);
    expect(loadSpeed(LONG_SPEEDS)).toBe(1);
  });

  it("persists fill modes independently per player scope", () => {
    expect(loadFit("long")).toBe("contain");
    expect(loadFit("short")).toBe("contain");
    saveFit("short", "cover");
    expect(loadFit("short")).toBe("cover");
    expect(loadFit("long")).toBe("contain");
  });

  it("clamps and remembers per-folder skip intro seconds", () => {
    expect(loadSkipIntro("/115/剧集/S01")).toBe(90);
    expect(saveSkipIntro("/115/剧集/S01", 105)).toBe(105);
    expect(loadSkipIntro("/115/剧集/S01")).toBe(105);
    expect(saveSkipIntro("/115/剧集/S01", 5)).toBe(15);
    expect(saveSkipIntro("/115/剧集/S01", 999)).toBe(600);
  });

  it("maps horizontal swipe seek and rotated coordinates accurately", () => {
    expect(swipeSeekSeconds(220, 0, false, 3600)).toBe(120);
    expect(swipeSeekSeconds(0, 220, true, 3600)).toBe(120);
    expect(swipeSeekSeconds(-110, 0, false, 60)).toBe(-10);
    expect(mapRotatedDelta(30, 50, false)).toEqual({ x: 30, y: 50 });
    expect(mapRotatedDelta(30, 50, true)).toEqual({ x: 50, y: -30 });
  });
});
