import { expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { canRetryTaskRead, clearSuccessfulGroups, taskReadBackoff } from "./transferPanelPolicy";

it("settles each cleanup independently and refreshes both groups even if one rejected", async () => {
  const clear = vi.fn(async (key: string) => { if (key === "move") throw new Error("unknown"); });
  const refresh = vi.fn(async (key: string) => { if (key === "copy") throw new Error("offline"); });
  expect(await clearSuccessfulGroups(["copy", "move", "copy"], clear, refresh)).toEqual({
    confirmed: ["copy"], unconfirmed: ["move"], notRefreshed: ["copy"],
  });
  expect(clear.mock.calls).toEqual([["copy"], ["move"]]);
  expect(refresh.mock.calls).toEqual([["copy"], ["move"]]);
});

it("backs off transient errors and does not retry auth or run forever", () => {
  expect([0, 1, 2, 3].map(taskReadBackoff)).toEqual([3000, 6000, 12000, 12000]);
  expect(canRetryTaskRead(0, new ApiError(503, "temporarily unavailable"))).toBe(true);
  expect(canRetryTaskRead(1, new TypeError("Failed to fetch"))).toBe(true);
  expect(canRetryTaskRead(3, new ApiError(503, "temporarily unavailable"))).toBe(false);
  expect(canRetryTaskRead(0, new ApiError(403, "forbidden"))).toBe(false);
});
