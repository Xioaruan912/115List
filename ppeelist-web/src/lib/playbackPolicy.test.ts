import { it, expect } from "vitest";
import { isEpisodicPlayback, pickNextSequentialVideo, preferredQualityFor, qualityKey, skipSpanSuggestion, skipSuggestion } from "./playbackPolicy";
import { buildScrubberSegments } from "../player/shared/useMediaCore";
import { subtitleFit } from "../api/subtitles";
import { arrivalDate } from "../components/LibraryUpdates";

it("handles both timestamp units and missing dates", () => {
  expect(arrivalDate(1700000000)).toBe(arrivalDate(1700000000000));
  expect(arrivalDate(0)).toBe("时间未知");
});
it("isolates quality and learns only from distinct consistent episodes", () => {
  localStorage.setItem(qualityKey("long"), "720p");
  expect(preferredQualityFor("private")).not.toBe("720p");
  skipSuggestion("demo", "intro", "a", 86);
  skipSuggestion("demo", "intro", "a", 90);
  expect(skipSuggestion("demo", "intro", "b")).toBe(0);
  skipSuggestion("demo", "intro", "b", 94);
  expect(skipSuggestion("demo", "intro", "c")).toBe(92);
  expect(skipSuggestion("demo", "outro", "c")).toBe(0);
  skipSpanSuggestion("demo-cold", "ep1", 90);
  expect(skipSpanSuggestion("demo-cold", "ep2")).toBe(0);
  skipSpanSuggestion("demo-cold", "ep2", 88);
  expect(skipSpanSuggestion("demo-cold", "ep3")).toBe(89);
  localStorage.clear();
});
it("ranks the right episode, source and frame rate above conflicts", () => {
  const v = "Demo.S01E03.WEB-DL.24fps";
  const score = (name: string) => subtitleFit(v, { id: 1, name, lang: "双语" });
  expect(score(v)).toBeGreaterThan(score("Demo.S01E03.BluRay.25fps"));
  expect(score(v)).toBeGreaterThan(score("Demo.S01E04.WEB-DL.24fps"));
});

it("suppresses episodic intro skip detection on standalone and split-disc movies while preserving series, anime, and variety", () => {
  expect(isEpisodicPlayback("/115/影视库/复仇者联盟 (2012)/复仇者联盟 (2012).mkv", false)).toBe(false);
  expect(isEpisodicPlayback("/115/影视库/[2024] 沙丘2 [2160].mkv", false)).toBe(false);
  expect(isEpisodicPlayback("/115/影视库/指环王 (2001)/指环王 CD1.mkv", true)).toBe(false);
  expect(pickNextSequentialVideo([{ name: "复仇者联盟 (2012).mkv" }, { name: "复仇者联盟 (2012) 4K.mkv" }], "复仇者联盟 (2012).mkv")).toBeUndefined();
  expect(isEpisodicPlayback("/115/影视库/嗜血法医 (2006)/嗜血法医 - S02E12 - 大结局.mkv", false)).toBe(true);
  expect(isEpisodicPlayback("/115/影视库/鬼灭之刃/第一季/花园.mkv", false)).toBe(true);
  expect(isEpisodicPlayback("/115/影视库/葬送的芙莉莲/[01].mkv", false)).toBe(true);
  expect(isEpisodicPlayback("/115/影视库/海贼王/[1122].mkv", false)).toBe(true);
  expect(isEpisodicPlayback("/115/影视库/快乐再出发/2026-05-01.mp4", false)).toBe(true);

  const movieSegments = buildScrubberSegments(
    { duration: 8575, suggestion: null, introSecs: 90, outroSecs: 0, canSkipIntro: false },
    { next: undefined },
    { path: "/115/影视库/复仇者联盟 (2012)/复仇者联盟 (2012).mkv", playlist: { items: [1, 2] } },
  );
  expect(movieSegments.find(s => s.label === "片头结束")).toBeUndefined();

  const episodeSegments = buildScrubberSegments(
    { duration: 3200, suggestion: null, introSecs: 90, outroSecs: 0, canSkipIntro: true },
    { next: undefined },
    { path: "/115/影视库/嗜血法医/S02E12.mkv" },
  );
  expect(episodeSegments.find(s => s.label === "片头结束")?.at).toBe(90);
});
