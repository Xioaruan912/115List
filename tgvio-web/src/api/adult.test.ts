import { afterEach, expect, it, vi } from "vitest";
import { post } from "../lib/api";
import { adult, getAdultToken, setAdultToken } from "./adult";

vi.mock("../lib/api", () => ({ post: vi.fn() }));
afterEach(() => { setAdultToken(""); vi.clearAllMocks(); });

it("locks immediately and keeps a later unlock when the old lock request finishes", async () => {
  let finish!: () => void;
  vi.mocked(post).mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
  setAdultToken("first-session");
  const request = adult.lock();
  expect(getAdultToken()).toBe("");
  expect(post).toHaveBeenCalledWith("/tgvio/adult/lock", {}, { at: "first-session" });
  setAdultToken("second-session");
  finish();
  await request;
  expect(getAdultToken()).toBe("second-session");
});
