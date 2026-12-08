import { beforeEach, describe, expect, it, vi } from "vitest";
import { profilesApi, type ProfilesSnapshot } from "../api/profiles";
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

  const locked: ProfilesSnapshot = { owner_name: "Owner", owner_color: "lime", owner_has_pin: true, owner_unlocked: false, prompt_on_open: false, items: [] };

  it("uses the fresh server lock state and can request a replacement PIN", async () => {
    sessionStorage.setItem("tgvio-web:ptok:7:owner", "expired");
    useProfiles.getState().prepare(7);
    useProfiles.getState().applySnapshot(locked);
    expect(useProfiles.getState().ownerUnlocked).toBe(false);
    expect(getProfileHeaders().ownerToken).toBe("");
    expect(await useProfiles.getState().switchProfile("")).toBe("need_pin");
  });

  it("keeps a removed member selected until an explicit successful switch", async () => {
    localStorage.setItem("tgvio-web:profile:7", "retired");
    vi.spyOn(profilesApi, "list").mockResolvedValueOnce(locked);
    await useProfiles.getState().boot(7, "alice");
    expect(useProfiles.getState().activeId).toBe("retired");
    expect(getProfileHeaders().id).toBe("retired");
    expect(useProfiles.getState().switcherOpen).toBe(true);
    expect(await useProfiles.getState().switchProfile("")).toBe("need_pin");
    expect(getProfileHeaders().id).toBe("retired");
  });

  it("clears profile headers on reset", () => {
    vi.spyOn(Storage.prototype, "getItem");
    useProfiles.setState({ userId: 7, activeId: "p1" });
    useProfiles.getState().reset();
    expect(getProfileHeaders()).toEqual({ id: "", token: "", ownerToken: "" });
    expect(useProfiles.getState().activeId).toBe("");
  });
});
