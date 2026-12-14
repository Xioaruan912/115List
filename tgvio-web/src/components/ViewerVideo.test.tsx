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
vi.mock("../hooks/useResourceRoot", () => ({ useResourceRoot: () => ({ enabled: false }) }));

beforeEach(() => {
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
