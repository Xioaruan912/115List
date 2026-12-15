import { expect, it } from "vitest";
import { ApiError } from "./api";
import { explain } from "./errors";

it("distinguishes the API's disabled guest response from expired authentication", () => {
  expect(explain(new ApiError(401, "Guest user is disabled, login please")).title).toBe("本站未开放访客浏览");
  expect(explain(new ApiError(401, "invalid token")).title).toBe("登录已过期");
  expect(explain(new TypeError("Failed to fetch")).title).toBe("网络断开了");
});
