import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as fs from "../api/fs";
import { dirKey } from "../hooks/useDir";
import { directorySelectionActor, makeDirectorySelectionScope, useUi } from "../stores/ui";
import { useSession } from "../stores/session";
import { useProfiles } from "../stores/profiles";
import { remove, transfer } from "./actions";
import { ApiError, setProfileHeaders } from "./api";
import { transferSummary } from "./operationResults";
import { queryClient } from "./query";
import type { FsList } from "./types";

vi.mock("../api/fs", async importOriginal => ({
  ...await importOriginal<typeof import("../api/fs")>(),
  listDir: vi.fn(), remove: vi.fn(), move: vi.fn(), copy: vi.fn(),
}));
vi.mock("../hooks/useCover", () => ({ refreshCover: vi.fn() }));

const src = "/source";
const names = ["a", "b", "c"];
const owner = Symbol("test directory");
const listing = (names: string[]): FsList => ({
  total: names.length, content: names.map(name =>
    ({ name, size: 1, is_dir: false, modified: "", created: "", thumb: "", type: 0, hashinfo: "", sign: "" })),
  readme: "", header: "", provider: "Local", write: true,
});

function defer<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(res => { resolve = res; });
  return { resolve, promise };
}

beforeEach(() => {
  vi.resetAllMocks();
  setProfileHeaders({});
  useSession.setState({ status: "ready", me: { id: 1, username: "test", base_path: "/", role: 2, disabled: false, permission: 65535, otp: false } });
  useProfiles.setState({ loaded: true, loadFailed: false, activeLocked: false, activeId: "" });
  queryClient.setQueryData(dirKey(src), listing(names));
  useUi.getState().publishDirectorySelection(makeDirectorySelectionScope(owner, src, directorySelectionActor(), listing(names).content));
  useUi.getState().select(src, names);
});
afterEach(() => { queryClient.clear(); useUi.getState().releaseDirectorySelection(owner); setProfileHeaders({}); vi.useRealTimers(); });

it("keeps files in place until a directory check when move reports queued and skipped results", async () => {
  const check = defer<FsList>();
  vi.mocked(fs.listDir).mockReturnValue(check.promise);
  vi.mocked(fs.move).mockResolvedValue({ receipt: { version: 1, items: [
    { name: "a", status: "completed" }, { name: "b", status: "queued", task_id: "task-1" }, { name: "c", status: "skipped_conflict" },
  ] } });
  const result = await transfer("move", src, "/to", names, { skip_existing: true }, false);
  expect(result).toMatchObject({ kind: "receipt", taskIds: ["task-1"] });
  expect(fs.move).toHaveBeenCalledWith(src, "/to", names, { receipt_version: 1, skip_existing: true }, expect.any(AbortSignal));
  expect(queryClient.getQueryData(dirKey(src))).toEqual(listing(names));
  expect([...useUi.getState().selected]).toEqual(names);
  check.resolve(listing(["b", "c"]));
  await vi.waitFor(() => expect([...useUi.getState().selected]).toEqual(["b", "c"]));
  expect(queryClient.getQueryData(dirKey(src))).toEqual(listing(["b", "c"]));
});

it("cannot count legacy prose as a completed move or clear its selection", async () => {
  vi.mocked(fs.move).mockResolvedValue({ message: "Move operations completed immediately" });
  vi.mocked(fs.listDir).mockResolvedValue(listing(names));
  expect(await transfer("move", src, "/to", names, {}, false)).toEqual({ kind: "unknown", taskIds: [] });
  expect(queryClient.getQueryData(dirKey(src))).toEqual(listing(names));
  expect([...useUi.getState().selected]).toEqual(names);
});

it.each(["receipt", "legacy-409"] as const)("keeps the source and does not start a substitute copy for a blocked move (%s)", async mode => {
  if (mode === "receipt") {
    vi.mocked(fs.move).mockResolvedValue({ receipt: { version: 1, items: [
      { name: "a", status: "copy_required" }, { name: "b", status: "unattempted" }, { name: "c", status: "unattempted" },
    ] } });
  } else {
    vi.mocked(fs.move).mockRejectedValue(new ApiError(409, "cross-storage or non-native move requires copy and verification; source retained"));
  }
  const result = await transfer("move", src, "/other-storage", names, {}, false);
  expect(result).toMatchObject({ kind: mode === "receipt" ? "receipt" : "rejected", taskIds: [] });
  expect(transferSummary(result, names.length)).toMatch(/源文件已保留.*手动复制并核对目标/);
  expect(fs.move).toHaveBeenCalledTimes(1);
  expect(fs.copy).not.toHaveBeenCalled();
  expect(fs.remove).not.toHaveBeenCalled();
  expect(fs.listDir).not.toHaveBeenCalled();
  expect(queryClient.getQueryData(dirKey(src))).toEqual(listing(names));
  expect([...useUi.getState().selected]).toEqual(names);
});

it("does not interpret other move conflicts as a confirmed preflight refusal", async () => {
  vi.mocked(fs.move).mockRejectedValue(new ApiError(409, "a different conflict"));
  vi.mocked(fs.listDir).mockResolvedValue(listing(names));
  expect(await transfer("move", src, "/other-storage", names, {}, false)).toEqual({ kind: "unknown", taskIds: [] });
});

it.each(["move", "copy"] as const)("reports the exact destination conflict-read rejection as no writes (%s)", async mode => {
  vi.mocked(fs[mode]).mockRejectedValue(new ApiError(409, "destination conflicts could not be checked; no files were changed"));
  const result = await transfer(mode, src, "/destination", names, {}, false);
  expect(result).toMatchObject({ kind: "rejected", taskIds: [] });
  expect(transferSummary(result, names.length)).toMatch(/没有修改文件.*核对目标/);
  expect(fs.listDir).not.toHaveBeenCalled();
  expect(fs.remove).not.toHaveBeenCalled();
  expect([...useUi.getState().selected]).toEqual(names);
});

it("distinguishes a preflight rejection from an uncertain execution; it does not probe for an unstarted deletion", async () => {
  vi.mocked(fs.remove).mockRejectedValue(new ApiError(403, "permission denied"));
  expect(await remove(src, names, false)).toMatchObject({ kind: "rejected" });
  expect(fs.listDir).not.toHaveBeenCalled();
  expect([...useUi.getState().selected]).toEqual(names);
});

it("handles a delete timeout without another write; only a listing-confirmed absence is deselected", async () => {
  vi.useFakeTimers();
  vi.mocked(fs.remove).mockReturnValue(new Promise(() => undefined));
  const check = defer<FsList>();
  vi.mocked(fs.listDir).mockReturnValue(check.promise);
  const pending = remove(src, names, false);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(fs.remove).toHaveBeenCalledTimes(1);
  expect(fs.listDir).toHaveBeenCalledTimes(1);
  expect(fs.listDir).toHaveBeenCalledWith(src, "", true, expect.any(AbortSignal));
  expect(queryClient.getQueryData(dirKey(src))).toEqual(listing(names));
  expect([...useUi.getState().selected]).toEqual(names);
  check.resolve(listing(["b", "c"]));
  expect(await pending).toEqual({ kind: "checked", accepted: false, names: { absent: ["a"], present: ["b", "c"], unchecked: [] } });
  expect([...useUi.getState().selected]).toEqual(["b", "c"]);
});

it("does not apply a late directory check after an account/profile or newer directory state wins", async () => {
  const check = defer<FsList>();
  vi.mocked(fs.remove).mockResolvedValue(null);
  vi.mocked(fs.listDir).mockReturnValue(check.promise);
  const pending = remove(src, names, false);
  await vi.waitFor(() => expect(fs.listDir).toHaveBeenCalledTimes(1));
  setProfileHeaders({ id: "test-profile" });
  useUi.getState().select(src, ["b"]);
  check.resolve(listing([]));
  expect(await pending).toEqual({ kind: "stale" });
  expect(queryClient.getQueryData(dirKey(src))).toEqual(listing(names));
  expect([...useUi.getState().selected]).toEqual(["b"]);
});
