import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { storages, tasks, tgvio } from "../../api/admin";
import type { Page, Storage } from "../../lib/types";
import Overview from "./Overview";

const fixture = { content: [{ id: 1, mount_path: "/fixture", status: "work", disabled: false }] } as Page<Storage>;
function mount() { return render(<QueryClientProvider client={new QueryClient()}><Overview /></QueryClientProvider>); }

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.spyOn(tgvio, "stats").mockResolvedValue({ uptime_seconds: 42 } as Awaited<ReturnType<typeof tgvio.stats>>);
  vi.spyOn(tgvio, "cacheStatus").mockResolvedValue({ total_bytes: 0, total_files: 0, buckets: [], policy: { max_cache_mb: 2048 } });
  vi.spyOn(tgvio, "recycle").mockResolvedValue({ items: [], page_bytes: 0, has_more: false });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("does not say online or idle before the first successful reads", async () => {
  let mountReply!: (value: Page<Storage>) => void;
  let tasksReply!: (value: null) => void;
  vi.spyOn(storages, "list").mockImplementation(() => new Promise(resolve => { mountReply = resolve; }));
  vi.spyOn(tasks, "undone").mockImplementation(() => new Promise(resolve => { tasksReply = resolve; }));
  vi.spyOn(tasks, "done").mockResolvedValue(null);
  mount();
  expect(screen.getByText("正在读取存储状态")).toBeDefined();
  expect(screen.getByText("正在读取离线下载队列")).toBeDefined();
  expect(screen.queryByText("离线下载队列空闲")).toBeNull();
  await act(async () => { mountReply(fixture); tasksReply(null); });
  expect(await screen.findByText("已启用挂载均在线")).toBeDefined();
  expect(await screen.findByText("离线下载队列空闲")).toBeDefined();
});

it("keeps initial failures explicit and distinguishes cached refresh failure from a checked empty list", async () => {
  const storage = vi.spyOn(storages, "list").mockRejectedValue(new Error("fixture offline"));
  const undone = vi.spyOn(tasks, "undone").mockRejectedValue(new Error("fixture offline"));
  const done = vi.spyOn(tasks, "done").mockRejectedValue(new Error("fixture offline"));
  mount();
  expect(await screen.findByText("存储状态暂不可用")).toBeDefined();
  expect(await screen.findByText("离线下载队列暂不可用")).toBeDefined();
  expect(screen.getByText("近期离线完成记录暂不可用")).toBeDefined();
  storage.mockResolvedValue({ content: [] } as unknown as Page<Storage>);
  undone.mockResolvedValue([]);
  done.mockResolvedValue([]);
  const refresh = screen.getByRole("button", { name: "刷新" });
  fireEvent.click(refresh);
  expect(await screen.findByText("未配置已启用的存储")).toBeDefined();
  expect(await screen.findByText("离线下载队列空闲")).toBeDefined();
  storage.mockRejectedValue(new Error("fixture offline"));
  undone.mockRejectedValue(new Error("fixture offline"));
  done.mockRejectedValue(new Error("fixture offline"));
  fireEvent.click(refresh);
  await waitFor(() => expect(screen.getAllByText(/刷新失败，以下为上次读取/)).toHaveLength(3));
});

it("marks cached statistics stale when refreshing the overview fails", async () => {
  vi.spyOn(storages, "list").mockResolvedValue(fixture);
  vi.spyOn(tasks, "undone").mockResolvedValue(null);
  vi.spyOn(tasks, "done").mockResolvedValue(null);
  mount();
  await screen.findByText(/运行 .*42/);
  vi.mocked(tgvio.stats).mockRejectedValue(new Error("offline"));
  fireEvent.click(screen.getByRole("button", { name: "刷新" }));
  expect(await screen.findByText(/统计刷新失败/)).toBeDefined();
});
