import { afterEach, expect, it, vi } from "vitest";
import { post } from "../lib/api";
import { adult, consumeSeekTarget, getAdultToken, setAdultToken, setSeekTarget } from "./adult";

vi.mock("../lib/api", () => ({ post: vi.fn() }));
afterEach(() => { setAdultToken(""); vi.clearAllMocks(); });

it("locks immediately and keeps a later unlock when the old lock request finishes", async () => {
  let finish!: () => void;
  vi.mocked(post).mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
  setAdultToken("first-session");
  const request = adult.lock();
  expect(getAdultToken()).toBe("");
  expect(post).toHaveBeenCalledWith("/ppeelist/adult/lock", {}, { at: "first-session" });
  setAdultToken("second-session");
  finish();
  await request;
  expect(getAdultToken()).toBe("second-session");
});

it("keeps private seeks in memory for one opening and clears them on lock", () => {
  setAdultToken("session");
  const path = "/sample/one.mp4";
  setSeekTarget(path, 0);
  expect(sessionStorage.getItem("tgvio_seek_to")).toBeNull();
  expect(consumeSeekTarget(path)).toBe(0);
  expect(consumeSeekTarget(path)).toBeNull();
  setSeekTarget(path, 31);
  setAdultToken("");
  expect(consumeSeekTarget(path)).toBeNull();
});
