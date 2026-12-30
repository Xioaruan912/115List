import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PrivateCinema } from "../components/PrivateCinema";
import { VideoPlayer } from "../components/VideoPlayer";
import { PrivateShortsPlayer } from "./spaces/private-short/PrivateShortsPlayer";
import { resolvePlayerDevice } from "./shared/device";

vi.mock("../lib/hlsPrewarm", async importOriginal => ({
  ...await importOriginal<typeof import("../lib/hlsPrewarm")>(),
  getCachedHls: vi.fn().mockReturnValue(null),
  createOptimizedHls: vi.fn(),
  preloadHlsModule: () => Promise.resolve(null),
}));

const playable = "/synthetic/workspace-demo.mp4";
let paused = true;

function stubDevice(kind: "pc" | "ipad" | "phone") {
  if (kind === "pc") {
    vi.stubGlobal("innerWidth", 1440);
    vi.stubGlobal("innerHeight", 900);
    vi.stubGlobal("matchMedia", (q: string) => ({
      matches: q.includes("hover: hover") || q.includes("pointer: fine"),
      media: q,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
  } else if (kind === "ipad") {
    vi.stubGlobal("innerWidth", 1024);
    vi.stubGlobal("innerHeight", 768);
    vi.stubGlobal("matchMedia", (q: string) => ({
      matches: q.includes("pointer: coarse"),
      media: q,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
  } else {
    vi.stubGlobal("innerWidth", 390);
    vi.stubGlobal("innerHeight", 844);
    vi.stubGlobal("matchMedia", (q: string) => ({
      matches: q.includes("pointer: coarse") || q.includes("max-width: 639px"),
      media: q,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
  }
}

beforeEach(() => {
  paused = true;
  sessionStorage.clear();
  localStorage.clear();
  vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("maybe");
  vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(() => paused);
  vi.spyOn(HTMLMediaElement.prototype, "duration", "get").mockReturnValue(1800);
  vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(1280);
  vi.spyOn(HTMLVideoElement.prototype, "videoHeight", "get").mockReturnValue(720);
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {
    paused = true;
  });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {
    paused = true;
  });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async () => {
    paused = false;
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
});

describe("resolvePlayerDevice", () => {
  it("classifies desktop, windows touchscreen, ipad, and phone accurately", () => {
    vi.stubGlobal("navigator", {
      ...navigator,
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
      maxTouchPoints: 0,
    });
    vi.stubGlobal("matchMedia", (q: string) => ({
      matches: q.includes("hover: hover") || q.includes("pointer: fine"),
      media: q,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    expect(resolvePlayerDevice(1440, 900, false)).toBe("pc");

    // Windows touchscreen laptop still has fine hover -> stays PC
    vi.stubGlobal("navigator", {
      ...navigator,
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
      maxTouchPoints: 10,
    });
    expect(resolvePlayerDevice(1280, 720, false)).toBe("pc");

    // iPadOS Safari reports Macintosh + maxTouchPoints > 1
    vi.stubGlobal("navigator", {
      ...navigator,
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      maxTouchPoints: 5,
    });
    vi.stubGlobal("matchMedia", (q: string) => ({
      matches: q.includes("pointer: coarse"),
      media: q,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    expect(resolvePlayerDevice(1024, 768, true)).toBe("ipad");

    // Phone portrait
    vi.stubGlobal("navigator", {
      ...navigator,
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)",
      maxTouchPoints: 5,
    });
    expect(resolvePlayerDevice(390, 844, true)).toBe("phone");
  });
});

describe("Device × Space workspace isolation", () => {
  it("PC ordinary workspace removes all brightness state, filters, gestures, and menu controls", async () => {
    stubDevice("pc");
    sessionStorage.setItem("ppeelist:brightness", "0.25");
    render(
      <VideoPlayer
        path="/115/剧集/测试剧/S01E01.mkv"
        src={playable}
        fallback={playable}
        thumb=""
        onToggleWebFullscreen={vi.fn()}
        onDownload={vi.fn()}
        onCopy={vi.fn()}
      />,
    );

    const video = document.querySelector("video")!;
    await waitFor(() => expect(video.src).toContain(playable));
    expect(video.style.filter).toBe("");

    // Even if a touch pointer event fires on a Windows touchscreen, PC stage never dims brightness
    const stage = document.querySelector(".video-player [class*='inset-0']") as HTMLElement;
    fireEvent.pointerDown(stage, { pointerId: 1, pointerType: "touch", clientX: 60, clientY: 200 });
    fireEvent.pointerMove(stage, { pointerId: 1, pointerType: "touch", clientX: 60, clientY: 400 });
    fireEvent.pointerUp(stage, { pointerId: 1, pointerType: "touch", clientX: 60, clientY: 400 });
    expect(screen.queryByTestId("brightness-hud")).toBeNull();
    expect(video.style.filter).toBe("");

    // PC tools menu omits all brightness controls
    fireEvent.click(screen.getByRole("button", { name: "画面与播放选项" }));
    expect(screen.queryByText("画面亮度")).toBeNull();
    expect(screen.queryByText("左侧竖滑调节亮度")).toBeNull();
    expect(screen.queryByText("重置 100%")).toBeNull();

    // PC-specific controls are present
    expect(screen.getByRole("button", { name: "网页全屏" })).toBeDefined();
    expect(screen.getByRole("button", { name: "弹幕设置" })).toBeDefined();
  });

  it("PC private-long workspace omits brightness toggle in queue drawer and hides danmaku", async () => {
    stubDevice("pc");
    sessionStorage.setItem("ppeelist:brightness", "0.3");
    const cinemaValue = {
      queue: [{ key: "k1", path: "/private/clip.mp4", name: "clip.mp4", title: "Clip", size: 100, cover: "" }],
      activeKey: "k1",
      incognito: false,
      next: undefined,
      playAt: vi.fn(),
      remove: vi.fn(),
      clear: vi.fn(),
      lock: vi.fn(),
    } as never;

    render(
      <PrivateCinema.Provider value={cinemaValue}>
        <VideoPlayer
          path="/private/clip.mp4"
          src={playable}
          fallback={playable}
          thumb=""
          onDownload={vi.fn()}
          onCopy={vi.fn()}
        />
      </PrivateCinema.Provider>,
    );

    const video = document.querySelector("video")!;
    expect(video.style.filter).toBe("");
    expect(screen.queryByRole("button", { name: "弹幕设置" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "播放队列" }));
    expect(screen.getByRole("dialog", { name: "播放队列" })).toBeDefined();
    expect(screen.queryByText("左侧竖滑调节亮度")).toBeNull();
  });

  it("iPad ordinary workspace keeps left-edge brightness gesture and tools toggle", async () => {
    stubDevice("ipad");
    render(
      <VideoPlayer
        path="/115/剧集/测试剧/S01E01.mkv"
        src={playable}
        fallback={playable}
        thumb=""
        onDownload={vi.fn()}
        onCopy={vi.fn()}
      />,
    );

    const video = document.querySelector("video")!;
    await waitFor(() => expect(video.src).toContain(playable));
    fireEvent.loadedMetadata(video);
    paused = false;
    fireEvent.playing(video);

    const stage = document.querySelector(".video-player .touch-none") as HTMLDivElement;
    Object.defineProperty(stage, "clientHeight", { configurable: true, value: 600 });
    Object.defineProperty(stage, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 0, top: 0, width: 1000, height: 600, right: 1000, bottom: 600 }),
    });

    fireEvent.pointerDown(stage, { pointerId: 2, pointerType: "touch", clientX: 80, clientY: 200 });
    fireEvent.pointerMove(stage, { pointerId: 2, pointerType: "touch", clientX: 80, clientY: 360 });
    expect(await screen.findByTestId("brightness-hud")).toBeDefined();
    expect(video.style.filter).toContain("brightness(");
    fireEvent.pointerUp(stage, { pointerId: 2, pointerType: "touch", clientX: 80, clientY: 360 });

    fireEvent.click(screen.getByRole("button", { name: "画面与播放选项" }));
    expect(screen.getByText("左侧竖滑调节亮度")).toBeDefined();
  });

  it("iPad exit-fullscreen button toggles webFullscreen off instead of entering OS fullscreen", async () => {
    stubDevice("ipad");
    const onToggleWebFullscreen = vi.fn();
    const requestFullscreen = vi.fn().mockResolvedValue(undefined);
    render(
      <VideoPlayer
        path="/115/剧集/测试剧/S01E01.mkv"
        src={playable}
        fallback={playable}
        thumb=""
        webFullscreen={true}
        onToggleWebFullscreen={onToggleWebFullscreen}
        onDownload={vi.fn()}
        onCopy={vi.fn()}
      />,
    );
    const root = document.querySelector(".video-player") as HTMLElement;
    root.requestFullscreen = requestFullscreen;

    fireEvent.click(screen.getByRole("button", { name: "退出全屏" }));
    expect(onToggleWebFullscreen).toHaveBeenCalledTimes(1);
    expect(requestFullscreen).not.toHaveBeenCalled();
  });

  it("Phone workspace auto-rotates ordinary library only and disables auto-rotate in private-long", () => {
    stubDevice("phone");
    const onLandscapeOrdinary = vi.fn();
    const { unmount } = render(
      <VideoPlayer
        path="/115/剧集/测试剧/S01E01.mkv"
        src={playable}
        fallback={playable}
        thumb=""
        webFullscreen={true}
        defaultLandscape={true}
        onLandscapeChange={onLandscapeOrdinary}
        onDownload={vi.fn()}
        onCopy={vi.fn()}
      />,
    );
    expect(onLandscapeOrdinary).toHaveBeenCalledWith(true);
    expect(document.querySelector("[data-landscape='true']")).not.toBeNull();
    // Exiting rotated landscape manually must stay in portrait and switch icon label to 全屏
    fireEvent.click(screen.getAllByRole("button", { name: "退出全屏" })[0]);
    expect(document.querySelector("[data-landscape='true']")).toBeNull();
    expect(screen.getByRole("button", { name: "全屏" })).toBeDefined();
    window.dispatchEvent(new Event("resize"));
    expect(document.querySelector("[data-landscape='true']")).toBeNull();
    unmount();

    const onLandscapePrivate = vi.fn();
    const cinemaValue = {
      queue: [{ key: "k1", path: "/adult/private.mp4", name: "private.mp4", title: "Private", size: 100, cover: "" }],
      activeKey: "k1",
      incognito: false,
      next: undefined,
      playAt: vi.fn(),
      remove: vi.fn(),
      clear: vi.fn(),
      lock: vi.fn(),
    } as never;
    render(
      <PrivateCinema.Provider value={cinemaValue}>
        <VideoPlayer
          path="/adult/private.mp4"
          src={playable}
          fallback={playable}
          thumb=""
          defaultLandscape={true}
          onLandscapeChange={onLandscapePrivate}
          onDownload={vi.fn()}
          onCopy={vi.fn()}
        />
      </PrivateCinema.Provider>,
    );
    expect(onLandscapePrivate).not.toHaveBeenCalledWith(true);
    expect(document.querySelector("[data-landscape='true']")).toBeNull();
  });

  it("Phone share/inline player without onLandscapeChange skips CSS rotation and skips remote danmaku API on share paths", async () => {
    stubDevice("phone");
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    render(
      <VideoPlayer
        path="share:sid123/demo.mp4"
        src={playable}
        fallback={playable}
        thumb=""
        onDownload={vi.fn()}
        onCopy={vi.fn()}
      />,
    );
    expect(document.querySelector("[data-landscape='true']")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "全屏" }));
    // Without an outer rotation host, cssLandscape must stay off so touch axes are never inverted
    expect(document.querySelector("[data-landscape='true']")).toBeNull();
    // Share paths must never call authenticated /api/ppeelist/danmaku endpoints
    const danmakuCalls = fetchSpy.mock.calls.filter(c => String(c[0]).includes("/danmaku"));
    expect(danmakuCalls).toHaveLength(0);
  });

  it("PrivateShortsPlayer hides brightness toggle on PC and shows it on Phone", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const item = {
      key: "s1",
      dir: "/adult/shorts",
      path: "/adult/shorts/demo.mp4",
      name: "demo.mp4",
      title: "Demo Short",
      size: 1024,
      duration: 30,
      tags: [],
      cover: "",
    };

    stubDevice("pc");
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <PrivateShortsPlayer
          items={[item]}
          allItems={[item]}
          allTags={[]}
          startIndex={0}
          onClose={vi.fn()}
          onMutate={vi.fn()}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "播放设置" }));
    expect(screen.queryByText("左侧竖滑调节亮度")).toBeNull();
    unmount();

    stubDevice("phone");
    render(
      <QueryClientProvider client={qc}>
        <PrivateShortsPlayer
          items={[item]}
          allItems={[item]}
          allTags={[]}
          startIndex={0}
          onClose={vi.fn()}
          onMutate={vi.fn()}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "播放设置" }));
    expect(screen.getByText("左侧竖滑调节亮度")).toBeDefined();
  });
});

it.each(["pc", "ipad", "phone"] as const)("hides paused play during a seek and restores it afterwards on %s", async device => {
  stubDevice(device);
  render(<VideoPlayer path="/series/S01E01.mp4" src={playable} fallback={playable}
    thumb="" onToggleWebFullscreen={vi.fn()} onDownload={vi.fn()} onCopy={vi.fn()} />);
  const video = document.querySelector("video")!;
  await waitFor(() => expect(video.src).toContain(playable));
  fireEvent.loadedMetadata(video);
  fireEvent.playing(video);
  video.pause();
  fireEvent.pause(video);
  const orbit = () => document.querySelector(".transport-orbit");
  const seeking = vi.spyOn(video, "seeking", "get").mockReturnValue(true);
  await waitFor(() => expect(orbit()).toBeTruthy());
  fireEvent.seeking(video);
  expect(screen.getByTestId("buffering-loader")).toBeDefined();
  await waitFor(() => expect(orbit()).toBeNull());
  seeking.mockReturnValue(false);
  fireEvent.seeked(video);
  await waitFor(() => expect(orbit()).toBeTruthy());
});

it("suppresses skip pill during cold open and shows exact target inside OP", async () => {
  stubDevice("pc");
  vi.spyOn(HTMLMediaElement.prototype, "duration", "get").mockReturnValue(1430);
  const segMod = await import("../api/segments");
  const spy = vi.spyOn(segMod, "fetchVideoSegments").mockResolvedValue({
    episodic: true,
    intro: { start: 174, end: 264, source: "aniskip", confidence: 0.9 },
    outro: { start: 1277, end: 1367, source: "aniskip", confidence: 0.9 },
  });

  render(
    <VideoPlayer
      path="/115/剧集/黑色五叶草/S01E01.mkv"
      src={playable}
      fallback={playable}
      thumb=""
      onToggleWebFullscreen={vi.fn()}
      onDownload={vi.fn()}
      onCopy={vi.fn()}
    />,
  );
  const video = document.querySelector("video")!;
  await waitFor(() => expect(spy).toHaveBeenCalled());
  fireEvent.loadedMetadata(video);
  fireEvent.playing(video);

  // Cold Open at 65s must NOT show any skip intro pill.
  Object.defineProperty(video, "currentTime", { configurable: true, value: 65, writable: true });
  fireEvent.timeUpdate(video);
  await waitFor(() => expect(screen.queryByText(/跳过片头/)).toBeNull());

  // Entering the actual OP at 185s shows exact target 4:24.
  Object.defineProperty(video, "currentTime", { configurable: true, value: 185, writable: true });
  fireEvent.timeUpdate(video);
  await waitFor(() => expect(screen.getByText("跳过片头 · 4:24")).toBeDefined());
});
