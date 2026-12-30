import { describe, expect, it } from "vitest";
import { inferSegmentsFromAssText, mergeMediaSegments, resolveIntroOutroAction } from "./segments";

describe("segments detection and interval UI logic", () => {
  it("suppresses skip pill during cold open and shows exact target inside OP", () => {
    const segs = {
      episodic: true,
      intro: { start: 174, end: 264, source: "aniskip", confidence: 0.9 },
      outro: { start: 1277, end: 1367, source: "aniskip", confidence: 0.9 },
    };

    const coldOpen = resolveIntroOutroAction({
      canSkipIntro: true,
      locked: false,
      phaseReady: true,
      time: 65,
      duration: 1430,
      introSkipped: false,
      userSeekedIntoIntro: false,
      autoSkipIntro: true,
      introSecs: 90,
      outroSecs: 0,
      hasNext: true,
      suggestion: null,
      segments: segs,
    });
    expect(coldOpen.introPill).toBeNull();
    expect(coldOpen.shouldAutoSkipIntro).toBe(false);

    const insideOP = resolveIntroOutroAction({
      canSkipIntro: true,
      locked: false,
      phaseReady: true,
      time: 185,
      duration: 1430,
      introSkipped: false,
      userSeekedIntoIntro: false,
      autoSkipIntro: true,
      introSecs: 90,
      outroSecs: 0,
      hasNext: true,
      suggestion: null,
      segments: segs,
    });
    expect(insideOP.introPill?.label).toBe("跳过片头 · 4:24");
    expect(insideOP.introPill?.target).toBe(264);
    expect(insideOP.introPill?.exact).toBe(true);
    expect(insideOP.shouldAutoSkipIntro).toBe(true);

    // Seeking manually back into the intro must not re-trigger auto-skip.
    const manualSeekBack = resolveIntroOutroAction({
      canSkipIntro: true,
      locked: false,
      phaseReady: true,
      time: 185,
      duration: 1430,
      introSkipped: false,
      userSeekedIntoIntro: true,
      autoSkipIntro: true,
      introSecs: 90,
      outroSecs: 0,
      hasNext: true,
      suggestion: null,
      segments: segs,
    });
    expect(manualSeekBack.introPill?.show).toBe(true);
    expect(manualSeekBack.shouldAutoSkipIntro).toBe(false);
  });

  it("offers post-credits skip when C-part exists after outro and suppresses on movies", () => {
    const withCPart = resolveIntroOutroAction({
      canSkipIntro: true,
      locked: false,
      phaseReady: true,
      time: 1290,
      duration: 1440,
      introSkipped: true,
      userSeekedIntoIntro: false,
      autoSkipIntro: false,
      introSecs: 90,
      outroSecs: 0,
      hasNext: true,
      suggestion: null,
      segments: {
        episodic: true,
        outro: { start: 1277, end: 1367, source: "chapter", confidence: 0.98 },
      },
    });
    expect(withCPart.outroPill?.mode).toBe("post_credits");
    expect(withCPart.outroPill?.target).toBe(1367);
    expect(withCPart.outroPill?.label).toBe("跳过片尾曲 · 看彩蛋");

    const movie = resolveIntroOutroAction({
      canSkipIntro: false,
      locked: false,
      phaseReady: true,
      time: 180,
      duration: 7200,
      introSkipped: false,
      userSeekedIntoIntro: false,
      autoSkipIntro: true,
      introSecs: 90,
      outroSecs: 0,
      hasNext: false,
      suggestion: null,
      segments: { intro: { start: 10, end: 100, source: "chapter" } },
    });
    expect(movie.introPill).toBeNull();
    expect(movie.outroPill).toBeNull();
  });

  it("infers OP/ED from ASS dialogue styles and honors priority merge", () => {
    const ass = [
      "[Events]",
      "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
      "Dialogue: 0,0:02:00.00,0:02:20.00,OP-JP,,0,0,0,,line 1",
      "Dialogue: 0,0:02:21.00,0:02:50.00,OP-JP,,0,0,0,,line 2",
      "Dialogue: 0,0:02:51.00,0:03:30.00,OP-CN,,0,0,0,,line 3",
      "Dialogue: 0,0:00:05.00,0:00:10.00,TopBanner,,0,0,0,,ignored",
    ].join("\n");
    const inferred = inferSegmentsFromAssText(ass, 1440);
    expect(inferred?.intro?.start).toBe(120);
    expect(inferred?.intro?.end).toBe(210);
    expect(inferred?.intro?.source).toBe("ass");

    const merged = mergeMediaSegments(inferred, {
      intro: { start: 125, end: 215, source: "chapter", confidence: 0.98 },
    });
    expect(merged?.intro?.source).toBe("chapter");
    expect(merged?.intro?.start).toBe(125);
  });
});
