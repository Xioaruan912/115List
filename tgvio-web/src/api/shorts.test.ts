import { describe, expect, it } from "vitest";
import { formatShortTitle, prettyShortTag, shortOrientation, sortShortTags } from "./shorts";

describe("shorts helpers", () => {
  it("prettifies and sorts numbered tags", () => {
    expect(prettyShortTag("风景--12")).toBe("风景");
    expect(prettyShortTag("日常")).toBe("日常");
    expect(sortShortTags(["日常", "夜景--2", "航拍--1"])).toEqual(["航拍--1", "夜景--2", "日常"]);
  });

  it("detects portrait vs landscape orientation", () => {
    expect(shortOrientation({ width: 1080, height: 1920 })).toBe("portrait");
    expect(shortOrientation({ width: 1920, height: 1080 })).toBe("landscape");
    expect(shortOrientation({ width: 1080, height: 1080 })).toBe("landscape");
    expect(shortOrientation({})).toBe("unknown");
  });

  it("cleans spam domain prefixes and formats hex archive titles", () => {
    expect(formatShortTitle({ title: "[abc123.com] 城市延时摄影.mp4", name: "a.mp4" })).toBe("城市延时摄影");
    expect(formatShortTitle({ title: "demo.xyz_海边日落.mov", name: "b.mov" })).toBe("海边日落");
    expect(formatShortTitle({ title: "2026-11-28 · #1764321982 (2/4)", name: "ab12.mp4", date: "2026-11-28" })).toBe("11-28 收录短片 · 2/4");
    expect(formatShortTitle({ title: "短视频 #abcdef123456", name: "abcdef123456.mp4", date: "2026-12-01", batch_index: 1, batch_total: 3 })).toBe("12-01 收录短片 · 1/3");
    expect(formatShortTitle({ title: "abcdef1234567890", name: "abcdef1234567890.mp4" })).toBe("收录短片");
  });
});

it("retries transient play-info failures on revisit and does not reuse replaced items", async () => {
  const { ShortPlayCache } = await import("./shorts");
  const cache=new ShortPlayCache();
  const item={key:"/demo/clip",name:"clip",dir:"/demo",path:"/demo/clip",size:123,mod_time:1,sha1:"a"};
  let calls=0;
  const load=()=>++calls===1?Promise.reject(new Error("temporary")):Promise.resolve({dir:"/demo",name:"clip",ticket:String(calls)});
  await expect(cache.get(item,load)).rejects.toThrow("temporary");
  expect((await cache.get(item,load)).ticket).toBe("2");
  expect((await cache.get(item,load)).ticket).toBe("2");
  expect((await cache.get({...item,sha1:"b"},load)).ticket).toBe("3");
});

it("does not hand an aborted speculative ticket request to the active clip", async () => {
  const { ShortPlayCache } = await import("./shorts");
  const cache = new ShortPlayCache();
  const item = {key:"sample",path:"/test/sample",dir:"/test",name:"sample",size:1};
  const controller = new AbortController();
  const first = cache.get(item, () => new Promise(() => {}), false, controller.signal);
  controller.abort();
  const second = cache.get(item, async () => ({dir:item.dir,name:item.name,ticket:"current"}));
  expect(second).not.toBe(first);
  expect((await second).ticket).toBe("current");
});
