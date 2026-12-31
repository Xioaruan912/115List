import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_DANMAKU_PREFS, saveDanmakuPrefs } from "../../../lib/playerPrefs";
import { useOrdinaryDanmaku } from "./useOrdinaryDanmaku";

const mocks = vi.hoisted(() => ({ peek: vi.fn(), load: vi.fn(), bind: vi.fn() }));
vi.mock("../../../lib/episodePrewarm", () => ({
  peekPrewarmedDanmaku: mocks.peek, loadOrPrewarmDanmaku: mocks.load,
}));
vi.mock("../../../media/services/danmakuQuery", () => ({ remoteDanmaku: () => ({ bind: mocks.bind }) }));

const marker = { at: 120, source: "danmaku", label: "高能预警", intensity: "major" };
const comments = [{ t: 119, text: "前方高能" }];
const response = { enabled: true, comments, horror_mode: false, high_energy: [marker] };
const xml = "<i>" + Array.from({ length: 40 }, (_, i) =>
  `<d p="${120 + i / 10},1,25,16777215">前方高能</d>`).join("") + "</i>";
function mount(sidecarXmlUrl?: string) {
  saveDanmakuPrefs({ ...DEFAULT_DANMAKU_PREFS, enabled: true, danmakuShield: true, audioLimiter: true });
  return renderHook(({ path }) => useOrdinaryDanmaku({
    path, cloudReady: true, sensitiveMedia: false, rememberTrack: false, onNotice: vi.fn(), sidecarXmlUrl,
  }), { initialProps: { path: "/test.mp4" } });
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it("ignores stale markers in prewarm and match, preserves comments and resets on title change", async () => {
  mocks.peek.mockReturnValue(response);
  const { result, rerender } = mount();
  expect(result.current.highEnergy).toEqual([]);
  expect(result.current.duckMarkers).toEqual([]);
  expect(result.current.comments).toEqual(comments);
  mocks.bind.mockResolvedValue({ ...response, horror_mode: true });
  await act(async () => { await result.current.onSelectEpisode("horror"); });
  expect(result.current.highEnergy).toEqual([marker]);
  expect(result.current.comments.some(c => c.src === "shield")).toBe(true);
  expect(result.current.audioLimiterActive).toBe(true);
  mocks.peek.mockReturnValue(null);
  mocks.load.mockResolvedValue(response);
  rerender({ path: "/animation.mp4" });
  await waitFor(() => expect(result.current.rawCount).toBe(1));
  expect(result.current.allHighEnergyCount).toBe(0);
  expect(result.current.audioLimiterActive).toBe(false);
  expect(result.current.comments).toEqual(comments);
});

it("keeps unclassified sidecar and imported comments without synthesizing warnings", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(xml)));
  const { result } = mount("/test.xml");
  await waitFor(() => expect(result.current.rawCount).toBe(40));
  expect(result.current.highEnergy).toEqual([]);
  await act(async () => { result.current.onImportLocal({ name: "local.xml", text: async () => xml } as File); });
  expect(result.current.comments).toHaveLength(40);
  expect(result.current.duckMarkers).toEqual([]);
  expect(mocks.load).not.toHaveBeenCalled();
});
