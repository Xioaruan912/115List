import { it, expect } from "vitest";
import { preferredQualityFor, qualityKey, skipSuggestion } from "./playbackPolicy";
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
  localStorage.clear();
});
it("ranks the right episode, source and frame rate above conflicts", () => {
  const v = "Demo.S01E03.WEB-DL.24fps";
  const score = (name: string) => subtitleFit(v, { id: 1, name, lang: "双语" });
  expect(score(v)).toBeGreaterThan(score("Demo.S01E03.BluRay.25fps"));
  expect(score(v)).toBeGreaterThan(score("Demo.S01E04.WEB-DL.24fps"));
});
