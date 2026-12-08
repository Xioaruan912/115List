import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CloudVideo } from "../api/fs";
import { QUALITY_KEY } from "../lib/playerPrefs";
import { VideoPlayer } from "./VideoPlayer";

const hls = vi.hoisted(() => ({
  cached: vi.fn(), create: vi.fn(),
}));
vi.mock("../lib/hlsPrewarm", async importOriginal => ({
  ...await importOriginal<typeof import("../lib/hlsPrewarm")>(),
  getCachedHls: hls.cached,
  createOptimizedHls: hls.create,
  preloadHlsModule: () => Promise.resolve(null),
}));

const quality = { id: "HD", name: "720P", width: 1280, height: 720, bandwidth: 1_800_000 };
function entry(ticket: string): CloudVideo {
  return { ticket, qualities: [quality] };
}
const playable = "/synthetic/demo.mp4";
let paused: boolean;
let online: boolean;
const play = vi.fn<() => Promise<void>>();
beforeEach(() => {
  hls.cached.mockReset().mockReturnValue(null);
  hls.create.mockReset();
  paused = true;
  online = true;
  localStorage.removeItem(QUALITY_KEY);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.spyOn(navigator, "vendor", "get").mockReturnValue("Apple Computer, Inc.");
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("maybe");
  vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(() => paused);
  vi.spyOn(HTMLMediaElement.prototype, "duration", "get").mockReturnValue(1800);
  vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(720);
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(function (this: HTMLMediaElement) {
    // A real browser's load() clears playback state and the media position.
    this.currentTime = 0;
    paused = true;
  });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => { paused = true; });
  play.mockReset().mockImplementation(async () => { paused = false; });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(play);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

function player(cloud: (signal?: AbortSignal) => Promise<CloudVideo>, path = playable) {
  return <VideoPlayer path={path} src={playable} fallback={playable} thumb="" cloud={cloud} onDownload={vi.fn()} onCopy={vi.fn()} />;
}
function video() { return document.querySelector("video")!; }
function ticketAt(ticket: string) { return waitFor(() => expect(video().src).toContain(`/tgvio/hls/${ticket}/HD/index.m3u8`)); }

it("reacquires a new entry for native HLS, then seeks before resuming playback", async () => {
  const cloud = vi.fn().mockResolvedValueOnce(entry("old")).mockResolvedValueOnce(entry("new"));
  render(player(cloud));
  await ticketAt("old");
  video().currentTime = 754;
  fireEvent.playing(video());
  fireEvent.timeUpdate(video());
  fireEvent.error(video());
  await ticketAt("new");
  expect(cloud).toHaveBeenCalledTimes(2);
  expect(play).toHaveBeenCalledTimes(1);
  fireEvent.loadedMetadata(video());
  expect(video().currentTime).toBe(754);
  expect(play).toHaveBeenCalledTimes(2);
});

it("waits for reconnection and restores a paused position without playing", async () => {
  const cloud = vi.fn().mockResolvedValueOnce(entry("old")).mockResolvedValueOnce(entry("reconnected"));
  render(player(cloud));
  await ticketAt("old");
  video().currentTime = 37;
  paused = true;
  fireEvent.pause(video());
  online = false;
  fireEvent.error(video());
  expect(cloud).toHaveBeenCalledTimes(1);
  online = true;
  fireEvent(window, new Event("online"));
  await ticketAt("reconnected");
  fireEvent.loadedMetadata(video());
  fireEvent.canPlay(video());
  expect(video().currentTime).toBe(37);
  expect(paused).toBe(true);
  expect(play).toHaveBeenCalledTimes(1);
});

it("bounds automatic retries, while the visible Retry button fetches a new entry", async () => {
  const cloud = vi.fn().mockResolvedValueOnce(entry("old")).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(entry("manual"));
  render(player(cloud));
  await ticketAt("old");
  video().currentTime = 26;
  fireEvent.error(video());
  fireEvent.error(video());
  const retry = await screen.findByRole("button", { name: "重试" });
  expect(cloud).toHaveBeenCalledTimes(2);
  fireEvent.click(retry);
  await ticketAt("manual");
  fireEvent.loadedMetadata(video());
  expect(cloud).toHaveBeenCalledTimes(3);
  expect(video().currentTime).toBe(26);
});

it("does not let a late refresh replace a different video selected in the viewer", async () => {
  let finish!: (info: CloudVideo) => void;
  const cloud = vi.fn<(signal?: AbortSignal) => Promise<CloudVideo>>()
    .mockResolvedValueOnce(entry("old"))
    .mockImplementationOnce(() => new Promise<CloudVideo>(resolve => { finish = resolve; }));
  const nextCloud = vi.fn().mockResolvedValue(entry("next"));
  const view = render(player(cloud));
  await ticketAt("old");
  fireEvent.error(video());
  await waitFor(() => expect(cloud).toHaveBeenCalledTimes(2));
  view.rerender(player(nextCloud, "/second.mp4"));
  await ticketAt("next");
  expect(cloud.mock.calls[1][0]?.aborted).toBe(true);
  await act(async () => finish(entry("late")));
  expect(video().src).toContain("/tgvio/hls/next/");
});


it("refreshes an expired hls.js ticket once instead of retrying its old URL", async () => {
  vi.spyOn(navigator, "vendor", "get").mockReturnValue("");
  vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("");
  const events = { ERROR: "error", LEVEL_SWITCHED: "levelSwitched" };
  const instances: Array<ReturnType<typeof mockHls>> = [];
  function mockHls() {
    const handlers = new Map<string, (_event: string, data: unknown) => void>();
    return {
      handlers,
      on: (event: string, listener: (_event: string, data: unknown) => void) => { handlers.set(event, listener); },
      attachMedia: vi.fn(), destroy: vi.fn(), loadSource: vi.fn(), startLoad: vi.fn(),
    };
  }
  hls.cached.mockReturnValue({ isSupported: () => true, ErrorTypes: { NETWORK_ERROR: "networkError" }, Events: events });
  hls.create.mockImplementation(() => {
    const instance = mockHls();
    instances.push(instance);
    return instance;
  });
  const cloud = vi.fn().mockResolvedValueOnce(entry("old")).mockResolvedValueOnce(entry("fresh"));
  render(player(cloud));
  await waitFor(() => expect(instances[0]?.loadSource).toHaveBeenCalledWith(expect.stringContaining("/old/")));
  video().currentTime = 61;
  act(() => {
    const error = { fatal: true, type: "networkError", response: { code: 410 } };
    instances[0].handlers.get("error")?.("error", error);
    instances[0].handlers.get("error")?.("error", error);
  });
  await waitFor(() => expect(instances[1]?.loadSource).toHaveBeenCalledWith(expect.stringContaining("/fresh/")));
  expect(instances[0].startLoad).not.toHaveBeenCalled();
  expect(instances[0].destroy).toHaveBeenCalled();
  expect(cloud).toHaveBeenCalledTimes(2);
  fireEvent.loadedMetadata(video());
  expect(video().currentTime).toBe(61);
  act(() => instances[1].handlers.get("error")?.("error", { fatal: true, type: "networkError", response: { code: 410 } }));
  expect(await screen.findByRole("button", { name: "重试" })).toBeDefined();
  expect(cloud).toHaveBeenCalledTimes(2);
});


it("allows another bounded recovery only after playback advances", async () => {
  const cloud = vi.fn()
    .mockResolvedValueOnce(entry("old"))
    .mockResolvedValueOnce(entry("first"))
    .mockResolvedValueOnce(entry("second"));
  render(player(cloud));
  await ticketAt("old");
  video().currentTime = 30;
  fireEvent.error(video());
  await ticketAt("first");
  fireEvent.loadedMetadata(video());
  expect(video().currentTime).toBe(30);
  fireEvent.playing(video());
  video().currentTime = 30.1;
  fireEvent.timeUpdate(video());
  video().currentTime = 30.3;
  fireEvent.timeUpdate(video());
  fireEvent.error(video());
  await ticketAt("second");
  fireEvent.loadedMetadata(video());
  expect(video().currentTime).toBeCloseTo(30.3);
  expect(cloud).toHaveBeenCalledTimes(3);
});
