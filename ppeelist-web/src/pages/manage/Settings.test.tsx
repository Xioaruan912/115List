import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { settings } from "../../api/admin";
import * as auth from "../../api/auth";
import Settings from "./Settings";

function mount(path = "/@manage/settings") {
  const { hook } = memoryLocation({ path });
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Router hook={hook}>
        <Settings />
      </Router>
    </QueryClientProvider>,
  );
}
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("filters directory links locally and resets an empty search", () => {
  const list = vi.spyOn(settings, "list").mockResolvedValue([]);
  mount();
  const field = screen.getByRole("searchbox");
  expect(screen.getAllByRole("link")).toHaveLength(16);
  fireEvent.change(field, { target: { value: "tmDb" } });
  expect(screen.getByRole("link", { name: "影视库" }).getAttribute("href")).toBe("/@manage/settings/library");
  expect(screen.getAllByRole("link")).toHaveLength(1);
  fireEvent.change(field, { target: { value: "SFTP" } });
  expect(screen.getByRole("link", { name: "FTP" }).getAttribute("href")).toBe("/@manage/settings/ftp");
  fireEvent.change(field, { target: { value: "no-item" } });
  fireEvent.click(screen.getByRole("button", { name: "显示全部" }));
  expect(screen.getAllByRole("link")).toHaveLength(16);
  expect(list).not.toHaveBeenCalled();
});
it("preserves drafts across filters and category changes and saves only edited fields", async () => {
  const data = [
    "site_title",
    "version",
    "hidden",
    "logo",
    "allow_indexed",
    "default_page_size",
    "announcement",
    "favicon",
    "robots_txt",
    "main_color",
  ].map((key, index) => ({
    key,
    value: "initial",
    group: 1,
    help: "details",
    options: "",
    flag: index === 1 ? 2 : index === 2 ? 3 : 0,
    type: "string",
    index,
  }));
  const list = vi.spyOn(settings, "list").mockResolvedValue(data);
  const save = vi.spyOn(settings, "save").mockResolvedValue(null);
  vi.spyOn(auth, "publicSettings").mockResolvedValue({});
  mount("/@manage/settings/site");
  const title = await screen.findByLabelText("站点标题");
  expect(list).toHaveBeenCalledWith([1]);
  expect(screen.queryByLabelText("hidden")).toBeNull();
  expect((screen.getByLabelText("版本") as HTMLInputElement).readOnly).toBe(true);
  fireEvent.change(title, { target: { value: "draft" } });
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "公告" } });
  expect(screen.queryByLabelText("站点标题")).toBeNull();
  fireEvent.click(screen.getByLabelText("返回全部设置"));
  fireEvent.click(screen.getByText("未保存"));
  expect(await screen.findByDisplayValue("draft")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(save).toHaveBeenCalledWith([{ ...data[0], value: "draft", original: "initial" }]));
});
