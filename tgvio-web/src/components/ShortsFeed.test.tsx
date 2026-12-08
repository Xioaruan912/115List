import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { shorts } from "../api/shorts";
import { QUALITY_KEY } from "../lib/playerPrefs";
import { ShortsFeed } from "./ShortsFeed";

afterEach(() => {
  cleanup();
  localStorage.removeItem(QUALITY_KEY);
  localStorage.removeItem("tgvio-web:shorts-data-saver");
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
  await waitFor(() => expect(play).toHaveBeenCalledWith(item.key, "", expect.objectContaining({ signal: expect.any(AbortSignal) })));
  expect(play.mock.calls.map(call => call[1])).toEqual(["origin", ""]);
});

it("uses a fresh ticket at most once before surfacing a low-data playback failure", async () => {
  localStorage.setItem("tgvio-web:shorts-data-saver", "1");
  vi.stubGlobal("matchMedia", () => ({matches: false, addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn()}));
  vi.stubGlobal("navigator", { vendor: "Apple", userAgent: "Safari" });
  vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("maybe");
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  const items = ["alpha", "beta", "gamma"].map(name=>({name, dir:"/fixture", key:name, path:"/fixture/"+name,thumb:"/synthetic-"+name+".jpg"}));
  const play = vi.spyOn(shorts, "play")
    .mockResolvedValueOnce({dir:"/fixture",name:"alpha",ticket:"old",origin_url:"/must-not-use",qualities:[{id:"hd",name:"1080",width:1920,height:1080,bandwidth:2000}, {id:"low",name:"480",width:854,height:480,bandwidth:500}]})
    .mockResolvedValueOnce({dir:"/fixture",name:"alpha",ticket:"fresh",origin_url:"/must-not-use",qualities:[{id:"low",name:"480",width:854,height:480,bandwidth:500}]});
  const {container} = render(<QueryClientProvider client={new QueryClient()}><ShortsFeed items={items} allItems={items} allTags={[]}
    startIndex={0} onClose={() => {}} onMutate={() => {}}/></QueryClientProvider>);
  const video=container.ownerDocument.querySelector("video")!;
  await waitFor(()=>expect(video.src).toContain("/old/low/index.m3u8"));
  fireEvent.playing(video);
  expect(container.ownerDocument.querySelector('img[src*="synthetic-beta"]')).toBeNull();
  fireEvent.error(video);
  await waitFor(()=>expect(video.src).toContain("/fresh/low/index.m3u8"));
  fireEvent.error(video);
  await screen.findByText("这条短视频暂时无法播放");
  expect(play.mock.calls.map(([key,,options])=>[key,options?.saver,options?.fresh])).toEqual([["alpha",true,undefined],["alpha",true,true]]);
  expect(video.src).not.toContain("must-not-use");
});
