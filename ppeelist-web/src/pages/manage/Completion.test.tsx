import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Completion } from "./Completion";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><Completion /></QueryClientProvider>);
}

it("edits the show rule and daily limit separately and does not expose blocked actions", async () => {
  const show = { id: 42, title: "归途", year: 2021, paused: false, jobs: [{ season: 3, episode: 2, state: "waiting", reason: "mismatch", attempts: 1, next: 1800000000 }] };
  const data = { enabled: true, used: 1, limit: 8, shows: [show, { ...show, id: 4, title: "同名", jobs: [], blocked: true }] };
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    if (init?.body) {
      const patch = JSON.parse(String(init.body));
      writes.push(patch);
      if (patch.id) show.paused = !patch.enabled;
      else Object.assign(data, patch);
    }
    return Response.json({ code: 200, data });
  });
  mount();
  fireEvent.click(await screen.findByRole("button", { name: /自动补集/ }));
  expect(screen.getByText("S03E02", { selector: "span" }).textContent).toBe("S03E02");
  expect(screen.getAllByText(/暂无匹配版本/).length).toBeGreaterThanOrEqual(2);
  expect(screen.getByRole("switch", { name: "同名 自动补集" }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("switch", { name: "归途 自动补集" }));
  await screen.findByText("已暂停");
  fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "12" } });
  fireEvent.click(screen.getByText("保存"));
  await screen.findByText(/今日 1\/12/);
  fireEvent.click(screen.getByRole("switch", { name: "自动补集" }));
  await waitFor(() => expect(writes).toEqual([{ id: 42, enabled: false }, { limit: 12 }, { enabled: false }]));
});

it("highlights review jobs and allows restoring an empty limit draft", async () => {
  const data = {
    enabled: true, used: 0, limit: 8, reason: "请先启用资源搜索",
    shows: [
      { id: 9, title: "后会友期", year: 2026, paused: false, jobs: [{ season: 1, episode: 15, state: "review" }] },
      { id: 10, title: "无耻之徒", year: 2011, paused: false, jobs: [{ season: 4, episode: 4, state: "waiting", reason: "empty", attempts: 2, next: 1800000000 }] },
    ],
  };
  vi.stubGlobal("fetch", async () => Response.json({ code: 200, data }));
  mount();
  fireEvent.click(await screen.findByRole("button", { name: /自动补集/ }));
  const reviewSummary = screen.getByText(/待补 1 集 · 待复核/);
  expect(reviewSummary.className).toContain("text-danger");
  expect(screen.getByText(/待补 1 集 · 下载未落盘/)).toBeTruthy();
  const spin = screen.getByRole("spinbutton") as HTMLInputElement;
  fireEvent.change(spin, { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "还原" }));
  expect(spin.value).toBe("8");
  expect(screen.getByRole("link", { name: "去设置" }).getAttribute("href")).toBe("/@manage/settings/resources");
});

it("offers a retry when the rules are unavailable", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ code: 500, message: "error" }));
  mount();
  await screen.findByRole("alert");
  expect(screen.queryByRole("switch")).toBeNull();
  expect(screen.getByText("重试")).toBeTruthy();
});

it("serializes writes returning whole snapshots for different series", async () => {
  const data = { enabled: true, used: 0, limit: 8, shows: [1, 2].map(id => ({
    id, title: "series" + id, year: 2025, paused: false, jobs: [], blocked: false,
  })) };
  const writes: number[] = [];
  let release!: () => void;
  const first = new Promise<void>(done => { release = done; });
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    if (init?.body) {
      const { id, enabled } = JSON.parse(String(init.body));
      writes.push(id);
      data.shows[id - 1].paused = !enabled;
      const response = Response.json({ code: 200, data });
      if (id === 1) await first;
      return response;
    }
    return Response.json({ code: 200, data });
  });
  mount();
  fireEvent.click(await screen.findByRole("button", { name: /自动补集/ }));
  const [one, two] = [1, 2].map(i => screen.getByRole("switch", { name: "series" + i + " 自动补集" }));
  fireEvent.click(one);
  await waitFor(() => expect(writes).toEqual([1]));
  fireEvent.click(two);
  await waitFor(() => expect(two.hasAttribute("disabled")).toBe(true));
  expect(writes).toEqual([1]);
  release();
  await waitFor(() => expect(two.getAttribute("aria-checked")).toBe("false"));
  expect(one.getAttribute("aria-checked")).toBe("false");
  expect(writes).toEqual([1, 2]);
});
