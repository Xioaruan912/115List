import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useUi } from "../../stores/ui";
import Inbox from "./Inbox";

afterEach(() => {
  cleanup();
  useUi.setState({ uploads: false });
  vi.unstubAllGlobals();
});

function inboxResponse() {
  return Response.json({
    code: 200, data: {
      checked_at: "2026-12-08T00:00:00Z",
      sources: [
        { kind: "organizer", status: "ok", counts: { review: 2 } },
        { kind: "subscriptions", status: "unavailable" },
        { kind: "offline", status: "ok" },
        { kind: "uploads", status: "error", counts: { resumable: 1 } },
      ],
    },
  });
}

function openInbox() {
  return render(<QueryClientProvider client={new QueryClient()}><Inbox /></QueryClientProvider>);
}

it("renders each source independently and distinguishes an empty source from an unreadable one", async () => {
  const fetcher = vi.fn(async () => inboxResponse());
  vi.stubGlobal("fetch", fetcher);
  openInbox();

  const organizer = await screen.findByRole("region", { name: "片库整理" });
  expect(within(organizer).getByText("待确认 2 项")).toBeTruthy();
  expect(within(organizer).getByRole("link", { name: "查看整理" }).getAttribute("href")).toBe("/@manage/tasks?tab=review");
  expect(within(screen.getByRole("region", { name: "追番订阅" })).getByText("暂无可验证的记录")).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "追番订阅" })).getByRole("link", { name: "查看追番" }).getAttribute("href")).toBe("/@manage/follow?filter=异常");
  expect(within(screen.getByRole("region", { name: "离线下载" })).getByText("未记录离线下载失败")).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "离线下载" })).getByRole("link", { name: "查看任务" }).getAttribute("href")).toBe("/@manage/tasks?filter=失败");
  const uploads = screen.getByRole("region", { name: "续传上传" });
  expect(within(uploads).getByText("部分记录无法读取，状态不完整")).toBeTruthy();
  expect(within(uploads).getByText("可继续上传 1 项")).toBeTruthy();
  fireEvent.click(within(uploads).getByRole("link", { name: "查看续传" }));
  expect(useUi.getState().uploads).toBe(true);
  expect(fetcher).toHaveBeenCalledExactlyOnceWith("/api/admin/ppeelist/inbox", expect.objectContaining({ headers: expect.any(Object) }));
});

it("labels its old snapshot after a refresh fails instead of presenting it as current", async () => {
  const fetcher = vi.fn<() => Promise<Response>>()
    .mockResolvedValueOnce(inboxResponse())
    .mockRejectedValueOnce(new Error("synthetic load issue"));
  vi.stubGlobal("fetch", fetcher);
  openInbox();
  await screen.findByText("待确认 2 项");
  fireEvent.click(screen.getByRole("button", { name: "刷新记录" }));
  expect((await screen.findByRole("alert")).textContent).toContain("上次读取");
  expect(screen.getByText("待确认 2 项")).toBeTruthy();
  expect(fetcher).toHaveBeenCalledTimes(2);
});
