import { expect, it } from "vitest";
import { makeAnchorLayout, captureDirectoryAnchor, resolveDirectoryAnchor, makeDirectoryAnchorStore } from "./directoryAnchor";

const item = (name: string, is_dir = false) => ({ name, is_dir });
const files = Array.from({ length: 12 }, (_, i) => item("fixture-" + i));
const grid = makeAnchorLayout(Array.from({ length: 4 }, (_, i) => ({ items: files.slice(i * 3, i * 3 + 3), size: 200 })), 190);
const list = makeAnchorLayout(files.map(i => ({ items: [i], size: 52 })), 52);

it("picks the first row below the header and keeps its viewport offset when the row geometry changes", () => {
  const saved = captureDirectoryAnchor(grid, 157, 241, 68, 700);
  expect(saved).toEqual({ top: 241, item: { name: "fixture-3", is_dir: false, offset: 48 } });
  expect(resolveDirectoryAnchor(saved, grid, 157, 68, 1000)).toBe(241);
  expect(resolveDirectoryAnchor(saved, list, 163, 68, 1000)).toBe(203);
});

it("uses the saved offset if the item is absent or replaced with an object of a different kind, and clamps at the end", () => {
  const saved = captureDirectoryAnchor(grid, 157, 241, 68, 700);
  const deleted = makeAnchorLayout([{ items: [item("fixture-3", true)], size: 52 }], 52);
  expect(resolveDirectoryAnchor(saved, deleted, 163, 68, 155)).toBe(155);
  expect(resolveDirectoryAnchor(saved, deleted, 163, 68, 400)).toBe(241);
});

it("does not snap the heading away at the top, and picks an intersecting row when only one tall row is visible", () => {
  expect(captureDirectoryAnchor(grid, 157, 0, 68, 700)).toEqual({ top: 0 });
  const tall = makeAnchorLayout([{ items: [item("large")], size: 380 }], 380);
  const saved = captureDirectoryAnchor(tall, 157, 300, 68, 230);
  expect(saved.item).toEqual({ name: "large", is_dir: false, offset: -211 });
  const compact = makeAnchorLayout([{ items: [item("large")], size: 52 }], 52);
  expect(resolveDirectoryAnchor(saved, compact, 163, 68, 500)).toBe(95);
});

it("keeps only recently used directory snapshots", () => {
  const store = makeDirectoryAnchorStore(2);
  store.set("a", { top: 100 });
  store.set("b", { top: 200 });
  expect(store.get("a")).toEqual({ top: 100 });
  store.set("c", { top: 300 });
  expect(store.get("b")).toBeUndefined();
  expect(store.get("c")).toEqual({ top: 300 });
});
