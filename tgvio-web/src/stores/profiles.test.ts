import { beforeEach, describe, expect, it, vi } from "vitest";
import { getProfileHeaders } from "../lib/api";
import { scopePins, usePins } from "./pins";
import { progressAccountKey, useProfiles } from "./profiles";

describe("family profiles isolation", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    useProfiles.getState().reset();
    scopePins("");
  });

  it("scopes progress account keys and pins per profile", () => {
    expect(progressAccountKey(1, "alice", "")).toBe("1:alice");
    expect(progressAccountKey(1, "alice", "kid1")).toBe("1:alice@kid1");

    usePins.getState().togglePin("/电影");
    expect(usePins.getState().pinned).toEqual(["/电影"]);

    scopePins("kid1");
    expect(usePins.getState().pinned).toEqual([]);
    usePins.getState().togglePin("/动画");
    expect(usePins.getState().pinned).toEqual(["/动画"]);

    scopePins("");
    expect(usePins.getState().pinned).toEqual(["/电影"]);
  });

  it("clears profile headers on reset", () => {
    vi.spyOn(Storage.prototype, "getItem");
    useProfiles.setState({ userId: 7, activeId: "p1" });
    useProfiles.getState().reset();
    expect(getProfileHeaders()).toEqual({ id: "", token: "", ownerToken: "" });
    expect(useProfiles.getState().activeId).toBe("");
  });
});
