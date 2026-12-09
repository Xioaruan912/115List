import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as fs from "../api/fs";
import { OfflineDialog } from "./Dialogs";

const fixture = ["https://example.invalid/share", "https://example.invalid/unconfirmed", "https://example.invalid/unsent"];
const dir = "/fixture";
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.spyOn(fs, "offlineTools").mockResolvedValue(["115 Cloud"]);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function submit() {
  render(<QueryClientProvider client={new QueryClient()}><OfflineDialog dir={dir} onClose={vi.fn()} /></QueryClientProvider>);
  await screen.findByText("115 Cloud");
  fireEvent.change(screen.getByLabelText("链接，每行一个"), { target: { value: fixture.join("\n") } });
  fireEvent.click(screen.getByRole("button", { name: "添加" }));
}

it("shows accepted, unconfirmed and not-attempted counts and never offers to resubmit the whole batch", async () => {
  const send = vi.spyOn(fs, "offlineDownload").mockResolvedValue({ receipt: {
    requested: 3, accepted: 1, share_links: 1, share_items: 3, tasks: 0, unconfirmed: 1, not_attempted: 1,
  } });
  await submit();
  expect(await screen.findByText("已受理 1 条，结果未确认 1 条，未尝试 1 条")).toBeDefined();
  expect(screen.getByText(/3 个源条目/)).toBeDefined();
  expect(screen.getByText(/不能确认已写入目标/)).toBeDefined();
  expect(screen.queryByRole("button", { name: "添加" })).toBeNull();
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith(dir, fixture, "115 Cloud", "delete_on_upload_succeed", true);
});

it("keeps a lost response unconfirmed rather than inviting a whole-batch retry", async () => {
  const send = vi.spyOn(fs, "offlineDownload").mockRejectedValue(new Error("lost fixture response"));
  await submit();
  expect(await screen.findByText("没有收到回执，不能确认本批结果。")).toBeDefined();
  expect(screen.queryByRole("button", { name: "添加" })).toBeNull();
  expect(send).toHaveBeenCalledTimes(1);
});
