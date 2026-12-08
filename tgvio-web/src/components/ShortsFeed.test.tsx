import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { shorts } from "../api/shorts";
import { QUALITY_KEY } from "../lib/playerPrefs";
import { ShortsFeed } from "./ShortsFeed";

afterEach(() => {
  cleanup();
  localStorage.removeItem(QUALITY_KEY);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("can leave origin-only playback and request cloud qualities on demand", async () => {
  localStorage.setItem(QUALITY_KEY, "origin");
  vi.stubGlobal("matchMedia", () => ({matches: false, addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn()}));
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  const item = {name: "clip", dir: "/demo", key: "/demo/clip", path: "/demo/clip"};
  const play = vi.spyOn(shorts, "play").mockResolvedValue({dir: item.dir, name: item.name, origin_url: "/synthetic"});
  render(<QueryClientProvider client={new QueryClient()}><ShortsFeed items={[item]} allItems={[item]} allTags={[]}
    startIndex={0} onClose={() => {}} onMutate={() => {}}/></QueryClientProvider>);
  await waitFor(() => expect(document.querySelector("video")?.src).toMatch(/synthetic$/));
  fireEvent.click(screen.getByRole("button", {name: "播放设置"}));
  fireEvent.click(await screen.findByRole("button", {name: "自动"}));
  await waitFor(() => expect(play).toHaveBeenCalledWith(item.key, ""));
  expect(play.mock.calls.map(call => call[1])).toEqual(["origin", ""]);
});
