import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { metas } from "../../api/admin";
import type { Meta, Page } from "../../lib/types";
import Metas from "./Metas";
import { Records } from "./Records";

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("combines text and state filters without losing the original records", () => {
  render(
    <Records
      items={["Media", "Audio", "Local"]}
      search={(x) => x}
      filters={[["离线", (x) => x === "Audio"]]}
      empty="空"
      placeholder="搜索"
    >
      {(rows) => <p>{rows.join("/")}</p>}
    </Records>,
  );
  const search = screen.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "MED" } });
  expect(screen.getByText("Media")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "离线 0" }));
  fireEvent.click(screen.getByRole("button", { name: "清除筛选" }));
  expect(screen.getByText("Media/Audio/Local")).toBeDefined();
  expect((search as HTMLInputElement).value).toBe("");
});
it("keeps folder rules until deletion is explicitly confirmed", async () => {
  const list = vi
    .spyOn(metas, "list")
    .mockResolvedValue({
      content: [{ id: 41, path: "/fixture", password: "test-secret" } as Meta],
      total: 1,
    } as Page<Meta>);
  const remove = vi.spyOn(metas, "remove").mockResolvedValue(null);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Metas />
    </QueryClientProvider>,
  );
  const open = await screen.findByLabelText("删除 /fixture");
  fireEvent.click(open);
  expect(screen.queryByText("test-secret")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "返回" }));
  expect(remove).not.toHaveBeenCalled();
  fireEvent.click(open);
  list.mockResolvedValue({ content: [], total: 0 } as Page<Meta>);
  fireEvent.click(screen.getByRole("button", { name: "删除规则" }));
  expect(await screen.findByText("暂无目录规则")).toBeDefined();
  expect(remove).toHaveBeenCalledExactlyOnceWith(41);
});
