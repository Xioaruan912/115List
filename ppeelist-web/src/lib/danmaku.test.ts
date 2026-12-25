import { describe, expect, it } from "vitest";
import { buildShieldDanmaku, computeDanmakuHeatmap, danmakuScrollPinnedOverlap, detectClientHighEnergy, parseBilibiliXml, parseDanmakuFile, prepareDanmaku } from "./danmaku";
import { DEFAULT_DANMAKU_PREFS } from "./playerPrefs";

describe("danmaku parser, filter, and heatmap", () => {
  it("parses Bilibili XML and DanDanPlay JSON files", () => {
    const xml = `<?xml version="1.0"?><i><d p="14.2,1,25,16777215">前方高能</d><d p="3.5,5,25,12897372">空降 &amp; 打卡</d></i>`;
    const parsedXml = parseBilibiliXml(xml);
    expect(parsedXml).toHaveLength(2);
    expect(parsedXml[0].text).toBe("空降 & 打卡");
    expect(parsedXml[0].m).toBe(5);
    expect(parsedXml[1].t).toBe(14.2);

    const json = JSON.stringify({ comments: [{ p: "9.1,4,16777215", m: "底部弹幕" }] });
    const parsedJson = parseDanmakuFile(json, "ep01.json");
    expect(parsedJson).toHaveLength(1);
    expect(parsedJson[0].m).toBe(4);
    expect(parsedJson[0].text).toBe("底部弹幕");
  });

  it("merges burst repeats and filters blocked modes/colors/words while preserving self comments", () => {
    const raw = [
      { t: 10.1, m: 1, c: 0xffffff, text: "哈哈哈" },
      { t: 11.4, m: 1, c: 0xffffff, text: "哈哈哈！" },
      { t: 12.0, m: 5, c: 0xffffff, text: "剧透警告" },
      { t: 12.5, m: 1, c: 0xff0000, text: "彩色刷屏" },
      { t: 13.0, m: 5, c: 0xc4ec5c, text: "自己发的顶部", self: true },
    ];
    const res = prepareDanmaku(raw, {
      ...DEFAULT_DANMAKU_PREFS,
      blockTop: true,
      blockColor: true,
      blockWords: ["剧透"],
    });
    expect(res.map(x => [x.text, x.repeatCount, x.self])).toEqual([
      ["哈哈哈", 2, false],
      ["自己发的顶部", 1, true],
    ]);
  });

  it("computes normalized high-energy heatmap paths", () => {
    const raw = Array.from({ length: 20 }, (_, i) => ({ t: 60 + (i % 4), m: 1, c: 0xffffff, text: "高能" }));
    const hm = computeDanmakuHeatmap(raw, 120, 24);
    expect(hm).not.toBeNull();
    expect(hm!.values).toHaveLength(24);
    expect(Math.max(...hm!.values)).toBe(1);
    expect(hm!.fillPath).toContain("M 0");
    expect(hm!.linePath).toContain("Q ");
  });

  it("detects client-side high-energy spikes and generates shield danmaku", () => {
    const raw = [
      { t: 5, m: 1, c: 0xffffff, text: "前方高能预警" },
      { t: 6, m: 1, c: 0xffffff, text: "弹幕护体" },
      { t: 7, m: 1, c: 0xffffff, text: "吓死我了" },
      { t: 100, m: 1, c: 0xffffff, text: "前方高能预警" },
      { t: 101, m: 1, c: 0xffffff, text: "弹幕护体" },
      { t: 102, m: 1, c: 0xffffff, text: "吓死我了" },
      { t: 300, m: 1, c: 0xffffff, text: "普通对话" },
    ];
    const markers = detectClientHighEnergy(raw);
    expect(markers).toHaveLength(1);
    expect(markers[0].at).toBeGreaterThanOrEqual(96);
    expect(markers[0].at).toBeLessThanOrEqual(102);

    const shield = buildShieldDanmaku(markers);
    expect(shield.length).toBeGreaterThanOrEqual(6);
    expect(shield.every(c => c.src === "shield" && c.t >= 0)).toBe(true);
  });

  it("detects horizontal collisions between top/bottom pinned and scrolling danmaku on the same row", () => {
    // Pinned centered [400, 600] from t=10..13.8 on a 1000px stage; scrolling starts at t=9 (dur=8.5, w=200) -> crosses center ~12.5s
    expect(danmakuScrollPinnedOverlap({
      stageW: 1000,
      pinnedW: 200,
      pinnedStart: 10,
      pinnedEnd: 13.8,
      scrollW: 200,
      scrollStart: 9,
      scrollDur: 8.5,
      fromSec: 10,
    })).toBe(true);

    // Pinned expires at t=10.5 before a newly spawned scrolling danmaku at t=10 can reach center [400, 600]
    expect(danmakuScrollPinnedOverlap({
      stageW: 1000,
      pinnedW: 200,
      pinnedStart: 7,
      pinnedEnd: 10.5,
      scrollW: 180,
      scrollStart: 10,
      scrollDur: 8.5,
      fromSec: 10,
    })).toBe(false);

    // Scrolling danmaku has already moved past left of center before pinned danmaku spawns at t=16
    expect(danmakuScrollPinnedOverlap({
      stageW: 1000,
      pinnedW: 160,
      pinnedStart: 16,
      pinnedEnd: 19.8,
      scrollW: 140,
      scrollStart: 10,
      scrollDur: 8.5,
      fromSec: 16,
    })).toBe(false);
  });
});
