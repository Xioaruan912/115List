import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FsList, Obj } from "../lib/types";
import { useUi } from "../stores/ui";
import { Viewer } from "./Viewer";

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
const scopeMock = vi.hoisted(() => ({
  enabled: false,
  paths: [] as string[],
}));
vi.mock("../hooks/useLibraryScope", () => ({
  useLibraryScope: () => ({
    enabled: scopeMock.enabled,
    paths: scopeMock.paths,
    known: true,
    has: (path: string) => scopeMock.enabled && scopeMock.paths.some(root => root === "/" || path === root || path.startsWith(root + "/")),
  }),
}));
vi.mock("../hooks/useResourceRoot", () => ({ useResourceRoot: () => ({ enabled: false }) }));

function stubMediaQueries(opts: { coarse: boolean; fineHover: boolean; mobile: boolean }) {
  vi.stubGlobal("matchMedia", (q: string) => {
    let matches = false;
    if (q === "(pointer: coarse)") matches = opts.coarse;
    else if (q === "(hover: hover) and (pointer: fine)") matches = opts.fineHover;
    else if (q === "(max-width: 639px)") matches = opts.mobile;
    return { matches, addEventListener: vi.fn(), removeEventListener: vi.fn() };
  });
}

beforeEach(() => {
  scopeMock.enabled = false;
  scopeMock.paths = [];
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  useUi.setState({ viewer: null, palette: false, dialog: null });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("does not close video playback when clicking the black backdrop, and exits webFullscreen before closing on Escape", async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Viewer />
    </QueryClientProvider>,
  );
  act(() => useUi.getState().openViewer("/tv", "ep01.mp4", null));
  const dialog = await screen.findByRole("dialog", { name: "ep01.mp4" });

  // Clicking the outer backdrop behind the video must NOT close playback.
  const backdrop = dialog.firstElementChild as HTMLElement;
  fireEvent.click(backdrop);
  expect(useUi.getState().viewer?.name).toBe("ep01.mp4");

  // Toggle 网页全屏, then press Escape -> exits 网页全屏 first, playback stays open.
  const webFsBtn = await screen.findByRole("button", { name: "网页全屏" });
  fireEvent.click(webFsBtn);
  expect(await screen.findByRole("button", { name: "退出网页全屏" })).toBeDefined();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(await screen.findByRole("button", { name: "网页全屏" })).toBeDefined();
  expect(useUi.getState().viewer?.name).toBe("ep01.mp4");

  // Second Escape closes the viewer.
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() => expect(useUi.getState().viewer).toBeNull());
});

it("defaults to fullscreen on iPad and rotated landscape on portrait phone only for ordinary library videos", async () => {
  scopeMock.enabled = true;
  scopeMock.paths = ["/影视库"];

  // 1. iPad touch (1024x768, coarse pointer, no fine hover) inside /影视库 -> edge-to-edge fullscreen
  stubMediaQueries({ coarse: true, fineHover: false, mobile: false });
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 768 });

  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <Viewer />
    </QueryClientProvider>,
  );
  act(() => useUi.getState().openViewer("/影视库/嗜血法医", "ep01.mp4", null));
  const fsBtn = await screen.findByRole("button", { name: "退出全屏" });
  expect(fsBtn).toBeDefined();

  // 2. Non-library path /软件 -> does NOT force fullscreen on iPad
  act(() => useUi.getState().closeViewer());
  act(() => useUi.getState().openViewer("/软件", "ep01.mp4", null));
  expect(await screen.findByRole("button", { name: "全屏" })).toBeDefined();

  // 3. Portrait phone (390x844, coarse pointer) inside /影视库 -> auto rotated landscape + 1-tap close
  act(() => useUi.getState().closeViewer());
  stubMediaQueries({ coarse: true, fineHover: false, mobile: true });
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 844 });
  act(() => useUi.getState().openViewer("/影视库/嗜血法医", "ep01.mp4", null));
  const closeLandscapeBtn = await screen.findByRole("button", { name: "关闭播放" });
  expect(document.querySelector('[data-landscape="true"]')).not.toBeNull();
  fireEvent.click(closeLandscapeBtn);
  await waitFor(() => expect(useUi.getState().viewer).toBeNull());

  // 4. Physical rotation to 844x390 un-rotates cssLandscape automatically
  view.unmount();
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 844 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 390 });
  stubMediaQueries({ coarse: true, fineHover: false, mobile: false });
  const view2 = render(
    <QueryClientProvider client={new QueryClient()}>
      <Viewer />
    </QueryClientProvider>,
  );
  act(() => useUi.getState().openViewer("/影视库/嗜血法医", "ep01.mp4", null));
  await screen.findByRole("button", { name: "退出全屏" });
  expect(document.querySelector('[data-landscape="true"]')).toBeNull();
  view2.unmount();
}, 15000);

it("closes danmaku menu without closing player on Escape from search input and ignores ArrowRight in input", async () => {
  stubMediaQueries({ coarse: false, fineHover: true, mobile: false });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Viewer />
    </QueryClientProvider>,
  );
  act(() => useUi.getState().openViewer("/tv", "ep01.mp4", null));
  await screen.findByRole("dialog", { name: "ep01.mp4" });

  const dmSettingsBtn = await screen.findByRole("button", { name: "弹幕设置" });
  fireEvent.click(dmSettingsBtn);
  const switchBtn = await screen.findByRole("button", { name: "换源" });
  fireEvent.click(switchBtn);
  const input = await screen.findByPlaceholderText(/片名/) as HTMLInputElement;
  input.focus();

  // ArrowRight inside search input must not navigate Viewer to another item.
  fireEvent.keyDown(input, { key: "ArrowRight" });
  expect(useUi.getState().viewer?.name).toBe("ep01.mp4");

  // Escape inside search input closes the danmaku menu first without closing the player.
  fireEvent.keyDown(input, { key: "Escape" });
  await waitFor(() => expect(document.querySelector(".transport-danmaku")).toBeNull());
  expect(useUi.getState().viewer?.name).toBe("ep01.mp4");
});

it("separates Windows protocol presets from installed apps and keeps fallback actions available", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
  stubMediaQueries({ coarse: false, fineHover: true, mobile: false });
  render(<QueryClientProvider client={new QueryClient()}><Viewer /></QueryClientProvider>);
  act(() => useUi.getState().openViewer("/tv", "ep01.mp4", null));
  const trigger = await screen.findByRole("button", { name: "外部播放器打开" });
  fireEvent.click(trigger);
  expect(await screen.findByText("复制直链地址")).toBeDefined();
  expect(screen.getByText("下载 .m3u 播放文件")).toBeDefined();
  expect(screen.queryByText(/已识别.*播放器/)).toBeNull();
  expect(screen.queryByText("PotPlayer")).toBeNull();
  fireEvent.click(screen.getByText("手动选择播放器"));
  expect(await screen.findByText("PotPlayer")).toBeDefined();
  expect(screen.getByText("请选择已安装的播放器")).toBeDefined();
  expect(screen.queryByText(/小幻影视/)).toBeNull();
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  fireEvent.click(trigger);
  expect(await screen.findByText("手动选择播放器")).toBeDefined();
  expect(screen.queryByText("PotPlayer")).toBeNull();
});
