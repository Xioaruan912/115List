import * as api from "../lib/api";
import { beforeEach, expect, it, vi } from "vitest";
import { stagedAbort, stagedList, upload, UploadError, type StagedSnapshot } from "../lib/upload";
import { localUploadRows, onUploadFinished, useUploads } from "./uploads";

vi.mock("../lib/upload", async importOriginal => ({
  ...await importOriginal<typeof import("../lib/upload")>(),
  upload: vi.fn(), stagedList: vi.fn(), stagedAbort: vi.fn(),
}));

const file = new File(["hello"], "fixture.bin", { lastModified: 12 });
const partial: StagedSnapshot = {
  upload_id: "staged-id", name: file.name, path: "/fixture.bin", size: file.size, modified: 12,
  chunk_size: 5, total_chunks: 1, received: [], received_bytes: 0, updated: "2026-01-01",
};
const finished = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  useUploads.setState({ jobs: [], resumable: [], discarding: new Set(), discardErrors: {}, stagedError: "", stagedRead: "idle" });
  vi.mocked(stagedList).mockResolvedValue([]);
  onUploadFinished(finished);
});

it("does not claim an accepted direct upload is complete, and uses only its actual task ID", async () => {
  vi.mocked(upload).mockResolvedValue({ kind: "task", task: { id: "one", state: 0 } });
  useUploads.getState().add("/", [{ file, name: file.name }]);
  await vi.waitFor(() => expect(useUploads.getState().jobs[0].state).toBe("server"));
  expect(finished).not.toHaveBeenCalled();
  useUploads.getState().syncServerTasks([{ id: "other", state: 2 }]);
  expect(useUploads.getState().jobs[0].state).toBe("server");
  useUploads.getState().syncServerTasks([{ id: "one", state: 2 }, { id: "other", state: 0 }]);
  expect(useUploads.getState().jobs[0].state).toBe("done");
  expect(finished).toHaveBeenCalledOnce();
});

it("deduplicates staged and browser rows by task ID without collapsing unrelated same-name files", async () => {
  vi.mocked(upload).mockResolvedValue({ kind: "task", task: { id: "one", state: 0 } });
  useUploads.getState().add("/", [{ file, name: file.name }]);
  await vi.waitFor(() => expect(useUploads.getState().jobs[0].state).toBe("server"));
  const rows = localUploadRows(useUploads.getState().jobs, [
    { ...partial, task: { id: "one", state: 0 } },
    { ...partial, upload_id: "other-stage", task: { id: "other", state: 0 } },
  ]);
  expect(rows.jobs).toHaveLength(1);
  expect(rows.staged.map(item => item.task?.id)).toEqual(["other"]);
});

it("keeps records on discard rejection, while blocking active tasks and stale reads", async () => {
  const active = { ...partial, upload_id: "other", task: { id: "one", state: 8 } };
  vi.mocked(stagedList).mockResolvedValueOnce([partial, active]);
  await useUploads.getState().loadResumable();
  expect(await useUploads.getState().discard("other")).toBe(false);
  expect(stagedAbort).not.toHaveBeenCalled();
  vi.mocked(stagedAbort).mockRejectedValueOnce(new UploadError(409, "active"));
  expect(await useUploads.getState().discard(partial.upload_id)).toBe(false);
  expect(stagedAbort).toHaveBeenCalledTimes(1);
  expect(useUploads.getState().resumable).toEqual([partial, active]);
  expect(useUploads.getState().discardErrors[partial.upload_id]).toContain("已保留记录");
  vi.mocked(stagedList).mockRejectedValueOnce(new Error("offline"));
  await useUploads.getState().loadResumable();
  expect(useUploads.getState().stagedRead).toBe("error");
  expect(useUploads.getState().resumable).toEqual([partial, active]);
  expect(useUploads.getState().resume(partial, file)).toBe("unavailable");
  expect(await useUploads.getState().discard(partial.upload_id)).toBe(false);
  expect(stagedAbort).toHaveBeenCalledTimes(1);
});

it("only resumes the recorded session and never enables overwrite", async () => {
  vi.mocked(stagedList).mockResolvedValue([partial]);
  vi.mocked(upload).mockResolvedValue({ kind: "accepted" });
  await useUploads.getState().loadResumable();
  expect(useUploads.getState().resume(partial, new File(["bad"], file.name))).toBe("mismatch");
  expect(upload).not.toHaveBeenCalled();
  expect(useUploads.getState().resume(partial, file)).toBe("started");
  expect(useUploads.getState().resume(partial, file)).toBe("unavailable");
  await vi.waitFor(() => expect(useUploads.getState().jobs[0].state).toBe("accepted"));
  expect(upload).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ overwrite: false, resumeId: partial.upload_id }));
  expect(finished).not.toHaveBeenCalled();
});

it("refreshes the original directory after confirmed success without opening the panel", async () => {
  vi.useFakeTimers();
  const info = vi.spyOn(api, "post").mockResolvedValueOnce({ id: "mine", state: 1 })
    .mockResolvedValueOnce({ id: "mine", state: 2 });
  try {
    vi.mocked(upload).mockResolvedValue({ kind: "task", task: { id: "mine", state: 0 } });
    useUploads.getState().add("/original", [{ file, name: file.name }]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(info).toHaveBeenCalledWith("/task/upload/info", undefined, { tid: "mine" }, expect.anything());
    expect(finished).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20000);
    expect(info).toHaveBeenCalledTimes(2);
    expect(finished).toHaveBeenCalledExactlyOnceWith("/original");
    expect(useUploads.getState().jobs[0].state).toBe("done");
  } finally { info.mockRestore(); vi.useRealTimers(); }
});

it.each(["foreign", "failed", "session", "missing"])("does not refresh for a %s task response", async scenario => {
  vi.useFakeTimers();
  const info = vi.spyOn(api, "post").mockImplementation(async () => {
    if (scenario === "session") api.setProfileHeaders({ id: "other" });
    if (scenario === "missing") throw new api.ApiError(404, "missing");
    return { id: scenario === "foreign" ? "other" : "mine", state: scenario === "failed" ? 7 : 2 };
  });
  try {
    vi.mocked(upload).mockResolvedValue({ kind: "task", task: { id: "mine", state: 1 } });
    useUploads.getState().add("/original", [{ file, name: file.name }]);
    await vi.advanceTimersByTimeAsync(20000);
    expect(finished).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledOnce();
    if (scenario === "failed") expect(useUploads.getState().jobs[0].task?.state).toBe(7);
  } finally { api.setProfileHeaders({}); info.mockRestore(); vi.useRealTimers(); }
});

it("queues simultaneous receipt checks without skipping a file or duplicating the panel's refresh", async () => {
  vi.useFakeTimers();
  const pending: Array<() => void> = [];
  const info = vi.spyOn(api, "post").mockImplementation((_path, _body, query) =>
    new Promise(resolve => pending.push(() => resolve({ id: query?.tid, state: 2 }))));
  try {
    for (const id of ["first", "second", "third"]) {
      vi.mocked(upload).mockResolvedValueOnce({ kind: "task", task: { id, state: 1 } });
      useUploads.getState().add("/" + id, [{ file, name: file.name }]);
    }
    await vi.advanceTimersByTimeAsync(800);
    expect(info).toHaveBeenCalledTimes(2);
    useUploads.getState().syncServerTasks([{ id: "first", state: 2 }]);
    pending.shift()!();
    await vi.advanceTimersByTimeAsync(0);
    expect(info).toHaveBeenCalledTimes(3);
    pending.forEach(resolve => resolve());
    await vi.advanceTimersByTimeAsync(20000);
    expect(finished.mock.calls.flat().sort()).toEqual(["/first", "/second", "/third"]);
  } finally { pending.forEach(resolve => resolve()); info.mockRestore(); vi.useRealTimers(); }
});
it("allows an intentional manual resubmission after a lost receipt when the task no longer exists",async()=>{
 vi.useFakeTimers();
 const info=vi.spyOn(api,"post").mockRejectedValueOnce(new api.ApiError(404,"missing"));
 try {
  vi.mocked(upload).mockResolvedValueOnce({kind:"task",task:{id:"missing",state:0}}).mockResolvedValueOnce({kind:"accepted"});
  useUploads.getState().add("/original",[{file,name:file.name}]);
  await vi.advanceTimersByTimeAsync(20000);
  expect(info).toHaveBeenCalledOnce();
  expect(finished).not.toHaveBeenCalled();
  useUploads.getState().clearFinished();
  useUploads.getState().add("/original",[{file,name:file.name}]);
  await vi.advanceTimersByTimeAsync(0);
  expect(upload).toHaveBeenCalledTimes(2);
 }finally{info.mockRestore();vi.useRealTimers()}
});
