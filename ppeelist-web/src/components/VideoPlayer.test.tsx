import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CloudVideo } from "../api/fs";
import { adult, setSeekTarget } from "../api/adult";
import { QUALITY_KEY } from "../lib/playerPrefs";
import { saveProgress } from "../lib/progress";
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

function player(cloud?: (signal?: AbortSignal) => Promise<CloudVideo>, path = playable, fallback = playable) {
  return <VideoPlayer path={path} src={playable} fallback={fallback} thumb="" cloud={cloud} onDownload={vi.fn()} onCopy={vi.fn()} />;
}
function video() { return document.querySelector("video")!; }
function ticketAt(ticket: string) { return waitFor(() => expect(video().src).toContain(`/ppeelist/hls/${ticket}/HD/index.m3u8`)); }

it("keeps floating controls above the scrubber when only the bottom safe area changes", () => {
  let resize!: () => void;
  vi.stubGlobal("ResizeObserver", class {
    constructor(private notify: () => void) {}
    observe(target: Element, options?: ResizeObserverOptions) {
      if (target.matches(".transport-dock") && options?.box === "border-box") resize = this.notify;
    }
    disconnect() {}
    unobserve() {}
  });
  const { container } = render(player());
  const root = container.querySelector<HTMLElement>(".video-player")!;
  const bar = root.querySelector<HTMLElement>(".transport-dock")!;
  let height = 126;
  Object.defineProperty(bar, "offsetHeight", { get: () => height });
  Object.defineProperty(bar.firstElementChild!, "offsetTop", { value: 40 });
  resize();
  expect(root.style.getPropertyValue("--transport-height")).toBe("94px");
  height += 26;
  resize();
  expect(root.style.getPropertyValue("--transport-height")).toBe("120px");
});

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
  expect(video().src).toContain("/ppeelist/hls/next/");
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

it.each([["catalog", 18], ["private", 29]] as const)("preserves %s resume when playback fails before the first metadata", async (kind, expected) => {
  const path = `/synthetic/${kind}-resume.mp4`;
  if (kind === "private") {
    setSeekTarget(path, expected);
    vi.spyOn(adult, "library").mockResolvedValue({ items: [], blur: true, aspect: "landscape", paths: [] });
    vi.spyOn(adult, "progress").mockResolvedValue({ ok: true });
  } else saveProgress(path, expected, 90);
  const cloud = vi.fn()
    .mockResolvedValueOnce({ ...entry("expired"), private: kind === "private" })
    .mockResolvedValueOnce({ ...entry("fresh"), private: kind === "private" });
  render(player(cloud, path));
  await ticketAt("expired");
  fireEvent.error(video());
  await ticketAt("fresh");
  expect(play).toHaveBeenCalledTimes(1);
  fireEvent.loadedMetadata(video());
  expect(video().currentTime).toBe(expected);
  expect(play).toHaveBeenCalledTimes(2);
});

it("flushes the final private position before the video ref detaches", async () => {
  const path = "/synthetic/exit.mp4";
  vi.spyOn(adult, "library").mockResolvedValue({ items: [], blur: true, aspect: "landscape", paths: [] });
  const write = vi.spyOn(adult, "progress").mockResolvedValue({ ok: true });
  const view = render(player(vi.fn().mockResolvedValue({ ...entry("exit"), private: true }), path));
  await ticketAt("exit");
  fireEvent.loadedMetadata(video());
  video().currentTime = 31;
  const duration = video().duration;
  view.unmount();
  await waitFor(() => expect(write).toHaveBeenCalledWith({ path }, 31, duration));
});

it("keeps a deliberate return to zero after metadata instead of restoring old history", async () => {
  const path = "/synthetic/deliberate-zero.mp4";
  saveProgress(path, 43, 90);
  render(player(vi.fn().mockResolvedValueOnce(entry("old")).mockResolvedValueOnce(entry("fresh")), path));
  await ticketAt("old");
  fireEvent.loadedMetadata(video());
  expect(video().currentTime).toBe(43);
  video().currentTime = 0;
  fireEvent.seeked(video());
  fireEvent.error(video());
  await ticketAt("fresh");
  fireEvent.loadedMetadata(video());
  expect(video().currentTime).toBe(0);
});

it("keeps offset and pause when a failing direct source is replaced by the proxy", async () => {
  render(player(undefined, "/synthetic/paused-proxy.mp4", "/synthetic/proxy.mp4"));
  await waitFor(() => expect(video().src).toContain(playable));
  fireEvent.loadedMetadata(video());
  video().currentTime = 34;
  paused = true;
  fireEvent.pause(video());
  fireEvent.error(video());
  await waitFor(() => expect(video().src).toContain("/synthetic/proxy.mp4"));
  video().currentTime = 0;
  fireEvent.loadedMetadata(video());
  expect(video().currentTime).toBe(34);
  expect(play).toHaveBeenCalledTimes(1);
});

it("does not block the original indefinitely while looking up a cloud source", async () => {
  vi.useFakeTimers();
  try {
    const cloud = vi.fn<(_: AbortSignal | undefined) => Promise<CloudVideo>>().mockImplementation(() => new Promise(() => undefined));
    render(player(cloud));
    await act(async () => { await vi.advanceTimersByTimeAsync(12_001); });
    expect(cloud.mock.calls[0][0]?.aborted).toBe(true);
    expect(video().src).toContain(playable);
  } finally { vi.useRealTimers(); }
});

it("does not loop from an exhausted cloud source back to cloud during original/proxy fallback", async () => {
  const cloud = vi.fn().mockResolvedValueOnce(entry("old")).mockRejectedValueOnce(new Error("unavailable"));
  render(player(cloud, "/synthetic/bounded-recovery.mp4", "/synthetic/bounded-proxy.mp4"));
  await ticketAt("old");
  fireEvent.error(video());
  fireEvent.click(await screen.findByRole("button", { name: "切回原画试试" }));
  await waitFor(() => expect(video().src).toContain(playable));
  fireEvent.error(video());
  await waitFor(() => expect(video().src).toContain("/synthetic/bounded-proxy.mp4"));
  fireEvent.error(video());
  expect(await screen.findByText("暂时无法播放")).toBeDefined();
  expect(cloud).toHaveBeenCalledTimes(2);
});

it("lets a narrow-screen player reach picture-in-picture from playback options", () => {
  const requestPiP = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("max-width"), addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  Object.defineProperty(document, "pictureInPictureEnabled", { configurable: true, value: true });
  try {
    render(player());
    Object.defineProperty(video(), "requestPictureInPicture", { configurable: true, value: requestPiP });
    fireEvent.loadedMetadata(video());
    fireEvent.click(screen.getByRole("button", { name: "画面与播放选项" }));
    const choices = screen.getByRole("region", { name: "画面与播放选项" });
    fireEvent.click(Array.from(choices.querySelectorAll("button")).find(button => button.textContent === "开启画中画")!);
    expect(requestPiP).toHaveBeenCalledTimes(1);
  } finally { Reflect.deleteProperty(document, "pictureInPictureEnabled"); }
});

it("keeps paused seeking, percentage jumps and lock controls consistent", async () => {
  render(player());
  fireEvent.loadedMetadata(video());
  fireEvent.keyDown(window, { key: "5" });
  expect(video().currentTime).toBe(900);
  fireEvent.click(screen.getByLabelText("前进 10 秒"));
  expect(video().currentTime).toBe(910);
  fireEvent.click(screen.getByLabelText("后退 10 秒"));
  expect(video().currentTime).toBe(900);
  fireEvent.click(screen.getByLabelText("显示剩余时间"));
  expect(screen.getByLabelText("显示总时长").textContent).toContain("−15:00");
  fireEvent.click(screen.getByLabelText("快捷键一览"));
  expect(screen.getByRole("dialog", { name: "快捷键一览" })).toBeDefined();
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "快捷键一览" })).toBeNull());
  fireEvent.keyDown(window, { key: "Home" });
  expect(video().currentTime).toBe(0);
  fireEvent.click(screen.getByLabelText("后退 10 秒"));
  expect(video().currentTime).toBe(0);
});

it("opens the episode drawer (选集) and supports holding ArrowRight for 3x boost", async () => {
  vi.useFakeTimers();
  try {
    const onSelect = vi.fn();
    render(
      <VideoPlayer
        path={playable}
        src={playable}
        fallback={playable}
        thumb=""
        playlist={{
          items: [
            { name: "demo.mp4", title: "第一集", size: 100 },
            { name: "ep2.mp4", title: "第二集", size: 200 },
          ],
          current: "demo.mp4",
          onSelect,
        }}
        onDownload={vi.fn()}
        onCopy={vi.fn()}
      />,
    );
    fireEvent.loadedMetadata(video());
    paused = false;
    fireEvent.playing(video());

    // Open 选集 drawer and pick episode 2
    fireEvent.click(screen.getByRole("button", { name: "选集" }));
    expect(screen.getByRole("region", { name: "选集列表" })).toBeDefined();
    fireEvent.click(screen.getByText("第二集"));
    expect(onSelect).toHaveBeenCalledWith("ep2.mp4");

    // Hold ArrowRight >= 220ms -> 3x boost; release -> restores 1x
    fireEvent.keyDown(window, { key: "ArrowRight" });
    await act(async () => { await vi.advanceTimersByTimeAsync(240); });
    expect(video().playbackRate).toBe(3);
    fireEvent.keyUp(window, { key: "ArrowRight" });
    expect(video().playbackRate).toBe(1);

    // Quick tap ArrowRight -> +5s seek
    video().currentTime = 10;
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.keyUp(window, { key: "ArrowRight" });
    expect(video().currentTime).toBe(15);

    // D key toggles danmaku on/off
    expect(screen.getByRole("button", { name: "关闭弹幕" })).toBeDefined();
    fireEvent.keyDown(window, { key: "d" });
    expect(screen.getByRole("button", { name: "开启弹幕" })).toBeDefined();
  } finally {
    vi.useRealTimers();
  }
});

it("does not write progress on pause, end or unmount in a private incognito session", async () => {
  const { PrivateCinema } = await import("./PrivateCinema");
  const path = "/synthetic/hidden.mp4";
  vi.spyOn(adult, "library").mockResolvedValue({ items: [], blur: true, aspect: "landscape", paths: [] });
  const write = vi.spyOn(adult, "progress").mockResolvedValue({ ok: true });
  const view = render(<PrivateCinema.Provider value={{
    incognito: true, autoplay: false, setAutoplay: vi.fn(), queue: [], change: vi.fn(), folders: [],
    play: vi.fn(), lock: vi.fn(), busy: false,
  }}>{player(vi.fn().mockResolvedValue(entry("hidden")), path)}</PrivateCinema.Provider>);
  await ticketAt("hidden");
  fireEvent.loadedMetadata(video());
  video().currentTime = 40;
  fireEvent.timeUpdate(video());
  fireEvent.pause(video());
  fireEvent.ended(video());
  view.unmount();
  expect(write).not.toHaveBeenCalled();
});

it.each(["incognito", "lock"])("rechecks private playback permissions on exit after %s", async reason => {
  const { PrivateCinema } = await import("./PrivateCinema");
  const { setAdultToken } = await import("../api/adult");
  const cloud = vi.fn().mockResolvedValue(entry("private-session"));
  const write = vi.spyOn(adult, "progress").mockResolvedValue({ ok: true });
  vi.spyOn(adult, "library").mockResolvedValue({ items: [], blur: true, aspect: "landscape", paths: [] });
  const renderSession = (incognito: boolean) => <PrivateCinema.Provider value={{
    incognito, autoplay: false, setAutoplay: vi.fn(), queue: [], change: vi.fn(), folders: [],
    play: vi.fn(), lock: vi.fn(), busy: false,
  }}>{player(cloud, "/synthetic/session.mp4")}</PrivateCinema.Provider>;
  setAdultToken("session");
  try {
    const view = render(renderSession(false));
    await ticketAt("private-session");
    fireEvent.loadedMetadata(video());
    video().currentTime = 38;
    if (reason === "lock") setAdultToken("");
    else view.rerender(renderSession(true));
    fireEvent.pause(video());
    view.unmount();
    expect(write).not.toHaveBeenCalled();
  } finally {
    setAdultToken("");
  }
});

it("does not persist the selected subtitle path while waiting for private cloud metadata", async () => {
  const { preferSubtitle, rememberedSubtitleTrack } = await import("../lib/subtitles");
  const path = "/synthetic/private-film.mp4";
  const name = "private-film.zh.srt";
  preferSubtitle(name);
  vi.spyOn(adult, "library").mockResolvedValue({ items: [], blur: true, aspect: "landscape", paths: [] });
  const cloud = vi.fn().mockResolvedValue({ ...entry("private-sub"), private: true });
  render(<VideoPlayer path={path} src={playable} fallback={playable} thumb="" cloud={cloud}
    subtitles={{ tracks: [{ name, format: "srt", label: "中文", rank: 1 }], urlOf: () => "" }}
    onDownload={vi.fn()} onCopy={vi.fn()} />);
  await ticketAt("private-sub");
  expect(rememberedSubtitleTrack(path)).toBeNull();
});

it("pre-decodes cloud storyboard sprite and renders thumbnail immediately on scrubber drag and touch swipe", async () => {
  const decodeSpy = vi.fn().mockResolvedValue(undefined);
  const OrigImage = globalThis.Image;
  class MockImage {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    complete = true;
    naturalWidth = 480;
    private _src = "";
    get src() { return this._src; }
    set src(v: string) {
      this._src = v;
      queueMicrotask(() => this.onload?.());
    }
    decode = decodeSpy;
  }
  vi.stubGlobal("Image", MockImage);
  try {
    const cloud = vi.fn().mockResolvedValue({
      ...entry("sb-ticket"),
      storyboard: {
        ready: true,
        partial: false,
        pending: false,
        dur: 1800,
        cols: 4,
        rows: 3,
        tile_w: 240,
        tile_h: 135,
        sprite_url: "/ppeelist/hls/sb-ticket/storyboard/sprite.jpg?n=2",
        frames: [
          { idx: 0, at: 100, col: 0, row: 0 },
          { idx: 1, at: 900, col: 1, row: 0 },
        ],
      },
    });
    render(player(cloud, "/115/剧集/嗜血法医/S02E04.mkv"));
    await ticketAt("sb-ticket");
    fireEvent.loadedMetadata(video());
    fireEvent.playing(video());
    await waitFor(() => expect(decodeSpy).toHaveBeenCalled());

    const slider = screen.getByRole("slider", { name: "进度" });
    Object.defineProperty(slider, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 0, top: 0, width: 400, height: 28, right: 400, bottom: 28 }),
    });
    fireEvent.pointerDown(slider, { pointerId: 1, pointerType: "touch", clientX: 200, clientY: 14 });
    const thumb = await screen.findByTestId("scrub-preview-thumb");
    expect(thumb.getAttribute("style")).toContain("/ppeelist/hls/sb-ticket/storyboard/sprite.jpg");
    fireEvent.pointerUp(slider, { pointerId: 1, pointerType: "touch", clientX: 200, clientY: 14 });
  } finally {
    vi.stubGlobal("Image", OrigImage);
  }
});

it("supports left-side vertical brightness swipe in ordinary player without right-side volume swipe, and shows buffering loader on seek", async () => {
  sessionStorage.clear();
  vi.stubGlobal("innerWidth", 1024);
  vi.stubGlobal("innerHeight", 768);
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: q.includes("pointer: coarse"),
    media: q,
    addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  render(player(undefined, "/115/剧集/嗜血法医/S02E04.mkv"));
  await waitFor(() => expect(video().src).toContain(playable));
  // Initially loading -> buffering loader visible immediately
  expect(screen.getByTestId("buffering-loader")).toBeDefined();

  fireEvent.loadedMetadata(video());
  paused = false;
  fireEvent.playing(video());
  await waitFor(() => {
    const el = screen.queryByTestId("buffering-loader");
    expect(!el || el.style.opacity === "0").toBe(true);
  });

  // Seeking -> buffering loader visible; Seeked -> hidden
  fireEvent.seeking(video());
  expect(screen.getByTestId("buffering-loader")).toBeDefined();
  fireEvent.seeked(video());
  await waitFor(() => {
    const el = screen.queryByTestId("buffering-loader");
    expect(!el || el.style.opacity === "0").toBe(true);
  });

  // Touch stage gestures
  const stage = document.querySelector(".video-player .touch-none") as HTMLDivElement;
  Object.defineProperty(stage, "clientHeight", { configurable: true, value: 600 });
  Object.defineProperty(stage, "getBoundingClientRect", {
    configurable: true,
    value: () => ({ left: 0, top: 0, width: 1000, height: 600, right: 1000, bottom: 600 }),
  });

  // Left-side vertical swipe down -> lowers brightness & shows Brightness HUD
  fireEvent.pointerDown(stage, { pointerId: 11, pointerType: "touch", clientX: 80, clientY: 200 });
  fireEvent.pointerMove(stage, { pointerId: 11, pointerType: "touch", clientX: 80, clientY: 340 });
  const hud = await screen.findByTestId("brightness-hud");
  expect(hud.textContent).toContain("画面亮度");
  expect(video().style.filter).toContain("brightness(");
  fireEvent.pointerUp(stage, { pointerId: 11, pointerType: "touch", clientX: 80, clientY: 340 });

  // Right-side vertical swipe -> must NOT change volume (stays 1)
  video().volume = 1;
  fireEvent.pointerDown(stage, { pointerId: 12, pointerType: "touch", clientX: 900, clientY: 300 });
  fireEvent.pointerMove(stage, { pointerId: 12, pointerType: "touch", clientX: 900, clientY: 160 });
  fireEvent.pointerUp(stage, { pointerId: 12, pointerType: "touch", clientX: 900, clientY: 160 });
  expect(video().volume).toBe(1);
});

it("clears seeking/buffering overlay as soon as playback clock advances even if WebKit omits seeked", async () => {
  render(player(undefined, "/115/剧集/嗜血法医/S02E04.mkv"));
  await waitFor(() => expect(video().src).toContain(playable));
  fireEvent.loadedMetadata(video());
  paused = false;
  fireEvent.playing(video());
  await waitFor(() => {
    const el = screen.queryByTestId("buffering-loader");
    expect(!el || el.style.opacity === "0").toBe(true);
  });

  // Simulate iOS WebKit HLS firing seeking without a trailing seeked/playing event
  fireEvent.seeking(video());
  expect(screen.getByTestId("buffering-loader")).toBeDefined();

  video().currentTime = 100.0;
  fireEvent.timeUpdate(video());
  video().currentTime = 100.25;
  fireEvent.timeUpdate(video());

  await waitFor(() => {
    const el = screen.queryByTestId("buffering-loader");
    expect(!el || el.style.opacity === "0").toBe(true);
  });
});

it("seeks by 5s on left/right touch double-tap regardless of video length", async () => {
  vi.stubGlobal("innerWidth", 1024);
  vi.stubGlobal("innerHeight", 768);
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: q.includes("pointer: coarse"),
    media: q,
    addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  vi.spyOn(HTMLMediaElement.prototype, "duration", "get").mockReturnValue(3600);
  render(player(undefined, "/115/剧集/嗜血法医/S02E04.mkv"));
  await waitFor(() => expect(video().src).toContain(playable));
  fireEvent.loadedMetadata(video());
  paused = false;
  fireEvent.playing(video());

  const stage = document.querySelector(".video-player .touch-none") as HTMLDivElement;
  Object.defineProperty(stage, "getBoundingClientRect", {
    configurable: true,
    value: () => ({ left: 0, top: 0, width: 1000, height: 600, right: 1000, bottom: 600 }),
  });

  video().currentTime = 120;
  // Double tap right side -> +5s
  fireEvent.pointerDown(stage, { pointerId: 21, pointerType: "touch", clientX: 850, clientY: 300 });
  fireEvent.click(stage, { clientX: 850, clientY: 300 });
  fireEvent.pointerDown(stage, { pointerId: 22, pointerType: "touch", clientX: 850, clientY: 300 });
  fireEvent.click(stage, { clientX: 850, clientY: 300 });
  expect(video().currentTime).toBe(125);

  // Double tap left side -> -5s
  fireEvent.pointerDown(stage, { pointerId: 23, pointerType: "touch", clientX: 150, clientY: 300 });
  fireEvent.click(stage, { clientX: 150, clientY: 300 });
  fireEvent.pointerDown(stage, { pointerId: 24, pointerType: "touch", clientX: 150, clientY: 300 });
  fireEvent.click(stage, { clientX: 150, clientY: 300 });
  expect(video().currentTime).toBe(120);
});

it("keeps playing when the fading play button is tapped twice", async () => {
  render(player());
  await waitFor(() => expect(play).toHaveBeenCalled());
  fireEvent.loadedMetadata(video());
  fireEvent.playing(video());
  video().pause();
  fireEvent.pause(video());
  const button = document.querySelector<HTMLButtonElement>(".transport-orbit")!;
  expect(button).toBeTruthy();
  fireEvent.click(button);
  expect(paused).toBe(false);
  fireEvent.click(button);
  expect(paused).toBe(false);
});
