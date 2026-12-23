import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_SUB_STYLE,
  LONG_SPEEDS,
  loadFit,
  loadPreferredExternal,
  loadSessionBrightness,
  loadShortsCardAspect,
  loadShortsLoop,
  loadSkipIntro,
  loadSkipOutro,
  loadSound,
  loadSpeed,
  loadSubDelay,
  loadSubStyle,
  loadVideoSubDelay,
  clearVideoSubDelay,
  mapRotatedDelta,
  nearestPreviewFrame,
  saveFit,
  savePreferredExternal,
  saveSessionBrightness,
  saveShortsCardAspect,
  saveShortsLoop,
  saveSkipIntro,
  saveSkipOutro,
  saveSound,
  saveSpeed,
  saveSubDelay,
  saveSubStyle,
  sortExternalPlayers,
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
    expect(loadSkipIntro("/115/剧集/S01", 90)).toBe(105);
    expect(saveSkipIntro("/115/剧集/S01", 5)).toBe(15);
    expect(saveSkipIntro("/115/剧集/S01", 999)).toBe(600);
  });

  it("persists subtitle style and preferred external player", () => {
    expect(loadSubStyle()).toEqual(DEFAULT_SUB_STYLE);
    saveSubStyle({ size: "lg", bottom: "high", bg: true });
    expect(loadSubStyle()).toEqual({ size: "lg", bottom: "high", bg: true });

    expect(loadPreferredExternal()).toBe("");
    savePreferredExternal("VidHub");
    expect(loadPreferredExternal()).toBe("VidHub");
    const sorted = sortExternalPlayers([{ label: "Infuse" }, { label: "VidHub" }, { label: "VLC" }], "VidHub");
    expect(sorted.map(p => p.label)).toEqual(["VidHub", "Infuse", "VLC"]);
  });

  it("picks nearest preview frame and maps rotated swipe coordinates", () => {
    const frames = [
      { at: 60, url: "/a.jpg" },
      { at: 300, url: "/b.jpg" },
      { at: 600, url: "/c.jpg" },
    ];
    expect(nearestPreviewFrame(frames, 260)?.url).toBe("/b.jpg");
    expect(nearestPreviewFrame(frames, 50)?.url).toBe("/a.jpg");
    expect(nearestPreviewFrame([], 100)).toBeNull();
    // Single live snapshot at t=0 only matches near t=0, not distant timestamps
    expect(nearestPreviewFrame([{ at: 0, url: "/snap0.jpg" }], 4)?.url).toBe("/snap0.jpg");
    expect(nearestPreviewFrame([{ at: 0, url: "/snap0.jpg" }], 25)).toBeNull();

    expect(swipeSeekSeconds(220, 0, false, 3600)).toBe(120);
    expect(swipeSeekSeconds(0, 220, true, 3600)).toBe(120);
    expect(swipeSeekSeconds(-110, 0, false, 60)).toBe(-10);
    expect(mapRotatedDelta(30, 50, false)).toEqual({ x: 30, y: 50 });
    expect(mapRotatedDelta(30, 50, true)).toEqual({ x: 50, y: -30 });
  });

  it("persists per-folder skip outro and subtitle delay within safe ranges", () => {
    expect(loadSkipOutro("/tv/show")).toBe(0);
    expect(saveSkipOutro("/tv/show", 120)).toBe(120);
    expect(saveSkipOutro("/tv/other", 999)).toBe(300);
    expect(loadSkipOutro("/tv/show")).toBe(120);
    expect(loadSkipOutro("/tv/other")).toBe(300);
    expect(saveSkipOutro("/tv/show", 0)).toBe(0);
    expect(loadSkipOutro("/tv/show")).toBe(0);

    expect(loadSubDelay("/tv/show")).toBe(0);
    expect(saveSubDelay("/tv/show", 1.26)).toBe(1.3);
    expect(loadSubDelay("/tv/show")).toBe(1.3);
    expect(saveSubDelay("/tv/show", -99)).toBe(-99);
    expect(loadSubDelay("/tv/show")).toBe(-99);
    expect(saveSubDelay("/tv/show", -999)).toBe(-600);
    expect(loadSubDelay("/tv/show")).toBe(-600);
    expect(saveSubDelay("/tv/show", 0)).toBe(0);
    expect(loadSubDelay("/tv/show")).toBe(0);

    saveSubDelay("/tv/show", 2.5);
    expect(loadVideoSubDelay("/tv/show/S01E01.mkv", "/tv/show")).toBe(2.5);
    saveSubDelay("/tv/show/S01E01.mkv", -1.4);
    expect(loadVideoSubDelay("/tv/show/S01E01.mkv", "/tv/show")).toBe(-1.4);
    expect(clearVideoSubDelay("/tv/show/S01E01.mkv", "/tv/show")).toBe(0);
    expect(loadVideoSubDelay("/tv/show/S01E01.mkv", "/tv/show")).toBe(0);
  });

  it("persists shorts loop and card aspect preferences", () => {
    expect(loadShortsLoop()).toBe(true);
    saveShortsLoop(false);
    expect(loadShortsLoop()).toBe(false);
    saveShortsLoop(true);
    expect(loadShortsLoop()).toBe(true);

    expect(loadShortsCardAspect()).toBe("portrait");
    saveShortsCardAspect("landscape");
    expect(loadShortsCardAspect()).toBe("landscape");
    saveShortsCardAspect("portrait");
    expect(loadShortsCardAspect()).toBe("portrait");
  });

  it("defaults session brightness to 1 on empty or invalid sessionStorage instead of clamping null to 0.2", () => {
    sessionStorage.clear();
    expect(loadSessionBrightness()).toBe(1);
    sessionStorage.setItem("ppeelist:video:brightness", "");
    expect(loadSessionBrightness()).toBe(1);
    sessionStorage.setItem("ppeelist:video:brightness", "0");
    expect(loadSessionBrightness()).toBe(1);
    sessionStorage.setItem("ppeelist:video:brightness", "NaN");
    expect(loadSessionBrightness()).toBe(1);

    expect(saveSessionBrightness(0.65)).toBe(0.65);
    expect(loadSessionBrightness()).toBe(0.65);
    expect(saveSessionBrightness(0.05)).toBe(0.2);
    expect(loadSessionBrightness()).toBe(0.2);
    expect(saveSessionBrightness(1.5)).toBe(1);
    expect(loadSessionBrightness()).toBe(1);
  });
});
