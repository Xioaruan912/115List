import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FsList, Obj } from "../lib/types";
import { useUi } from "../stores/ui";
import { Viewer } from "./Viewer";

const fixture = vi.hoisted(() => ({ animate: vi.fn(), reduced: true }));
vi.mock("motion/react", async original => ({ ...(await original<typeof import("motion/react")>()), animate: fixture.animate }));
vi.mock("../hooks/useDir", () => {
  const make = (name: string) => ({ name, type: 0, size: 60, is_dir: false, modified: "", created: "", sign: "", thumb: "", hashinfo: "" }) satisfies Obj;
  const data: FsList = { content: [make("fixture-a.bin"), make("fixture-b.bin")], total: 2, write: false, provider: "Local", readme: "", header: "" };
  return { useDir: () => ({ data }), passwordFor: () => "", hasExplicitPassword: () => false };
});
vi.mock("../hooks/useResourceRoot", () => ({ useResourceRoot: () => ({ enabled: false }) }));

beforeEach(() => {
  fixture.reduced = true;
  fixture.animate.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("matchMedia", () => ({ matches: fixture.reduced, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("unexpected network"); }));
  vi.stubGlobal("CSS", { escape: (value: string) => value });
});
afterEach(() => { cleanup(); useUi.setState({ viewer: null, palette: false, dialog: null }); vi.unstubAllGlobals(); });

function mount() {
  render(<QueryClientProvider client={new QueryClient()}><div id="root">
    <main aria-label="文件列表" tabIndex={-1}><div data-view="active">
      <div data-name="fixture-a.bin"><button type="button" aria-label="fixture-a.bin" /></div>
      <div data-name="fixture-b.bin"><button type="button" aria-label="fixture-b.bin" /></div>
    </div></main>
    <Viewer />
  </div></QueryClientProvider>);
}
function open(name: string) { act(() => useUi.getState().openViewer("/", name, null)); }

it.each(["Escape", "关闭"])("returns viewer focus to its launcher on %s", async method => {
  mount();
  const opener = screen.getByRole("button", { name: "fixture-a.bin" });
  opener.focus();
  open("fixture-a.bin");
  const closer = await screen.findByRole("button", { name: "关闭" });
  expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);
  if (method === "Escape") fireEvent.keyDown(closer, { key: method });
  else fireEvent.click(closer);
  await waitFor(() => expect(document.activeElement).toBe(opener));
});

it("falls back to the active list if its virtualized launcher no longer exists", async () => {
  mount();
  const opener = screen.getByRole("button", { name: "fixture-a.bin" });
  opener.focus();
  open("fixture-a.bin");
  const closer = await screen.findByRole("button", { name: "关闭" });
  opener.remove();
  fireEvent.click(closer);
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("main", { name: "文件列表" })));
});

it("does not let an old animated close dismiss a new viewer in the same directory", async () => {
  fixture.reduced = false;
  const settles: Array<() => void> = [];
  fixture.animate.mockImplementation(() => new Promise<void>(resolve => { settles.push(resolve); }));
  mount();
  const tile = screen.getByRole("button", { name: "fixture-a.bin" }).parentElement!;
  tile.getBoundingClientRect = () => new DOMRect(10, 165, 140, 130);
  open("fixture-a.bin");
  fireEvent.click(await screen.findByRole("button", { name: "关闭" }));
  expect(settles.length).toBeGreaterThan(0);
  open("fixture-b.bin");
  await act(async () => { for (const settle of settles) settle(); await new Promise(resolve => setTimeout(resolve, 700)); });
  expect(useUi.getState().viewer?.name).toBe("fixture-b.bin");
  expect(screen.getByRole("dialog", { name: "fixture-b.bin" })).toBeDefined();
});
