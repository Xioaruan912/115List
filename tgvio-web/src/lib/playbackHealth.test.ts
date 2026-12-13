import { expect, it, vi } from "vitest";
import { bufferAhead, PlaybackClock, preloadLevel } from "./playbackHealth";
import { ShortStandby } from "./shortStandby";

it("does not count footage across a seek gap as playable buffer", () => {
  const buffered = {length: 2, start: (i: number) => i * 10, end: (i: number) => i * 10 + 5};
  expect(bufferAhead({ buffered, currentTime: 3 })).toBe(2);
  expect(bufferAhead({ buffered, currentTime: 6 })).toBe(0);
});
it("does not count startup or duplicate waiting events as stalls", () => {
  const clock = new PlaybackClock();
  clock.wait();
  expect(clock.stalls).toBe(0);
  clock.frame();
  clock.wait(500); clock.wait(600);
  clock.endWait(750); clock.endWait(850);
  expect(clock.stalls).toBe(1);
  expect(clock.waited(900)).toBe(250);
});
it("leaves playback bandwidth and low memory devices alone", () => {
  expect(preloadLevel({saveData:true}, 8, 8)).toBe("off");
  expect(preloadLevel({effectiveType:"slow-2g"}, 8, 8)).toBe("off");
  expect(preloadLevel({effectiveType:"3g"}, 8, 8)).toBe("light");
  expect(preloadLevel({}, 2, 8)).toBe("light");
  expect(preloadLevel({}, 8, 8)).toBe("full");
});
it("only hands off a ready muted neighbour once, matching file revision and quality", async () => {
  const v = document.createElement("video");
  const item = {name:"sample",path:"/a",dir:"/",key:"a",size:123};
  const next = new ShortStandby(v,item,{...item,origin_url:"/fixture"},"origin");
  await next.prepare(item.size);
  expect(v.muted).toBe(true);
  expect(next.take(item,"origin")).toBeNull();
  Object.defineProperty(v, "readyState", {value:3});
  expect(next.take({...item,size:345},"origin")).toBeNull();
  expect(next.take(item,"auto")).toBeNull();
  expect(next.matches(item,"origin")).toBe(true);
  expect(next.matches({...item,key:"b"},"origin")).toBe(false);
  expect(next.matches(item,"auto")).toBe(false);
  expect(next.take(item,"origin")).toBe(next);
  expect(next.take(item,"origin")).toBeNull();
  next.discard();
  expect(v.getAttribute("src")).toContain("/fixture");
});
it("releases the standby on cancellation and never starts playback", async () => {
  const v = document.createElement("video");
  v.pause = vi.fn(); v.load = vi.fn(); v.play = vi.fn();
  const item = {name:"sample",path:"/a",dir:"/",key:"a"};
  const next = new ShortStandby(v,item,{...item,origin_url:"/fixture"},"origin");
  await next.prepare();
  next.discard(); next.discard();
  expect(v.getAttribute("src")).toBeNull();
  expect(v.play).not.toHaveBeenCalled();
  expect(v.load).toHaveBeenCalledOnce();
});
