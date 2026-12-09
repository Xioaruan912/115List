import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getToken, setToken } from "../lib/api";
import { Role } from "../lib/types";
import { useSession } from "../stores/session";
import { Login } from "./Login";

vi.mock("../components/PosterWall", () => ({ PosterWall: () => null }));

function mount() {
  const location = memoryLocation({ path: "/@login" });
  render(<Router hook={location.hook}><Login /></Router>);
  return location;
}
function mockMe(payload: unknown) {
  const fetch = vi.fn(async (path: string, opts?: RequestInit) => {
    expect(path).toMatch(/\/api\/me$/);
    expect(new Headers(opts?.headers).has("Authorization")).toBe(false);
    return Response.json(payload);
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
beforeEach(() => {
  useSession.setState({ status: "login", me: null, settings: {}, error: "" });
  setToken("old-test-session");
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});
afterEach(() => { cleanup(); setToken(""); vi.unstubAllGlobals(); });

it("shows the server's disabled guest state inline without reporting a session expiry", async () => {
  const fetch = mockMe({ code: 401, message: "Guest user is disabled, login please" });
  mount();
  fireEvent.click(screen.getByRole("button", { name: "以访客身份浏览" }));
  expect((await screen.findByRole("alert")).textContent).toContain("本站未开放访客浏览");
  expect(screen.queryByText(/登录已过期/)).toBeNull();
  expect(getToken()).toBe("");
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("enters with the returned guest account when the server allows it", async () => {
  mockMe({ code: 200, data: { id: 2, username: "fixture", role: Role.Guest, base_path: "/" } });
  mount();
  fireEvent.click(screen.getByRole("button", { name: "以访客身份浏览" }));
  await waitFor(() => expect(useSession.getState().me?.role).toBe(Role.Guest));
  expect(useSession.getState().status).toBe("ready");
});
