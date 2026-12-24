// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { organize } from "../../api/organize";
import { OrganizeRows } from "./OrganizeRows";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const props = {
  items: [
    { path: "/lib/甲", done: false, need: "integrity", at: "2026-12-15T09:00:00Z", retry_at: "0001-01-01T00:00:00Z" },
    { path: "/lib/乙", done: true, at: "2026-12-15T10:00:00Z", retry_at: "0001-01-01T00:00:00Z" },
  ],
  active: [],
  center: true,
  canEdit: true,
  open: vi.fn(),
  refresh: vi.fn(),
  undo: vi.fn(),
};
it("only retries unresolved selections and discards stale paths", async () => {
  const mark = vi.spyOn(organize, "mark").mockResolvedValue(null);
  const { rerender } = render(<OrganizeRows {...props} />);
  fireEvent.click(screen.getByText(/^待处理/));
  fireEvent.click(screen.getByText("全选"));
  fireEvent.click(screen.getByText("重新整理 (1)"));
  await waitFor(() => expect(props.refresh).toHaveBeenCalled());
  expect(mark).toHaveBeenCalledWith(["/lib/甲"], true);
  rerender(<OrganizeRows {...props} active={[{ path: "/lib/甲", state: "verifying" }]} />);
  expect(screen.queryByText("全选")).toBeNull();
});
it("keeps review and retry controls out of the read-only view and suppresses zero retry_at", () => {
  render(<OrganizeRows {...props} canEdit={false} />);
  fireEvent.click(screen.getByText("甲"));
  expect(screen.queryByText("检查方案")).toBeNull();
  expect(screen.queryByText("重试")).toBeNull();
  expect(screen.queryByText(/下次重试/)).toBeNull();
});
