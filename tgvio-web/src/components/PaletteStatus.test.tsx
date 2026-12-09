import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pathHash64, setAdultPathHashes } from "../api/adult";
import * as fs from "../api/fs";
import * as posters from "../api/posters";
import type { FsList, Me } from "../lib/types";
import { usePins } from "../stores/pins";
import { useSession } from "../stores/session";
import { useUi } from "../stores/ui";
import { Palette } from "./Palette";

vi.mock("../hooks/useDir", () => ({ useDir: () => ({ data: { content: [] } as unknown as FsList, isPending: false, isError: false }), passwordFor: () => "" }));
function mount(indexed = false) {
  useSession.setState({ me: { id: 42, username: "fixture", base_path: "/", role: 0 } as Me, settings: { search_index: indexed ? "fixture" : "none" } });
  useUi.setState({ palette: true });
  return render(<QueryClientProvider client={new QueryClient()}><Palette path="/" /></QueryClientProvider>);
}
function type(value: string) { fireEvent.change(screen.getByRole("textbox", { name: "搜索" }), { target: { value } }); }
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("unexpected real request"); }));
  Element.prototype.scrollIntoView = vi.fn();
  vi.spyOn(posters, "library").mockResolvedValue({ items: [] } as unknown as Awaited<ReturnType<typeof posters.library>>);
});
afterEach(() => { cleanup(); useUi.setState({ palette: false, dialog: null }); history.replaceState(null, "", "/"); usePins.setState({ pinned: [], recent: [] }); setAdultPathHashes([]); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("waits for the current debounced search, never shows the previous term's result or coverage", async () => {
  const fixture = (name: string) => ({ folders: 1, items: [{ name, parent: "/", is_dir: true }] });
  vi.spyOn(fs, "siteSearch").mockResolvedValueOnce(fixture("fake-albatross")).mockResolvedValue({ folders: 0, items: [] });
  mount();
  type("albatross");
  expect(screen.getByText("正在搜索…")).toBeDefined();
  expect(screen.queryByText("没有匹配的结果")).toBeNull();
  expect(await screen.findByText("fake-albatross")).toBeDefined();
  type("nonesuch");
  expect(screen.queryByText("fake-albatross")).toBeNull();
  expect(screen.queryByText(/全站搜索覆盖/)).toBeNull();
  expect(screen.getByText("正在搜索…")).toBeDefined();
  expect(await screen.findByText("没有匹配的结果")).toBeDefined();
});

it("distinguishes an indexed query failure from checked empty and skips indexed one-letter lookup", async () => {
  const search = vi.spyOn(fs, "search").mockRejectedValue(new Error("fixture offline"));
  mount(true);
  type("z");
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });
  expect(search).not.toHaveBeenCalled();
  expect(screen.getByText("全局搜索至少需要 2 个字符；当前范围没有匹配")).toBeDefined();
  type("zulu");
  expect(await screen.findByText("部分搜索未完成，请重试")).toBeDefined();
  expect(screen.queryByText("没有匹配的结果")).toBeNull();
});

it("does not list synthetic private pinned or recent folders in ordinary palette suggestions", () => {
  const privateRoot = "/fixture-hidden";
  setAdultPathHashes([pathHash64(privateRoot)]);
  usePins.setState({ pinned: [`${privateRoot}/fake-pin`, "/public-test"], recent: [`${privateRoot}/fake-recent`, "/public-recent"] });
  mount();
  expect(screen.queryByText("fake-pin")).toBeNull();
  expect(screen.queryByText("fake-recent")).toBeNull();
  expect(screen.getByText("public-test")).toBeDefined();
  expect(screen.getByText("public-recent")).toBeDefined();
});

function launch() {
  render(<div id="root"><main tabIndex={-1} aria-label="文件列表"><button type="button">打开搜索</button></main></div>);
  const opener = screen.getByRole("button", { name: "打开搜索" });
  opener.focus();
  mount();
  return { opener, query: screen.getByRole("textbox", { name: "搜索" }) };
}

it("keeps reverse and forward Tab in the search dialog and restores the opener on Escape", async () => {
  const { opener, query } = launch();
  const dialog = screen.getByRole("dialog", { name: "搜索文件和命令" });
  expect(document.activeElement).toBe(query);
  fireEvent.keyDown(query, { key: "Tab", shiftKey: true });
  expect(dialog.contains(document.activeElement)).toBe(true);
  expect(document.activeElement).not.toBe(query);
  fireEvent.keyDown(document.activeElement!, { key: "Tab" });
  expect(document.activeElement).toBe(query);
  fireEvent.keyDown(query, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(opener));
});

it("restores the remounted toolbar trigger when the search button was replaced", async () => {
  function App() {
    const open = useUi(state => state.palette);
    return <div id="root"><header>{!open && <button type="button" aria-label="搜索" onClick={() => useUi.getState().setPalette(true)} />}</header>
      <main tabIndex={-1} aria-label="文件列表" /><Palette path="/" /></div>;
  }
  render(<QueryClientProvider client={new QueryClient()}><App /></QueryClientProvider>);
  const opener = screen.getByRole("button", { name: "搜索" });
  opener.focus();
  fireEvent.click(opener);
  const input = screen.getByRole("textbox", { name: "搜索" });
  expect(opener.isConnected).toBe(false);
  fireEvent.keyDown(input, { key: "Tab", shiftKey: true });
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "搜索" })));
  expect(document.activeElement).not.toBe(opener);
});

it("does not refocus the old search opener after selecting a different directory", async () => {
  const { opener, query } = launch();
  const refocused = vi.fn();
  opener.addEventListener("focus", refocused);
  type("/fixture-navigate");
  fireEvent.keyDown(query, { key: "Enter" });
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("main", { name: "文件列表" })));
  expect(location.pathname).toBe("/fixture-navigate");
  expect(refocused).not.toHaveBeenCalled();
});

it("does not move focus out of a successor dialog", async () => {
  const { opener } = launch();
  const sheet = document.createElement("button");
  sheet.textContent = "后继表单";
  document.body.append(sheet);
  try {
    const refocused = vi.fn();
    opener.addEventListener("focus", refocused);
    act(() => useUi.getState().openDialog({ kind: "account" }));
    sheet.focus();
    await act(async () => { await new Promise(requestAnimationFrame); });
    expect(document.activeElement).toBe(sheet);
    expect(refocused).not.toHaveBeenCalled();
  } finally { sheet.remove(); }
});
