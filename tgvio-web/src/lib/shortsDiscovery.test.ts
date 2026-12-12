import { expect, it } from "vitest";
import { discoverShorts, warmPlan } from "./shortsPlayback";
const clips = ["a","b","c","d"].map((key,i) => ({key, name:key, path:key, dir:"/", size:10, tags:[i%2?"blue":"red"]}));
it("uses preference signals while moving recently played clips to the end", () => {
  const library = [{ ...clips[0], starred:true }, ...clips.slice(1)];
  const queue = discoverShorts(clips.slice(1), library, new Map([["b",-.5]]), () => 0);
  expect(queue.map(it=>it.key)).toEqual(["c","d","b"]);
});
it("never collapses by size alone or across conflicting strong hashes", () => {
  const sha1 = "d".repeat(40);
  const copies = clips.map((it,i) => ({...it,sha1,sha256:(i<2?"a":"b").repeat(64)}));
  expect(discoverShorts(copies, copies, new Map())).toHaveLength(2);
  expect(discoverShorts(clips, clips, new Map())).toHaveLength(4);
  expect(discoverShorts([...clips, {...clips[0],sha1:"bad"}], clips, new Map())).toHaveLength(5);
});
it("warms unique neighbors in the swipe direction", () => {
  expect(warmPlan(1,0,1)).toEqual([]);
  expect(warmPlan(2,0,1)).toEqual([1]);
  expect(warmPlan(5,0,-1)).toEqual([4,1,3]);
});
