import { describe, expect, it } from "vitest";
import type { CloudQuality } from "../api/fs";
import { parseM3u8Segments, parseM3u8TimedSegments, pickStartupAndTargetSegments, resolveCloudStream } from "./hlsPrewarm";
import { computeReleaseVelocity, projectMomentum, rubberband } from "./motion";

const SAMPLE_QUALS: CloudQuality[] = [
  { id: "BD", name: "4K", width: 3840, height: 2160, bandwidth: 12_000_000 },
  { id: "UD", name: "1080P", width: 1920, height: 1080, bandwidth: 4_000_000 },
  { id: "HD", name: "720P", width: 1280, height: 720, bandwidth: 1_800_000 },
];

describe("hlsPrewarm & Apple fluid physics", () => {
  it("resolves auto ABR vs fixed quality vs origin", () => {
    const autoStream = resolveCloudStream("tk1", SAMPLE_QUALS, "");
    expect(autoStream.mode).toBe("abr");
    expect(autoStream.playlistUrl).toContain("/ppeelist/hls/tk1/auto/index.m3u8");
    expect(autoStream.seedQuality?.id).toBe("UD");

    const fixed = resolveCloudStream("tk1", SAMPLE_QUALS, "720P");
    expect(fixed.mode).toBe("fixed");
    expect(fixed.playlistUrl).toContain("/ppeelist/hls/tk1/HD/index.m3u8");

    const origin = resolveCloudStream("tk1", SAMPLE_QUALS, "origin");
    expect(origin.mode).toBe("none");
  });

  it("extracts up to maxSegs segment filenames from m3u8", () => {
    const m3u8 = "#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:10.0,\n0.ts\n#EXTINF:8.5,\n1.ts\n#EXTINF:4.0,\n2.ts\n#EXT-X-ENDLIST\n";
    expect(parseM3u8Segments(m3u8, 2)).toEqual(["0.ts", "1.ts"]);
    expect(parseM3u8Segments(m3u8, 1)).toEqual(["0.ts"]);
    expect(parseM3u8Segments("", 2)).toEqual([]);
  });

  it("parses timed segments and picks startup plus target/resume segments", () => {
    const m3u8 = [
      "#EXTM3U",
      "#EXT-X-VERSION:3",
      "#EXTINF:30.0,",
      "0.ts",
      "#EXTINF:30.0,",
      "1.ts",
      "#EXTINF:30.0,",
      "2.ts",
      "#EXTINF:30.0,",
      "3.ts",
      "#EXTINF:30.0,",
      "4.ts",
      "#EXT-X-ENDLIST",
    ].join("\n");
    const timed = parseM3u8TimedSegments(m3u8);
    expect(timed).toHaveLength(5);
    expect(timed[3]).toEqual({ uri: "3.ts", start: 90, duration: 30 });

    // t=0 keeps normal startup segments
    expect(pickStartupAndTargetSegments(m3u8, 2, 0)).toEqual(["0.ts", "1.ts"]);
    // Cold-open intro ending at 90s grabs 0.ts plus 3.ts & 4.ts
    expect(pickStartupAndTargetSegments(m3u8, 2, 90)).toEqual(["0.ts", "3.ts", "4.ts"]);
    // Resume past total duration clamps to last segment and deduplicates
    expect(pickStartupAndTargetSegments(m3u8, 2, 999)).toEqual(["0.ts", "4.ts"]);
    // maxSegs=1 fetches only startup + target segment
    expect(pickStartupAndTargetSegments(m3u8, 1, 90)).toEqual(["0.ts", "3.ts"]);
    // Target inside first segment deduplicates cleanly
    expect(pickStartupAndTargetSegments(m3u8, 2, 10)).toEqual(["0.ts", "1.ts"]);
  });

  it("computes Apple momentum projection, rubberband resistance, and release velocity", () => {
    expect(projectMomentum(1000, 0.992)).toBeCloseTo(124, 1);
    expect(projectMomentum(0)).toBe(0);

    const rbSmall = rubberband(50, 800);
    const rbBig = rubberband(500, 800);
    expect(rbSmall).toBeGreaterThan(20);
    expect(rbSmall).toBeLessThan(50);
    expect(rbBig).toBeLessThan(260);

    const vel = computeReleaseVelocity([
      { pos: 0, t: 0 },
      { pos: -120, t: 80 },
    ]);
    expect(vel).toBe(-1500);
  });
});
