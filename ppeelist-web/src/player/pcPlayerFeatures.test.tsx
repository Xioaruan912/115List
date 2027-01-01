import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { MiniVideoPlayer } from "../components/MiniVideoPlayer";
import { SubtitleLayer } from "../components/Subtitles";
import { VideoPlayer } from "../components/VideoPlayer";
import { Viewer } from "../components/Viewer";
import type { FsList, Obj } from "../lib/types";
import { useMiniVideo } from "../stores/miniVideo";
import { useProfiles } from "../stores/profiles";
import { useSession } from "../stores/session";
import { useUi } from "../stores/ui";
import { computeHighEnergyDuckFactor } from "./shared/useMediaCore";
import { isCrossOriginWithoutCors } from "./shared/videoAudioGraph";

vi.mock("../lib/hlsPrewarm", async importOriginal => ({
  ...await importOriginal<typeof import("../lib/hlsPrewarm")>(),
  getCachedHls: vi.fn().mockReturnValue(null),
  createOptimizedHls: vi.fn(),
  preloadHlsModule: () => Promise.resolve(null),
}));

vi.mock("../hooks/useDir", () => {
  const make = (name: string) => ({ name, type: 2, size: 1024, is_dir: false, modified: "", created: "", sign: "", thumb: "", hashinfo: "" }) satisfies Obj;
  const data: FsList = {
    content: [make("ep01.mp4"), make("ep02.mp4")],
    total: 2,
    write: false,
    provider: "Local",
    readme: "",
    header: "",
  };
  return { useDir: () => ({ data }), passwordFor: () => "", hasExplicitPassword: () => false };
});

vi.mock("../hooks/useLibraryScope", () => ({
  useLibraryScope: () => ({ enabled: false, paths: [], known: true, has: () => false }),
}));

vi.mock("../hooks/useResourceRoot", () => ({ useResourceRoot: () => ({ enabled: false }) }));

const playable = "/synthetic/pc-demo.mp4";
let paused = true;
let curTime = 120;

function stubPcDevice() {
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
}

beforeEach(() => {
  paused = true;
  curTime = 120;
  sessionStorage.clear();
  localStorage.clear();
  useMiniVideo.getState().stop();
  useUi.setState({ viewer: null, palette: false, dialog: null });
  useSession.setState({ status: "ready", me: { id: 1, username: "demo", base_path: "/", role: 0, permission: 0, disabled: false, otp: false } as never });
  useProfiles.setState({ activeLocked: false });

  stubPcDevice();
  vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("maybe");
  vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(() => paused);
  vi.spyOn(HTMLMediaElement.prototype, "duration", "get").mockReturnValue(1800);
  vi.spyOn(HTMLMediaElement.prototype, "currentTime", "get").mockImplementation(() => curTime);
  vi.spyOn(HTMLMediaElement.prototype, "currentTime", "set").mockImplementation((val: number) => { curTime = val; });
  vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(1920);
  vi.spyOn(HTMLVideoElement.prototype, "videoHeight", "get").mockReturnValue(1080);
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => { paused = true; });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => { paused = true; });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async () => { paused = false; });
});

afterEach(() => {
  cleanup();
  useMiniVideo.getState().stop();
  useUi.setState({ viewer: null, palette: false, dialog: null });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("PC player features (Tiers 1-3)", () => {
  it("removes touch lock button, opens shortcuts modal via ? and button, and keeps zero brightness filter", async () => {
    render(
      <VideoPlayer
        path="/tv/ep01.mp4"
        src={playable}
        fallback={playable}
        thumb=""
        onToggleWebFullscreen={vi.fn()}
        onDownload={vi.fn()}
        onCopy={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button", { name: "锁定屏幕防误触" })).toBeNull();
    expect(screen.getByRole("button", { name: "快捷键一览" })).toBeDefined();
    expect(document.querySelector("video")?.style.filter).toBe("");

    fireEvent.keyDown(window, { key: "?", shiftKey: true });
    expect(await screen.findByRole("dialog", { name: "快捷键一览" })).toBeDefined();

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "快捷键一览" })).toBeNull());
  });

  it("opens custom frosted right-click context menu on PcStage and toggles persistent stats overlay", async () => {
    render(
      <VideoPlayer
        path="/tv/ep01.mp4"
        src={playable}
        fallback={playable}
        thumb=""
        onDownload={vi.fn()}
        onCopy={vi.fn()}
      />,
    );

    const stage = screen.getByTestId("pc-stage");
    fireEvent.contextMenu(stage, { clientX: 220, clientY: 160 });
    expect(await screen.findByRole("menu", { name: "播放器右键菜单" })).toBeDefined();

    fireEvent.click(screen.getByRole("menuitem", { name: /统计信息/ }));
    expect(await screen.findByTestId("pc-stats-overlay")).toBeDefined();
    expect(screen.getByText("1920 × 1080 · 适应")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "关闭统计信息" }));
    await waitFor(() => expect(screen.queryByTestId("pc-stats-overlay")).toBeNull());
  });

  it("steps frame-by-frame with comma/period and copies frame to clipboard with Shift+S", async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { write } });
    vi.stubGlobal("ClipboardItem", class { constructor(public items: Record<string, Blob>) {} });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      fillText: vi.fn(),
      strokeText: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      drawImage: vi.fn(),
      font: "",
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      textBaseline: "top",
      globalAlpha: 1,
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(cb => cb(new Blob(["png"], { type: "image/png" })));

    render(
      <VideoPlayer
        path="/tv/ep01.mp4"
        src={playable}
        fallback={playable}
        thumb=""
        onDownload={vi.fn()}
        onCopy={vi.fn()}
      />,
    );

    const video = document.querySelector("video")!;
    paused = false;
    fireEvent.playing(video);

    fireEvent.keyDown(window, { key: "." });
    expect(paused).toBe(true);
    expect(curTime).toBeCloseTo(120 + 1 / 24, 3);

    fireEvent.keyDown(window, { key: "," });
    expect(curTime).toBeCloseTo(120, 3);

    fireEvent.keyDown(window, { key: "S", shiftKey: true });
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  });

  it("fine-seeks on scrubber wheel without changing volume, and boosts stage wheel volume up to 300% with HUD", async () => {
    const gainNode = { gain: { value: 1 }, connect: vi.fn() };
    const limiterNode = {
      threshold: { value: 0 },
      knee: { value: 0 },
      ratio: { value: 0 },
      attack: { value: 0 },
      release: { value: 0 },
      connect: vi.fn(),
    };
    class MockAudioContext {
      destination = {};
      resume = vi.fn().mockResolvedValue(undefined);
      createMediaElementSource = vi.fn().mockReturnValue({ connect: vi.fn() });
      createGain = vi.fn().mockReturnValue(gainNode);
      createDynamicsCompressor = vi.fn().mockReturnValue(limiterNode);
    }
    vi.stubGlobal("AudioContext", MockAudioContext);

    render(
      <VideoPlayer
        path="/tv/ep01.mp4"
        src={playable}
        fallback={playable}
        thumb=""
        onDownload={vi.fn()}
        onCopy={vi.fn()}
      />,
    );

    const video = document.querySelector("video")!;
    fireEvent.loadedMetadata(video);

    const scrubber = screen.getByRole("slider", { name: "进度" });
    fireEvent.wheel(scrubber, { deltaY: -100 });
    expect(curTime).toBe(125);
    expect(screen.queryByTestId("pc-volume-hud")).toBeNull();

    const playerRoot = document.querySelector(".video-player") as HTMLElement;
    fireEvent.wheel(playerRoot, { deltaY: -100 });
    expect(await screen.findByTestId("pc-volume-hud")).toBeDefined();
    expect(screen.getByText("105%")).toBeDefined();
    expect(screen.getByText("增强")).toBeDefined();
    expect(gainNode.gain.value).toBeCloseTo(1.05, 2);
  });

  it("allows click-to-copy on PC subtitles while keeping non-PC subtitles click-through", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const onCopyCue = vi.fn();
    const video = document.createElement("video");
    Object.defineProperty(video, "currentTime", { value: 5 });
    const srt = "1\n00:00:01,000 --> 00:00:10,000\nHello World\n";

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <SubtitleLayer
          video={video}
          track={{ name: "en.srt", label: "English", format: "srt", rank: 1 }}
          url=""
          localContent={srt}
          delay={0}
          lifted={false}
          interactiveCues={true}
          onCopyCue={onCopyCue}
          onFailed={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const cue = await screen.findByText("Hello World");
    expect(cue.className).toContain("pointer-events-auto");
    fireEvent.click(cue);
    expect(writeText).toHaveBeenCalledWith("Hello World");
    expect(onCopyCue).toHaveBeenCalledWith("Hello World");

    rerender(
      <QueryClientProvider client={qc}>
        <SubtitleLayer
          video={video}
          track={{ name: "en.srt", label: "English", format: "srt", rank: 1 }}
          url=""
          localContent={srt}
          delay={0}
          lifted={false}
          interactiveCues={false}
          onFailed={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText("Hello World").className).not.toContain("pointer-events-auto");
  });

  it("carries OS fullscreen across episode transitions and supports MiniVideoPlayer minimize + restore + privacy clear", async () => {
    let fsEl: Element | null = null;
    Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => fsEl });
    const requestFs = vi.fn().mockImplementation(function (this: Element) {
      fsEl = this;
      document.dispatchEvent(new Event("fullscreenchange"));
      return Promise.resolve();
    });
    const exitFs = vi.fn().mockImplementation(() => {
      fsEl = null;
      document.dispatchEvent(new Event("fullscreenchange"));
      return Promise.resolve();
    });
    Object.defineProperty(HTMLElement.prototype, "requestFullscreen", { configurable: true, value: requestFs });
    Object.defineProperty(document, "exitFullscreen", { configurable: true, value: exitFs });

    render(
      <QueryClientProvider client={new QueryClient()}>
        <Router>
          <Viewer />
          <MiniVideoPlayer />
        </Router>
      </QueryClientProvider>,
    );

    act(() => useUi.getState().openViewer("/tv", "ep01.mp4", null));
    const fsBtn = await screen.findByRole("button", { name: "全屏" });
    fireEvent.click(fsBtn);
    await waitFor(() => expect(screen.getAllByRole("button", { name: "退出全屏" }).length).toBeGreaterThan(0));

    // Switch to ep02.mp4 -> fullscreen stays active on the stable Viewer shell without exitFullscreen
    fireEvent.click(screen.getByRole("button", { name: "下一集" }));
    expect(await screen.findByRole("dialog", { name: "ep02.mp4" })).toBeDefined();
    expect(exitFs).not.toHaveBeenCalled();
    expect(screen.getAllByRole("button", { name: "退出全屏" }).length).toBeGreaterThan(0);

    // Exit fullscreen, then minimize to MiniVideoPlayer
    const exitButtons = screen.getAllByRole("button", { name: "退出全屏" });
    fireEvent.click(exitButtons[exitButtons.length - 1]);
    await waitFor(() => expect(fsEl).toBeNull());
    const beforeMini = document.querySelector(".video-player video") as HTMLVideoElement;
    beforeMini.currentTime = 43;
    beforeMini.pause();
    fireEvent.pause(beforeMini);
    const minButtons = await screen.findAllByRole("button", { name: "小窗播放" });
    fireEvent.click(minButtons[minButtons.length - 1]);
    expect(await screen.findByTestId("mini-video-player")).toBeDefined();
    expect(useUi.getState().viewer).toBeNull();

    const mini = screen.getByTestId("mini-video-player").querySelector("video")!;
    fireEvent.loadedMetadata(mini);
    expect(mini.paused).toBe(true);
    expect(mini.currentTime).toBe(43);
    mini.currentTime = 0;
    mini.muted = true;
    // Expand back to Viewer
    fireEvent.click(screen.getByRole("button", { name: "返回大屏" }));
    await waitFor(() => expect(useUi.getState().viewer?.name).toBe("ep02.mp4"));
    await waitFor(() => expect(screen.queryByTestId("mini-video-player")).toBeNull());

    const restored = document.querySelector(".video-player video") as HTMLVideoElement;
    fireEvent.loadedMetadata(restored);
    expect(restored.paused).toBe(true);
    expect(restored.muted).toBe(true);
    expect(restored.currentTime).toBe(0);
    // Privacy guard: locking profile clears any active MiniVideoPlayer
    const minButtonsAfter = await screen.findAllByRole("button", { name: "小窗播放" });
    fireEvent.click(minButtonsAfter[minButtonsAfter.length - 1]);
    expect(await screen.findByTestId("mini-video-player")).toBeDefined();
    act(() => {
      useProfiles.setState({ activeLocked: true });
    });
    await waitFor(() => expect(screen.queryByTestId("mini-video-player")).toBeNull());
  });

  it("adjusts PC stage wheel volume inside Viewer dialog, ignores wheel inside danmaku popover, and guards Web Audio", async () => {
    render(
      <div role="dialog" aria-label="ep01.mp4">
        <VideoPlayer
          path="/tv/ep01.mp4"
          src={playable}
          fallback={playable}
          thumb=""
          onDownload={vi.fn()}
          onCopy={vi.fn()}
        />
      </div>,
    );

    const video = document.querySelector("video")!;
    fireEvent.loadedMetadata(video);

    // Wheel inside a .transport-danmaku child must not trigger PC volume HUD
    const playerRoot = document.querySelector(".video-player") as HTMLElement;
    const dmPanel = document.createElement("div");
    dmPanel.className = "transport-danmaku";
    const dmInner = document.createElement("div");
    dmPanel.appendChild(dmInner);
    playerRoot.appendChild(dmPanel);
    fireEvent.wheel(dmInner, { deltaY: 100 });
    expect(screen.queryByTestId("pc-volume-hud")).toBeNull();

    // Wheel directly on the player stage inside role="dialog" MUST still adjust volume
    fireEvent.wheel(playerRoot, { deltaY: 100 });
    expect(await screen.findByTestId("pc-volume-hud")).toBeDefined();

    // Redirected /d/, /p/, and native .m3u8/hls URLs must be rejected by Web Audio CORS guard
    const makeVideo = (src: string) => ({ currentSrc: src, src, crossOrigin: null }) as unknown as HTMLVideoElement;
    expect(isCrossOriginWithoutCors(makeVideo("https://file.722225.xyz/d/115/movie.mkv"))).toBe(true);
    expect(isCrossOriginWithoutCors(makeVideo("https://file.722225.xyz/p/115/movie.mkv"))).toBe(true);
    expect(isCrossOriginWithoutCors(makeVideo("https://file.722225.xyz/api/ppeelist/hls/t1/HD/index.m3u8"))).toBe(true);
    expect(isCrossOriginWithoutCors(makeVideo("blob:https://file.722225.xyz/abc-123"))).toBe(false);

    // Native volume ducking factor drops smoothly inside [at-1.5, at+4.5] and restores outside
    const markers = [
      { at: 100, intensity: "major" as const },
      { at: 200, intensity: "minor" as const },
    ];
    expect(computeHighEnergyDuckFactor(false, 100, markers)).toBe(1);
    expect(computeHighEnergyDuckFactor(true, 95, markers)).toBe(1);
    expect(computeHighEnergyDuckFactor(true, 100, markers)).toBe(0.35);
    expect(computeHighEnergyDuckFactor(true, 104, markers)).toBe(0.35);
    expect(computeHighEnergyDuckFactor(true, 106, markers)).toBe(1);
    expect(computeHighEnergyDuckFactor(true, 200, markers)).toBe(0.55);
  });

  it("toggles ordinary bookmark with B shortcut and closes AudioContext on unmount", async () => {
    const closeSpy = vi.fn().mockResolvedValue(undefined);
    class MockAudioContext {
      state = "running";
      destination = {};
      resume = vi.fn().mockResolvedValue(undefined);
      close = closeSpy;
      createMediaElementSource = vi.fn().mockReturnValue({ connect: vi.fn(), disconnect: vi.fn() });
      createGain = vi.fn().mockReturnValue({ gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() });
      createDynamicsCompressor = vi.fn().mockReturnValue({
        threshold: { value: 0 },
        knee: { value: 0 },
        ratio: { value: 0 },
        attack: { value: 0 },
        release: { value: 0 },
        connect: vi.fn(),
        disconnect: vi.fn(),
      });
    }
    vi.stubGlobal("AudioContext", MockAudioContext);

    const { unmount } = render(
      <VideoPlayer
        path="/tv/ep01.mp4"
        src="blob:http://localhost/chunk"
        fallback="blob:http://localhost/chunk"
        thumb=""
        onDownload={vi.fn()}
        onCopy={vi.fn()}
      />,
    );

    const video = document.querySelector("video")!;
    fireEvent.loadedMetadata(video);

    // Boost volume past 100% to instantiate AudioContext
    const playerRoot = document.querySelector(".video-player") as HTMLElement;
    fireEvent.wheel(playerRoot, { deltaY: -100 });
    expect(await screen.findByText("105%")).toBeDefined();

    // Press B to add bookmark in ordinary space
    fireEvent.keyDown(window, { key: "b" });
    expect(await screen.findByRole("button", { name: /跳转书签/ })).toBeDefined();

    unmount();
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it("remounts untainted video on HLS-to-origin switch after audio boost, dismisses stats on Escape, and preserves speed in MiniVideoPlayer", async () => {
    const closeSpy = vi.fn().mockResolvedValue(undefined);
    class MockAudioContext {
      state = "running";
      destination = {};
      resume = vi.fn().mockResolvedValue(undefined);
      close = closeSpy;
      createMediaElementSource = vi.fn().mockReturnValue({ connect: vi.fn(), disconnect: vi.fn() });
      createGain = vi.fn().mockReturnValue({ gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() });
      createDynamicsCompressor = vi.fn().mockReturnValue({
        threshold: { value: 0 },
        knee: { value: 0 },
        ratio: { value: 0 },
        attack: { value: 0 },
        release: { value: 0 },
        connect: vi.fn(),
        disconnect: vi.fn(),
      });
    }
    vi.stubGlobal("AudioContext", MockAudioContext);

    const parentEscape = vi.fn();
    window.addEventListener("keydown", parentEscape);
    try {
      render(
        <>
          <VideoPlayer
            path="/tv/ep01.mp4"
            src="/d/115/ep01.mp4"
            fallback="/p/115/ep01.mp4"
            thumb=""
            cloud={async () => ({
              ticket: "tk-hls",
              qualities: [{ id: "HD", name: "1080P", width: 1920, height: 1080, bandwidth: 2500000 }],
            })}
            onMinimize={state => {
              useMiniVideo.getState().start({
                dir: "/tv",
                name: "ep01.mp4",
                path: "/tv/ep01.mp4",
                title: "ep01",
                src: "/d/115/ep01.mp4",
                fallback: "/d/115/ep01.mp4",
                thumb: "",
                password: "",
                cloudCapable: false,
                ...state,
              });
            }}
            onDownload={vi.fn()}
            onCopy={vi.fn()}
          />
          <MiniVideoPlayer />
        </>,
      );

      // Wait for cloud lookup so quality menu is populated
      const firstVideo = document.querySelector("video")!;
      await waitFor(() => expect(screen.queryByRole("button", { name: "清晰度" })).not.toBeNull());
      Object.defineProperty(firstVideo, "currentSrc", { configurable: true, value: "blob:http://localhost/mse-1" });
      fireEvent.loadedMetadata(firstVideo);

      // Boost volume past 100% while on MSE/HLS blob
      const playerRoot = document.querySelector(".video-player") as HTMLElement;
      fireEvent.wheel(playerRoot, { deltaY: -100 });
      expect(await screen.findByText("105%")).toBeDefined();

      // Re-renders from timeupdate and overlays must NEVER close the active AudioContext!
      fireEvent.timeUpdate(firstVideo);
      expect(closeSpy).toHaveBeenCalledTimes(0);

      // Open stats via context menu and dismiss with Escape without reaching parent window listener
      const stage = screen.getByTestId("pc-stage");
      fireEvent.contextMenu(stage, { clientX: 200, clientY: 160 });
      fireEvent.click(await screen.findByRole("menuitem", { name: /统计信息/ }));
      expect(await screen.findByText("播放线路")).toBeDefined();
      parentEscape.mockClear();
      fireEvent.keyDown(window, { key: "Escape" });
      await waitFor(() => expect(screen.queryByText("播放线路")).toBeNull());
      expect(parentEscape).not.toHaveBeenCalled();
      expect(closeSpy).toHaveBeenCalledTimes(0);

      // Switch quality to cross-origin 原画 (/d/115/ep01.mp4): simulate real mouseEnter followed immediately by click so hover+click stays open
      const qualityBtn = screen.getByRole("button", { name: "清晰度" });
      fireEvent.mouseEnter(qualityBtn.parentElement!);
      fireEvent.click(qualityBtn);
      fireEvent.click(await screen.findByRole("button", { name: /原画/ }));
      await waitFor(() => expect(closeSpy).toHaveBeenCalledTimes(1));
      const secondVideo = document.querySelector(".video-player video") as HTMLVideoElement;
      expect(secondVideo).not.toBe(firstVideo);

      // Set 1.5x speed and minimize to MiniVideoPlayer -> speed must remain 1.5x after metadata load
      fireEvent.keyDown(window, { key: "]" });
      fireEvent.keyDown(window, { key: "]" });
      fireEvent.click(screen.getByRole("button", { name: "小窗播放" }));
      const miniEl = await screen.findByTestId("mini-video-player");
      const miniVideo = miniEl.querySelector("video") as HTMLVideoElement;
      fireEvent.loadedMetadata(miniVideo);
      expect(miniVideo.playbackRate).toBe(1.5);
      useMiniVideo.getState().stop();
    } finally {
      window.removeEventListener("keydown", parentEscape);
    }
  });

  it("prewarms next episode on intent, displays ready badges, yields on stall, and respects toggle", async () => {
    localStorage.removeItem("ppeelist:prewarm-next");
    let abortCount = 0;
    let resolvePending!: (ok: boolean) => void;
    const prewarm = vi.fn((signal?: AbortSignal) => {
      signal?.addEventListener("abort", () => { abortCount += 1; }, { once: true });
      return new Promise<boolean>(resolve => { resolvePending = resolve; });
    });

    const { rerender } = render(
      <VideoPlayer
        path="/115/Show/S01E01.mp4"
        src="/115/Show/S01E01.mp4"
        fallback="/115/Show/S01E01.mp4"
        thumb=""
        playlist={{
          items: [
            { name: "S01E01.mp4", title: "第 1 集", size: 100 },
            { name: "S01E02.mp4", title: "第 2 集", size: 100 },
          ],
          current: "S01E01.mp4",
          onSelect: vi.fn(),
        }}
        next={{
          key: "/115/Show/S01E02.mp4",
          fileName: "S01E02.mp4",
          title: "第 2 集",
          play: vi.fn(),
          prewarm,
        }}
        onDownload={vi.fn()}
        onCopy={vi.fn()}
      />,
    );

    const video = document.querySelector("video")!;
    Object.defineProperty(video, "duration", { value: 600, configurable: true });
    Object.defineProperty(video, "videoWidth", { value: 1280, configurable: true });
    Object.defineProperty(video, "videoHeight", { value: 720, configurable: true });
    fireEvent.loadedMetadata(video);
    fireEvent.play(video);
    fireEvent.playing(video);

    // Trigger prewarm by hovering the Next button
    const nextBtn = screen.getByRole("button", { name: "下一集" });
    fireEvent.mouseEnter(nextBtn.parentElement!);
    expect(prewarm).toHaveBeenCalledTimes(1);

    // Mid-playback stall aborts in-flight prewarm to yield bandwidth
    fireEvent.waiting(video);
    await waitFor(() => expect(abortCount).toBe(1));

    // Resume playback, open Tools menu and click manual prewarm
    fireEvent.playing(video);
    fireEvent.click(screen.getByRole("button", { name: "画面与播放选项" }));
    const manualBtn = await screen.findByRole("button", { name: "立即预热" });
    fireEvent.click(manualBtn);
    expect(prewarm).toHaveBeenCalledTimes(2);
    expect(await screen.findByText("正在预热…")).toBeTruthy();

    resolvePending(true);
    expect(await screen.findByText("下一集已就绪")).toBeTruthy();

    // Open EpisodeDrawer -> next episode row shows 已预热 badge
    fireEvent.click(screen.getByRole("button", { name: "选集" }));
    expect(await screen.findByText("已预热")).toBeTruthy();

    // End episode -> NextUp countdown card shows 已预热 pill
    fireEvent.ended(video);
    await waitFor(() => expect(screen.getByText(/秒后播放下一集/)).toBeTruthy());
    expect(screen.getAllByText("已预热").length).toBeGreaterThanOrEqual(1);

    // Disable prewarm toggle in Tools menu -> persists pref and suppresses future triggers
    fireEvent.click(screen.getByRole("button", { name: "画面与播放选项" }));
    const sw = await screen.findByRole("switch", { name: "提前预热下一集" });
    expect(sw.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(sw);
    expect(localStorage.getItem("ppeelist:prewarm-next")).toBe("0");

    // Re-render with new next episode while disabled -> prewarm is NOT invoked
    const nextPrewarm = vi.fn().mockResolvedValue(true);
    rerender(
      <VideoPlayer
        path="/115/Show/S01E01.mp4"
        src="/115/Show/S01E01.mp4"
        fallback="/115/Show/S01E01.mp4"
        thumb=""
        next={{
          key: "/115/Show/S01E03.mp4",
          fileName: "S01E03.mp4",
          title: "第 3 集",
          play: vi.fn(),
          prewarm: nextPrewarm,
        }}
        onDownload={vi.fn()}
        onCopy={vi.fn()}
      />,
    );
    fireEvent.mouseEnter(screen.getByRole("button", { name: "下一集" }).parentElement!);
    expect(nextPrewarm).not.toHaveBeenCalled();
  });

  it("backs off a failed prewarm but accepts an immediate manual retry", async () => {
    localStorage.clear();
    const prewarm = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    render(
      <VideoPlayer
        path="/115/Show/S01E01-sleep-test.mp4"
        src="/115/Show/S01E01-sleep-test.mp4"
        fallback="/115/Show/S01E01-sleep-test.mp4"
        thumb=""
        next={{
          key: "/115/Show/S01E02-sleep-test.mp4",
          fileName: "S01E02-sleep-test.mp4",
          title: "第 2 集",
          play: vi.fn(),
          prewarm,
        }}
        onDownload={vi.fn()}
        onCopy={vi.fn()}
      />,
    );

    const video = document.querySelector("video")!;
    Object.defineProperty(video, "duration", { value: 600, configurable: true });
    Object.defineProperty(video, "currentTime", { value: 520, writable: true, configurable: true });
    Object.defineProperty(video, "buffered", {
      value: { length: 1, start: () => 500, end: () => 560 },
      configurable: true,
    });
    Object.defineProperty(video, "videoWidth", { value: 1280, configurable: true });
    Object.defineProperty(video, "videoHeight", { value: 720, configurable: true });

    fireEvent.loadedMetadata(video);
    video.currentTime = 520;
    fireEvent.play(video);
    fireEvent.playing(video);
    await act(async () => { fireEvent.timeUpdate(video); });
    expect(prewarm).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "画面与播放选项" }));
    fireEvent.click(await screen.findByRole("button", { name: "立即预热" }));
    expect(await screen.findByText("下一集已就绪")).toBeTruthy();
    expect(prewarm).toHaveBeenCalledTimes(2);
  });

  it("suppresses automatic background prewarm while sleepMode is episode and resumes when cleared", async () => {
    localStorage.clear();
    const prewarm = vi.fn().mockResolvedValue(true);
    render(
      <VideoPlayer
        path="/115/Show/S01E01-sleep-test.mp4"
        src="/115/Show/S01E01-sleep-test.mp4"
        fallback="/115/Show/S01E01-sleep-test.mp4"
        thumb=""
        next={{
          key: "/115/Show/S01E02-sleep-test.mp4",
          fileName: "S01E02-sleep-test.mp4",
          title: "第 2 集",
          play: vi.fn(),
          prewarm,
        }}
        onDownload={vi.fn()}
        onCopy={vi.fn()}
      />,
    );

    const video = document.querySelector("video")!;
    Object.defineProperty(video, "duration", { value: 600, configurable: true });
    Object.defineProperty(video, "currentTime", { value: 520, writable: true, configurable: true });
    Object.defineProperty(video, "buffered", {
      value: { length: 1, start: () => 500, end: () => 560 },
      configurable: true,
    });
    Object.defineProperty(video, "videoWidth", { value: 1280, configurable: true });
    Object.defineProperty(video, "videoHeight", { value: 720, configurable: true });

    // Enable 定时停止: 本集 before entering the auto-prewarm progress window
    fireEvent.click(screen.getByRole("button", { name: "画面与播放选项" }));
    fireEvent.click(await screen.findByRole("button", { name: "本集" }));
    fireEvent.click(screen.getByRole("button", { name: "画面与播放选项" }));

    fireEvent.loadedMetadata(video);
    video.currentTime = 520;
    fireEvent.play(video);
    fireEvent.playing(video);
    fireEvent.timeUpdate(video);
    expect(prewarm).not.toHaveBeenCalled();

    // Turning off sleep timer (first 关 button in 定时停止) resumes automatic prewarm immediately
    fireEvent.click(screen.getByRole("button", { name: "画面与播放选项" }));
    const offButtons = await screen.findAllByRole("button", { name: "关" });
    fireEvent.click(offButtons[0]);
    await waitFor(() => expect(prewarm).toHaveBeenCalledTimes(1));
  });

  it("hydrates prewarmed cloud ticket synchronously and shows 预加载接力 in diagnostics", async () => {
    const { clearEpisodePrewarmCache, prewarmNextEpisode } = await import("../lib/episodePrewarm");
    const fsApi = await import("../api/fs");
    const spy = vi.spyOn(fsApi, "cloudVideo").mockResolvedValue({
      ticket: "tk-prewarmed-sync",
      qualities: [{ id: "UD", name: "1080P", width: 1920, height: 1080, bandwidth: 4_000_000 }],
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("#EXTM3U\n#EXTINF:6.0,\n0.ts\n#EXT-X-ENDLIST\n", { status: 200 }),
    );
    clearEpisodePrewarmCache();
    try {
      await prewarmNextEpisode({
        path: "/115/Show/S01E02.mp4",
        cloudCapable: true,
        qualityPref: "1080P",
        force: true,
      });
      expect(spy).toHaveBeenCalledTimes(1);

      const cloudFn = vi.fn().mockRejectedValue(new Error("should not call network"));
      render(
        <VideoPlayer
          path="/115/Show/S01E02.mp4"
          src="/115/Show/S01E02.mp4"
          fallback="/115/Show/S01E02.mp4"
          thumb=""
          cloud={cloudFn}
          onDownload={vi.fn()}
          onCopy={vi.fn()}
        />,
      );

      expect(cloudFn).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "画面与播放选项" }));
      fireEvent.click(await screen.findByRole("button", { name: /播放诊断/ }));
      expect(await screen.findByText("预加载接力")).toBeTruthy();
    } finally {
      clearEpisodePrewarmCache();
      spy.mockRestore();
      fetchSpy.mockRestore();
    }
  });

  it("carries local subtitles and danmaku into MiniVideoPlayer, toggles them, and restores localSub on expand", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <Router>
          <Viewer />
          <MiniVideoPlayer />
        </Router>
      </QueryClientProvider>,
    );

    act(() => useUi.getState().openViewer("/tv", "ep01.mp4", null));
    const video = await waitFor(() => {
      const el = document.querySelector(".video-player video") as HTMLVideoElement | null;
      if (!el) throw new Error("video not mounted");
      return el;
    });
    fireEvent.loadedMetadata(video);
    curTime = 5;
    fireEvent.seeked(video);
    fireEvent.playing(video);

    // Load a local subtitle file through the SubtitleMenu file input
    fireEvent.click(await screen.findByRole("button", { name: "字幕" }));
    const srtContent = "1\n00:00:01,000 --> 00:00:20,000\n小窗测试台词\n";
    const fileInput = document.querySelector('input[type="file"][accept*=".srt"]') as HTMLInputElement;
    expect(fileInput).toBeTruthy();
    const srtFile = new File([srtContent], "local-mini.srt", { type: "text/plain" });
    Object.defineProperty(srtFile, "arrayBuffer", {
      value: () => Promise.resolve(new TextEncoder().encode(srtContent).buffer),
    });
    fireEvent.change(fileInput, { target: { files: [srtFile] } });
    expect(await screen.findByText("小窗测试台词")).toBeTruthy();

    // Close menu and minimize to PC mini-player
    const minBtns = await screen.findAllByRole("button", { name: "小窗播放" });
    fireEvent.click(minBtns[minBtns.length - 1]);

    const miniAside = await screen.findByTestId("mini-video-player");
    expect(miniAside.querySelector("canvas")).toBeTruthy();
    const miniVideo = miniAside.querySelector("video")!;
    fireEvent.loadedMetadata(miniVideo);
    curTime = 5;
    fireEvent.seeked(miniVideo);
    expect(await screen.findByText("小窗测试台词")).toBeTruthy();

    // Toggle danmaku off & on inside mini-player
    fireEvent.click(screen.getByRole("button", { name: "关闭弹幕" }));
    expect(screen.getByRole("button", { name: "开启弹幕" })).toBeDefined();
    expect(miniAside.querySelector("canvas")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "开启弹幕" }));
    expect(miniAside.querySelector("canvas")).toBeTruthy();

    // Toggle subtitle off & back on inside mini-player
    fireEvent.click(screen.getByRole("button", { name: "关闭字幕" }));
    expect(screen.queryByText("小窗测试台词")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "开启字幕" }));
    expect(await screen.findByText("小窗测试台词")).toBeTruthy();

    // Expand back to Viewer -> localSub survives handoff
    fireEvent.click(screen.getByRole("button", { name: "返回大屏" }));
    await waitFor(() => expect(useUi.getState().viewer?.name).toBe("ep01.mp4"));
    const restoredVideo = document.querySelector(".video-player video") as HTMLVideoElement;
    fireEvent.loadedMetadata(restoredVideo);
    curTime = 5;
    fireEvent.seeked(restoredVideo);
    fireEvent.playing(restoredVideo);
    expect(await screen.findByText("小窗测试台词")).toBeTruthy();
  });

  it("moves live video, danmaku, and subtitles into Document Picture-in-Picture without unmounting video", async () => {
    const listeners = new Map<string, Set<EventListener>>();
    let pipClosed = false;
    const pipDoc = document.implementation.createHTMLDocument("pip");
    const pipWin = {
      document: pipDoc,
      get closed() { return pipClosed; },
      addEventListener(type: string, fn: EventListener) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener(type: string, fn: EventListener) {
        listeners.get(type)?.delete(fn);
      },
      dispatch(type: string) {
        for (const fn of listeners.get(type) ?? []) fn(new Event(type));
      },
      close() {
        pipClosed = true;
        this.dispatch("pagehide");
      },
    };
    const api = {
      window: null as unknown as Window | null,
      requestWindow: vi.fn().mockImplementation(async () => {
        pipClosed = false;
        api.window = pipWin as unknown as Window;
        return api.window;
      }),
    };
    const origApi = (window as unknown as { documentPictureInPicture?: unknown }).documentPictureInPicture;
    Object.defineProperty(window, "documentPictureInPicture", { configurable: true, value: api });

    try {
      render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <VideoPlayer
            path="/tv/pip-demo.mp4"
            src={playable}
            fallback={playable}
            thumb=""
            onDownload={vi.fn()}
            onCopy={vi.fn()}
          />
        </QueryClientProvider>,
      );

      const videoBefore = document.querySelector(".video-player video")!;
      curTime = 5;
      fireEvent.loadedMetadata(videoBefore);
      fireEvent.playing(videoBefore);

      fireEvent.click(await screen.findByRole("button", { name: "画中画" }));
      await waitFor(() => expect(api.requestWindow).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.getByTestId("doc-pip-placeholder")).toBeDefined());

      const videoInPip = pipDoc.querySelector("video");
      expect(videoInPip).toBe(videoBefore);
      expect(pipDoc.querySelector("canvas")).toBeTruthy();

      // Closing PiP restores the exact same <video> element back into the main document
      act(() => { pipWin.close(); });
      await waitFor(() => expect(screen.queryByTestId("doc-pip-placeholder")).toBeNull());
      expect(document.querySelector(".video-player video")).toBe(videoBefore);
    } finally {
      Object.defineProperty(window, "documentPictureInPicture", { configurable: true, value: origApi });
    }
  });

  it("auto-prewarms under proxy slow-2g hints and background tab playback, and debounces transient waiting", async () => {
    localStorage.clear();
    const origConn = (navigator as Navigator & { connection?: unknown }).connection;
    const origHidden = Object.getOwnPropertyDescriptor(document, "hidden");
    let abortCount = 0;
    let resolveFirst!: (ok: boolean) => void;
    const prewarm = vi.fn().mockImplementation((signal?: AbortSignal) => {
      signal?.addEventListener("abort", () => { abortCount += 1; }, { once: true });
      if (prewarm.mock.calls.length === 1) {
        return new Promise<boolean>(resolve => { resolveFirst = resolve; });
      }
      return Promise.resolve(true);
    });

    try {
      Object.defineProperty(navigator, "connection", {
        configurable: true,
        value: { effectiveType: "2g", downlink: 0.3, saveData: false },
      });
      Object.defineProperty(document, "hidden", { configurable: true, get: () => true });

      render(
        <VideoPlayer
          path="/115/Show/S01E11-bg.mp4"
          src="/115/Show/S01E11-bg.mp4"
          fallback="/115/Show/S01E11-bg.mp4"
          thumb=""
          next={{
            key: "/115/Show/S01E12-bg.mp4",
            fileName: "S01E12-bg.mp4",
            title: "第 12 集",
            play: vi.fn(),
            prewarm,
          }}
          onDownload={vi.fn()}
          onCopy={vi.fn()}
        />,
      );

      const video = document.querySelector("video")!;
      let bufEnd = 1220;
      Object.defineProperty(video, "duration", { value: 1432, configurable: true });
      Object.defineProperty(video, "currentTime", { value: 1150, writable: true, configurable: true });
      Object.defineProperty(video, "buffered", {
        get: () => ({ length: 1, start: () => 1100, end: () => bufEnd }),
        configurable: true,
      });
      Object.defineProperty(video, "videoWidth", { value: 1920, configurable: true });
      Object.defineProperty(video, "videoHeight", { value: 1080, configurable: true });

      fireEvent.loadedMetadata(video);
      fireEvent.play(video);
      fireEvent.playing(video);
      fireEvent.timeUpdate(video);

      await waitFor(() => expect(prewarm).toHaveBeenCalledTimes(1));
      // 3rd arg provenHealthy === true because bufferAhead (70s) >= 10s
      expect(prewarm.mock.calls[0][2]).toBe(true);

      // Transient waiting (<800ms) must NOT abort in-flight prewarm
      vi.useFakeTimers();
      fireEvent.waiting(video);
      act(() => { vi.advanceTimersByTime(300); });
      fireEvent.playing(video);
      act(() => { vi.advanceTimersByTime(900); });
      expect(abortCount).toBe(0);

      // Sustained low-buffer waiting (>=800ms) MUST abort and allow retry after recovery
      bufEnd = 1150.5;
      fireEvent.waiting(video);
      act(() => { vi.advanceTimersByTime(850); });
      expect(abortCount).toBe(1);
      vi.useRealTimers();

      bufEnd = 1220;
      fireEvent.playing(video);
      fireEvent.timeUpdate(video);
      await waitFor(() => expect(prewarm).toHaveBeenCalledTimes(2));
      resolveFirst?.(false);
    } finally {
      vi.useRealTimers();
      Object.defineProperty(navigator, "connection", { configurable: true, value: origConn });
      if (origHidden) Object.defineProperty(document, "hidden", origHidden);
      else delete (document as { hidden?: boolean }).hidden;
    }
  });

  it("prewarms next episode inside PC MiniVideoPlayer and uses ?prewarm=1 query marker", async () => {
    localStorage.clear();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ code: 200, data: { qualities: [], ticket: "tk-q" } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
    const { cloudVideo } = await import("../api/fs");
    try {
      await cloudVideo("/115/Show/S01E12.mkv", "", true, "1080P");
      expect(String(fetchSpy.mock.calls[0][0])).toContain("/ppeelist/video?prewarm=1");
      await cloudVideo("/115/Show/S01E12.mkv", "", false, "1080P");
      expect(String(fetchSpy.mock.calls[1][0])).not.toContain("prewarm=1");
    } finally {
      fetchSpy.mockRestore();
    }

    const miniPrewarm = vi.fn().mockResolvedValue(true);
    render(
      <Router>
        <MiniVideoPlayer />
      </Router>,
    );
    act(() => {
      useMiniVideo.getState().start({
        paused: false,
        dir: "/tv",
        name: "ep11.mp4",
        path: "/tv/ep11.mp4",
        title: "EP 11",
        src: playable,
        fallback: playable,
        activeUrl: playable,
        isHls: false,
        password: "",
        cloudCapable: false,
        thumb: "",
        startTime: 1150,
        volume: 1,
        muted: false,
        speed: 1,
        qualityPref: "1080P",
        nextPrewarm: { key: "/tv/ep12.mp4", prewarm: miniPrewarm },
      });
    });

    const miniVideo = (await screen.findByTestId("mini-video-player")).querySelector("video")!;
    Object.defineProperty(miniVideo, "duration", { value: 1400, configurable: true });
    Object.defineProperty(miniVideo, "currentTime", { value: 1200, writable: true, configurable: true });
    Object.defineProperty(miniVideo, "buffered", {
      value: { length: 1, start: () => 1150, end: () => 1260 },
      configurable: true,
    });
    fireEvent.loadedMetadata(miniVideo);
    fireEvent.play(miniVideo);
    fireEvent.playing(miniVideo);
    fireEvent.timeUpdate(miniVideo);

    await waitFor(() => expect(miniPrewarm).toHaveBeenCalledTimes(1));
    expect(miniPrewarm.mock.calls[0][1]).toBe("1080P");
    expect(miniPrewarm.mock.calls[0][2]).toBe(true);

    // Sensitive item never triggers mini-player prewarm and immediately stops
    const secretPrewarm = vi.fn().mockResolvedValue(true);
    act(() => {
      useMiniVideo.getState().start({
        paused: false,
        dir: "/locked",
        name: "secret.mp4",
        path: "/locked/secret.mp4",
        title: "Secret",
        src: playable,
        fallback: playable,
        activeUrl: playable,
        isHls: false,
        password: "pw",
        cloudCapable: false,
        thumb: "",
        startTime: 1200,
        volume: 1,
        muted: false,
        speed: 1,
        nextPrewarm: { key: "/locked/secret2.mp4", prewarm: secretPrewarm },
      });
    });
    await waitFor(() => expect(screen.queryByTestId("mini-video-player")).toBeNull());
    expect(secretPrewarm).not.toHaveBeenCalled();
  });
});
