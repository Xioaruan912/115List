import { beforeEach, expect, it } from "vitest";
import type { Me, Obj } from "../lib/types";
import { useProfiles } from "./profiles";
import { useSession } from "./session";
import { directorySelectionActor, makeDirectorySelectionScope, readDirectorySelection, useUi } from "./ui";

const dir = "/fixture";
const owner = Symbol();
const fixture = Array.from({ length: 300 }, (_, i) => ({ name: "sample-" + i, is_dir: false } as Obj));
const movies = fixture.slice(0, 80);
const series = fixture.slice(80, 160);
const firstIdentity = { id: 20, username: "fixture", base_path: "/", role: 0 } as Me;
const ui = () => useUi.getState();
function show(items: Obj[] | null, path = dir) {
  const scope = makeDirectorySelectionScope(owner, path, directorySelectionActor(), items);
  ui().publishDirectorySelection(scope);
  return scope;
}
beforeEach(() => {
  ui().clearSelection();
  ui().releaseDirectorySelection(owner);
  useSession.setState({ me: firstIdentity, status: "ready" });
  useProfiles.setState({ activeId: "", activeLocked: false, loadFailed: false, loaded: true });
});

it("allows all 80 filtered items, including items outside the virtual viewport, but never the other 220", () => {
  show(movies);
  ui().select(dir, fixture.map(i => i.name));
  expect([...ui().selected]).toEqual(movies.map(i => i.name));
  ui().toggle(dir, fixture[299].name);
  expect(ui().selected.size).toBe(80);
});

it("blocks stale UI actions while filters change, prunes only non-overlapping selections, and does not restore hidden names later", () => {
  const old = show(movies);
  ui().select(dir, [fixture[0].name, fixture[79].name]);
  ui().suspendDirectorySelection(owner);
  expect(readDirectorySelection(dir, old)).toBeNull();
  expect(readDirectorySelection(dir)).toBeNull();
  ui().toggle(dir, fixture[1].name);
  expect(ui().selected.size).toBe(2);
  const next = show(fixture.slice(79, 160));
  expect(readDirectorySelection(dir, old)).toBeNull();
  expect([...readDirectorySelection(dir, next)!.names]).toEqual([fixture[79].name]);
  show(series);
  expect(ui().selected.size).toBe(0);
  show(movies);
  expect(ui().selected.size).toBe(0);
});

it("blocks old actions on an actor change, on an unreadable listing, or in another directory", () => {
  const old = show(movies);
  ui().toggle(dir, movies[0].name);
  useProfiles.setState({ activeId: "another-profile" });
  expect(readDirectorySelection(dir, old)).toBeNull();
  ui().toggle(dir, movies[1].name);
  show(movies);
  expect(ui().selected.size).toBe(0);
  ui().toggle(dir, movies[1].name);
  show(null);
  expect(readDirectorySelection(dir)).toBeNull();
  expect(ui().selected.size).toBe(0);
  show(movies, "/different");
  ui().select(dir, [movies[1].name]);
  expect(ui().selected.size).toBe(0);
});
