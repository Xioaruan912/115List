import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { shares } from "../../api/share";
import { resourceAdmin } from "../../api/resources";
import { storages, tasks, tgvio } from "../../api/admin";
import { trakt } from "../../api/trakt";
import * as api from "../../lib/api";
import { copyText } from "../../lib/links";
import { ResourceSettings } from "./ResourceSettings";
import Overview from "./Overview";
import Trakt from "./Trakt";

function mount(view: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{view}</QueryClientProvider>);
}
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each([0, 500, 501])("reads %i share links in stable batches", async total => {
  const rows = Array.from({ length: total }, (_, id) => ({ id: String(id) }));
  const read = vi.spyOn(api, "get").mockResolvedValueOnce({ total, content: rows.slice(0, 500) })
    .mockResolvedValueOnce({ total, content: rows.slice(500) });
  expect((await shares.list()).content).toEqual(rows);
  expect(read).toHaveBeenCalledTimes(total > 500 ? 2 : 1);
  if (total > 500) expect(read).toHaveBeenLastCalledWith("/share/list", { page: 2, per_page: 500 }, undefined);
});

it("reports clipboard rejection and removes the fallback field", async () => {
  vi.stubGlobal("isSecureContext", false);
  const previous = document.execCommand;
  try {
    document.execCommand = () => false;
    await expect(copyText("fixture")).rejects.toThrow();
    expect(document.querySelector("textarea")).toBeNull();
  } finally { document.execCommand = previous; }
});

it("does not submit a draft engine URL with an instant switch", async () => {
  const config = { enabled: true, sites: [], pansou_url: "https://saved.invalid" };
  vi.spyOn(resourceAdmin, "get").mockResolvedValue({ config, default: [] });
  const save = vi.spyOn(resourceAdmin, "save").mockImplementation(async next => ({ config: next, default: [] }));
  mount(<ResourceSettings />);
  const input = await screen.findByDisplayValue(config.pansou_url);
  fireEvent.change(input, { target: { value: "https://draft.invalid" } });
  fireEvent.click(screen.getByLabelText("新片自动整理"));
  await waitFor(() => expect(save).toHaveBeenCalledWith({ ...config, manual_organize: true }));
  expect(await screen.findByDisplayValue("https://draft.invalid")).toBeDefined();
});

it("does not display a previous successful Trakt push after failure", async () => {
  vi.spyOn(trakt, "get").mockResolvedValue({ connected: true, client_id: "fixture", redirect: "", last_sync_detail: "older" });
  vi.spyOn(trakt, "sync").mockResolvedValueOnce({ movies: 27 }).mockRejectedValueOnce(new Error("offline"));
  mount(<Trakt />);
  const push = await screen.findByRole("button", { name: /推送已看/ });
  fireEvent.click(push);
  expect(await screen.findByText(/电影 27 部/)).toBeDefined();
  fireEvent.click(push);
  expect(await screen.findByText("本次同步失败")).toBeDefined();
  expect(screen.queryByText(/电影 27 部/)).toBeNull();
  expect(screen.queryByText(/older/)).toBeNull();
});

it("defers maintenance reads and keeps selection stable across row 201", async () => {
  vi.spyOn(tgvio, "stats").mockResolvedValue({ uptime_seconds: 42 } as Awaited<ReturnType<typeof tgvio.stats>>);
  vi.spyOn(storages, "list").mockResolvedValue({ content: [], total: 0 });
  vi.spyOn(tasks, "done").mockResolvedValue(null);
  vi.spyOn(tasks, "undone").mockResolvedValue(null);
  const cache = vi.spyOn(tgvio, "cacheStatus");
  const rows = Array.from({ length: 201 }, (_, i) => ({ id: String(i), name: "row-" + (i + 1), size: 10, parent: "/", deleted_at: 1 }));
  const read = vi.spyOn(tgvio, "recycle").mockImplementation(async offset => ({
    items: rows.slice(offset, offset + 200), page_bytes: 10, has_more: offset === 0,
  }));
  mount(<Overview />);
  expect(read).not.toHaveBeenCalled();
  expect(cache).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /115 回收站/ }));
  const first = await screen.findByText("row-1");
  fireEvent.click(first);
  fireEvent.scroll(first.closest("ul")!);
  expect(await screen.findByText("row-201")).toBeDefined();
  expect(read).toHaveBeenLastCalledWith(200, 200);
  expect(screen.getByText("清理 1 项").closest("button")).toBeTruthy();
  expect(cache).not.toHaveBeenCalled();
});
