import { describe, expect, it } from "vitest";
import { cuesAt, decodeSubtitle, normalizeAssScript, parseCues, parseTranscriptCues, rememberSubtitleTrack, rememberedSubtitleTrack, shiftSubtitleContent, subtitlesFor } from "./subtitles";

const file = (name: string, modified = "") => ({ name, is_dir: false, modified });

describe("subtitlesFor", () => {
  it("takes the files named after the video, Chinese first, ASS before SRT", () => {
    const files = ["Show - S01E01.mkv", "Show - S01E01.eng.srt", "Show - S01E01.chs.srt", "Show - S01E01.chs.ass", "Show - S01E02.mkv", "Show - S01E02.chs.ass"].map(n => file(n));
    const tracks = subtitlesFor("Show - S01E01.mkv", files);
    expect(tracks.map(t => t.name)).toEqual(["Show - S01E01.chs.ass", "Show - S01E01.chs.srt", "Show - S01E01.eng.srt"]);
    expect(tracks[0].label).toBe("简体中文");
    expect(tracks[2].label).toBe("English");
  });
  it("keeps all languages while prioritizing the most recent complete replacement", () => {
    const first = "Show.eng.assrt-r1790000000000000001-120.srt";
    const second = "Show.eng.assrt-r1790000000000000002-120.srt";
    const tracks = subtitlesFor("Show.mkv", [
      file("Show.mkv"), file("Show.chs&eng.ass"), file("Show.eng.ass"),
      {...file(first, "2026-12-10T14:40:00Z"), size: 120},
      {...file(second, "2026-12-10T14:40:00Z"), size: 120},
      {...file("Show.eng.assrt-r1790000000000000003-120.srt"), size: 50},
      file("Show2.chs.assrt-r1790000000000000004-100.ass"),
    ]);
    expect(tracks.map(t => t.name)).toEqual([second, first, "Show.chs&eng.ass", "Show.eng.ass"]);
    expect(tracks[0].label).toBe("English · 新版");
    expect(tracks[1].label).toBe("English #2");
  });
  it("gives a lone video every subtitle of its folder", () => {
    expect(subtitlesFor("Movie.mkv", [file("Movie.mkv"), file("简体.srt")]).map(t => t.label)).toEqual(["简体中文"]);
    expect(subtitlesFor("A.mkv", [file("A.mkv"), file("B.mkv"), file("x.srt")])).toEqual([]);
  });
  it("prefers newer sidecar and disambiguates duplicate labels", () => {
    const files = [
      file("Dexter - S01E02.mkv"),
      file("Dexter - S01E02.chs&eng.ass", "2026-12-10T13:45:00Z"),
      file("Dexter - S01E02.chs&eng.assrt.ass", "2026-12-10T14:40:00Z"),
    ];
    const tracks = subtitlesFor("Dexter - S01E02.mkv", files);
    expect(tracks.map(t => t.name)).toEqual([
      "Dexter - S01E02.chs&eng.assrt.ass",
      "Dexter - S01E02.chs&eng.ass",
    ]);
    expect(tracks.map(t => t.label)).toEqual([
      "中英双语 · 新下载",
      "中英双语 #2",
    ]);
  });
});

describe("rememberSubtitleTrack", () => {
  it("persists and clears per-video subtitle selection", () => {
    const p = "/影视库/嗜血法医/S01E02.mkv";
    rememberSubtitleTrack(p, "S01E02.chs&eng.ass");
    expect(rememberedSubtitleTrack(p)).toBe("S01E02.chs&eng.ass");
    rememberSubtitleTrack(p, null);
    expect(rememberedSubtitleTrack(p)).toBeNull();
  });
});

describe("decodeSubtitle", () => {
  it("reads UTF-8 with a BOM, UTF-16LE and GB18030", () => {
    expect(decodeSubtitle(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]).buffer)).toBe("a");
    expect(decodeSubtitle(new Uint8Array([0xff, 0xfe, 0x2d, 0x4e]).buffer)).toBe("中");
    expect(decodeSubtitle(new Uint8Array([0xd6, 0xd0, 0xce, 0xc4]).buffer)).toBe("中文"); // GBK
  });
});

describe("parseCues", () => {
  it("parses SRT and WebVTT and strips markup", () => {
    const srt = "1\r\n00:00:01,000 --> 00:00:02,500\r\n<i>Hello</i> {\\an8}there\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\nSecond\r\n";
    const cues = parseCues(srt);
    expect(cues).toEqual([{ start: 1, end: 2.5, text: "Hello there" }, { start: 3, end: 4, text: "Second" }]);
    const vtt = "WEBVTT\n\n00:01.000 --> 00:02.000 align:start\nVTT line\n";
    expect(parseCues(vtt)).toEqual([{ start: 1, end: 2, text: "VTT line" }]);
    expect(cuesAt(cues, 2).map(c => c.text)).toEqual(["Hello there"]);
    expect(cuesAt(cues, 2.7)).toEqual([]);
  });
});

describe("shiftSubtitleContent & parseTranscriptCues", () => {
  it("shifts SRT timestamps, drops cues before zero, and renumbers", () => {
    const srt = "1\n00:00:01,000 --> 00:00:02,000\nEarly\n\n2\n00:00:05,500 --> 00:00:08,000\nKeep\n";
    const back = shiftSubtitleContent(srt, "srt", -3);
    expect(parseTranscriptCues(back, "srt")).toEqual([{ start: 2.5, end: 5, text: "Keep" }]);
    expect(back).toContain("1\n00:00:02,500 --> 00:00:05,000");

    const fwd = shiftSubtitleContent(srt, "srt", 2.5);
    expect(parseTranscriptCues(fwd, "srt")[0].start).toBe(3.5);
  });

  it("shifts WebVTT while preserving header and cue settings", () => {
    const vtt = "WEBVTT\n\n00:00:10.000 --> 00:00:12.000 align:start\nHello\n";
    const shifted = shiftSubtitleContent(vtt, "vtt", 1.5);
    expect(shifted).toContain("WEBVTT");
    expect(shifted).toContain("00:00:11.500 --> 00:00:13.500 align:start");
  });

  it("parses and shifts SRT blocks separated by whitespace-only blank lines", () => {
    const srt = "1\n00:00:01,000 --> 00:00:03,000\n第一句\n   \n2\n00:00:04,000 --> 00:00:06,000\n第二句\n\t\n3\n00:00:07,000 --> 00:00:09,000\n第三句\n";
    expect(parseCues(srt)).toEqual([
      { start: 1, end: 3, text: "第一句" },
      { start: 4, end: 6, text: "第二句" },
      { start: 7, end: 9, text: "第三句" },
    ]);
    const shifted = shiftSubtitleContent(srt, "srt", 2);
    expect(parseCues(shifted)).toEqual([
      { start: 3, end: 5, text: "第一句" },
      { start: 6, end: 8, text: "第二句" },
      { start: 9, end: 11, text: "第三句" },
    ]);
  });

  it("shifts ASS Dialogue lines while preserving styles and override tags", () => {
    const ass = "[Script Info]\nTitle: Test\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:02.00,0:00:04.50,Default,,0,0,0,,{\\an8}第一句\\N第二行\n";
    const shifted = shiftSubtitleContent(ass, "ass", 3.25);
    expect(shifted).toContain("[Script Info]");
    expect(shifted).toContain("Dialogue: 0,0:00:05.25,0:00:07.75,Default,,0,0,0,,{\\an8}第一句\\N第二行");
    expect(parseTranscriptCues(shifted, "ass")).toEqual([{ start: 5.25, end: 7.75, text: "第一句\n第二行" }]);
  });
});

describe("normalizeAssScript", () => {
  it("replaces PlayResX/Y: 0 and missing WrapStyle with 640x360 16:9 defaults", () => {
    const raw = [
      "[Script Info]",
      "ScriptType: v4.00+",
      "Collisions: Normal",
      "PlayResX: 0",
      "PlayResY: 0",
      "Timer: 100.0000",
      "",
      "[V4+ Styles]",
      "Style: Default,Arial Narrow,13,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,1,1,2,3,3,3,1",
    ].join("\r\n");
    const out = normalizeAssScript(raw);
    expect(out).toContain("PlayResX: 640\r\n");
    expect(out).toContain("PlayResY: 360\r\n");
    expect(out).toContain("WrapStyle: 0\r\n");
    expect(out).not.toContain("PlayResX: 0");
  });

  it("injects 640x360 when PlayResX/Y are omitted and derives missing single axis", () => {
    const missingBoth = "[Script Info]\nTitle: Avengers\n\n[Events]\n";
    const normBoth = normalizeAssScript(missingBoth);
    expect(normBoth).toContain("PlayResX: 640");
    expect(normBoth).toContain("PlayResY: 360");
    expect(normBoth).toContain("WrapStyle: 0");

    const singleX = "[Script Info]\nPlayResX: 1280\nWrapStyle: 1\n\n[Events]\n";
    const normSingle = normalizeAssScript(singleX);
    expect(normSingle).toContain("PlayResX: 1280");
    expect(normSingle).toContain("PlayResY: 1024");
    expect(normSingle).toContain("WrapStyle: 1");
  });

  it("leaves valid authored HD script resolution and WrapStyle untouched", () => {
    const authored = "[Script Info]\nPlayResX: 1920\nPlayResY: 1080\nWrapStyle: 2\n\n[Events]\n";
    expect(normalizeAssScript(authored)).toBe(authored);
  });
});
