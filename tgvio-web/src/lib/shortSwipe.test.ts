import { expect, it } from "vitest";
import { shortSwipeRelease } from "./shortSwipe";

it("accepts quick swipes in both directions but ignores stale flicks and tiny moves", () => {
  for (const sign of [-1, 1]) {
    const samples = [{ pos: 0, t: 0 }, { pos: sign * 90, t: 45 }];
    expect(shortSwipeRelease(sign * 90, 844, samples, 55).delta).toBe(-sign);
    expect(shortSwipeRelease(sign * 90, 844, samples, 160).delta).toBe(0);
    expect(shortSwipeRelease(sign * 18, 844, samples, 55).delta).toBe(0);
    expect(shortSwipeRelease(sign * 200, 844, samples, 160).delta).toBe(-sign);
  }
});

it("cancels a reversal instead of switching in the wrong direction", () => {
  const samples = [{ pos: 340, t: 0 }, { pos: 170, t: 60 }];
  expect(shortSwipeRelease(170, 844, samples, 68).delta).toBe(0);
});
