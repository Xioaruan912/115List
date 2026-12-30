import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { visit } from "../api/share";
import { shareLibraryScope } from "../api/posters";
import * as posterApi from "../api/posters";
import { ApiError } from "../lib/api";
import type { FsGet } from "../lib/types";
import { SharePage } from "./SharePage";

vi.mock("../components/PosterWall", () => ({ PosterWall: () => null }));
vi.mock("../components/SeriesPanel", () => ({ hasTitlePanel: () => false, SeriesPanel: () => null, SharePanelProvider: () => null, useTitlePanel: () => ({}) }));
vi.mock("../components/VideoPlayer", () => ({ VideoPlayer: () => null }));
const documentFixture = { name: "Sample file.txt", is_dir: false, related: [], size: 3, modified: "2026-01-01", type: 4 } as unknown as FsGet;
function mount() {
  const memory = memoryLocation({ path: "/@s/test-share" });
  render(<Router hook={memory.hook}><QueryClientProvider client={new QueryClient()}><SharePage /></QueryClientProvider></Router>);
}
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() }));
  vi.spyOn(posterApi, "shareLibraryScope").mockResolvedValue({ enabled: false } as Awaited<ReturnType<typeof shareLibraryScope>>);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); sessionStorage.clear(); localStorage.clear(); });

it("retries an initial outage on the same link instead of calling it expired", async () => {
  const info = vi.spyOn(visit, "get").mockRejectedValueOnce(new ApiError(503, "upstream unavailable")).mockResolvedValue(documentFixture);
  mount();
  expect(await screen.findByText("暂时打不开这个分享")).toBeDefined();
  expect(screen.queryByText("链接已失效")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(await screen.findByText("Sample file.txt")).toBeDefined();
  expect(info).toHaveBeenCalledTimes(2);
});

it("keeps the attempted code in the same gate on a lost response and retries with it", async () => {
  const info = vi.spyOn(visit, "get")
    .mockRejectedValueOnce(new ApiError(403, "wrong share code"))
    .mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockResolvedValue(documentFixture);
  mount();
  const field = await screen.findByLabelText("提取码");
  fireEvent.change(field, { target: { value: "fake-code" } });
  fireEvent.click(screen.getByRole("button", { name: "入场" }));
  expect(await screen.findByText("暂时打不开这个分享")).toBeDefined();
  expect(screen.getByLabelText<HTMLInputElement>("提取码").value).toBe("fake-code");
  expect(screen.queryByText("提取码不对，再试一次")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(await screen.findByText("Sample file.txt")).toBeDefined();
  expect(info.mock.calls.map(call => call[2])).toEqual(["", "fake-code", "fake-code"]);
});

it.each([
  [403, "permission denied", "没有权限访问这个分享"],
  [500, "the share has expired or is no longer valid", "链接已失效"],
  [500, "the share does not exist", "这个分享不存在"],
  [500, "the share visit limit has been reached", "分享次数已用完"],
] as const)("doesn't ask for a code or retry when the server says %s %s", async (status, message, title) => {
  vi.spyOn(visit, "get").mockRejectedValue(new ApiError(status, message));
  mount();
  expect(await screen.findByRole("heading", { name: title })).toBeDefined();
  expect(screen.queryByLabelText("提取码")).toBeNull();
  expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
});
it("allows replacement of a now-stale code after valid root but wrong-code listing",async()=>{
 localStorage.setItem("ppeelist:share:test-share","old");
 vi.spyOn(visit, "get").mockResolvedValue({...documentFixture,is_dir:true});
 vi.spyOn(visit, "list").mockRejectedValue(new ApiError(403, "wrong share code"));
 mount();
 await screen.findByText("提取码不对，再试一次");
 expect(screen.queryByLabelText("提取码")).not.toBeNull();
});
it("forgets a rejected auto-submitted code",async()=>{
 localStorage.setItem("ppeelist:share:test-share","old");
 vi.spyOn(visit, "get").mockRejectedValue(new ApiError(403, "wrong share code"));
 mount();
 await screen.findByText("提取码不对，再试一次");
 expect(localStorage.getItem("ppeelist:share:test-share")).toBeNull();
});
