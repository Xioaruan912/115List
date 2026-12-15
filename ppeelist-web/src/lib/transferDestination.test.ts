import { expect, it } from "vitest";
import { checkTransferDestination } from "./transferDestination";

const directory = { is_dir: true };
const file = { is_dir: false };
const original = { owner: Symbol(), actor: "test-only", dir: "/media", byName: new Map([["album", directory], ["notes", file]]) };
const guard = (target: string, names: string[] = ["album"], current = original) =>
  checkTransferDestination("/media", target, names, original, current);

it("blocks normalized source directory, the selected folder itself, and its descendants", () => {
  expect(guard("/media/." )).toEqual({ kind: "same-directory" });
  expect(guard("/media/album")).toEqual({ kind: "inside-folder", name: "album" });
  expect(guard("/media/album/../album//child/")).toEqual({ kind: "inside-folder", name: "album" });
  expect(guard("/media/album/孩子", ["notes", "album"])).toEqual({ kind: "inside-folder", name: "album" });
});

it("allows similar names and does not treat a regular file as a directory", () => {
  expect(guard("/media/albums")).toEqual({ kind: "allowed" });
  expect(guard("/media/albums/child")).toEqual({ kind: "allowed" });
  expect(guard("/media/notes-old", ["notes"])).toEqual({ kind: "allowed" });
  expect(guard("/media/album/child", ["notes"])).toEqual({ kind: "allowed" });
  expect(guard("/")).toEqual({ kind: "allowed" });
});

it("fails closed when the source snapshot is absent, changes principal/owner, or no longer has the same item kind", () => {
  const blocked = { kind: "source-unavailable" };
  expect(checkTransferDestination("/media", "/to", ["album"], original, null)).toEqual(blocked);
  expect(guard("/to", ["album"], { ...original, owner: Symbol() })).toEqual(blocked);
  expect(guard("/to", ["album"], { ...original, actor: "other" })).toEqual(blocked);
  expect(guard("/to", ["album"], { ...original, byName: new Map() })).toEqual(blocked);
  expect(guard("/to", ["album"], { ...original, byName: new Map([["album", file]]) })).toEqual(blocked);
  expect(guard("/other", ["missing"])).toEqual(blocked);
  expect(guard("/other", ["../bad"])).toEqual(blocked);
});
